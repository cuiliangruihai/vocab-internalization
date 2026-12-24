# 架构说明

词汇内化目前以本地优先的 Web 工作台为开源主线：React 负责交互，FastAPI 负责业务接口，SQLite 保存学习数据与任务状态。

本文同时描述当前代码结构和目标领域边界。统一学习集模型见 ADR-0010；当前仍按词书和卡组拆分的表、路由与服务属于待迁移实现。

```mermaid
flowchart LR
    Browser[React Web 工作台] -->|/api| API[FastAPI]
    API --> DB[(SQLite)]
    API --> Files[work/ 音频与解析缓存]
    API -. 可选 .-> AI[SenseNova / MiMo]
    API -. 可选 .-> Dict[Free Dictionary / Wikimedia]
```

## 目录职责

| 路径 | 职责 |
| --- | --- |
| `src/` | React 入口、页面、组件与浏览器端工具 |
| `src/motion/` | 前端动效 token、页面切换、减少动态效果策略与共享动效类 |
| `tests/ui/` | 用户操作、可访问性、窄屏与截图证据的浏览器验收 |
| `scripts/ui_qa.py`、`scripts/ui-qa-web.mjs` | 固定测试数据、独立运行目录与真实 API 的 QA 环境 |
| `api/routers/` | HTTP 适配层与请求校验 |
| `api/services/` | 按业务能力组织的服务；复杂域可拆成包，例如 `decks/` 和 `exams/` |
| `api/tests/` | API 与领域服务测试 |
| `data/` | 可公开分发的基础词表 |
| `docs/assets/screenshots/` | README 功能验收截图 |
| `macos_widget/` | 可选的 macOS WidgetKit 扩展 |

## 核心领域边界

- **学习与复习**以用户的 `LearningItem` 为中心。每个学习者对同一规范化表达只有一个学习项和一份能力进度；它可以属于多个学习集。
- **学习集**统一词书、卡组和视频创建的有序单词或短语集合。每日计划可选择一个或多个学习集安排新学；到期复习仍从全局安排。视频提供字幕语境，不另建一份学习进度。
- **阅读**与**试卷**保留各自的材料、处理任务和交互模型。它们可连接到学习域，不把材料记录本身当作学习进度。
- 项目继续采用本地优先的单体部署方式。**当前实现**将卡组服务拆分为 `overview.py`（列表与组合预览）、`review.py`（快速复习）、`enrichment.py`（补全与后台任务）、`study.py`（练习任务）和 `common.py`（共享查询与来源词条查找）；`api/services/decks/__init__.py` 保留路由使用的导入接口。这些文件职责不构成独立于学习集的目标领域模型。
- **当前遗留实现**中的 `api/services/wordbook_workflow.py` 处理词书流程和 `QuickReviewState`；统一模型不保留单独的认识标记，掌握情况由 `LearningItem` 的能力进度表达。`api/routers/wordbook.py` 暂时保留现有 HTTP 契约与状态码适配。
- `api/services/daily_plan.py` 负责每日计划生成与调整、学习项安排和学习进度汇总，以及 `/practice/today` 的任务组装；目标模型按所选学习集的并集安排新学。`api/services/learning_unit_selection.py` 集中学习单位的能力选择规则，在 module 内批量读取能力状态、视频语境、当天未完成任务和作答记录。今日摘要、今日任务和单项练习共用该规则；摘要保留不创建任务的读取路径。`api/routers/learning.py` 和 `api/routers/practice.py` 提供 HTTP adapter。
- `api/services/practice_submission.py` 的提交 interface 包含计划资格检查、答题判定、结果记录、重试归属和能力完成排程。能力完成与整项进度汇总的调用顺序留在该 module 内部，`api/services/learning_progress.py` 保留证据计分与复习日期计算。`api/services/progression.py` 同时负责能力解锁规则及其 SQL 条件生成。`api/routers/practice.py` 保留 HTTP 请求校验和领域错误到状态码的映射。
- `api/services/learning_item_intake.py` 通过单项纳入 interface 处理规范化复用、进度和来源保留，以及指定学习集归属。词形判断由 `inflections.py` 集中处理明确词形表、语境和模型判断；不确定的结果通过 `inflection_review.py` 接受学习者确认。`learning_item_merge.py` 在事务内合并能力状态、练习记录和学习集、视频关联，并为旧 ID 保留重定向。`learning_item_terms` 只为明确且不依赖特定句子的形式提供查询别名。SQLite adapter 将单项新增或修改与归属写入放在同一事务或 savepoint 内；归属失败会回滚本条变更，批量入口记录失败并继续处理后续条目。缺失释义在写入前通过 lookup adapter 解析，来源入口负责解析批量内容和视频语境。

- `api/services/course_tasks.py` 将教程编排为选择题知识卡，处理按账户和学习日隔离的作答、错误重试、完成与到期复习；`api/routers/courses.py` 提供 HTTP 入口。`src/pages/CoursePractice.tsx` 在“按技能练一练”的课程入口逐张出题，答案由服务端判定，答对才完成知识卡；首次答对后隔一个学习日复习，后续间隔依次为 3、7、14、30 天。`data/course-catalog.json` 由教程源文件生成，保存知识点、题目、选项和讲解；修改源内容后运行 `node scripts/check-course-catalog.mjs --write` 更新，构建时检查一致性。

