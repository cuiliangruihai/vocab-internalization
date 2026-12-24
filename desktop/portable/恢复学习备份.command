#!/bin/sh
set -eu
umask 077
root="$(CDPATH= cd -P "$(dirname "$0")" && /bin/pwd -P)"
profile="${VOCAB_PORTABLE_ROOT:-$HOME/Library/Application Support/词汇内化便携版}"
export VOCAB_RESOURCE_DIR="$root/content"
if [ "$#" -gt 1 ]; then
  printf '%s\n' '一次只能选择一份 .vocab-backup 备份。' >&2
  exit 2
fi
if [ "$#" -eq 1 ]; then
  archive="$1"
else
  if ! archive=$(/usr/bin/osascript -e 'POSIX path of (choose file with prompt "选择要恢复的 .vocab-backup 学习备份")'); then
    printf '%s\n' '未选择文件，没有更改资料。'
    exit 1
  fi
fi
case "$archive" in
  *.vocab-backup) ;;
  *) printf '%s\n' '请选择 .vocab-backup 格式的学习备份。' >&2; exit 1 ;;
esac
if [ ! -f "$archive" ] || [ ! -r "$archive" ]; then
  printf '%s\n' '无法读取这份备份，没有更改资料。' >&2
  exit 1
fi
printf '来源：%s\n目标：%s\n' "$archive" "$profile"
printf '%s\n' '请先退出学习服务。恢复会替换（不会合并）便携版资料；已有资料会先自动备份。'
printf '%s' '要继续请输入「恢复」并按回车，直接回车则取消：'
if ! IFS= read -r answer || [ "$answer" != '恢复' ]; then
  printf '%s\n' '已取消，没有更改资料。'
  exit 0
fi
"$root/engine/vocab-backend" --root "$profile" restore "$archive"
printf '%s\n' '恢复成功。请双击「开始学习」查看进度。'
