# 仓库指南

## 项目结构与模块组织

Web 客户端位于 `src/`：页面级 React 组件放在 `src/pages/`，可复用界面放在 `src/components/`，共享辅助函数和 API 访问代码放在 `src/lib/` 与 `src/api/`。FastAPI 后端位于 `api/`，HTTP 路由放在 `api/routers/`，领域逻辑放在 `api/services/`。后端测试位于 `api/tests/`。公开词表和其他种子数据放在 `data/`；运维和导入工具放在 `scripts/` 与 `tools/`。模块关系见 `docs/ARCHITECTURE.md`。

## 构建、测试与开发命令

- `npm ci`：安装锁定版本的 JavaScript 依赖。
- `python -m pip install -r requirements-dev.txt`：安装后端及开发检查所需的依赖。
- `npm run dev`：同时启动 Vite 客户端和 FastAPI 服务。客户端地址为 `127.0.0.1:5173`，API 地址为 `127.0.0.1:5174`。
- `npm test`：运行 `api/tests/` 中的后端 pytest 测试。需要简洁输出时使用 `python -m pytest -q`。
- `python -m ruff check api`：检查 Python 中未定义的名称。
- `npm run build`：运行 TypeScript 检查，并将生产版客户端构建到 `dist/`。
- `docker compose up --build`：构建并在 8000 端口运行容器化应用。

## 编码风格与命名约定

遵循周边代码的写法：React 组件使用两个空格缩进并采用 PascalCase；TypeScript 函数和变量采用 camelCase；Python 使用四个空格缩进并采用 `snake_case`。路由处理函数应保持精简，可复用的领域逻辑放在 `api/services/`。Ruff 会检查 Python 中未定义的名称；修改文件时应保持其周边格式一致。

CSS 动效时长使用 `src/motion/tokens.ts` 中的共享值；`npm run build` 会运行 `check:motion` 检查这些值。

## 测试规范

API 和服务逻辑变更应在 `api/tests/` 中新增或更新针对性后端测试。测试文件命名为 `test_<area>.py`，测试函数命名为 `test_<behavior>`。提交 API 改动前，运行 `python -m ruff check api` 和 `npm test`。Web 改动遵循 `docs/agents/ui-verification.md`，并运行 `npm run verify:web:frozen` 在固定源码快照上完成最终全量验证。

若要改变整体视觉方向，先阅读 `docs/design/visual-direction-interview.md`。将方向应用到全站前，先用首页、练习页和进度页样例确认效果。样式归属见 `docs/ARCHITECTURE.md`。

## 提交与拉取请求规范

近期提交采用 Conventional Commits 前缀，通常包含作用范围，例如 `refactor(web): split page modules` 或 `chore: prepare release`。提交标题应简短明确。拉取请求应概述行为变化、列出执行过的验证；涉及 UI 时附上截图，并在适用时注明第三方数据来源及其许可条款。

## 安全、数据与智能体说明

不要提交 `.env` 文件、API 密钥、本地 SQLite 数据库、音频缓存或下载的试卷。运行时本地数据放在 `work/`；向 `data/` 添加文件前先检查数据许可。涉及代码结构的问题，优先使用已配置的 CodeGraph 工具；查找具体文本时使用 `rg`，定位文件后再检查内容。

本地浏览器报告 API 超时时，先运行 `python -m scripts.dev_doctor` 检查端口归属和一次 API 健康请求；由 launchd 管理的开发服务器日志写入 `work/logs/launchd-dev.log` 和 `work/logs/launchd-dev-error.log`，可按诊断输出的请求 ID 查找耗时记录。前台运行 `npm run dev` 时，输出保留在对应终端中。确认服务状态后再重试页面操作。

## 智能体技能

开展产品需求访谈或接续已有设计讨论时，先阅读 `docs/agents/design-interviews.md`。

### 问题跟踪

问题和规格说明记录在 GitHub Issues 中，使用 `gh` CLI 操作。详见 `docs/agents/issue-tracker.md`。

### 领域文档

单一上下文文档位于根目录 `CONTEXT.md` 和 `docs/adr/`。详见 `docs/agents/domain.md`。
修改课程目录、课程内容或课程练习卡时，先阅读 `docs/product/course-learning.md`。

### 脏工作区审查

开始修改已有未提交改动的工作区前，如果本次改动可能需要审查，先保存任务起点快照。`code-review` 技能会用该快照区分原有改动和本次改动。
若其他任务正在修改本任务依赖的文件，优先使用隔离的 managed worktree；切换前确认所依赖的未提交改动已带入，否则留在当前工作区，并在稳定快照上完成最终验证。
