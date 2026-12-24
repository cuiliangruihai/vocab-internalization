#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  printf '%s\n' '未找到此项目的 Python 环境。请使用已准备好的完整项目，或按 README 的「本地开发」安装依赖。' >&2
  exit 1
fi
exec .venv/bin/python -m scripts.open_learning_web "$@"
