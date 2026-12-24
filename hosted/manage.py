import argparse
import os
import sqlite3
from pathlib import Path

from hosted.accounts import AccountError, Accounts
from hosted.portal import invite_url, normalize_origin


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="托管学习站账号管理")
    commands = parser.add_subparsers(dest="command", required=True)
    invite = commands.add_parser("invite", help="生成一次性注册链接")
    invite.add_argument("--owner", action="store_true", help="生成首个站主账号的邀请")
    args = parser.parse_args(argv)
    root, public_origin = os.environ.get("VOCAB_HOST_ROOT"), os.environ.get("VOCAB_PUBLIC_ORIGIN")
    if not root or not public_origin:
        parser.error("请设置 VOCAB_HOST_ROOT 和 VOCAB_PUBLIC_ORIGIN。")
    try:
        origin = normalize_origin(public_origin)
        token = Accounts(Path(root)).invite(owner=args.owner)
    except (ValueError, AccountError) as exc:
        parser.error(str(exc))
    except (OSError, sqlite3.Error):
        parser.error("无法写入账号库，请检查托管数据目录及其权限。")
    print(invite_url(origin, token))


if __name__ == "__main__":
    main()
