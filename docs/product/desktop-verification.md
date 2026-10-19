# macOS 桌面版验收记录

验收日期：2026-10-19。版本：0.2.0。平台：Apple Silicon；安装包最低系统版本设置为 macOS 14。本次在当前 Mac 上验收，未在 macOS 14/15 真机复核。

## 已通过

- `npm run build`：TypeScript、动效令牌、课程目录和 Vite 生产构建。
- `python -m ruff check api desktop`、`npm run check:ui`：后端名称检查、UI 类型与样式归属。
- `npm test`：当时的 237 项后端全量检查全部通过。随后补充的桌面恢复场景与 Apple 本机翻译定向检查共 11 项通过。
- `npm run desktop:test`：桌面数据检查、密钥迁移检查和真实 Electron 开发窗口。实际修改并恢复桌面 CSS 与 Python 文件，验证 HMR 和本地服务自动重载；变更过程中学习数据保留。
- `npm run desktop:test:packaged`：使用随包 Python 的真实 `.app`，覆盖首次导入、匿名与账户学习记录归并、密钥复制、离线本地写入、动态材料备份、覆盖恢复、恢复前自动备份，以及重新启动后学习数据和界面存储仍存在。
- 打包窗口实际导入 PDF 阅读材料和试卷，生成页面预览，在无 preload 的材料窗口打开页面；通过内嵌 PDF 截图和 OCR 确认 PDF 正文实际显示。原生 Vision OCR 使用虚构测试 PDF 验证。
- 数据操作检查覆盖原文件保留、损坏备份拒绝、路径越界拒绝、可移动磁盘备份、覆盖已有导出文件和目录替换中断后的启动恢复。

桌面证据写入 `work/desktop-qa/`，开发与安装包检查分别保存首次导入、设置和内嵌 PDF 截图。全程使用隔离目录与虚构密钥，未导入真实学习数据库。

## 首次桌面交付时的 Web 失败

首次交付的 `npm run verify:web:frozen` 在固定源码上完成生产构建、静态检查和 105 项浏览器检查，104 项通过，1 项失败。失败位于当时的 `tests/ui/motion-lifecycle.spec.ts:114`：CPU 降速场景的 DOM 记录出现 `opening → open`，缺少期望的中间 `readable` 记录。

当时缩小到单项并重复三次，源码有两次失败；桌面开发任务起点快照运行相同命令也有一次失败，错误断言相同。这证明首次桌面开发开始时就能复现，该次交付保留原动效代码和断言。后续诊断与修复见下一节。

保留的证据：

- 当前全量输出：`work/desktop-web-verification.log`。
- 当前定向复核：`work/desktop-motion-recheck.log`。
- 任务起点对照：`work/desktop-motion-baseline.log`。
- 任务起点源码：`work/task-snapshots/20261018T165129Z-electron-desktop-start/`。
- 全量固定源码：`work/task-snapshots/20261018T171327Z-verify-web/`；浏览器报告位于同名 `work/ui-qa/frozen-runs/` 目录。

## 后续环境改进验收

2026-10-19，根据本次会话回顾并行实施检查、构建、诊断和访谈记录改进。任务起点为 `work/task-snapshots/20261018T174905Z-desktop-retro-improvements/`，保留了此前尚未提交的全部源码。

