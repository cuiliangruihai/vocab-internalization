const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { existsSync, createWriteStream, mkdirSync } = require("node:fs");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");

function developmentPython(appRoot, env = process.env) {
  return env.VOCAB_PYTHON || (existsSync(join(appRoot, ".venv/bin/python")) ? join(appRoot, ".venv/bin/python") : "python3");
}

class Backend {
  constructor({ appRoot, dataRoot, resources, packaged, onExit }) {
    Object.assign(this, { appRoot, dataRoot, resources, packaged, onExit });
    this.token = randomBytes(32).toString("hex");
    this.port = 0;
    this.child = null;
    mkdirSync(join(dataRoot, "logs"), { recursive: true, mode: 0o700 });
    this.log = createWriteStream(join(dataRoot, "logs", "backend.log"), { flags: "a", mode: 0o600 });
  }

  launch(command, args = []) {
    const python = developmentPython(this.appRoot);
    const executable = this.packaged ? join(this.resources, "backend", "vocab-backend") : python;
    const prefix = this.packaged ? [] : ["-m", "desktop.backend"];
    const resourceRoot = this.packaged ? join(this.resources, "content") : this.appRoot;
    const env = { ...process.env,
      VOCAB_RESOURCE_DIR: resourceRoot,
      VOCAB_DESKTOP_TOKEN: this.token,
      PYTHONUNBUFFERED: "1",
    };
    const documentTool = join(this.resources, "native", "vocab-document");
    if (this.packaged && existsSync(documentTool)) env.VOCAB_DOCUMENT_TOOL = documentTool;
    const translationBridge = join(this.resources, "native", "AppleTranslationBridge.app");
    if (this.packaged && existsSync(translationBridge)) env.VOCAB_APPLE_TRANSLATION_BRIDGE = translationBridge;
    return spawn(executable, [...prefix, "--root", this.dataRoot, command, ...args], {
      cwd: this.packaged ? resourceRoot : this.appRoot, env, stdio: ["ignore", "pipe", "pipe"],
    });
  }

  async start() {
    if (this.child) return;
    const child = this.launch("serve", ["--port", String(this.port)]);
    this.child = child;
    let buffer = "";
    let startupError;
    child.on("error", error => { startupError = error; });
    child.stderr.pipe(this.log, { end: false });
    child.stdout.on("data", chunk => {
      buffer = (buffer + chunk.toString()).slice(-8192);
      for (const line of buffer.split("\n")) {
        try {
          const message = JSON.parse(line);
          if (Number.isInteger(message.port) && message.port > 0) this.port = message.port;
        } catch { /* Domain startup logs are not control messages. */ }
      }
    });
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.onExit?.(code, signal);
    });
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (startupError) { await this.stop(); throw startupError; }
      if (child.exitCode !== null || child.signalCode) throw new Error("本地学习服务启动失败，请查看应用日志");
      if (this.port) {
        try {
          const response = await fetch(this.url + "/api/health", {
            headers: { "X-Vocab-Desktop-Token": this.token }, signal: AbortSignal.timeout(800),
          });
          if (response.ok) return;
        } catch { /* The schema may still be initializing. */ }
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    await this.stop();
    throw new Error("本地学习服务启动超时，请查看应用日志");
  }

  get url() { return `http://127.0.0.1:${this.port}`; }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (!child.pid || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, "exit").catch(() => undefined);
    child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 8000);
    try { await exited; } finally { clearTimeout(timeout); }
  }

  async operation(command, args) {
    await this.stop();
    try {
      const child = this.launch(command, args);
      let output = "";
      let failure = "";
      child.stdout.on("data", chunk => { output = (output + chunk.toString()).slice(-65536); });
      child.stderr.on("data", chunk => { failure = (failure + chunk.toString()).slice(-2048); });
      const [code] = await once(child, "exit");
      if (code !== 0) throw new Error(failure.trim() || "本地数据操作未完成");
      const line = output.trim().split("\n").at(-1);
      return JSON.parse(line);
    } finally {
      await this.start();
    }
  }
}

module.exports = { Backend, developmentPython };
