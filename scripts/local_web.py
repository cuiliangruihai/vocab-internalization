"""Start the local Web API with an optional, explicitly linked desktop profile."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def configure_profile(project: Path, env: dict[str, str]) -> dict[str, str]:
    result = dict(env)
    profile = result.get("VOCAB_LOCAL_PROFILE")
    if not profile and "VOCAB_DATA_DIR" not in result:
        marker = project / "work/local-profile.json"
        if marker.exists():
            config = json.loads(marker.read_text())
            if config.get("version") != 1 or not isinstance(config.get("profile"), str):
                raise ValueError("本机共用学习资料配置无效")
            profile = config["profile"]
    if profile:
        root = Path(profile).expanduser()
        if not root.is_absolute():
            raise ValueError("共用学习资料必须使用绝对路径")
        root = root.resolve()
        if not (root / "work/vocab_mvp.sqlite").is_file():
            raise ValueError("找不到共用学习数据库，请先完成本机资料迁移")
        result.update({"VOCAB_LOCAL_PROFILE": str(root), "VOCAB_DATA_DIR": str(root / "work"),
                       "VOCAB_ENV_PATH": str(root / ".env")})
    return result


def main() -> None:
    env = configure_profile(ROOT, os.environ)
    os.execve(sys.executable, [sys.executable, "-m", "uvicorn", "api.main:app",
                              "--host", "127.0.0.1", "--port", "5174", *sys.argv[1:]], env)


if __name__ == "__main__":
    main()