- 词卡根因：正文与来源动画同时完成时，React 把 `readable` 和 `open` 合并为一次 DOM 提交。内存插桩与原始属性变更记录确认了这一点。现在仅在异步正文动画完成时同步提交 `readable`，保留生命周期断言；探针通过 `attributeOldValue` 还原同批 DOM 变更。
- 两条独立回归分别覆盖探针与真实动画。真实动画回归修前 2/2 失败；只修探针后仍失败；完整修复后原慢 CPU 与两条回归重复三次共 9/9 通过，完整 lifecycle 文件 5/5 通过。证据为 `work/motion-phase-coalesced-before.log`、`work/motion-phase-probe-fixed-before-render-fix.log`、`work/motion-phase-after.log`、`work/motion-lifecycle-final.log`。
- 最终 `npm run verify:web:frozen` 通过生产构建、UI 静态检查、截图工具检查和完整浏览器验收，107/107 全部通过。冻结源码为 `work/task-snapshots/20261019T040916Z-verify-web/`，报告在同名 `work/ui-qa/frozen-runs/` 目录，汇总输出为 `work/desktop-retro-web.log`。核对当前 430 个非文档源码文件与该快照一致；报告补充未改变被测代码。
- `npm run desktop:test` 通过：构建工具 9 项、Node 工具 9 项、桌面 API 7 项，以及真实开发窗口保存刷新、导入、离线写入、备份恢复。输出为 `work/desktop-retro-dev.log`。
- `npm run desktop:dist -- --unsigned` 完整通过：冻结后端健康及令牌检查、解包 `.app`、实际安装包验收，然后才生成 DMG/ZIP。PDF 截图已检查正文；`hdiutil verify` 与更新元数据 SHA-512 核对通过。输出为 `work/desktop-retro-dist.log`、`work/desktop-retro-dmg.log`。
- 内容未变时复跑 `npm run desktop:build:backend`，图标、文档工具、翻译桥、后端、许可证五个阶段全部复用，连同独立健康检查用时 3.89 秒；这是本机此次测量，见 `work/desktop-retro-cache.log`。
- `desktop:doctor` 区分实际开发 Python 与构建 Python，报告开发、预览和正式发布条件。本机前两项具备条件；正式发布缺少 Developer ID 和公证配置。诊断及分发参数回归已通过，只使用虚构凭证。
- 普通 PR 的桌面 CI 与调整后的发布 CI 已通过 YAML、shell 语法和阶段顺序检查。尚未推送触发 GitHub Actions；本机检查不代表远端运行已通过。
- 规范审查无待修复问题；规格审查发现的解释器选择与集中提问遗漏均已修复，并经只读复核关闭。项目访谈指南与桌面决策表已接入。

## 发布与尚未覆盖的部分

本次产物为本机预览构建，没有 Developer ID Application 签名和 Apple 公证，应用会明确禁用正式自动更新。已配置 GitHub Releases 更新源、下载与退出安装流程，以及 `.github/workflows/desktop-release.yml` 的正式签名、公证和发布步骤；正式启用需要按 [桌面开发说明](../../desktop/README.md) 配置证书与公证 secrets。

自动更新尚未用两份已发布的正式签名版本完成端到端验证。在线 AI、在线词典、远程听力下载及首次 Whisper 模型下载未使用真实密钥或远程服务验收。首版不包含账户登录和跨设备同步。

## 已导入资料的启动故障修复

2026-10-19，实际安装版在初始化时出现 `UNIQUE constraint failed: learning_sets.owner_scope, learning_sets.source_kind, learning_sets.source_id`。使用本机数据库副本复现后，确认早期导入合并账户归属时保留了旧账户个人与视频学习集 ID，同时把全局词书和系统卡组也改成了匿名归属。原窗口验收样例中匿名个人学习集的更新时间更晚，未触发此冲突。

导入现在保留全局归属，并统一个人与视频学习集 ID，更新条目、成员、视频语境和计划选择。启动前也会修复旧导入结果，执行前保存 `backups/before-learning-set-repair-*.sqlite`，检查关联完整性；再次启动无需重复修复或备份。

- 两项回归覆盖账户学习集更新时间更晚、视频语境、导入后两次初始化，以及旧资料修复、原数据库备份和重复执行。修复前的导入回归复现了同一唯一键错误；修复后桌面 API 9 项通过。
- `python -m ruff check api desktop`、后端全量 241 项、桌面构建工具 9 项及 Node 工具 9 项通过。
- 开发窗口和实际安装包窗口验收通过，包括导入、离线写入、备份恢复、PDF 和重启。证据位于 `work/desktop-startup-dev.log`、`work/desktop-startup-dist.log` 和对应 `work/desktop-qa/` 目录。
- 已重新生成预览 DMG/ZIP，并替换本机 `/Applications/词汇内化.app`。使用现有资料连续启动两次，窗口可见，健康和学习项接口均返回 200。旧应用保存在 `work/desktop-startup-diagnosis/previous-app/`。
- 修复前后核对 9476 条学习项、47380 条能力状态和 10276 条练习结果，无记录丢失。能力状态和练习结果逐字段一致；既有启动回填逻辑为 11 条学习项补齐派生复习次数。外键检查通过。安装版启动截图位于 `work/desktop-startup-diagnosis/installed-launch-1.png` 和 `installed-launch-2.png`。

