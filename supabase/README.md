# Supabase 同步配置

这里配置云端账户和同步事件传输。Mac 与在线网页现已接入邮箱登录、首次同步预览和确认、学习事件增量上传/下载及本机队列重试。首次登录不会自动上传：需要用户先查看预览并确认。Capacitor 手机客户端已接入相同协议，本机独立保存资料和运行学习逻辑，见 [手机客户端](../mobile/README.md)。

当前范围是学习进度同步。公共词库、标准释义、课程正文和音视频、PDF 等资料不按账户上传；各端通过公共内容标识和哈希引用关联进度。个人新增词条正文、释义和备注不上传，其进度无法匹配公共词库时保留在本机，见[同步范围](../docs/product/cross-device-sync.md#同步范围)。

## 当前项目

- 项目：`learn-english`，项目标识 `ucpsxyprmbgmssquxwks`。
- [管理页面](https://supabase.com/dashboard/project/ucpsxyprmbgmssquxwks)。免费计划，东京区域 `ap-northeast-1`。
- 登录方式：邮箱和密码，邮箱确认保持启用。真实同步验收使用专用测试账户，未上传个人学习记录。
- 开发环境的 Site URL 已设为 `http://127.0.0.1:5173`；面向公网开放注册前仍需配置正式网页域名、回跳地址与自定义 SMTP。
- 创建时启用 Data API 和自动 RLS，关闭新表的自动公开授权。
- `20261019060000_sync_transport.sql` 已通过 SQL Editor 安装，数据库事务测试通过。本次没有上传个人学习记录。

项目标识用于定位部署，不是访问凭据。公开应用密钥保存在本机 `.env`，不写入仓库；应用不需要管理员密钥。

数据库初始化密码另存于本机 `work/sync-setup/database-password`，文件仅当前系统用户可读写，不进入 Git。

## 检查连接

在项目根目录的 `.env` 中配置：

```dotenv
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

如果本地 Web 和桌面使用共用学习目录，其 `.env` 也需要配置这两项。本次已配置项目 `.env` 和当前共用目录的 `.env`，保留其他服务设置。

```sh
python -m scripts.sync_doctor
```

该命令检查同步协议、邮箱登录和匿名访问限制，不修改云端数据。公开密钥只能标识应用；上传和下载仍需要学习者登录后获得的个人访问令牌。

初始配置阶段验证（2026-10-19）：真实 Supabase 连接、邮箱登录开关和匿名访问限制检查通过；当时 `npm test` 269 项通过，`python -m ruff check api` 通过，固定快照 Web 验收 108 项通过（含生产构建、UI 静态检查和 Playwright）。该阶段只验证了服务配置，没有创建真实学习者账户或上传本机学习记录。2026-10-21 已另外使用隔离测试账户完成真实 HTTPS 双向同步、离线续传、课程进度与账户隔离验收；Android 和 iOS 模拟器的上传结果也由独立资料回读核对，未使用个人学习资料。当前后端 pytest 测试集规模已扩展至 450 项（可用 `npm run test:api:fast` 运行）。

## 新环境安装

1. 创建独立 Supabase 项目，启用 Data API，保留邮箱登录。
2. 在 SQL Editor 执行 `migrations/20261019060000_sync_transport.sql` 一次。迁移会创建新表，不能在已安装环境直接重跑。
3. 执行 `tests/sync_transport.sql`。测试临时创建两个虚拟用户及事件，在同一事务中验证后回滚，不发送邮件，不留下测试资料。
4. 配置公开连接参数并运行 `python -m scripts.sync_doctor`。

本次采用 SQL Editor 安装，没有登记 Supabase CLI 的迁移历史。后续切换到 CLI 时，先链接正确项目，并将此版本标为已应用，再推送后续迁移，避免重复建表。参见[迁移修复命令](https://supabase.com/docs/reference/cli/supabase-migration-repair)。

## 传输约定

- `learning_sync_protocol()` 可匿名读取协议版本，不返回学习数据。
- `learning_sync_push(events)` 只允许登录用户调用，最多 100 条事件。账户归属由服务端从访问令牌取得，客户端不能指定其他账户。相同事件 ID 和内容重复上传会返回原确认；重复 ID 携带不同内容会被拒绝，批次任一事件失败则整批回滚。
- `learning_sync_pull(after_sequence, page_size)` 返回当前账户的增量事件、下一页游标和 `has_more`。序号以十进制字符串传输，避免 JavaScript 大整数精度损失。客户端必须先在本地事务中应用整页，再保存该页游标。
- 上传确认不是下载游标。不能用刚上传的最大序号跳过另一台设备尚未拉取的事件。
- 写入按账户使用事务锁排序，避免分配序号和提交先后不同导致漏读。客户端没有直接插入、修改或删除事件流的权限。
- 此表负责事件传输，学习领域的合并、计分与排程由各端共享的 `api/services/learning_sync.py` 等模块处理。不能直接将客户端传来的能力分数视为最终进度。

## 尚待接入

手机账户会话、学习事件同步、离线学习与安装资源已接入；正式设备验收范围见 [手机客户端](../mobile/README.md#验证)。上线公网网页前，需要设置正式 Site URL、确认邮件回跳地址，并检查邮件发送服务。Supabase 默认邮件服务有收件人和频率限制，面向其他学习者开放注册前配置自己的 SMTP。见[邮件服务说明](https://supabase.com/docs/guides/auth/auth-smtp)。
