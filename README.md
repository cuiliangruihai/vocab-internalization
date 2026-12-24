<p align="center">
  <img src="docs/assets/screenshots/01-dashboard.png" alt="词汇内化今日任务页" width="100%">
</p>

<h1 align="center">词汇内化</h1>

<p align="center">
  把单词放进真实语境，用阅读、听力、拼写、口语和使用五个维度完成内化。
</p>

<p align="center">
  <a href="#快速开始"><img src="https://img.shields.io/badge/快速开始-React%20%2B%20FastAPI-ff646e?style=flat-square" alt="快速开始"></a>
  <a href="https://github.com/cuiliangruihai/vocab-internalization/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cuiliangruihai/vocab-internalization/ci.yml?style=flat-square&label=CI" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ffd83d?style=flat-square" alt="MIT License"></a>
  <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/docs-architecture-8975e8?style=flat-square" alt="Architecture"></a>
</p>

## 直接开始学习（Mac）

- **拿到本机版 ZIP**：在 Apple Silicon Mac 上解压整个文件夹，双击「开始学习.command」。默认浏览器会打开学习页；若没有自动打开，点击终端里显示的本机网址。使用期间保留终端，结束时按 Control+C。不需要另装 Python、Node.js 或注册账户。
- **已经在这台 Mac 上使用项目版**：双击 [打开词汇内化.command](打开词汇内化.command) 可打开已准备好的学习网站，沿用该项目原有资料；便携版默认使用独立资料，不会自动迁移或合并。
- **第一次学习**：首页查 `abandon` →「加入学习」→「查看详情」→「练习这个词」。作答后点「我记住了，继续」，在「学习进度」查看结果。文字学习不需要服务密钥，未缓存的真人发音和 AI 等功能另需网络或配置。

