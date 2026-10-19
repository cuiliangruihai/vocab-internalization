# PWA 离线与跨设备同步厂商方案调研

- 调研日期：2026-10-19
- 范围：面向现有 React/Vite + FastAPI + 本地 SQLite 学习产品的可安装 PWA、离线练习和跨设备学习进度同步
- 比较对象：Firebase Cloud Firestore、AWS Amplify DataStore / AppSync、PowerSync；以项目已经配置的 Supabase 账户与事件传输为基线
- 方法：只采用产品厂商或项目一手资料；将厂商能力事实与本项目适配判断分开

## 结论

Firestore 和 Amplify DataStore 把离线读写及云端同步封装在客户端 SDK 中。PowerSync 在浏览器内提供 SQLite、数据传输和写入队列，业务冲突仍由应用后端处理。三者都会影响云端数据模型和写入路径。

对本项目，继续使用 Supabase 事件传输并为 PWA 增加浏览器本地队列，最符合已确认的"逐条合并学习结果事件"要求。云端已提供带幂等键的事件上传、按游标拉取和用户隔离；Mac 与在线网页已通过本机 FastAPI/SQLite 接入登录、自动推拉和事件应用。手机 PWA 的登录接入、浏览器离线队列和本地事件应用仍未实现。[同步规格](../product/cross-device-sync.md) · [Supabase 配置说明](../../supabase/README.md) · [传输迁移](../../supabase/migrations/20261019060000_sync_transport.sql)

若后续离线数据量、跨表查询或本地数据响应性令自建 IndexedDB 层难以维护，PowerSync 是最值得做短期验证的替代组件。它不取代 PWA Service Worker，也不自动实现学习领域的事件去重、计分和排程。Firebase 适合愿意把云端数据模型迁至文档数据库的产品；Amplify DataStore 当前仍可查到 Web 离线同步文档，但其所在文档代际及 2026 年的迁移指南值得先向 AWS 核实，不建议仅凭旧教程开始新架构。以上选型判断是根据官方能力与本仓库现状作出的推断。

## 方案概览

| 方案 | Web/PWA 离线能力 | 冲突与合并 | 与当前 Supabase / FastAPI / SQLite 的适配 | 主要代价 |
| --- | --- | --- | --- | --- |
| Supabase（基线） | Auth、Postgres/RPC；Mac 和在线网页已有本机 SQLite 队列，PWA 需要浏览器本地队列 | 现有事件 RPC 按事件 ID 去重；Python/SQLite 已应用远端事件，PWA 仍需本地应用逻辑 | 高，账户和云端事件表已配置；Mac/在线网页走 FastAPI，PWA 需接入浏览器运行时 | PWA 本地资料缓存、离线答题队列和跨端一致的事件应用逻辑尚需实现 |
| Firebase Firestore | Web SDK 可缓存已访问文档并离线读写；Web 持久缓存需显式启用 | 同一文档多次写入为最后写入获胜；交易离线失败 | 低，需迁移到 Firestore，或建设 Supabase/Firebase 与 FastAPI 间的桥接 | 文档数据模型、安全规则与现有 SQL/领域逻辑的双重维护 |
| Amplify DataStore + AppSync | IndexedDB/SQLite 本地存储、离线变更队列和恢复后同步 | 版本检测；Auto Merge、乐观并发或 Lambda；合并受数据类型规则约束 | 中低，示例云端通常是 AppSync + DynamoDB；现有 Python 逻辑要改造或桥接 | GraphQL 模型生成、AWS 后端和代码代际选择；DataStore 生命周期需核实 |
| PowerSync + Supabase | Web SDK 在浏览器中运行 SQLite；按 Sync Streams 缓存选定数据并离线排队写入 | 服务端权威，业务后端定义冲突规则；默认可按字段最后写入获胜 | 中高，官方提供 Supabase 集成；仍需部署服务、配置 Postgres 复制和上传连接器 | 学习事件应用逻辑不由 PowerSync 完成；复制权限、WAL 和服务运营需验证 |

## 1. Firebase Cloud Firestore

### 厂商资料确认的能力