## 本机共用学习资料验收

2026-10-19，用户确认同一台 Mac 上的桌面与本地 Web 共用资料，两端可独立运行。任务起点为 `work/task-snapshots/20261019T042121Z-local-shared-learning-data/`。Web 原资料归并副本与桌面资料的学习项、能力状态和练习记录一致，额外数量来自历史重复项，桌面保留了更新的计划状态。本次继续使用桌面资料，原 Web 数据库保留。

- 双服务回归覆盖双向新增和修改、能力分数、动态录音、旧登录标头、本机身份、账户路由关闭、互相退出后的独立使用，以及另一服务存活时拒绝备份、退出后可备份。项目配置回归验证显式测试数据目录不受共用设置影响。桌面与共用资料定向检查 11 项通过，后端全量 243 项及 Ruff 通过。
- `node desktop/tests/shared-profile.mjs` 在隔离的真实安装包窗口与源码 Web 服务之间复核双向词条和分数、退出独立使用及备份拦截和恢复。通过证据见 `work/local-profile-packaged-shared.log`。普通开发窗口重载和安装包的完整导入、PDF、离线写入与恢复检查也通过，见 `work/local-profile-dev.log`、`work/local-profile-dist.log`。
- 切换时先停止两端服务，分别保存 `before-local-sharing-desktop-*.vocab-backup`、`before-local-sharing-web-*.vocab-backup`，包含数据库和材料。启用 `work/local-profile.json` 后重新加载 launchd Web 服务并替换本机应用，旧应用保存在 `work/local-share-cutover/previous-app/`。备份清单位于 `work/local-share-cutover/backups.json`。
- 本机安装版以现有资料连续启动两次，健康和学习项接口返回 200；Web 端读取到相同的 9476 条学习项。两端服务持有同一路径、同一 inode 的资料锁。切换前后逐行摘要核对 9476 条学习项、47380 条能力状态、10276 条练习记录均一致，外键检查通过。证据见 `work/local-profile-installed.log` 和 `work/local-share-cutover/data-before.json`。
- `npm run verify:web:frozen` 通过生产构建、静态与工具检查及全部 107 项浏览器检查。输出位于 `work/local-profile-web-verification.log`，对应 `work/task-snapshots/20261019T042733Z-verify-web/`。

## 练习首屏短窗口适配

2026-10-19，用户反馈桌面端刚进入练习时整体偏下，底部操作不完整。任务起点为 `work/task-snapshots/20261019T052521Z-practice-entry-position/`。在隔离资料的真实页面复现：1224×660 内容区中，底部操作位于 707px、轨道底部位于 783px，超出首屏。

短桌面窗口现在收紧顶部留白、题目字号和选项间距，并限制已经测量的稳定高度。常规视口继续保留换题时的稳定轨道；较长内容仍自然增高。短窗口的手柄选项取消横移悬停效果，以保持方向键布局的中心轴对齐。

- 新回归先复现首屏失败，修复后覆盖 1224×660 首次进入，以及从较大窗口缩回 1044×615。首屏、翻滚和词卡定向 9 项、手柄 13 项通过。证据见 `work/practice-entry-before-test.log`、`work/practice-entry-focused-final.log`、`work/practice-entry-gamepad-final.log`。
- 使用真实浏览器检查相同初始状态，底部操作与完整轨道均可见。截图位于 `work/practice-entry-layout/final-browser.png` 和 `after-1044.png`。
- 真实安装包在 1224×660 内容区显示 `geographically` 与四个中文选项，页面总高度为 660px，无需向下滚动。轨道底部约为 601px，底部操作约为 536px。隔离资料截图及几何记录位于 `work/practice-entry-layout/packaged/`，运行结果见 `work/practice-entry-packaged-final.log`。
- `npm run desktop:dist -- --unsigned` 通过，重新生成 DMG/ZIP，更新并重新打开本机应用。旧应用保存在 `work/practice-entry-layout/previous-app/`。安装包导入、PDF、离线写入、备份恢复和重启的验收见 `work/practice-entry-desktop-final.log`。
- 最终 `npm run verify:web:frozen` 通过构建、静态与工具检查以及全部 108 项浏览器检查。记录位于 `work/practice-entry-web-complete.log`，源码为 `work/task-snapshots/20261019T053546Z-verify-web/`。
