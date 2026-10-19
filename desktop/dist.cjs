const { spawnSync } = require("node:child_process");
const { resolve, join } = require("node:path");

const ROOT = resolve(__dirname, "..");

function distributionPlan(args, { root = ROOT, env = process.env } = {}) {
  const unsigned = args.some(value => value === "--unsigned" || value === "--config.mac.identity=null");
  if (args.some(value => !["--unsigned", "--config.mac.identity=null"].includes(value))) {
    throw new Error("不支持此参数。使用 --help 查看分发脚本支持的选项。");
  }
  const environment = unsigned ? { ...env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } : { ...env };
  const identity = unsigned ? ["--config.mac.identity=null"] : [];
  return [
    { name: "build app", command: "npm", args: ["run", "desktop:pack", ...(unsigned ? ["--", ...identity] : [])] },
    { name: "check app", command: "npm", args: ["run", "desktop:test:packaged"] },
    { name: "create installers", command: process.execPath, args: [join(root, "node_modules/electron-builder/cli.js"),
      "--config", "desktop/electron-builder.cjs", "--mac", "--arm64",
      "--prepackaged", join(root, "release/desktop/mac-arm64/词汇内化.app"), "--publish", "never", ...identity] },
  ].map(stage => ({ ...stage, options: { cwd: root, env: environment, shell: false, stdio: "inherit" } }));
}

function executePlan(plan, run = spawnSync) {
  for (const stage of plan) {
    console.log(`[desktop-dist] ${stage.name}`);
    const result = run(stage.command, stage.args, stage.options);
    if (result.error) {
      console.error("分发阶段无法启动。请先检查 Node.js、npm 和依赖安装。");
      return 1;
    }
    if (result.status !== 0) return result.status || 1;
  }
  return 0;
}

function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("Usage: npm run desktop:dist -- [--unsigned]\n先构建并验收 .app，再生成 DMG/ZIP。兼容 --config.mac.identity=null。安装包输出路径固定，始终不发布。");
    return 0;
  }
  try { return executePlan(distributionPlan(args)); }
  catch (error) { console.error(error.message); return 2; }
}

module.exports = { distributionPlan, executePlan };
if (require.main === module) process.exitCode = main();
