#!/usr/bin/env node

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const pythonCandidates = [
  process.env.PYTHON_BIN,
  process.platform === "win32"
    ? join(projectRoot, ".venv", "Scripts", "python.exe")
    : join(projectRoot, ".venv", "bin", "python"),
  process.platform === "win32" ? "python" : "python3",
  "python",
].filter(Boolean);

const children = new Set();
let shuttingDown = false;

function printHelp() {
  console.log(`
Eng - 词汇内化项目 CLI

用法:
  Eng                 启动前端和 FastAPI 后端（默认）
  Eng dev             启动前端和 FastAPI 后端
  Eng client          只启动前端
  Eng api             只启动 FastAPI 后端
  Eng build           构建前端生产包
  Eng test            运行后端测试
  Eng docker          使用 Docker Compose 启动项目
  Eng help            显示帮助

环境变量:
  PYTHON_BIN          指定 Python 可执行文件路径
  ENG_API_HOST        API 监听地址，默认 127.0.0.1
  ENG_API_PORT        API 端口，默认 5174
`);
}

function findPython() {
  const localPython = pythonCandidates.find((candidate) =>
    candidate.includes("/") || candidate.includes("\\")
      ? existsSync(candidate)
      : true,
  );

  if (!localPython) {
    throw new Error(
      "找不到 Python。请安装 Python 3.12+，或通过 PYTHON_BIN 指定 Python 路径。",
    );
  }

  return localPython;
}

function spawnCommand(command, args, label, { stopOnExit = true } = {}) {
  const child = spawn(command, args, {
    cwd: projectRoot,
    env: { ...process.env, FORCE_COLOR: "1" },
    stdio: "inherit",
  });

  children.add(child);

  child.once("error", (error) => {
    if (!shuttingDown && stopOnExit) {
      console.error(`[${label}] ${error.message}`);
      shutdown(1);
    }
  });

  child.once("exit", (code, signal) => {
    children.delete(child);

    if (!shuttingDown) {
      if (signal) {
        console.error(`[${label}] 已被信号 ${signal} 终止`);
      } else if (code !== 0) {
        console.error(`[${label}] 已退出，状态码：${code ?? 1}`);
      }

      shutdown(code || 1);
    }
  });

  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) {
    child.kill("SIGTERM");
  }

  if (children.size === 0) {
    process.exit(exitCode);
  }

  setTimeout(() => process.exit(exitCode), 1500).unref();
}

function startDevelopment() {
  const python = findPython();
  const apiHost = process.env.ENG_API_HOST || "127.0.0.1";
  const apiPort = process.env.ENG_API_PORT || "5174";

  console.log(`Eng 正在启动项目：\n- Web: http://127.0.0.1:5173\n- API: http://${apiHost}:${apiPort}\n`);

  spawnCommand(
    python,
    [
      "-m",
      "uvicorn",
      "api.main:app",
      "--host",
      apiHost,
      "--port",
      apiPort,
      "--reload",
    ],
    "api",
  );
  spawnCommand(npmCommand, ["run", "dev:client"], "client");
}

function runSingleCommand(command, args = []) {
  const child = spawnCommand(command, args, "Eng", { stopOnExit: false });
  child.once("exit", (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.exit(code ?? 1);
  });
}

function main() {
  const [rawCommand = "dev", ...args] = process.argv.slice(2);
  const command = rawCommand.toLowerCase();

  if (["help", "--help", "-h"].includes(command)) {
    printHelp();
    return;
  }

  if (["version", "--version", "-v"].includes(command)) {
    console.log("Eng 0.2.0");
    return;
  }

  if (["dev", "start"].includes(command)) {
    startDevelopment();
    return;
  }

  if (command === "api") {
    const python = findPython();
    runSingleCommand(python, ["-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", "5174", ...args]);
    return;
  }

  if (command === "client") {
    runSingleCommand(npmCommand, ["run", "dev:client", "--", ...args]);
    return;
  }

  if (["build", "test"].includes(command)) {
    runSingleCommand(npmCommand, ["run", command, "--", ...args]);
    return;
  }

  if (command === "docker") {
    runSingleCommand("docker", ["compose", "up", "--build", ...args]);
    return;
  }

  console.error(`未知命令：${rawCommand}`);
  printHelp();
  process.exitCode = 1;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

try {
  main();
} catch (error) {
  console.error(`Eng 启动失败：${error.message}`);
  process.exitCode = 1;
}
