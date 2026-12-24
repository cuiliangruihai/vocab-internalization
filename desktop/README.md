# macOS 桌面版开发与发布

首版面向 Apple Silicon，最低 macOS 14，受随包媒体/数值库的系统要求约束。产品范围见 [desktop-app.md](../docs/product/desktop-app.md)，架构选择见 [ADR-0019](../docs/adr/0019-electron-macos-local-client.md)。

## 本机浏览器便携版

这是个人学习版，不依赖 Electron 窗口。适用 Apple Silicon Mac，目标系统 macOS 14+。将 ZIP 解压后，双击文件夹内「开始学习.command」。学习期间保留终端，结束时按 Control+C；关闭浏览器标签本身不会停止服务。默认地址是 `http://127.0.0.1:8175/`，不对局域网或公网监听。新开第二个启动窗口会复用同一份便携版资料的服务，不会接管别的程序。

首次运行会在 `~/Library/Application Support/词汇内化便携版/` 新建资料，不从已有桌面版或 Web 版导入。退出服务后，可以双击「导出学习备份.command」，将生成的 `.vocab-backup` 另存到安全位置。双击「恢复学习备份.command」选择备份，核对来源和目标后输入「恢复」确认；直接回车取消。恢复是替换，不是合并：有现有数据库时先自动备份。服务正在使用资料时拒绝替换。内置离线词表、词典和课程，未缓存的真人音频、AI 等仍依赖外部服务。它不是签名公证的 Electron 安装包，不提供桌面自动更新、账号或手机同步。若系统策略阻止打开，不要关闭安全保护。

维护者在已安装开发依赖的 Apple Silicon Mac 上构建；最终用户不需要开发工具。输出目录必须是新目录，打包范围限定为公开种子、生产页面、原生工具、运行时与许可证，不含个人数据库、密钥或下载的试卷。

```sh
npm run build
npm run desktop:build:backend
python -m desktop.package_browser --output release/local-browser/build-1
# 从压缩文件独立解压，不直接测试打包器留下的目录
mkdir -p work/browser-acceptance
ditto -x -k release/local-browser/build-1/词汇内化-macOS-arm64-本机版.zip work/browser-acceptance
node scripts/test-local-web-launcher.mjs work/browser-acceptance/词汇内化-本机版
```

验收使用临时 HOME 和虚构词汇记录，断开外部服务，在浏览器中查词、加入、答题、看进度，关闭浏览器和后端再打开，并用随包脚本把备份恢复到另一份测试资料。还会在新的资料目录中用浏览器连续完成两道阅读题，确认词书已载入、粘贴文章可以保存、离线课程答案可以提交。未传目录时，脚本测试已经准备好的项目版启动器。

## 环境诊断

开始桌面任务时运行 `npm run desktop:doctor`。它分别报告开发、预览构建和正式发布是否具备条件，检查本机架构、系统、Node.js、Python、核心依赖、原生工具、更新源及签名和公证配置。诊断只报告凭证是否存在，不输出密钥、证书身份或环境变量值，也不读取学习数据库。

使用 `npm run desktop:doctor -- --require preview` 或 `--require release` 将缺少对应条件视为失败；`--json` 输出结构化报告。开发与构建命令自动检查相应条件。正式发布诊断只确认本机身份或证书配置、公证配置和更新源配置存在，实际签名、公证和更新安装仍需验收。CI 的证书在签名步骤导入，因此诊断也接受 `CSC_LINK` 与 `CSC_KEY_PASSWORD` 的存在性检查。

## 开发

```sh
npm ci
python -m pip install -r requirements-dev.txt
npm run desktop:dev
```

该命令打开独立的 Electron 窗口，启动自己的 FastAPI 和 Vite，使用随机本机端口。保存 React/CSS 后 HMR 更新；保存 `api/` Python 文件后重启本地服务并刷新窗口；保存 Electron 主进程或 preload 后重启应用。`npm run dev` 仍提供 Web 开发方式。

开发数据保存在 `~/Library/Application Support/词汇内化开发版/`，正式版使用 `~/Library/Application Support/词汇内化/`。修改目录可设 `VOCAB_DESKTOP_ROOT`，修改开发 Python 可设 `VOCAB_PYTHON`。日志位于数据根目录下的 `logs/backend.log`。

