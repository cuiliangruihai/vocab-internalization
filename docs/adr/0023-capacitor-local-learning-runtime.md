# 手机安装应用复用 React 与本机 Python 学习逻辑

2026-10-21 用户确认用 Capacitor 提供 Android 和 iOS 客户端，并明确要求手机独立保存词库、出题和安排复习，联网主要用于同步。这更新了 [ADR-0020](0020-installable-pwa-first-mobile-client.md) 的 PWA 优先交付方向；PWA 仍保留，现有 SwiftUI 样例仍是原型。

客户端随包携带 React 页面、公开种子资料、Pyodide 与依赖，在专用 Web Worker 中运行现有 Python 学习 API 和 SQLite。这样可以复用计分、学习日、排程和同步事件规则，避免另写一套手机学习领域逻辑。页面请求通过本机调用边界进入 Python，不启动 HTTP 服务，也不要求用户配置后端地址。Python 的同步网络调用通过 worker 中的 HTTPS 传输连接可选在线服务。

每次本机操作完成后，将资料快照保存至应用私有文件目录，再向页面确认成功；交替保存带校验值的两份快照，避免写入中断覆盖上一份有效资料。浏览器验收使用独立 IndexedDB 存储模拟资料重开，不代替原生文件存储验收。安装包体积、首开时间和 WebView 的 WebAssembly/worker 行为需要在目标手机验收；依赖桌面 subprocess 或 Python 线程的 OCR、试卷解析和本机 Whisper 不属于已经迁移完成的手机能力。
