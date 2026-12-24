"""Package a standalone, local-only Mac web edition from checked build artifacts."""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
# Explicit inventory: a new data export or local material must never enter a package by suffix.
PUBLIC_DATA = (
    "cet4-word-list.txt", "cet6-word-list.txt", "cet4-6-word-list.txt", "ielts-english-word-list.txt",
    "kaoyan-english-word-list.txt", "offline-dictionary.json", "offline-dictionary-license.txt",
    "learner-dictionary.json", "inflections-reviewed.json", "morphology-reviewed.json",
    "morphology-reviewed-supplement.json", "morphology-practice.json", "course-catalog.json",
)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-root", type=Path, default=ROOT)
    parser.add_argument("--output", type=Path, required=True, help="new, empty delivery directory")
    args = parser.parse_args()
    src = args.build_root.resolve()
    built = src / "work/desktop-build"
    for required in (src / "dist/index.html", built / "backend/vocab-backend/vocab-backend",
                     built / "native/vocab-document", *(src / "data" / name for name in PUBLIC_DATA)):
        if not required.is_file():
            parser.error(f"缺少构建产物：{required}")
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    app = out / "词汇内化-本机版"
    app.mkdir()
    shutil.copytree(built / "backend/vocab-backend", app / "engine", symlinks=True)
    shutil.copytree(src / "dist", app / "content/dist")
    (app / "content/data").mkdir()
    for name in PUBLIC_DATA:
        shutil.copy2(src / "data" / name, app / "content/data" / name)
    (app / "native").mkdir()
    shutil.copy2(built / "native/vocab-document", app / "native")
    shutil.copytree(built / "native/licenses", app / "native/licenses")
    bridge = built / "native/AppleTranslationBridge.app"
    if bridge.exists():
        shutil.copytree(bridge, app / "native" / bridge.name, symlinks=True)
    shutil.copy2(src / "LICENSE", app / "LICENSE")
    for name in ("开始学习.command", "导出学习备份.command", "恢复学习备份.command", "使用说明.txt"):
        target = app / name
        shutil.copy2(ROOT / "desktop/portable" / name, target)
        if target.suffix == ".command":
            target.chmod(0o755)
    archive = out / "词汇内化-macOS-arm64-本机版.zip"
    subprocess.run(["/usr/bin/ditto", "-c", "-k", "--norsrc", "--keepParent", app, archive], check=True)
    with archive.open("rb") as stream:
        sha = hashlib.file_digest(stream, "sha256").hexdigest()
    (out / "SHA256SUMS.txt").write_text(f"{sha}  {archive.name}\n", encoding="utf-8")
    print(archive, sha)


if __name__ == "__main__":
    main()