应用从当前项目、常用项目目录和 Spotlight 查找旧 `work/vocab_mvp.sqlite`；也可以设 `VOCAB_LEGACY_PROJECT_DIR=/你的旧项目`，或者在设置里手动选择数据库。AI 服务配置首次启动时独立复制到桌面数据根目录下的 `.env`，权限为 0600。不会覆盖桌面已有的配置。`VOCAB_DISABLE_DISCOVERY=1` 只检查显式指定的来源，测试使用这一选项。

## 本机构建

```sh
npm run desktop:dist -- --unsigned
```

输出目录为 `release/desktop/`，包含 ARM64 的 DMG、ZIP 和解包后的 `.app`。未签名的本机构建用于开发体验，设置中会说明正式自动更新不可用。正式更新依赖 Developer ID 签名；请使用下面的发布流程。

`--unsigned` 会在构建 `.app` 和封装安装包两个阶段禁用签名；旧的 `--config.mac.identity=null` 写法也会作用于两个阶段。分发脚本固定使用上述目录，支持的参数可通过 `npm run desktop:dist -- --help` 查看。

首次构建会在 `work/desktop-build/venv/` 创建独立的 Python 构建环境，并安装 `requirements-desktop.txt`。之后构建复用此环境，依赖清单变化时更新。随包依赖的版本和许可证保存在应用的 `Contents/Resources/native/licenses/`。

图标、原生文档工具、本机翻译桥、冻结后端及许可证按各自输入、工具链和输出内容计算缓存。输入或产物变化时重建对应阶段；缓存缺失时首次完整构建。需要强制重建编译产物时运行 `npm run desktop:build:backend -- --clean`。

`npm run desktop:pack` 构建后先在隔离目录启动随包后端，检查健康接口与访问令牌，再生成解包 `.app`。`npm run desktop:check:backend` 可只检查已有冻结后端。`npm run desktop:dist` 随后运行实际 `.app` 验收，通过后才从该 `.app` 制作 DMG/ZIP；调试启动故障时可先停在 `desktop:pack` 阶段。冻结后端检查使用临时配置和虚构令牌，不访问现有学习数据。

后端通过 PyInstaller 打包 Python、FastAPI、媒体解码和本地转录依赖；不要求使用者安装 Python。macOS PDFKit/Vision 工具提供本地 PDF 文本提取、预览及 OCR。FFmpeg 来自 `imageio-ffmpeg` 的随包二进制，用于联网下载听力资源。Whisper 模型首次使用时下载到应用数据根目录的 `models/`，下载后可离线使用，也可以手动导入字幕。构建与依赖安装需要网络。

## 备份与恢复

设置中的 `.vocab-backup` 文件包含 SQLite 一致性快照与 `audio`、`pronunciation-audio`、`video-library`、`exams`、`exam-audio`、`phonetic-audio` 材料目录。动态添加的材料随下次备份一起导出。备份不含 AI 密钥、缓存模型、日志或桌面状态。

恢复前检查格式版本、清单、文件校验和与 SQLite 完整性；先在临时目录准备，再替换学习目录。当前数据自动备份到 `backups/before-replace-*.vocab-backup`。学习数据操作期间，本地服务暂停，完成后重启；备份失败或恢复验证失败时保留当前学习目录。

替换目录时写入恢复记录，应用若在目录交换中意外退出，下次启动先恢复原学习目录，再初始化服务。

早期预览版导入账户资料后可能保留旧账户的学习集 ID，导致再次启动时出现学习集唯一键冲突。启动时会先修复本地个人与视频学习集 ID、关联记录和计划选择，并恢复词书与系统卡组的全局归属。只有需要修复时才执行，修改前自动保存 `backups/before-learning-set-repair-*.sqlite` 数据库副本；关联检查失败会回滚修复。

## 与本机 Web 共用学习资料

本地 Web 项目可以通过运行时配置 `work/local-profile.json` 连接已准备好的桌面资料。文件内容为 `{"version":1,"profile":"/绝对路径/桌面数据根目录"}`，例如当前用户的 `~/Library/Application Support/词汇内化` 展开后的绝对路径。启用前先停止两端服务、备份两边数据库和材料，并核对词汇与练习进度；配置连接已有资料，不会自动合并两个不同的数据库。