领取或更新后请保留整个软件目录。备份、恢复和构建方式见[本机浏览器便携版说明](desktop/README.md#本机浏览器便携版)。

## 这是什么

词汇内化是一个本地优先的英语学习工作台。它不把“看过单词”当成学会，而是把每个学习项拆成多个可追踪能力，并在真实文章和试卷里反复调用：

- 用词书和卡组决定学习范围，而不是把所有词混成一锅。
- 用阅读、听力、拼写、口语、使用五种练习记录独立掌握度。
- 用语意训练先拆分句子，再 Flash 回忆，最后用整句选择题复核理解。
- 用阅读库、试卷和学习助手把“知道意思”推进到“能在语境里用出来”。
- 数据默认保存在本地 SQLite 和 `work/`。AI 和词典查询是可选集成，单词练习使用 pronunciation-audio 真人录音；设置页可用 Gemini TTS 试听单词或短句。

macOS Apple Silicon 桌面版使用 Electron，运行 `npm run desktop:dev` 可在保存代码后自动刷新。桌面首版本机离线使用，支持旧 Web 数据导入、材料动态添加、本地备份恢复；账户和跨设备同步留待后续。开发、DMG 构建及正式自动更新配置见 [桌面版说明](desktop/README.md)。

当前公开主线是 React Web + FastAPI。`macos_widget/` 是可选的 macOS WidgetKit 扩展，详情见其[独立说明](macos_widget/README.md)。

## 功能图览

下面每个核心功能都放了对应的真实界面图。截图来自本地种子数据，数字只用于展示布局，不代表线上服务状态。

### 1. 今日任务与查词

首页集中展示今日待复习量、五种能力入口、混合练习和语意训练；查词后可以直接查看词卡并加入学习。

<p><img src="docs/assets/screenshots/01-dashboard.png" alt="今日任务与查词首页" width="100%"></p>
<p><img src="docs/assets/screenshots/15-word-card.png" alt="查词后的词卡，包含释义、音标与真人发音入口" width="100%"></p>

### 2. 词条管理与词书

支持手动添加学习项、批量浏览词书、搜索词条、标记“我认识”，以及把选中的词条纳入指定能力训练。

<p><img src="docs/assets/screenshots/13-items.png" alt="添加学习项" width="100%"></p>
<p><img src="docs/assets/screenshots/16-wordbook.png" alt="词书浏览与批量纳入学习" width="100%"></p>

### 3. 五维练习

同一个学习项可以分别进入阅读识别、听力识别、拼写输出、口语输出和使用能力；练习会根据当前维度生成题目并保留进度。

<p><img src="docs/assets/screenshots/14-practice.png" alt="听力识别练习" width="100%"></p>

### 4. 语意训练

语意训练是一条完整的句子理解链路：先切分语意块，再通过连续 Flash 回忆，最后回到整句做选择题。

<p><img src="docs/assets/screenshots/08-semantic-entry.png" alt="语意训练入口" width="100%"></p>
<p><img src="docs/assets/screenshots/09-semantic-segmentation.png" alt="句子语意块切分" width="100%"></p>
<p><img src="docs/assets/screenshots/10-semantic-choice.png" alt="语意块释义选择" width="100%"></p>
<p><img src="docs/assets/screenshots/11-semantic-flash.png" alt="连续 Flash 回忆与整句提问" width="100%"></p>
<p><img src="docs/assets/screenshots/12-semantic-review.png" alt="整句理解复核" width="100%"></p>

### 5. 数据看板

词书进度、纳入数量、完全掌握度、每日练习热力图和最近七日趋势集中在一个页面里。

<p><img src="docs/assets/screenshots/02-stats.png" alt="词书进度与练习数据看板" width="100%"></p>

### 6. 卡组工作台

把词书、已有卡组和自定义集合拖入画布，生成交集/并集组合，再直接预览或开始组合练习。

<p><img src="docs/assets/screenshots/03-decks.png" alt="卡组集合画布" width="100%"></p>

### 7. 阅读库与文章精读

可以粘贴文章、导入文件或网址；系统支持查词、生熟词标记、例句沉淀、长句解释、全文补全和阅读完成记录。

<p><img src="docs/assets/screenshots/04-reading.png" alt="阅读库与文章导入" width="100%"></p>
<p><img src="docs/assets/screenshots/17-reading-article.png" alt="文章精读与词汇覆盖" width="100%"></p>

### 8. 在线试卷

上传英语试卷 PDF 后，系统保留原页、题图和解析结果，支持学习模式、模考计时、断点续答、分节听力、历史答卷和复盘。

<p><img src="docs/assets/screenshots/05-exams.png" alt="在线试卷库与 PDF 上传" width="100%"></p>

### 9. 学习助手

接入兼容 OpenAI Chat Completions 的学习助手后，可以用自然语言查询学习项、生成学习建议和启动针对性练习。

<p><img src="docs/assets/screenshots/06-agent.png" alt="学习助手对话页" width="100%"></p>

### 10. 设置与渐进解锁

统一配置 AI、混合练习范围和渐进解锁规则；词汇练习使用 pronunciation-audio 真人录音，MiMo TTS 暂停。密钥只保存在本机 `.env`，不会写入仓库。

<p><img src="docs/assets/screenshots/07-settings.png" alt="学习助手、TTS 与渐进解锁设置" width="100%"></p>

## 快速开始

### 本地开发

需要 Python 3.12+、Node.js 20+ 和 npm。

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

### Docker

```bash
cp .env.example .env
docker compose up --build
```

打开 <http://127.0.0.1:8000>。数据库、音频和解析缓存挂载在本地 `work/`，删除容器不会自动删除这些数据。

### 给朋友注册的 Linux 托管站

多人使用请部署[邀请制托管站](docs/hosted-operations.md)，不要把本地开发服务直接开放到公网。站主在「我的账号」生成一次性邀请；学习者有各自的数据库、材料和进度。运维指南涵盖上线、备份恢复、版本回滚以及仅向站主账号迁入桌面资料。

## 环境变量

| 变量 | 用途 | 默认 |
| --- | --- | --- |
| `SENSENOVA_AGENT_ENABLED` | 启用学习助手 | `false` |
| `SENSENOVA_API_KEY` / `SENSENOVA_API_KEYS` | 学习助手 API key（可配置轮换池） | 空 |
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
| `MIMO_API_KEY` | MiMo ASR API key | 空 |
| `MIXED_PRACTICE_SKILLS` | 混合练习包含的能力 | 五项能力 |
| `CET4_WORD_LIST_PATH` 等 | 替换某一套词书文件 | 使用 `data/` |

完整示例见[`.env.example`](.env.example)。不要提交 `.env`、API key、SQLite 文件、音频缓存或下载的试卷原文件。

## 项目结构

```text
src/
├── main.tsx                  # React 路由壳与导航
├── pages/                    # 今日任务、词书、卡组、阅读、试卷等页面
├── components/               # Shared UI primitives 与词卡组件
└── lib/                      # 音频、格式化、缓存与输入工具
api/
├── routers/                  # FastAPI HTTP 路由
├── services/                 # 练习、阅读、试卷、卡组与 AI 业务逻辑
└── tests/                    # API 与领域服务测试
data/                         # 可公开分发的基础词表
docs/assets/screenshots/      # README 功能截图
macos_widget/                 # 可选 macOS WidgetKit 扩展
```

更完整的模块关系见[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 验证

```bash
python -m ruff check api
python -m pytest -q
npm run build
```

CI 会在每个 Pull Request 上自动执行这些检查。

## 数据来源与许可

代码以 MIT License 发布，见[`LICENSE`](LICENSE)。词表和试卷等第三方资料不自动继承代码许可证：

- CET4/CET6 词表来自 [english-vocabulary](https://github.com/KyleBing/english-vocabulary) 的公开词库整理版。
- 雅思词表参考 [IELTS-4000 Academic Word List](https://github.com/lzrk/nglsh/blob/master/IELTS-4000.txt)。
- 离线词典取自 [ECDICT](https://github.com/skywind3000/ECDICT)，以 MIT License 分发，并保留本项目已复核的常用词简释。固定版本、源文件校验值和词书覆盖统计记录在 `data/offline-dictionary.json`，许可证见 [`data/offline-dictionary-license.txt`](data/offline-dictionary-license.txt)。通过 `python -m scripts.build_offline_dictionary --source <ecdict.csv>` 从经校验的原始导出生成词书及常用词子集；不生成或伪造例句。考研词表中的拼写错误 `accordingto` 已纠正为 `according to`。
- 真题 PDF、听力音频和用户自行导入的阅读材料不随公开仓库分发，请使用者自行确认版权与使用范围。

## 参与贡献

欢迎提交 Issue 和 Pull Request。开始前请阅读[`CONTRIBUTING.md`](CONTRIBUTING.md)，并确保提交中不包含本地密钥、个人数据或下载资料。
