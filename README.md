<p align="center">
  <img src="public/pwa/icon-192.png" alt="词汇内化" width="88" height="88">
</p>

<h1 align="center">词汇内化</h1>

<p align="center">
  把单词放进真实语境，用阅读、听力、拼写、口语和使用五个维度完成内化。
</p>

<p align="center">
  <a href="#快速开始"><img src="https://img.shields.io/badge/快速开始-React%20%2B%20FastAPI-ff646e?style=flat-square" alt="快速开始"></a>
  <a href="https://github.com/cuiliangruihai/vocab-internalization/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cuiliangruihai/vocab-internalization/ci.yml?style=flat-square&label=CI" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square" alt="MITNC-1.0 License"></a>
  <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/docs-architecture-8975e8?style=flat-square" alt="Architecture"></a>
</p>

## 直接开始学习（Mac）

- **拿到本机版 ZIP**：在 Apple Silicon Mac 上解压整个文件夹，双击「开始学习.command」。默认浏览器会打开学习页；若没有自动打开，点击终端里显示的本机网址。使用期间保留终端，结束时按 Control+C。不需要另装 Python、Node.js 或注册账户。
- **已经在这台 Mac 上使用项目版**：双击 [打开词汇内化.command](打开词汇内化.command) 可打开已准备好的学习网站，沿用该项目原有资料；便携版默认使用独立资料，不会自动迁移或合并。
- **第一次学习**：首页查 `abandon` →「加入学习」→「查看详情」→「练习这个词」。作答后点「我记住了，继续」，在「学习进度」查看结果。文字学习不需要服务密钥，未缓存的真人发音和 AI 等功能另需网络或配置。

