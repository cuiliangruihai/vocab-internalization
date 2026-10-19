from __future__ import annotations

import json
import os
import plistlib
import platform
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Literal
from api import config

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BRIDGE_SOURCE = _PROJECT_ROOT / "browser-extension/native-translation/apple_translation_bridge.swift"
_RUNTIME_DIR = config.DATA_ROOT / "browser-reading"
_PREBUILT_BUNDLE = os.environ.get("VOCAB_APPLE_TRANSLATION_BRIDGE")
_APP_BUNDLE = Path(_PREBUILT_BUNDLE) if _PREBUILT_BUNDLE else _RUNTIME_DIR / "AppleTranslationBridge.app"
_APP_CONTENTS = _APP_BUNDLE / "Contents"
_BRIDGE_BINARY = _APP_CONTENTS / "MacOS/AppleTranslationBridge"
_BRIDGE_INFO = _APP_CONTENTS / "Info.plist"
_SOCKET_PATH = _RUNTIME_DIR / ("t.sock" if os.environ.get("VOCAB_DESKTOP_TOKEN") else "apple-translation.sock")
_BRIDGE_LOCK = threading.Lock()
_BRIDGE_PROCESS: subprocess.Popen[bytes] | None = None


class AppleTranslationUnavailable(Exception):
    pass


def _socket_request(payload: dict[str, Any], timeout: float) -> dict[str, Any]:
    request = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    request.settimeout(timeout)
    try:
        request.connect(str(_SOCKET_PATH))
        request.sendall(json.dumps(payload, ensure_ascii=False).encode("utf-8") + b"\n")
        chunks = bytearray()
        while len(chunks) <= 1_000_000:
            part = request.recv(16_384)
            if not part:
                break
            newline = part.find(b"\n")
            chunks.extend(part if newline < 0 else part[:newline])
            if newline >= 0:
                break
        result = json.loads(chunks.decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise AppleTranslationUnavailable("无法连接 Apple 本机翻译，请确认本机服务已启动") from error
    finally:
        request.close()
    if not isinstance(result, dict):
        raise AppleTranslationUnavailable("Apple 本机翻译返回了无效结果")
    if result.get("error"):
        raise AppleTranslationUnavailable(str(result["error"]))
    return result


def _ensure_bridge_locked() -> None:
    global _BRIDGE_PROCESS
    version = platform.mac_ver()[0]
    if not version or int(version.split(".")[0]) < 26:
        raise AppleTranslationUnavailable("后台 Apple 本机翻译需要 macOS 26 或更新版本")
    _RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    _BRIDGE_BINARY.parent.mkdir(parents=True, exist_ok=True)
    needs_build = not _PREBUILT_BUNDLE and (
        not _BRIDGE_BINARY.exists()
        or not _BRIDGE_INFO.exists()
        or _BRIDGE_SOURCE.stat().st_mtime > _BRIDGE_BINARY.stat().st_mtime
    )
    if needs_build:
        command = [
            "swiftc",
            "-target",
            f"{platform.machine()}-apple-macos26.0",
            "-parse-as-library",
            "-swift-version",
            "5",
            "-framework",
            "AppKit",
            "-framework",
            "SwiftUI",
            "-framework",
            "Translation",
            str(_BRIDGE_SOURCE),
            "-o",
            str(_BRIDGE_BINARY),
        ]
        try:
            compiled = subprocess.run(command, capture_output=True, text=True, timeout=90, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise AppleTranslationUnavailable("无法构建 Apple 本机翻译桥接程序") from error
        if compiled.returncode:
            raise AppleTranslationUnavailable(
                "Apple 本机翻译桥接程序编译失败：" + (compiled.stderr.strip()[-1200:] or "未知编译错误")
            )
        with _BRIDGE_INFO.open("wb") as info_file:
            plistlib.dump(
                {
                    "CFBundleDevelopmentRegion": "zh_CN",
                    "CFBundleExecutable": "AppleTranslationBridge",
                    "CFBundleIdentifier": "local.learn-english.apple-translation-bridge",
                    "CFBundleInfoDictionaryVersion": "6.0",
                    "CFBundleName": "Apple 本机翻译",
                    "CFBundlePackageType": "APPL",
                    "CFBundleShortVersionString": "1.0",
                    "CFBundleVersion": "1",
                    "LSMinimumSystemVersion": "26.0",
                    "LSUIElement": True,
                    "NSHighResolutionCapable": True,
                },
                info_file,
            )

    try:
        health = _socket_request({"type": "health"}, timeout=0.5)
    except AppleTranslationUnavailable:
        health = None
    if health is not None:
        if health.get("ready") and health.get("bridge_version") == 2 and not needs_build:
            return
        # A running process keeps its old executable after a rebuild.
        # Stop it before binding the same socket with the updated service.
        try:
            _socket_request({"type": "shutdown"}, timeout=1)
        except AppleTranslationUnavailable as error:
            raise AppleTranslationUnavailable(
                "旧版翻译进程仍在运行，请关闭 Apple 本机翻译窗口后重试"
            ) from error
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            try:
                _socket_request({"type": "health"}, timeout=0.5)
            except AppleTranslationUnavailable:
                break
            time.sleep(0.2)
        else:
            raise AppleTranslationUnavailable("Apple 本机翻译旧进程未退出，请重启本机翻译服务")

    try:
        _BRIDGE_PROCESS = subprocess.Popen(
            [str(_BRIDGE_BINARY), str(_SOCKET_PATH)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError as error:
        raise AppleTranslationUnavailable("无法启动 Apple 本机翻译桥接程序") from error

    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        try:
            if _socket_request({"type": "health"}, timeout=0.5).get("ready"):
                return
        except AppleTranslationUnavailable:
            pass
        time.sleep(0.2)
    raise AppleTranslationUnavailable("Apple 本机翻译桥接启动超时")


def _request(payload: dict[str, Any]) -> dict[str, Any]:
    global _BRIDGE_PROCESS
    with _BRIDGE_LOCK:
        _ensure_bridge_locked()
        try:
            return _socket_request(payload, timeout=600)
        except AppleTranslationUnavailable:
            if _BRIDGE_PROCESS is not None and _BRIDGE_PROCESS.poll() is not None:
                _BRIDGE_PROCESS = None
            raise


def translate_sentence(text: str, source_language: Literal["en", "zh"]) -> str:
    sentence = text.strip()
    if not sentence:
        raise ValueError("句子不能为空")
    result = _request({"type": "translate", "source": source_language, "text": sentence})
    translation = result.get("translation")
    if not isinstance(translation, str) or not translation.strip():
        raise AppleTranslationUnavailable("Apple 本机翻译没有返回句子译文")
    return translation


def translate_terms(texts: list[str], source_language: Literal["en", "zh"]) -> list[str]:
    if not texts:
        return []
    result = _request({"type": "translate-batch", "source": source_language, "texts": texts})
    translations = result.get("translations")
    if not isinstance(translations, list) or len(translations) != len(texts):
        raise AppleTranslationUnavailable("Apple 本机翻译没有返回完整的词汇译文")
    if not all(isinstance(value, str) and value.strip() for value in translations):
        raise AppleTranslationUnavailable("Apple 本机翻译返回了空词汇译文")
    return translations
