# 测试与质量门禁指南

本文件记录本仓库的分层测试金字塔、本地与 CI 常用命令、并行/串行规则、环境与数据隔离约束，以及测试产物安全清理方式。修改测试框架、CI 工作流或验收命令时同步更新本文件；浏览器 UI 详细验收与截图证据契约见[UI 验收](ui-verification.md)，任务快照细节见[任务快照](task-baselines.md)。

## 测试金字塔

| 层级 | 技术栈 | 位置 | 目标与边界 |
| --- | --- | --- | --- |
| 静态门禁 | Python preflight、Ruff、`tsc`、资产与动效令牌校验 | `scripts/check-python-env.py`、`ruff.toml`、`tsconfig.tests.json`、`tsconfig.ui.json` | 拦截 Python 版本/用户站点隔离问题、lint 缺陷、全量测试 TS 类型盲区与共享样式越权 |
| 前端单元测试 | Vitest + jsdom + V8 coverage | `tests/unit/**/*.test.{ts,tsx}`、`vitest.config.ts` | 毫秒/秒级覆盖 `src/lib/`、`src/api/`、`src/motion/`、`src/components/` 纯逻辑与边界条件 |
| 宿主/移动端/桌面工具单测 | `node --test` + pytest | `tests/hosted-mode.test.mjs`、`mobile/tests/*.test.mjs`、`desktop/tests/`、`scripts/*.test.mjs` | 验证托管模式隔离、移动端本地运行态、桌面构建支持与 QA/清理工具契约 |
| 后端 API 测试 | pytest + `pytest-xdist` + `pytest-cov` | `api/tests/`、`api/tests/conftest.py`、`pytest.ini` | 通过模板数据库克隆和 `tmp_path` 全路径隔离验证路由、服务、托管 worker 与持久化 |
| 浏览器 E2E 与 PWA | Playwright（独立 QA API + Vite/preview） | `tests/ui/`、`tests/pwa/`、`playwright.config.ts`、`playwright.pwa.config.ts` | 核验真实 API 持久化、320/375/618/1280 视口布局、axe WCAG A/AA、动效与离线能力 |
| 性能与发布快照 | Bundle 预算 + API 压测 + 固定源码快照 | `scripts/performance_run.py`、`scripts/task_baseline.py` | 守住首屏 JS/CSS gzip 预算、并发提交 p95，以及 `verify:web:frozen` 不可变源码验收 |

## 常用命令速查

### 环境预检与静态检查

```sh
npm run check:python          # Python >= 3.12 + 隔离导入 (-s / PYTHONNOUSERSITE=1) + Ruff 全目录检查
npm run check:types:tests     # 全量校验所有 Playwright/Vitest 配置与 TS 测试文件
npm run check:ui              # UI 测试类型、共享样式归属与 Vite watch ignore 检查
npm run build                 # check:motion + check:morphology + tsc + vite build
```

> `check:python`、`test:api*` 和 `desktop:test:tools` 会按 `VOCAB_PYTHON` -> `.venv/bin/python` -> `python` 的顺序选择解释器。本地如果直接运行系统/conda `python` 触发 `No module named 'annotated_doc'`，先执行 `source .venv/bin/activate` 或直接运行 `.venv/bin/python -m pip install -r requirements-dev.txt`。

### 快速开发门禁（日常提交前）

```sh
npm run verify:fast
```

`verify:fast` 依次执行：`check:python` -> `test:api:fast` -> `test:unit` -> `test:hosted` -> `test:qa-tools` -> `mobile:test` -> `desktop:test:tools` -> `check:types:tests`。

### 分模块运行

```sh
# 后端 pytest
npm run test:api              # 串行全量运行 api/tests
npm run test:api:fast         # 并行运行 api/tests (-n auto)
npm run test:api:cov          # 并行运行并输出 api/ 行覆盖率

# 前端与工具单测
npm run test:unit             # 运行 tests/unit/ 下 Vitest 套件
npm run test:unit:watch       # 交互式监听模式
npm run test:unit:cov         # V8 覆盖率门禁（报告写入 work/coverage/unit/）
npm run test:hosted           # 宿主模式规则测试
npm run test:qa-tools         # 截图、Chromium 预检、UI 启动器与产物清理脚本回归
npm run mobile:test           # 移动端运行时 Node 单元测试
npm run desktop:test:tools    # 桌面构建辅助 pytest + Node 单元测试

# 浏览器、PWA、性能与最终验收
npm run test:ui -- tests/ui/<spec>.spec.ts   # 单个 UI spec 快速验证
npm run test:ui                              # 完整 Web Playwright 套件
npm run test:pwa                             # PWA 离线套件（需先 npm run build 生成 dist/）
npm run verify:performance                   # 顺序性能预算校验（写入 work/performance/runs/）
npm run verify:web:frozen                    # 固定源码快照全量 Web 最终验收
```

## 并行与串行规则

- **可以并行运行**：
  - `npm run test:api:fast` 使用 `pytest-xdist`（`-n auto`），每条用例使用独立 `tmp_path` 与克隆 SQLite 数据库，互不共享可变状态。
  - `npm run test:unit` 在独立 jsdom worker 中并行执行，不读写 `work/` 或 `dist/`。
  - 多个独立的 `npm run test:ui` 或 `npm run qa` 进程可同时运行：启动器按端口原子创建 `work/ui-qa/.port-leases/<port>.json`，并分配独立运行目录。
  - 在完整 `npm run test:ui` 内，账号隔离的并行项目与全局状态/时序敏感的串行项目由 `playwright.config.ts` 自动拆分，避免串行/动效/性能用例受到并发 CPU 争抢；可通过 `UI_QA_WORKERS` 调整并发度。
