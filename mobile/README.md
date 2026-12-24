# 手机客户端

Android 与 iOS 使用 Capacitor 复用现有 React 页面，在手机本机运行学习逻辑和 SQLite。无需外部 FastAPI 地址，也无需保持电脑开机。既有 PWA 和根目录 `ios/` 中的 SwiftUI 原型继续保留。

## 构建

需要 Node 22.12+。iOS 使用 Xcode 26+ 和 Swift Package Manager；Android 使用 JDK 21 与 API 36 SDK。版本要求来自 [Capacitor 环境说明](https://capacitorjs.com/docs/getting-started/environment-setup)。

```sh
npm ci
npm run mobile:sync
npm run mobile:android
npm run mobile:ios
```

`mobile:build` 构建共享页面、校验并打包 Pyodide 依赖、Python API 源码及 `data/` 根目录的 JSON/TXT 公开种子资料。构建期需要网络取得固定版本依赖；运行期不从 CDN 下载解释器或 Python 包。依赖 wheel 按 Pyodide lockfile 或 `runtime/wheels.json` 的 SHA-256 验证。第三方词表来源及许可边界沿用根目录 README；不携带用户数据库、缓存录音、下载试卷或 `.env`。

`work/mobile/web/` 是完整离线客户端资源，`mobile/android/` 和 `mobile/ios/` 是原生工程。不要把生成的 web 资源、Gradle 缓存、Xcode 用户状态、签名文件及本机资料提交到仓库。

Android 调试包：

```sh
cd mobile/android
./gradlew assembleDebug
```

SDK 可通过 `ANDROID_HOME` 或本机的 `mobile/android/local.properties` 指定。APK 在 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。它是开发测试包；正式上架需另外配置签名和版本。

iOS 模拟器构建：

```sh
xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath work/mobile/ios-build CODE_SIGNING_ALLOWED=NO build
```

真机安装和发布需要在 Xcode 选择自己的开发团队并配置签名。

## 本机学习与同步

词库、计划、课程练习、作答、计分和复习时间由现有 Python 代码在 worker 内执行。每次调用保存 SQLite 与本机设置后才向页面返回。原生应用在私有文件目录保存带校验值的基础快照和变更数据块，交替写入两份提交清单；每次答题通常只保存 SQLite 中变化的块，累积到上限后合并变更块，继续复用未变的基础资料。重开时先校验并恢复最近一份完整提交，升级会读取旧版双份 JSON 快照，不会删除已有学习进度。存储读取失败时不会用空数据库覆盖原文件，写入失败后停止接受后续答案。卸载应用仍会删除手机资料。

联网主要用于现有 Supabase 学习结果同步。账户和同步请求异步等待 HTTPS，不占用本机学习操作队列；网络等待期间提交的答案先保存到手机，再由后续上传批次发送。同步每次只确认服务端明确接收的事件编号。构建时从根目录 `.env` 的 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY` 读取公开配置，也可以用 `MOBILE_SUPABASE_URL`、`MOBILE_SUPABASE_PUBLISHABLE_KEY` 覆盖。不打包 service_role、secret 或其他环境变量。未配置时，本机学习照常可用，账户同步显示未配置。首次同步仍需在设置中预览并确认；进度同步不等于个人词库或媒体文件备份。

单词发音优先使用本机已有录音；没有录音时使用系统已安装的英语声音，页面注明“设备语音（合成）”，无需 AI 密钥。关闭词卡、切换题目或应用退到后台时停止播放。没有本地英语声音时显示下载指引，不选择其他语言或需要联网的声音。设备语音由 `@capacitor-community/text-to-speech`（MIT）调用系统引擎，不保存为录音文件。

iOS 的刘海和底部手势区由共享 CSS 留白，原生 `contentInset` 设为 `never`，避免聚焦输入框后重复增加边距。`@capacitor/keyboard` 使用原生 WebView 缩放，使软件键盘显示时仍能滚动表单并保留顶栏，同时保留键盘上的上一项、下一项和完成工具栏。

随包的离线词典提供全部内置词书和常用词的中文释义，未配置 AI 也能查词并开始词义练习。资料来源和 MIT 许可证可在设置中查看。已有释义、已保存资料和本地课程可离线使用；尚未缓存的录音、额外 AI 例句和词典外表达的查询仍可能需要网络。基于桌面命令行程序的 OCR/PDF 解析和本机 Whisper 转录仍需独立适配，不能据此认为所有桌面功能已迁移完成。

## 验证

```sh
npm run mobile:build
npm run mobile:test
npm run mobile:test:ui
npm run verify:web:frozen
```

`mobile:test` 使用实际 WebAssembly Python/SQLite 验证本机词汇练习、课程判题、复习排程、重复提交和学习日边界，并验证文件写入中断后的恢复。`mobile:test:ui` 使用生产构建、专用 worker 与独立 IndexedDB，阻断外部网络并拒绝任何逃逸到 HTTP 的 `/api` 请求，验证首开、答题、重开和共享 React 练习界面。浏览器模拟不证明原生 WebView、应用私有文件、音频播放或真机内存表现。

原生验收需检查断网首次打开、添加词条、出题作答、强制关闭重开、04:00 跨日复习、存储不足提示、后台恢复、升级保留资料，以及两台真实设备的登录与同步。运行时或应用代码更新不能替换手机的 `/profile` 数据。

### 真实云端同步验收

默认测试不连接真实账户。要运行真实 Supabase 验收，先在已配置项目中准备专用、已确认邮箱的全新测试账户，把 `email`、`password` 写入被 Git 忽略的本机 JSON 文件；不要使用自己的学习账户。测试会向该账户写入虚构学习事件，同一账户不适合反复当作空白账户重跑。

```sh
MOBILE_LIVE_SYNC_CREDENTIALS="$PWD/work/mobile-live-sync/credentials.json" \
MOBILE_LIVE_SYNC_OTHER_CREDENTIALS="$PWD/work/mobile-live-sync/other-credentials.json" \
npx playwright test --config playwright.mobile.config.ts live-sync.spec.ts
```

第二份凭证属于另一个隔离账户，用于检查账户数据隔离和本机换绑拒绝；不设置时跳过这一部分。真实测试使用生产客户端、独立浏览器资料和真实 HTTPS Auth/RPC，未替换云端响应。覆盖离线结果重开恢复、双向传输、同词两端作答累计、课程卡计数与复习日期、重复同步、令牌续期、设置页首次同步确认，以及恢复网络后的自动上传。为避免保存密码或会话，测试关闭 trace，附件只保留脱敏的进度和计数。浏览器资料隔离仍不能代替原生文件系统与物理手机验收。

2026-10-21 实测已通过：Android Emulator 和 iOS Simulator 的真实 Supabase 双向同步、离线结果重启恢复与续传，并由另一份空白资料回读核对。浏览器真实云端用例另覆盖同词累计、课程进度、会话续期和账户隔离。测试账户、凭证和临时测试应用已清理；物理手机与邮件投递仍待验收。
