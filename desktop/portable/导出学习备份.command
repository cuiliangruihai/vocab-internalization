#!/bin/sh
set -eu
cd "$(dirname "$0")"
root="$(/bin/pwd -P)"
profile="${VOCAB_PORTABLE_ROOT:-$HOME/Library/Application Support/词汇内化便携版}"
export VOCAB_RESOURCE_DIR="$root/content"
if [ ! -f "$profile/work/vocab_mvp.sqlite" ]; then
  echo '尚未找到便携版学习资料，请先使用「开始学习」。' >&2
  exit 1
fi
umask 077
destination="$profile/backups/词汇内化-$(date '+%Y%m%d-%H%M%S')-$$.vocab-backup"
mkdir -p "$profile/backups"
printf '%s\n' '请先退出「开始学习」的服务窗口。'
"$root/engine/vocab-backend" --root "$profile" backup "$destination"
printf '备份已保存到：%s\n' "$destination"