## 发音缓存与学习日

`api/services/offline_dictionary.py` 读取 `data/offline-dictionary.json` 中的公开释义，供查词、学习项纳入与每日计划共用。初始化只为词书补齐缺失的释义或音标；已有补全资料与个人学习项不会被词典覆盖。`scripts/build_offline_dictionary.py` 从固定并经 SHA-256 校验的 ECDICT 导出生成词书及常用词子集，保留项目已有的常用词简释；来源、覆盖统计与 MIT 许可证随客户端分发。词书源文件更新按词语保留已有记录和补全资料，不以条数相同判断未变，也不重建个人进度。

`api/services/pronunciation_cache.py` 拥有发音缓存的写入、来源元数据、有效文件检查和选用顺序。实时查询与批量填充共用 `cache_recording`，来源代码只负责下载或合成。读取按真人录音、高质量 TTS、系统语音排列，同一档内保留创建顺序；补齐工具只跳过已有同档或更高档有效音频的词。历史 provider 名称继续可读，已有缓存无需迁移。合成音频写入时附带来源说明；历史来源补齐命令也复用这里的规则，并保留已有署名字段。

`api/services/study_calendar.py` 拥有学习日的时区、04:00 切日、时钟与一次操作的时间快照。每日计划、单项练习与提交通过 `study_operation` 固定开始时的时间，嵌套调用沿用它；不同线程各自持有快照，成功或失败退出后均恢复原时钟。数据库连接注册 `study_day()` 与 `study_day(timestamp)` 两个 SQLite adapter，计划日期与结果查询因而复用 Python 的同一套学习日规则。测试只需替换 `utc_now`，可保留真实计划绑定验证 04:00；下一次操作会重新取得时间。

## 每日计划变更导航

调整每日新学、复习数量或今日计划时，先按规则确认行为，再沿对应层检查实现与测试。每日数量的当前决定见 `docs/adr/0009-independent-daily-study-quantities.md`；它取代 ADR-0005、ADR-0006 和 ADR-0008 中关于每日数量与临时加量的规则。

| 关注内容 | 入口 |
| --- | --- |
| 领域规则与功能行为 | `CONTEXT.md`；`docs/product/功能规格说明/词书背词.md` |
| 默认值、持久化与迁移 | `api/init_db.py`；`api/services/daily_plan.py` |
| 请求校验与计划 API | `api/schemas.py`；`api/routers/learning.py` |
| 学习计划页面交互 | `src/pages/LearningPlan.tsx` |
| 数量调整、逾期复习与计划契约 | `api/tests/test_daily_per_kind_plan.py`；`api/tests/test_learning_queue_contract.py`；`api/tests/test_vocab_learning_spec_api.py` |

## 能力关联计分导航

排查或修改能力关联计分时，先对照产品规则和 ADR，再沿答题更新、复习计划、设置与结果展示检查实现和测试。

| 关注内容 | 入口 |
| --- | --- |
| 领域规则与决策 | `CONTEXT.md`；`docs/product/功能规格说明/词书背词.md`；`docs/adr/0011-cross-skill-evidence-transfer.md` |
| 答题判定与能力分更新 | `api/services/practice_submission.py`；`api/services/learning_progress.py`；`api/services/progression.py` |
| 复习日期与每日计划 | `api/services/daily_plan.py`；`api/tests/test_cross_skill_scoring.py`；`api/tests/test_learning_progress.py` |
| 全局开关与结果呈现 | `src/pages/Settings.tsx`；`src/pages/Practice.tsx`；`tests/ui/cross-skill-scoring.spec.ts` |

## 前端样式导航

当前正式入口的顺序由 `src/main.tsx` 定义。修改一个组件时，先找到其所属规则及后续主题覆盖，避免在其他文件追加同一组资产样式。

| 文件 | 负责内容 |
| --- | --- |
| `src/styles.css` | 既有基础组件、表格、词卡与图表结构，仍含待归并的历史外观规则 |
| `src/studio.css` | 工作台导航、页面布局与窄屏结构 |
| `src/studio-controls.css` | 共用控件及历史视觉覆盖 |
| `src/editorial-studio.css` | 已确认的默认主题与历史组件适配；逐个将结构规则归还所属组件 |
| `src/neumorphic-theme.css` | 可选主题，以 `data-theme="neumorphic"` 限定 |
| `src/motion/motion.css`、`tokens.ts` | 动效类、时序与减少动态效果策略 |
| `src/components/editorial/editorial-assets.css` | 字母、折页进度与能力刻度尺的唯一资产样式来源 |
| `src/components/editorial/editorial-prototype.css` | 独立样例的布局与控件，不复制共享资产基础规则 |
| `src/video-learning.css`、`src/components/progress/progress.css` | 对应业务页面和适配组件的样式 |
| `src/pages/learning-workbench.css` | 学习计划与进度页的排版、词条列表、编辑弹窗和统计区布局；`LearningWorkbench.tsx` 提供弹窗焦点管理与键盘标签切换 |
| `src/components/progress/practice-progress-frame.css` | 练习四周轨道的布局、窄屏留白与三维场景降级；`cube/scene.ts` 和 `cube/shaders.ts` 负责共享相机、地面、接触阴影和翻滚 |
| `src/pages/learning-continuity.css` | 首页与学习进度页的纸张排版和字母舞台，受 `.learning-continuity` 限定 |
| `src/pages/practice-continuity.css` | 练习纸面、题目排版和计分侧栏，受 `.practice-continuity` 限定 |
| `src/components/word-card-continuity.css` | 词卡纸面、脊线、页眉与内容布局，受 `.word-card-continuity` 限定 |

