from __future__ import annotations

import argparse
import fcntl
import importlib.metadata
import json
import os
import platform
import plistlib
import re
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path

from build_support import StageCache, check_frozen_backend, digest, file_digest, input_signature, remove_path

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "work" / "desktop-build"
REQUIREMENTS = [ROOT / "requirements.txt", ROOT / "requirements-desktop.txt"]


@contextmanager
def build_lock(name: str):
    BUILD.mkdir(parents=True, exist_ok=True)
    with (BUILD / name).open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def run(command: list[str]) -> None:
    subprocess.run(command, cwd=ROOT, check=True)


def tool_version(command: list[str]) -> str:
    result = subprocess.run(command, capture_output=True, text=True, check=True)
    return (result.stdout + result.stderr).strip()


def environment_signature() -> dict[str, object]:
    packages = []
    for distribution in importlib.metadata.distributions():
        contents = {}
        for entry in distribution.files or []:
            path = distribution.locate_file(entry)
            if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc":
                contents[str(entry)] = file_digest(path)
        packages.append((distribution.metadata.get("Name", "unknown"), distribution.version, digest(contents)))
    return {"python": sys.version, "executable": sys.executable, "architecture": platform.machine(),
            "macos": platform.mac_ver()[0], "packages": sorted(packages),
            "environment": {key: os.environ.get(key) for key in (
                "SDKROOT", "DEVELOPER_DIR", "MACOSX_DEPLOYMENT_TARGET", "SOURCE_DATE_EPOCH", "PYTHONPATH",
            )}}


def ensure_build_environment(arguments: list[str]) -> None:
    interpreter = BUILD / "venv/bin/python"
    base = {"python": sys.version, "base": str(Path(sys.executable).resolve()), "architecture": platform.machine()}
    marker = BUILD / "environment.json"
    try:
        saved = json.loads(marker.read_text())
    except (OSError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    compatible = False
    if interpreter.exists():
        try:
            result = subprocess.run([str(interpreter), "-c", "import json,platform,sys; from pathlib import Path; "
                                     "print(json.dumps({'python':sys.version,'base':str(Path(sys.executable).resolve()),"
                                     "'architecture':platform.machine()}))"], check=True, capture_output=True, text=True)
            compatible = json.loads(result.stdout) == base
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    if not compatible:
        remove_path(BUILD / "venv")
        run([sys.executable, "-m", "venv", str(BUILD / "venv")])
        saved = {}
    requirements = input_signature(ROOT, REQUIREMENTS, base)
    if saved.get("requirements") != requirements:
        run([str(interpreter), "-m", "pip", "install", "-r", str(ROOT / "requirements-desktop.txt")])
        marker.write_text(json.dumps({"base": base, "requirements": requirements}, sort_keys=True) + "\n")
    subprocess.run([str(interpreter), str(Path(__file__).resolve()), *arguments], cwd=ROOT,
                   env={**os.environ, "VOCAB_DESKTOP_BUILD_ENV": "1"}, check=True)


def build(clean: bool) -> None:
    native = BUILD / "native"
    native.mkdir(parents=True, exist_ok=True)
    cache = StageCache(BUILD / "stages", clean=clean)
    scripts = [Path(__file__).resolve(), ROOT / "desktop/build_support.py"]
    common = environment_signature()
    swift = {"compiler": tool_version(["xcrun", "swiftc", "--version"]),
             "sdk": tool_version(["xcrun", "--show-sdk-path"]),
             "sdk_version": tool_version(["xcrun", "--show-sdk-version"]),
             "compiler_path": tool_version(["xcrun", "--find", "swiftc"]),
             "host": {key: common[key] for key in ("architecture", "macos", "environment")}}

    def signature(paths: list[Path], metadata: object):
        return lambda: input_signature(ROOT, scripts + paths, metadata)

    def build_icon() -> None:
        remove_path(BUILD / "AppIcon.iconset")
        run(["xcrun", "swift", str(ROOT / "desktop/native/BuildIcon.swift"), str(BUILD / "AppIcon.iconset")])
        run(["iconutil", "-c", "icns", str(BUILD / "AppIcon.iconset"), "-o", str(native / "icon.icns")])

    cache.run("icon", signature([ROOT / "desktop/native/BuildIcon.swift"], swift), [native / "icon.icns"], build_icon)
    document_command = ["xcrun", "swiftc", "-O", "-target", "arm64-apple-macos13.0",
                        str(ROOT / "desktop/native/DocumentTool.swift"), "-o", str(native / "vocab-document")]
    cache.run("document", signature([ROOT / "desktop/native/DocumentTool.swift"], swift),
              [native / "vocab-document"], lambda: run(document_command))
    translation = native / "AppleTranslationBridge.app"
    if int(platform.mac_ver()[0].split(".")[0]) >= 26:
        def build_translation() -> None:
            remove_path(translation)
            contents = translation / "Contents"
            (contents / "MacOS").mkdir(parents=True, exist_ok=True)
            run(["xcrun", "swiftc", "-O", "-parse-as-library", "-target", "arm64-apple-macos26.0", "-swift-version", "5",
                 "-framework", "AppKit", "-framework", "SwiftUI", "-framework", "Translation",
                 str(ROOT / "browser-extension/native-translation/apple_translation_bridge.swift"),
                 "-o", str(contents / "MacOS/AppleTranslationBridge")])
            with (contents / "Info.plist").open("wb") as output:
                plistlib.dump({"CFBundleExecutable": "AppleTranslationBridge", "CFBundleIdentifier": "com.reha.vocab-translation",
                               "CFBundleName": "Apple 本机翻译", "CFBundlePackageType": "APPL", "CFBundleShortVersionString": "1.0",
                               "CFBundleVersion": "1", "LSMinimumSystemVersion": "26.0", "LSUIElement": True}, output)

        cache.run("translation", signature([ROOT / "browser-extension/native-translation/apple_translation_bridge.swift"], swift),
                  [translation], build_translation)
    else:
        # A cache restored on an older macOS must not retain this optional macOS 26 app.
        remove_path(translation)
        (BUILD / "stages/translation.json").unlink(missing_ok=True)
        print("[desktop-build] translation: unavailable on this macOS", flush=True)

    def backend_sources() -> list[Path]:
        # Include tools and migration scripts imported by the backend, including newly added modules.
        return REQUIREMENTS + [path for name in ("api", "desktop", "scripts", "tools")
                               for path in (ROOT / name).rglob("*.py")
                               if not any(part in {"__pycache__", "tests"} for part in path.relative_to(ROOT / name).parts)]

    def build_backend() -> None:
        # PyInstaller's analysis cache uses timestamps. Recompute analysis after a content miss,
        # including when a restored source file keeps its old mtime.
        remove_path(BUILD / "pyinstaller")
        remove_path(BUILD / "backend/vocab-backend")
        command = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir",
                   "--name", "vocab-backend", "--distpath", str(BUILD / "backend"),
                   "--workpath", str(BUILD / "pyinstaller"), "--specpath", str(BUILD), "--paths", str(ROOT)]
        if clean:
            command.append("--clean")
        for package in ("uvicorn", "faster_whisper", "ctranslate2", "av", "tokenizers", "onnxruntime", "imageio_ffmpeg"):
            command.extend(["--collect-all", package])
        for package in ("torch", "tensorflow", "matplotlib", "pandas", "tkinter", "pytest"):
            command.extend(["--exclude-module", package])
        command.append(str(ROOT / "desktop/backend.py"))
        run(command)

    cache.run("backend", lambda: input_signature(ROOT, backend_sources(), common),
              [BUILD / "backend/vocab-backend", BUILD / "backend/vocab-backend/vocab-backend"], build_backend)

    def build_licenses() -> None:
        notices = native / "licenses"
        remove_path(notices)
        notices.mkdir()
        inventory = []
        for distribution in importlib.metadata.distributions():
            name = distribution.metadata.get("Name", "unknown")
            inventory.append(f"{name} {distribution.version}")
            for entry in distribution.files or []:
                if re.search(r"(?:license|copying|copyright)", entry.name, re.I):
                    source = distribution.locate_file(entry)
                    if source.is_file() and source.stat().st_size < 2_000_000:
                        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", f"{name}-{entry.name}")
                        (notices / safe).write_bytes(source.read_bytes())
        (notices / "python-packages.txt").write_text("\n".join(sorted(inventory)) + "\n")
        import imageio_ffmpeg

        ffmpeg = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-L"], capture_output=True, text=True, check=True)
        (notices / "ffmpeg-license.txt").write_text(ffmpeg.stdout + ffmpeg.stderr)

    cache.run("licenses", signature(REQUIREMENTS, common), [native / "licenses"], build_licenses)


