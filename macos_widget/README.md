# macOS 词汇进度小组件

这是独立于 Flutter 客户端的 SwiftUI + WidgetKit 实现。菜单栏助手每分钟检查本机 Web/API，并把最近一次有效的词汇书进度写入 App Group；WidgetKit 小组件只读取共享快照。

## 本地运行

先在项目根目录启动 Web 和 API：

```bash
npm run dev
python -m uvicorn api.main:app --host 127.0.0.1 --port 5174
```

然后打开 `VocabWidget.xcodeproj`，选择 `VocabWidgetHelper` scheme 并运行。

默认地址：

- Web：`http://127.0.0.1:5173/`
- API 健康检查：`http://127.0.0.1:5174/api/health`
- 词汇数据：`http://127.0.0.1:5174/api/wordbook`

## App Group 与签名

Widget 和菜单栏助手必须使用同一个 App Group：

```text
group.com.vocabinternalization.app
```

在 Xcode 的两个 target 中选择自己的 Apple Developer Team，并在 Signing & Capabilities 中添加这个 App Group。未签名构建可以验证编译，但没有有效 App Group 时无法让助手和小组件共享运行时数据。

构建验证命令：

```bash
xcodebuild -project VocabWidget.xcodeproj \
  -scheme VocabWidgetHelper \
  -configuration Debug \
  -destination 'platform=macOS' \
  build

xcodebuild test -project VocabWidget.xcodeproj \
  -scheme VocabWidgetHelper \
  -destination 'platform=macOS'
```

安装助手后，在 macOS 桌面编辑小组件并添加“词汇进度”。