领取或更新后请保留整个软件目录。备份、恢复和构建方式见[本机浏览器便携版说明](desktop/README.md#本机浏览器便携版)。

## 这是什么

词汇内化是一个本地优先的英语学习工作台。它不把“看过单词”当成学会，而是把每个学习项拆成多个可追踪能力，并在真实文章、视频和试卷里反复调用：

- 用词书和卡组决定学习范围，而不是把所有词混成一锅。
- 用阅读、听力、拼写、口语、使用五种练习记录独立掌握度。
- 用语意训练先拆分句子，再 Flash 回忆，最后用整句选择题复核理解。
- 用阅读库、视频学习、课程学习、试卷和学习助手把“知道意思”推进到“能在语境里用出来”。
- 数据默认保存在本地 SQLite 和 `work/`，内置离线词典与学习释义，未配置 AI 即可开始查词和词义练习。
- 可选接入 Supabase 实现多端学习进度同步（详见 [Supabase 同步配置](supabase/README.md) 与 [跨设备同步说明](docs/product/cross-device-sync.md)）。

## 多端与扩展形态

| 形态 | 说明 | 文档 |
| --- | --- | --- |
| **Web 工作台 / PWA** | React 19 + Vite + FastAPI + SQLite 主线，本地开发或 Docker 运行 | 本文 [快速开始](#快速开始) |
| **macOS 桌面端 / 便携版** | Apple Silicon（macOS 14+）Electron 应用与免安装本机浏览器便携版，支持 `.vocab-backup` 备份恢复与与本机 Web 共用资料 | [desktop/README.md](desktop/README.md) |
| **Android / iOS 客户端** | Capacitor + Pyodide 本机离线运行 Python 学习逻辑与 SQLite，支持系统离线语音与 Supabase 进度同步 | [mobile/README.md](mobile/README.md) |
| **邀请制托管站** | 面向多人使用的 Linux Docker 部署，学习者各自隔离数据库、材料和进度 | [docs/hosted-operations.md](docs/hosted-operations.md)、[docs/product/hosted-learning.md](docs/product/hosted-learning.md) |
| **混合阅读浏览器扩展** | 支持 Zen Browser（Firefox 140+）与 Ego Lite（Chrome 152+），结合本机 Apple Translation 在网页上标记生熟词 | [browser-extension/README.md](browser-extension/README.md) |
| **MCP Server** | 通过 stdio 向本地 MCP 客户端暴露统计、词书、练习与后台补全工具 | [mcp_server/README.md](mcp_server/README.md) |
| **macOS Widget** | 可选 SwiftUI + WidgetKit 菜单栏助手与桌面小组件 | [macos_widget/README.md](macos_widget/README.md) |
| **云端进度同步** | 基于 Supabase 的邮箱登录与学习事件增量同步（公共词库与个人媒体不按账户上传） | [supabase/README.md](supabase/README.md) |

## 核心功能

- **今日任务与查词**：集中展示今日待复习量、五维能力入口、混合练习和语意训练；支持即时查词、展开来源词卡并加入学习。
- **词条管理与词书**：手动添加学习项、批量浏览 CET4 / CET6 / 考研 / 雅思词书、搜索词条、标记“我认识”，以及按能力纳入训练。
- **五维练习**：针对同一学习项分别训练阅读识别、听力识别、拼写输出、口语输出和使用能力，并配合连续翻滚进度轨道与计分反馈。
- **语意训练**：先切分语意块，再进行连续 Flash 回忆，最后回到整句做理解复核。
- **课程学习、词根词缀与自然拼读**：内置 187 张应用知识卡、词形变化与词根词缀教程以及自然拼读课程。
- **数据看板与学习计划**：汇总词书进度、纳入量、掌握度、每日热力图、最近七日趋势和学习计划排程。
- **卡组工作台**：将词书、已有卡组和自定义集合拖入画布，生成交集/并集组合并直接预览或开始练习。
- **阅读库与文章精读**：粘贴文章、导入文件或网址；支持查词、生熟词标记、例句沉淀、长句解释与词汇覆盖率。
- **视频学习**：管理本地/在线视频材料、字幕转写与语境词条关联。
- **在线试卷**：上传英语试卷 PDF，保留原页与题图，支持学习模式、模考计时、断点续答、分节听力、历史答卷和复盘。
- **学习助手与设置**：接入兼容 OpenAI Chat Completions 的学习助手；统一配置 ElevenLabs / Gemini TTS 试听、ASR、混合练习范围、渐进解锁规则与同步账户。密钥仅保存在本机 `.env`，不会写入仓库。

> 此前版本位于 `docs/assets/screenshots/` 的旧截图已随界面全面翻新移除。

## 快速开始

### 本地开发

需要 Python 3.12+、**Node.js 22.12+** 和 npm。

```bash
git clone https://github.com/cuiliangruihai/vocab-internalization.git
cd vocab-internalization

cp .env.example .env
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
npm ci

npm run dev
```

打开 <http://127.0.0.1:5173>；API 文档在 <http://127.0.0.1:5174/docs>。

同一台 Mac 上的 Web 与桌面端可共用学习资料，并分别独立运行。已有资料的核对、连接配置和备份恢复边界见[本机共用学习资料](desktop/README.md#与本机-web-共用学习资料)。

也可以把项目注册为本机 CLI，之后直接使用 `Eng` 启动前端和 API：

```bash
npm link --prefix "$HOME/.local"
# 如果 ~/.local/bin 尚未加入 PATH，仅需在当前终端执行：
export PATH="$HOME/.local/bin:$PATH"
Eng
```

`Eng` 默认使用项目内的 `.venv` 启动 FastAPI。常用命令包括 `Eng client`、`Eng api`、`Eng build`、`Eng test` 和 `Eng docker`；运行 `Eng help` 查看完整说明。

首次启动会在 `work/vocab_mvp.sqlite` 创建本地数据库，并从 `data/` 初始化 CET4、CET6、考研英语和雅思词书。内置离线词典提供这些词书及常用词的中文释义，无需配置 AI 即可开始词义练习。`data/learner-dictionary.json` 提供本项目编写的学习释义、音标和中英例句，随应用离线安装。资料升级会补充这些词的内置内容，并保留自定义内容与学习进度。AI 例句补全等可选服务可在“设置”页配置；发音录音的可用性取决于已有本地资料和在线来源。

### Docker（单人本机）

```bash
cp .env.example .env
docker compose up --build
```

打开 <http://127.0.0.1:8000>。数据库、音频和解析缓存挂载在本地 `work/`，删除容器不会自动删除这些数据。

### 邀请制托管站（多人 Linux 服务器）

多人使用请部署[邀请制托管站](docs/hosted-operations.md)，不要把本地开发服务直接开放到公网。站主在「我的账号」生成一次性邀请；学习者有各自的数据库、材料和进度。运维指南涵盖上线、备份恢复、版本回滚以及仅向站主账号迁入桌面资料。

## 环境变量

| 变量 | 用途 | 默认 |
| --- | --- | --- |
| `SENSENOVA_AGENT_ENABLED` | 启用学习助手 | `false` |
| `SENSENOVA_API_URL` | 学习助手兼容 Chat Completions 接口地址 | `https://token.sensenova.cn/v1/chat/completions` |
| `SENSENOVA_MODEL` | 学习助手模型名 | `sensenova-6.8-flash-lite` |
| `SENSENOVA_API_KEY` / `SENSENOVA_API_KEYS` | 学习助手 API key（可配置逗号分隔轮换池） | 空 |
| `TTS_PROVIDER` | 语音生成供应商（`elevenlabs` / `gemini`） | `elevenlabs` |
| `ELEVENLABS_TTS_ENABLED` | 启用 ElevenLabs TTS 试听 | `true` |
| `ELEVENLABS_TTS_MODEL` | ElevenLabs TTS 模型 | `eleven_multilingual_v2` |
| `ELEVENLABS_TTS_VOICE` | ElevenLabs Voice ID | `JBFqnCBsd6RMkjVDRZzb` |
| `ELEVENLABS_API_BASE_URL` | ElevenLabs API 地址 | `https://api.elevenlabs.io/v1` |
| `ELEVENLABS_API_KEY` | ElevenLabs API Key（也可在设置页保存） | 空 |
| `GEMINI_TTS_ENABLED` | 启用 Gemini TTS 试听 | `false` |
| `GEMINI_TTS_MODEL` | Gemini TTS 模型 | `gemini-3.8-flash-tts` |
| `GEMINI_TTS_VOICE` | Gemini TTS 声音 | `Kore` |
| `GEMINI_API_KEY` | Gemini API Key（也可在设置页保存） | 空 |
| `MIMO_TTS_ENABLED` | 旧 MiMo TTS 配置 | `false` |
| `MIMO_API_BASE_URL` / `MIMO_TTS_MODEL` / `MIMO_TTS_VOICE` | 旧 MiMo TTS 接口与声音配置 | 见 `.env.example` |
| `MIMO_ASR_ENABLED` / `MIMO_ASR_MODEL` / `MIMO_ASR_LANGUAGE` | MiMo ASR 转写配置 | `false` / `mimo-v2.5-asr` / `auto` |
| `MIMO_API_KEY` | MiMo ASR / 旧 TTS API key | 空 |
| `MIXED_PRACTICE_SKILLS` | 混合练习包含的能力 | 五项能力 |
| `CET_WORD_LIST_PATH` 等 | 替换某一套词书文件 | 使用 `data/` |
| `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` | 可选跨设备同步的公开连接参数（勿填 `service_role`） | 空 |

完整示例见 [`.env.example`](.env.example)。不要提交 `.env`、API key、SQLite 文件、音频缓存或下载的试卷原文件。

## 项目结构

```text
src/
├── main.tsx                  # React 路由壳与导航
├── pages/                    # 今日任务、词书、卡组、课程、阅读、视频、试卷等页面
├── components/               # 共享 UI 原语、词卡、进度资产与运行环境边界
├── motion/                   # 共享动效 token、预设与转场
└── lib/                      # 音频、离线 PDF/OCR、同步与本地存储工具
api/
├── routers/                  # FastAPI HTTP 路由
├── services/                 # 练习、词典、阅读、视频、试卷、卡组、同步与 AI 逻辑
└── tests/                    # API 与领域服务 pytest 测试
hosted/                       # 邀请制托管站网关、账号与学习者隔离工作进程
deploy/hosted/                # 托管站 Dockerfile、Compose 与离线备份脚本
desktop/                      # macOS Electron 桌面端与本机浏览器便携版打包
mobile/                       # Capacitor Android / iOS 客户端与 Pyodide 运行时
browser-extension/            # 混合阅读 WebExtension（Zen / Ego Lite）
mcp_server/                   # 本地 MCP Server
macos_widget/                 # 可选 macOS WidgetKit 扩展
supabase/                     # 跨设备同步数据库迁移与 SQL 测试
data/                         # 可公开分发的基础词表、课程与离线词典
public/licenses/              # 前端与移动端第三方依赖许可证
scripts/                      # 构建、检查、验收与运维脚本
tools/                        # 词书音频补全与离线资料维护工具
tests/                        # 前端单元测试、托管模式测试与 Playwright UI 验收
docs/                         # 架构、ADR、设计规范、产品与托管运维文档
```

更完整的模块关系见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，测试分层见 [`docs/agents/testing.md`](docs/agents/testing.md)。

## 验证

```bash
# 快速综合验证（Python 静态检查 + API / 单元 / 托管 / QA 工具 / 移动端 / 桌面工具测试）
npm run verify:fast

# 分项命令
python -m ruff check api scripts tools desktop hosted
npm run test:api:fast
npm run test:unit
npm run test:hosted
npm run mobile:test
npm run build
npm run check:ui
```

Web 界面改动按 [UI 验收说明](docs/agents/ui-verification.md) 运行 `npm run verify:web:frozen`。CI 会在 Pull Request 与推送上执行对应检查。

## 数据来源与许可

代码以 [MITNC-1.0（MIT + NO CLAUDE）](https://github.com/the-shop/mitnc) 协议发布（源可用，排除 Anthropic, PBC），见 [`LICENSE`](LICENSE)。词表、词典和试卷等第三方资料不自动继承代码许可证：

- CET4/CET6 词表来自 [english-vocabulary](https://github.com/KyleBing/english-vocabulary) 的公开词库整理版。
- 雅思词表参考 [IELTS-4000 Academic Word List](https://github.com/lzrk/nglsh/blob/master/IELTS-4000.txt)。
- 离线词典取自 [ECDICT](https://github.com/skywind3000/ECDICT)，以 MIT License 分发，并保留本项目已复核的常用词简释。固定版本、源文件校验值和词书覆盖统计记录在 `data/offline-dictionary.json`，许可证见 [`data/offline-dictionary-license.txt`](data/offline-dictionary-license.txt)。通过 `python -m scripts.build_offline_dictionary --source <ecdict.csv>` 从经校验的原始导出生成词书及常用词子集；不生成或伪造例句。考研词表中的拼写错误 `accordingto` 已纠正为 `according to`。
- 前端与移动端用到的第三方组件许可证汇总于 `public/licenses/`。
- 真题 PDF、听力音频和用户自行导入的阅读材料不随公开仓库分发，请使用者自行确认版权与使用范围。

## 参与贡献

欢迎提交 Issue 和 Pull Request。开始前请阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md)，并确保提交中不包含本地密钥、个人数据或下载资料。
