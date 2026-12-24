from __future__ import annotations

import argparse
import json
import os
import socket
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="词汇内化桌面本地服务")
    parser.add_argument("--root", type=Path, required=True)
    subparsers = parser.add_subparsers(dest="command", required=True)
    serve = subparsers.add_parser("serve")
    serve.add_argument("--port", type=int, default=0)
    browser = subparsers.add_parser("browser", help="在本机默认浏览器中打开便携版")
    browser.add_argument("--port", type=int)
    browser.add_argument("--no-browser", action="store_true")
    migrate = subparsers.add_parser("import")
    migrate.add_argument("source", type=Path)
    backup = subparsers.add_parser("backup")
    backup.add_argument("destination", type=Path)
    restore = subparsers.add_parser("restore")
    restore.add_argument("source", type=Path)
    args = parser.parse_args()
    root = args.root.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.environ["VOCAB_DATA_DIR"] = str(root / "work")
    os.environ["VOCAB_ENV_PATH"] = str(root / ".env")
    os.environ["VOCAB_LOCAL_PROFILE"] = str(root)
    os.environ.setdefault("VOCAB_RESOURCE_DIR", str(Path(__file__).resolve().parents[1]))
    os.environ.setdefault("HF_HOME", str(root / "models"))
    if args.command in {"serve", "browser"} and getattr(sys, "frozen", False):
        import imageio_ffmpeg
        os.environ["VOCAB_FFMPEG"] = imageio_ffmpeg.get_ffmpeg_exe()

    if args.command == "browser":
        if args.port is not None and not 0 <= args.port <= 65535:
            parser.error("端口必须是 0 到 65535 之间的整数")
        if os.environ.get("VOCAB_DESKTOP_TOKEN"):
            raise RuntimeError("请使用独立的本机浏览器启动器")
        from scripts.open_learning_web import run_site
        raise SystemExit(run_site(args.port, not args.no_browser, bundled=True))

    from desktop.data import recover_pending, repair_local_learning_sets

    if args.command == "serve":
        if not os.environ.get("VOCAB_DESKTOP_TOKEN"):
            raise RuntimeError("桌面服务必须由应用主进程启动")
        import uvicorn
        from api.main import app as local_app

        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", args.port))
        print(json.dumps({"port": listener.getsockname()[1]}), flush=True)
        server = uvicorn.Server(uvicorn.Config(local_app, log_level="warning", access_log=False))
        server.run(sockets=[listener])
        return
    from desktop.data import create_backup, import_legacy, restore_backup

    from api.local_profile import exclusive_profile

    with exclusive_profile(root):
        recover_pending(root)
        repair_local_learning_sets(root)
        if args.command == "import":
            result = import_legacy(args.source, root)
        elif args.command == "backup":
            result = {"path": str(create_backup(root / "work", args.destination, overwrite=True))}
        else:
            result = restore_backup(args.source, root)
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # No exception payloads from environment files or SQL rows are printed.
        print(f"桌面数据操作失败：{type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
