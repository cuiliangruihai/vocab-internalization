#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
root="$(/bin/pwd -P)"
profile="${VOCAB_PORTABLE_ROOT:-$HOME/Library/Application Support/词汇内化便携版}"
export VOCAB_RESOURCE_DIR="$root/content"
export VOCAB_DOCUMENT_TOOL="$root/native/vocab-document"
if [ -d "$root/native/AppleTranslationBridge.app" ]; then
  export VOCAB_APPLE_TRANSLATION_BRIDGE="$root/native/AppleTranslationBridge.app"
fi
exec "$root/engine/vocab-backend" --root "$profile" browser "$@"