def main() -> None:
    parser = argparse.ArgumentParser(description="构建 macOS 桌面后端和原生产物；未变更阶段复用内容校验后的产物")
    parser.add_argument("--clean", action="store_true", help="强制重建所有阶段并清理 PyInstaller 缓存")
    checks = parser.add_mutually_exclusive_group()
    checks.add_argument("--check-backend", action="store_true", help="构建完成后检查冻结后端")
    checks.add_argument("--check-only", action="store_true", help="仅启动并检查现有冻结后端，不安装依赖或构建")
    parser.add_argument("--check-timeout", type=float, default=90, help="冻结后端检查等待秒数，默认 90")
    args = parser.parse_args()
    if args.clean and args.check_only:
        parser.error("--clean 不能与 --check-only 同用")
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("首版桌面安装包需要在 Apple Silicon Mac 上构建")
    if args.check_only:
        with build_lock("build.lock"):
            check_frozen_backend(BUILD / "backend/vocab-backend/vocab-backend", ROOT, timeout=args.check_timeout)
        return
    if not os.environ.get("VOCAB_DESKTOP_BUILD_ENV"):
        # Keep dependency installation and its child build exclusive across concurrent invocations.
        with build_lock("environment.lock"):
            ensure_build_environment(sys.argv[1:])
        return
    with build_lock("build.lock"):
        build(args.clean)
        if args.check_backend:
            check_frozen_backend(BUILD / "backend/vocab-backend/vocab-backend", ROOT, timeout=args.check_timeout)


if __name__ == "__main__":
    main()
