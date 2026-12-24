import os
from urllib.parse import urlsplit


def valid_origin(origin: str) -> bool:
    if not origin or any(char.isspace() or ord(char) < 32 or char in "\\%?#" for char in origin):
        return False
    try:
        parsed = urlsplit(origin)
        port = parsed.port
    except ValueError:
        return False
    return bool(
        parsed.hostname
        and parsed.username is None
        and not parsed.path
        and not parsed.netloc.endswith(":")
        and (port is None or port > 0)
        and (parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname in {"localhost", "127.0.0.1"}))
    )


def main() -> None:
    if not valid_origin(os.environ.get("VOCAB_PUBLIC_ORIGIN", "")):
        raise SystemExit("Set VOCAB_PUBLIC_ORIGIN to an HTTPS origin (HTTP localhost is for local checks only).")
    os.umask(0o077)
    os.execvp("uvicorn", ["uvicorn", "hosted.gateway:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"])


if __name__ == "__main__":
    main()