`npm run dev`、`npm run dev:api`、`npm run start:api` 和 `Eng` 通过 `scripts.local_web` 读取该配置。两端共享数据库、动态材料和本机服务配置，分别运行自己的后端，关闭任一客户端不影响另一端。页面重新读取时显示最新资料；窗口偏好和当前页面仍独立保存。显式设置 `VOCAB_DATA_DIR` 的测试或其他独立环境不读取项目的共用配置。没有此配置的 Web 项目仍使用原有目录。

共用模式以本机匿名身份读写，不提供账户或跨设备同步。`api/local_profile.py` 让运行中的服务持有共享文件锁；数据导入、备份和恢复需要独占锁，另一服务未退出时返回停止服务的提示。关闭浏览器标签不会停止 Web 后端。前台服务可用 Ctrl+C 停止；由 launchd 管理的本机服务可用 `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.learn-english.dev.plist` 停止，操作后通过 `launchctl bootstrap` 重新加载同一文件。锁位于资料根目录，随进程退出释放，不随学习目录替换。

## 切换后项目 `work/` 目录的旧资料

2026-10-19 切换到共用资料后，项目自身 `work/vocab_mvp.sqlite` 与 `work/audio`、`work/pronunciation-audio` 不再被服务读写，2026-10-20 已删除。删除前逐文件校验和比对确认音频副本与桌面资料完全一致，并把仅存在于旧库的 122 条真人发音记录和对应文件迁入桌面资料。

旧数据库保留在 `work/legacy-archive/vocab_mvp.sqlite.pre-shared-20261020`（含 9487 条学习项，完整性检查通过），确认无需回退后可自行删除。`work/legacy-archive/` 不参与服务运行。

`tools/` 下的运维脚本不再写死项目 `work/` 路径。`tools/learning_data.py` 按 `VOCAB_DATA_DIR`、`VOCAB_LOCAL_PROFILE`、`work/local-profile.json` 的顺序解析共享资料目录，数据库和用户材料跟随共享资料，下载缓存与来源压缩包仍留在项目 `work/`。

## 正式发布

使用当前 npm 包版本对应的 `v<版本>` Git 标签触发 `.github/workflows/desktop-release.yml`。需要在仓库 Actions secrets 中配置：

| Secret | 用途 |
| --- | --- |
| `CSC_LINK` | Developer ID Application 的 PKCS#12 证书，以 Base64 或受保护下载地址提供 |
| `CSC_KEY_PASSWORD` | 上述证书密码 |
| `APPLE_ID` | Apple 开发者账号 |
| `APPLE_APP_SPECIFIC_PASSWORD` | 公证专用密码 |
| `APPLE_TEAM_ID` | Apple 团队 ID |

工作流校验标签与包版本，构建并签名、公证，将 DMG、ZIP、`latest-mac.yml` 和 blockmap 上传到同一 GitHub Release。DMG 用于首次安装；macOS 自动更新使用 ZIP 和更新元数据，三者需要一并发布。应用使用 GitHub 公开更新源，不在客户端放 GitHub 访问令牌。

普通 PR 与 main 分支的 `.github/workflows/desktop-check.yml` 使用无发布凭证的 macOS ARM64 环境，检查开发窗口、冻结后端和解包 `.app`，保存 PDF、导入、设置截图及后端日志。正式发布流程同样先验收 `.app`，再制作安装包。

应用启动后检查更新，随后每六小时检查一次；设置里也可手动检查。下载就绪后可以继续学习，退出时先关闭本地服务再应用更新，下次启动进入新版；“重启并应用更新”可以立即重启。发布更新保持应用 ID、签名团队和应用名称稳定，学习数据目录随更新保留。

## 检查

```sh
npm run desktop:test
npm run desktop:test:packaged
```

第一条覆盖身份合并、原文件保留、动态材料备份、替换前自动备份、损坏文件拒绝、服务访问令牌、密钥迁移和真实 Electron 窗口。第二条在已经构建的 `.app` 上验证导入、离线本地写入、备份恢复以及跨次启动的界面存储。数据与截图写入 `work/desktop-qa/`，只使用虚构数据。

自动更新需要两份正式签名且已发布的不同版本才能完成端到端验收；本地未签名构建不能证明安装更新成功。构建不会读取或打包开发机的 `.env`、学习数据库和用户材料。

技术依据：[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)、[electron-builder 自动更新](https://www.electron.build/v26/docs/features/auto-update/)、[macOS 签名与公证](https://www.electron.build/v26/docs/mac/)、[PyInstaller 用法](https://pyinstaller.org/en/stable/usage.html)。