- **必须串行运行**：
  - `npm run build`、`npm run verify:web`、`npm run test:pwa`：共享或依赖工作区根目录 `dist/`，不要与其他写 `dist/` 的命令并发。
  - `npm run verify:performance`：需要独占 CPU/IO，脚本在阶段边界检测并发构建/测试进程，若检测到争抢会标记为 `inconclusive`（退出码 `2`）。
  - `npm run verify:web:frozen`：在捕获源码快照阶段要求工作树静止，快照完成后在隔离临时目录内执行。

## 隔离保证

1. **Python 隔离预检**：`hosted/workers.py` 启动学习空间子进程时固定设置 `PYTHONNOUSERSITE=1`。`scripts/check-python-env.py` 通过 `python -s` + `PYTHONNOUSERSITE=1` 预先验证 `fastapi`、`pytest`、`ruff`、`annotated_doc`，提前暴露仅装在用户站点（`~/.local`）的依赖问题。
2. **后端数据隔离**：`api/tests/conftest.py` 与 `api/tests/helpers.py` 将 `DB_PATH`、`AUDIO_DIR`、`VIDEO_LIBRARY_DIR`、`PRONUNCIATION_AUDIO_DIR`、`KAIKKI_AUDIO_STATE_PATH`、`EXAM_DIR`、`EXAM_AUDIO_DIR`、`env_path` 全部重定向到 `tmp_path`，严禁读写宿主 `work/` 下的用户数据库或配置。
3. **浏览器 QA 隔离**：每次 `test:ui` / `test:pwa` / `qa` 都使用独立空库或虚构词条数据目录，不复制 `work/vocab_mvp.sqlite`；`task_baseline.py verify-web` 会预计算与 `scripts/ui-evidence.cjs` 一致的 `UI_QA_SOURCE_HASH` 注入子进程，避免在隔离副本内重复哈希源码树。
4. **前端单测隔离**：所有 Vitest 用例位于 `tests/unit/` 而非 `src/`，避免触发 `check:motion` 或混入生产打包产物。

## 测试产物安全清理

长期运行 Playwright、性能检查与任务快照会在 `work/` 下积累数百 MB 至数 GB 产物。使用内置安全清理工具：

```sh
npm run test:prune -- --dry-run                      # 仅预览可回收目录与空间（不删除）
npm run test:prune -- --keep 3                       # 每个目标保留最新 3 次运行
npm run test:prune -- --keep 3 --max-age-days 7      # 仅清理超出保留数且早于 7 天的运行
npm run test:prune -- --dry-run --json               # 输出结构化 JSON 摘要
python -m scripts.task_baseline prune --dry-run      # Python 等价子命令
```

安全边界（由 `scripts/prune-test-artifacts.test.mjs` 与 `api/tests/test_task_baseline.py` 回归覆盖）：
- **仅允许目录白名单**：只扫描 `work/ui-qa/runs`、`work/ui-qa/frozen-runs`、`work/task-snapshots`、`work/performance/runs` 下符合 UTC 时间戳命名格式的子目录。
- **永不触碰用户数据**：绝不删除 `work/vocab_mvp.sqlite`、`work/kaikki*`、`work/pronunciation*`、`work/local-profile.json`、`work/mobile`、任意非时间戳目录/文件或符号链接。
- **活跃租约保护**：扫描 `work/ui-qa/.port-leases/*.json`；若记录的 PID 仍存活，保护对应运行目录（含 `frozen-runs/<snapshot>` 及其关联的 `task-snapshots/<snapshot>`）；若租约文件损坏无法解析，采取 fail-safe 策略跳过 UI QA 清理。

## CI 质量门禁（`.github/workflows/ci.yml`）

工作流配置了按分支取消旧运行的 `concurrency`（`ci-${{ github.ref }}`）与全任务 `timeout-minutes`，拆分为三个无重复构建的任务：

1. **`test`**（15 min）：安装 Python 3.12 + Node 22.12.0 依赖，运行 `check:python`、`test:api:fast`（生成 JUnit XML）、`test:unit`（生成 JUnit XML）、`test:hosted`、`mobile:test`、`desktop:test:tools`、产物清理脚本自测与 dry-run、`check:types:tests` 和 `npm run build`；将唯一构建出的 `dist/` 上传为 `web-dist` 产物，并在 GitHub Step Summary 输出单测统计表。
2. **`performance`**（`needs: test`，15 min）：下载 `web-dist`，运行 `check-performance-bundle.mjs` 与 `scripts.performance_report`，写入 Step Summary 并上传 `performance-measurements`。
3. **`browser`**（`needs: test`，25 min）：下载 `web-dist`，按 `requirements.txt` + `requirements-dev.txt` 缓存 pip、按 OS + `package-lock.json` 缓存 `~/.cache/ms-playwright`（缓存命中时仍执行 `npx playwright install-deps chromium`），依次运行 `verify:extension`、`check:ui`、Chromium 预检、`test:qa-tools`、`test:ui` 和 `test:pwa`，并上传 `browser-evidence`。

macOS 桌面端构建与打包回归位于 `.github/workflows/desktop-check.yml`，已同步使用 Node `22.12.0` 及完整的 Python 预检与五目录 Ruff 检查。
