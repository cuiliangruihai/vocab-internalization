"""Stream a stopped hosted volume to and from a gzip-compressed tar archive."""

import argparse
import gzip
import os
import shutil
import stat
import sys
import tarfile
import tempfile
from pathlib import Path
from typing import BinaryIO


def backup(root: Path, output: BinaryIO) -> None:
    with tarfile.open(fileobj=output, mode="w|gz", dereference=True) as archive:
        archive.add(root, arcname="state", recursive=False)
        for path in sorted(root.rglob("*")):
            mode = path.lstat().st_mode
            if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                raise ValueError(f"Not a regular file or directory: {path.relative_to(root)}")
            archive.add(path, arcname=f"state/{path.relative_to(root).as_posix()}", recursive=False)


def restore(root: Path, source: BinaryIO) -> None:
    if any(root.iterdir()):
        raise ValueError("Restore requires an empty volume; select a new VOCAB_HOST_VOLUME.")

    with tempfile.TemporaryDirectory(prefix=".restore-", dir=root) as temporary:
        staging = Path(temporary)
        with gzip.GzipFile(fileobj=source, mode="rb") as compressed:
            with tarfile.open(fileobj=compressed, mode="r|") as archive:
                first = archive.next()
                if first is None or first.name != "state" or not first.isdir():
                    raise ValueError("Not a hosted state archive.")
                while (member := archive.next()) is not None:
                    parts = member.name.split("/")
                    if len(parts) < 2 or parts[0] != "state" or any(
                        part in ("", ".", "..") or "\\" in part or "\0" in part for part in parts
                    ):
                        raise ValueError("Invalid archive path.")
                    destination = staging.joinpath(*parts[1:])
                    if member.type == tarfile.DIRTYPE and member.size == 0:
                        destination.mkdir(mode=0o700)
                    elif member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse():
                        with archive.extractfile(member) as content, destination.open("xb") as output:
                            shutil.copyfileobj(content, output)
                    else:
                        raise ValueError("Only ordinary files and directories may be restored.")
            while compressed.read(1024 * 1024):
                pass

        for path in staging.iterdir():
            path.rename(root / path.name)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("backup", "restore"))
    action = parser.parse_args().action
    root = Path(os.environ.get("VOCAB_HOST_ROOT", "/state"))
    os.umask(0o077)
    try:
        if root.is_symlink() or not root.is_dir():
            raise ValueError("The hosted state directory must already exist.")
        if action == "backup":
            backup(root, sys.stdout.buffer)
            sys.stdout.buffer.flush()
        else:
            restore(root, sys.stdin.buffer)
    except (OSError, EOFError, ValueError, tarfile.TarError) as exc:
        parser.exit(1, f"{action} failed: {exc}\n")


if __name__ == "__main__":
    main()