审查视觉变更时，对照 `docs/design/visual-direction-interview.md` 和样例，检查默认及可选主题、正文与 portal、普通及反馈状态是否一致。用户操作和布局验收见 `docs/agents/ui-verification.md`。字体、间距和构图的审美判断仍由样例与人工截图审查完成。

## 数据与外部服务

- `work/` 只保存运行时数据，默认不进入 Git。
- SenseNova、MiMo、Wikimedia 与 Free Dictionary 均为可选集成；没有 API key 时，基础词条、学习集、统计和离线练习仍可运行。
- 试卷原文件、解析中间产物与音频缓存不随仓库发布。使用者应自行确认下载材料的版权和使用范围。

## macOS 桌面端

`desktop/main.cjs` 管理 Electron 窗口、原生文件选择、更新和后端生命周期；沙箱页面通过 `desktop/preload.cjs` 的有限接口操作本地数据。正式版页面来自稳定的 `vocab://app` 地址，由主进程转发到随机本机端口，避免每次启动更换页面来源后丢失界面偏好。后端要求每次启动独立的令牌，桌面模式不注册账户与同步路由。

`desktop/backend.py` 提供本地服务和数据操作入口；`desktop/data.py` 负责 SQLite 快照、身份归并、材料复制、备份校验与目录替换。正式版通过 PyInstaller 携带 Python 运行时，`desktop/native/DocumentTool.swift` 提供 macOS PDF 与 OCR 能力。`api/config.py` 将只读种子资源和可写学习数据分开。

本机 Web 启动入口 `scripts/local_web.py` 可读取 `work/local-profile.json`，将 Web 服务显式连接到同一桌面资料，普通 Web 项目和显式指定数据目录的测试继续独立运行。共用模式通过 `VOCAB_LOCAL_PROFILE` 指定单一本地身份并禁用账户路由；`api/local_profile.py` 用跨进程文件锁协调服务与目录替换，第二个服务不会重置首个服务正在处理的后台任务。两端分别启动 FastAPI，以 SQLite 事务读写同一数据库；客户端重新读取时获取最新状态。

桌面首版范围见 [产品说明](product/desktop-app.md)，启动和发布命令见 [桌面开发说明](../desktop/README.md)。数据导入及备份包含动态添加的用户材料；安装包只包含代码、运行时和公开种子数据。

## 手机安装应用

`mobile/` 通过 Capacitor 提供独立的 Android 与 iOS 工程，与根目录的 SwiftUI `ios/` 原型分开。`mobile/main.ts` 先启动本机学习运行时，再载入共享的 React 入口。`mobile/runtime/client.ts` 将同源 `/api/` fetch 请求转为 worker 消息，其他请求沿用网络；`worker.ts` 载入随包携带的 Python、应用代码和公开种子资料，`bootstrap.py` 复用既有 FastAPI 路由、SQLite 和学习领域服务，不启动监听端口。原生客户端不启动浏览器 PWA 的缓存和延迟作答队列。

SQLite 与本机设置在应用私有目录保存。运行时按顺序执行本机学习操作，并在原生文件保存完成后返回响应；账户与同步请求使用独立队列，网络等待时允许继续学习。同步领域模块共用一套事件交换流程，由同步或异步传输驱动，在等待网络前提交 SQLite 事务，只确认已上传的事件编号。运行时按捕获顺序保存快照；`profileDelta.ts` 在 worker 中按 16 KB 块比较内容哈希，导出文件增加、删除、长度变化和修改块；`profileJournal.ts` 写入不可变的数据记录后，交替提交两份清单，保留两个已提交版本依赖的文件。读取验证完整链和恢复后的内容哈希，失败尝试上一完整版本，读取错误不当作空资料。`profileStore.ts` 负责旧版双份 JSON 快照的读取兼容。增量累积到数量或体积上限时，相对于同一基础资料合并变更块，只有两个提交清单都不再引用的旧记录才清理。`LocalMedia.tsx` 与 `mediaResource.ts` 将本机 API 音视频响应转为页面可播放的 Blob。Supabase 继续使用现有账户和结果事件协议，只把项目地址及 publishable 公开密钥随包携带。构建、平台限制与验证说明见 [mobile/README.md](../mobile/README.md)。
