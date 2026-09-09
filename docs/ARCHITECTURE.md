# 架构说明

词汇内化目前以本地优先的 Web 工作台为开源主线：React 负责交互，FastAPI 负责业务接口，SQLite 保存学习数据与任务状态。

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
| `api/routers/` | HTTP 路由与请求校验 |
| `api/services/` | 词条、练习、阅读、试卷、卡组与 AI 集成业务逻辑 |
| `api/tests/` | API 与领域服务测试 |
| `data/` | 可公开分发的基础词表 |
| `docs/assets/screenshots/` | README 功能验收截图 |
| `macos_widget/` | 可选的 macOS WidgetKit 扩展 |

## 数据与外部服务

- `work/` 只保存运行时数据，默认不进入 Git。
- SenseNova、MiMo、Wikimedia 与 Free Dictionary 均为可选集成；没有 API key 时，基础词条、卡组、统计和离线练习仍可运行。
- 试卷原文件、解析中间产物与音频缓存不随仓库发布。使用者应自行确认下载材料的版权和使用范围。
