# macOS 桌面客户端采用 Electron 并复用本地 FastAPI

桌面首版面向 Apple Silicon Mac，沿用现有学习功能，首版离线使用，账户和跨设备进度同步留待后续。采用 Electron 复用 React 界面，随安装包携带 Python/FastAPI 后端与词书种子数据，由主进程管理后端生命周期；开发时连接 Vite 并保留 Python 自动重载，正式版从应用内资源加载界面。

选择 Electron 是为了使用统一的 Chromium 行为及现有 JavaScript 工具链，并复用已有 Python 领域逻辑。曾考虑 Tauri，但其 Rust、系统 WebView 和 Python sidecar 组合会增加目前项目的维护面；Electron 的代价是安装包和内存占用更大。

学习数据及可动态添加的材料保存在应用数据目录，独立于安装包。首次导入复制现有数据及关联文件，并把这位学习者的匿名和账户学习记录归入单一本地学习空间；来源文件保留。AI 服务配置单独迁入本机，即使跳过学习资料导入也执行。同一台 Mac 的 Web 项目可显式连接这一学习空间，两端服务可独立运行；该后续选择见[产品决定 D11](../product/desktop-app.md#决策记录)。

正式版通过项目 GitHub Releases 分发 DMG，并发布更新所需的 ZIP 与元数据。应用自动检查、下载更新，在退出重启或下次启动时应用。正式发布需要 Developer ID 签名和 Apple 公证；更新应用不得替换学习数据目录。