Cloud Firestore SDK 可缓存应用正在使用的文档。启用离线持久化后，客户端可离线读写并查询缓存；联网恢复后由 SDK 同步本地变更。同一文档有多次离线写入时，规则是最后写入获胜。[Firestore 离线访问](https://firebase.google.com/docs/firestore/manage-data/enable-offline)

Web 端持久化默认关闭，须在初始化时启用；官方当前列出的浏览器支持为 Chrome、Safari 和 Firefox。缓存不会在会话之间自动清除，因此账户切换或共享设备需设计本地数据清除流程。离线查询只对已缓存文档运行；若集合没有缓存数据，查询会返回空结果。Firestore 客户端事务离线时会失败，尽管普通写入可进入离线同步流程。[Firestore 离线访问](https://firebase.google.com/docs/firestore/manage-data/enable-offline) · [Firestore 事务和批量写入](https://firebase.google.com/docs/firestore/manage-data/transactions)

### 对本项目的含义（推断）

Firestore 能减少 PWA 离线读取和写入队列的通用实现量，但它处理的是文档同步，并不理解"练习结果事件"的业务语义。若学习记录被建模成一份可变进度文档，同一学习项在两台设备上的并行更新会落入 last-write-wins；若每个结果以稳定 `event_id` 存成独立不可变文档，则能保留并行事件，之后仍须自行去重、应用判分和排程规则。

采用 Firestore 通常意味着把云端同步模型从当前 Supabase/Postgres 事件表迁出，或维护一个把 Firestore 与 Supabase/FastAPI 连接起来的适配层。后者会新增两个云端状态源及身份映射。现有 Mac/FastAPI/SQLite 领域逻辑也不会因接入 Firestore 自动获得兼容性。Firestore 离线缓存不能代替 PWA Service Worker 对页面资源和应用壳的缓存。

因此，如果产品确定要以 Firestore 为主要云端数据存储，它值得进一步评估；若继续使用已经配置的 Supabase 账户和事件协议，单独引入 Firestore 的收益不足以抵消双系统同步成本。

## 2. AWS Amplify DataStore 与 AppSync

### 厂商资料确认的能力

Amplify DataStore 的 Gen 1 文档描述了本地优先数据仓库：从 GraphQL schema 生成客户端模型，SDK 将本地记录持久化，并在离线时排队变更、联网后通过 AppSync 同步。JavaScript 存储适配器包括 IndexedDB，其他客户端也有 SQLite 适配器。云端示例通过 AppSync、每个模型对应的 DynamoDB 表和 Delta Sync 表完成初次及增量同步。[DataStore 工作机制](https://docs.amplify.aws/gen1/javascript/build-a-backend/more-features/datastore/how-it-works/) · [React DataStore 配置](https://docs.amplify.aws/gen1/react/build-a-backend/more-features/datastore/set-up-datastore/)

AppSync 对象版本用于冲突检测。DataStore 默认 Auto Merge；官方说明其保留服务器端的标量字段值、合并非冲突字段，并按 GraphQL 字段类型处理集合。可选策略还包括乐观并发和自定义 Lambda。[DataStore 冲突解决](https://docs.amplify.aws/gen1/react/build-a-backend/more-features/datastore/conflict-resolution/) · [AppSync 冲突检测与解决](https://docs.aws.amazon.com/appsync/latest/devguide/conflict-detection-and-resolution.html)

资料代际需要留意：DataStore 页面位于 Amplify Gen 1 文档。AWS 的"从 DataStore 迁移"指南在 2026-05-01 更新，讲解将现有 Gen 1 DataStore 前端迁到 Apollo Client，再可选迁往 Gen 2；这份指南本身不是明确的停服通知，但说明 DataStore 与新项目默认路径之间存在需要确认的区别。[从 DataStore 迁移](https://docs.amplify.aws/gen1/javascript/build-a-backend/more-features/datastore/migrate-from-datastore/) · [Amplify Gen 2 数据建模](https://docs.amplify.aws/react/build-a-backend/data/data-modeling/)

AppSync 也能连接 Aurora PostgreSQL 等数据源；AWS 文档将其描述为 RDS Data API 和 AppSync resolver 的集成。该能力与 Amplify DataStore 自动生成的 AppSync + DynamoDB/Delta Sync 路径不是同一件事，不能据此假定 DataStore 可以直接复用任意现有 PostgreSQL/FastAPI 后端。[AppSync 数据源](https://docs.aws.amazon.com/appsync/latest/devguide/attaching-a-data-source.html) · [AppSync 与 Aurora PostgreSQL](https://docs.aws.amazon.com/appsync/latest/devguide/aurora-serverless-tutorial-js.html)

### 对本项目的含义（推断）

DataStore 可为 React Web 提供可复用的离线模型层，技术上适用于 SPA；但要使用默认云端同步，项目需要按 GraphQL 模型和 AppSync 的变更协议组织数据。Auto Merge 面向对象/字段版本协调，不会自动保证每次练习结果都作为可审计、可去重的独立事件，也不会自动运行现有 Python 的学习计分和复习排程逻辑。

若保持 FastAPI 和本地 SQLite 为 Mac 的领域实现，就需要把同样的业务校验与 reducer 搬入 AWS Lambda/resolver，或让 AppSync 变成另一个服务入口并维护兼容 API。对于当前已配置 Supabase 事件传输的路线，这会是明显的架构迁移。AWS Gen 1 DataStore 的当前支持、推荐代际和新项目适用性应先向 AWS 核实；官方迁移文档的存在足以把它列为选型风险，但不足以断言它已经弃用。

## 3. PowerSync

### 厂商资料确认的能力

PowerSync JavaScript/Web SDK 当前状态列为 GA，支持 React 等 SPA，并在浏览器内运行 SQLite。客户端按 Sync Streams 只下载指定数据子集；下载资料保存在本地 SQLite，离线仍可查询。Web 存储使用 IndexedDB 或 OPFS 虚拟文件系统；官方平台表列出 Chrome、Firefox 和 Safari 支持，具体多标签和私密浏览限制取决于所选文件系统。[JavaScript Web SDK](https://docs.powersync.com/client-sdks/reference/javascript-web) · [平台兼容性](https://docs.powersync.com/resources/supported-platforms) · [功能状态](https://docs.powersync.com/resources/feature-status)

客户端对 PowerSync 表的每次写入会在本地事务中同时更新数据并加入上传队列；联网后通过应用提供的 `uploadData()` 连接器上传，SDK 在失败时重试。上传端需要同步地把变更写入源数据库；PowerSync 文档建议仅对暂时性错误返回失败。验证失败和业务冲突若以错误状态码阻断队列会卡住后续写入，需要以成功响应返回冲突结果并在应用层呈现或另行同步。[客户端后端连接器](https://docs.powersync.com/configuration/app-backend/client-side-integration) · [提交客户端变更](https://docs.powersync.com/handling-writes/writing-client-changes) · [处理写入错误](https://docs.powersync.com/handling-writes/handling-write-validation-errors)

PowerSync 明确把冲突处理留给业务后端。客户端保存有序 CRUD 操作，服务端应用后再由订阅同步回客户端；默认实现常见行为是逐字段最后写入获胜，删除可优先于后续更新。操作包含客户端递增 ID，后端可据此幂等去重；也可实现项目自定义的冲突合并。[处理更新冲突](https://docs.powersync.com/handling-writes/handling-update-conflicts)

PowerSync 官方有 Supabase 集成：Postgres 通过逻辑复制和 publication 将变更流送至 PowerSync；Sync Streams 按 Supabase 身份过滤下载内容，客户端写入可经 Supabase JS 传回。其 Supabase 指南建议复制用户具备 REPLICATION/BYPASSRLS 及被复制表的 SELECT 权限，因此需严格限制 publication 和可复制表；下载过滤由 Sync Streams 实现，Postgres 写入授权仍由 RLS 负责。[Supabase + PowerSync](https://docs.powersync.com/integrations/supabase/guide) · [RLS 与 Sync Streams](https://docs.powersync.com/integrations/supabase/rls-and-sync-streams)

Supabase 集成页面另有一则当前运维说明：PowerSync 正在调查 Supabase 逻辑复制在闲置实例上 WAL 增长过大的情况，并给出限制 WAL 大小的临时建议。应用该方案前应在目标 Supabase 计划和区域上复核这一问题及官方最新指引。[Supabase + PowerSync 运维提示](https://docs.powersync.com/integrations/supabase/guide)

### 对本项目的含义（推断）

PowerSync 与当前 Supabase/Postgres 最接近，不要求把 PWA 改成 Flutter 或原生应用。它可把 Supabase Postgres 中的选定数据流放进 PWA 本地 SQLite，并为本地写入提供事务队列。要通过 PowerSync 下载今日计划或练习内容，这些记录必须存在于其 Postgres 源库；浏览器也可以继续用 Service Worker 缓存独立发布的公共学习资料。现有 Python/FastAPI 写入路径可以作为自定义上传 API 的一部分，但上传成功前必须同步提交到 PowerSync 的源 PostgreSQL；若写入只改 Mac 的 SQLite，PowerSync 不会自动收到。

项目当前同步表是追加式 `learning_sync_events`，上传走 `learning_sync_push()` RPC，按 `(user_id, event_id)` 去重；它不是供浏览器直接 PATCH/DELETE 的普通 CRUD 进度表。[同步迁移](../../supabase/migrations/20261019060000_sync_transport.sql) PowerSync 的上传连接器可调用自定义 API，并要求 API 同步完成对源数据库的写入。一个可验证的做法是把答题事件作为本地新行排队，连接器将其批量转成现有 RPC 请求，再用受用户过滤的 Sync Stream 拉回云端事件。项目表以 `sequence` 为主键、`event_id` 为唯一键；PowerSync 要求客户端行有单一文本 `id`，并允许 Sync Stream 将其他字段别名为 `id`。因此可试验用 `event_id` 作为客户端行 ID，同时保留 `sequence` 排序。仍需确认 RPC 重试、上传确认和远端回流不会产生重复行；PWA 侧的事件应用逻辑也仍需实现。PowerSync 的默认字段合并不是学习结果合并策略。[PowerSync Client ID](https://docs.powersync.com/sync/advanced/client-id) · [客户端后端连接器](https://docs.powersync.com/configuration/app-backend/client-side-integration) · [客户端写入](https://docs.powersync.com/handling-writes/writing-client-changes)

另一个选型成本是同步服务部署及 Postgres 复制权限，不只是增加一个 npm 包。当前事件表以 `sequence` 为主键、`event_id` 为唯一键；试验时要验证如何把稳定事件 ID 映射成客户端记录 ID，同时保留序号作为增量顺序。若目标仅是缓存今日计划并可靠保存少量离线作答，PowerSync 的本地 SQL 和服务端增量复制层可能超出首版需要；若计划让多个客户端直接查询大量离线领域表，它的价值会增加。

## 4. Supabase 基线与本项目现状

Supabase 官方提供 React 与 `supabase-js` 的 Auth 接入示例；Postgres 函数可通过客户端 `rpc()` 调用；RLS 可把用户身份映射到数据库行级访问规则。[React Auth 快速开始](https://supabase.com/docs/guides/auth/quickstarts/react) · [JavaScript RPC](https://supabase.com/docs/reference/javascript/rpc) · [Postgres RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

本仓库已选择邮箱/密码 Supabase Auth，并配置 Postgres 事件传输 RPC。Mac 与在线网页已有登录会话、首次同步预览确认、自动推拉和基于本机 SQLite 的事件应用，调用入口为 `/api/sync`。手机 PWA 尚未接入账户会话和云端 RPC，也没有浏览器本地离线队列或事件应用层；需要避免把 `/api/sync` 的本机 SQLite 状态误当成 PWA 的持久本地库。[Supabase 配置说明](../../supabase/README.md) · [跨设备同步规格](../product/cross-device-sync.md) · [`sync_cloud.py`](../../api/services/sync_cloud.py) · [`syncRuntime.ts`](../../src/lib/syncRuntime.ts)

Supabase Realtime 能向在线订阅者推送数据库变化，适合界面实时刷新；官方文档把它描述为数据库变化订阅。它没有替代本项目需要的持久离线作答队列和重新连接后的游标增量拉取。当前项目已有的 RPC 事件表比单独依赖 Realtime 更贴近断网重试、事件去重和首次历史合并要求。[订阅数据库变化](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes)

## 对已确认产品决策的技术映射

首版继续采用 React/Vite 做可安装 PWA，Supabase 保持账户和云端事件协议。Service Worker 缓存应用文件和已选练习资料；IndexedDB 保存离线结果事件。联网后，PWA 按幂等事件 ID 调用现有 push RPC，再按独立 pull 游标拉取其他设备事件。PWA 还需把事件应用到自己的浏览器数据层，并确保与现有 Python 规则一致。该路径承接已确认的"预览后合并"、"逐条去重"和"不覆盖整份进度"行为。此为基于现状的建议，不是新增产品决策。[MDN: Service Workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers) · [MDN: IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB)

若 PWA 原型证明浏览器端需要丰富 SQL 查询、多个关系表全量离线和跨屏响应式查询，再对 PowerSync 进行小型验证；验证范围应只覆盖一个今日计划数据流、一条离线答题事件、Supabase RPC 上传和另一设备拉回。不要直接以厂商 Todo CRUD 样例代替学习事件规格。

## 仍需在实现或试验中核实

1. 当前学习结果事件的完整种类、字段版本、公共学习内容的稳定 ID，以及 Mac/FastAPI 与 PWA 对事件应用规则的共享方式。
2. 离线资料要缓存的上限和过期策略；iOS Safari 主屏幕 PWA 的存储驱逐、私密浏览、离线启动和更新体验，需真机验收。
3. PowerSync 与现有 `learning_sync_events`/RPC 的精确接法，优先验证将 `event_id` 别名为客户端 `id` 的方案、RPC 幂等确认、用户登出后的本地数据清理、复制 publication 的最小表范围，以及 Supabase 当前 WAL 配置影响。
4. 若重新考虑 Amplify，向 AWS 确认 Gen 1 DataStore 的新项目支持预期和当前建议的离线同步替代路径。
5. Firebase 采用前先决定是否迁移 Supabase 账户/事件表，避免在同一学习进度上同时维护两套云端事实来源。

## 来源

- Firebase, [Access data offline](https://firebase.google.com/docs/firestore/manage-data/enable-offline)
- Firebase, [Transactions and batched writes](https://firebase.google.com/docs/firestore/manage-data/transactions)
- Firebase, [Cloud Firestore data model](https://firebase.google.com/docs/firestore/data-model)
- AWS Amplify, [How DataStore works](https://docs.amplify.aws/gen1/javascript/build-a-backend/more-features/datastore/how-it-works/)
- AWS Amplify, [Set up DataStore for React](https://docs.amplify.aws/gen1/react/build-a-backend/more-features/datastore/set-up-datastore/)
- AWS Amplify, [DataStore conflict resolution](https://docs.amplify.aws/gen1/react/build-a-backend/more-features/datastore/conflict-resolution/)
- AWS Amplify, [Migrate from DataStore](https://docs.amplify.aws/gen1/javascript/build-a-backend/more-features/datastore/migrate-from-datastore/)
- AWS AppSync, [Conflict detection and resolution](https://docs.aws.amazon.com/appsync/latest/devguide/conflict-detection-and-resolution.html)
- AWS AppSync, [Attaching a data source](https://docs.aws.amazon.com/appsync/latest/devguide/attaching-a-data-source.html)
- PowerSync, [JavaScript Web SDK](https://docs.powersync.com/client-sdks/reference/javascript-web)
- PowerSync, [Client ID](https://docs.powersync.com/sync/advanced/client-id)
- PowerSync, [Supported platforms](https://docs.powersync.com/resources/supported-platforms)
- PowerSync, [Feature status](https://docs.powersync.com/resources/feature-status)
- PowerSync, [Client-side backend integration](https://docs.powersync.com/configuration/app-backend/client-side-integration)
- PowerSync, [Writing client changes](https://docs.powersync.com/handling-writes/writing-client-changes)
- PowerSync, [Handling update conflicts](https://docs.powersync.com/handling-writes/handling-update-conflicts)
- PowerSync, [Supabase integration](https://docs.powersync.com/integrations/supabase/guide)
- PowerSync, [RLS and Sync Streams](https://docs.powersync.com/integrations/supabase/rls-and-sync-streams)
- Supabase, [React Auth quickstart](https://supabase.com/docs/guides/auth/quickstarts/react)
- Supabase, [JavaScript RPC](https://supabase.com/docs/reference/javascript/rpc)
- Supabase, [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- Supabase, [Subscribe to database changes](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes)
- MDN, [Using Service Workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)
- MDN, [Using IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB)
