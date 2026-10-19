# 混合阅读扩展

此目录包含免构建的 WebExtension 源码，支持 Zen Browser（Firefox 140 及以上）和 Ego Lite（Chrome 152 及以上）。Firefox 从源码目录加载。Ego Lite 需要先运行 `npm run extension:egolite`，再从生成目录加载。当前 Ego Lite 使用 Chrome 154。

## Ego Lite 开发加载

1. 启动学习系统 API：`npm run dev:api`，默认地址为 `http://127.0.0.1:5174`。
2. 运行 `npm run extension:egolite`，在 Ego Lite 打开 `chrome://extensions/`，启用“开发者模式”，选择“加载未打包的扩展程序”，并选择 `work/browser-extension-egolite/` 目录。
3. 在工具栏的扩展菜单中打开“混合阅读”，选择“连接本机现有学习数据”。
4. 打开要阅读的网站，在扩展面板中选择“开启混合阅读”。设置按主机名保存。

重新加载扩展后，刷新已经打开的网页。若移动了仓库目录，请在 `chrome://extensions/` 中移除旧项目并从新目录重新加载。

## 临时开发加载

在 Zen 开发期间可以临时载入扩展。关闭并重启 Zen 后，浏览器会移除临时扩展，工具栏入口也会消失；这不表示项目文件或本机词汇记录被删除。重新执行第 2 步，然后刷新已经打开的网页，即可恢复。本项目使用固定扩展 ID，重新载入后仍需检查本机连接和网站开关。

1. 启动学习系统 API：`npm run dev:api`，默认地址为 `http://127.0.0.1:5174`。
2. 在 Zen 打开 `about:debugging#/runtime/this-firefox`，选择“临时载入附加组件”，并选中本目录的 `manifest.json`。
3. 点工具栏扩展图标，选择“连接本机现有学习数据”。扩展会先确认本机 API 可用，再复用本机应用的匿名数据；首版不需要创建或切换账号。同一应用实例内的匿名数据没有账号隔离。
4. 在当前网站点“开启混合阅读”。扩展按主机名记住各站点的开关。

## 长期安装

长期使用需要安装 Mozilla 签名的 `.xpi`。可以不公开上架，采用非公开签名后自行安装。Mozilla 会收到扩展包用于签名，但扩展不会因此公开列在 AMO 上。每次发布新版都需要重新签名并安装更新。

1. 在 [AMO API 凭据页](https://addons.mozilla.org/en-US/developers/addon/api/key/) 登录并生成 API 凭据。项目只读取 `AMO_JWT_ISSUER` 和 `AMO_JWT_SECRET` 环境变量，不把凭据保存到仓库。
2. 在 macOS 的 zsh 终端里以隐藏输入方式设置凭据，然后签名：

   ```zsh
   read -s "AMO_JWT_ISSUER?AMO JWT issuer: "; echo
   read -s "AMO_JWT_SECRET?AMO JWT secret: "; echo
   export AMO_JWT_ISSUER AMO_JWT_SECRET
   npm run extension:sign
   unset AMO_JWT_ISSUER AMO_JWT_SECRET
   ```

3. 安装 `work/browser-extension-artifacts/` 中生成的 `.xpi`。Zen 的扩展管理器可从文件安装附加组件。

`npm run extension:package` 只在本地生成未签名包，不能作为长期安装包。`npm run extension:sign` 使用 Mozilla 的非公开签名通道；官方流程见 [签名与自分发说明](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/#sign-your-extension-for-self-distribution) 和 [自行分发扩展](https://extensionworkshop.com/documentation/publish/self-distribution/)。

翻译需要 macOS 26 或更新版本，使用 Apple Translation framework 在本机完成；页面句子不会发送给云端 AI 或翻译服务。API 首次收到翻译请求时会在 `work/browser-reading/` 编译并启动后台桥接程序，通过 `TranslationSession(installedSource:target:)` 创建系统翻译会话，无需保持翻译窗口打开。仅在语言包未安装时显示安装窗口和 macOS 下载提示；安装完成后窗口自动关闭，关闭安装窗口会取消当前翻译，之后可以重试。macOS 26.4 及更新版本显式使用 `lowLatency` 本地翻译模型。若 API 端口不同，可在扩展面板中更改；为确保访问的是本机现有学习数据，地址只接受 localhost 或回环 IP。

## 页面数据

混合阅读开启后，扩展会把网页中逐句可见的文字发送到本机 API，由本机 Apple Translation 处理；安装提示会声明 `websiteContent` 数据权限。API 地址只允许回环地址，因此页面文字不会发送到云端。扩展不发送网页 HTML 或链接地址；页面原文只在当前标签页的内容脚本内存中保留，用于恢复原文、失败重试和显示释义弹窗，不会写入扩展存储、学习项例句或 API 数据库。已填写表单值和可编辑内容不处理；空输入框的 placeholder 会按句翻译，按钮型输入的可见标签也会翻译。

Firefox 140 及以上版本会显示扩展内置的数据收集说明与授权提示。Ego Lite 使用 Chrome 152 及以上版本；构建命令会生成 Chromium 专用的 `service_worker` 清单，并移除 Firefox 专用的 `browser_specific_settings`。

扩展与本地 Web 应用使用同一份匿名学习数据。首版不提供账号注册或切换，也不把匿名数据称为账号隔离的个人空间；如果同一应用实例供多人使用，他们会共用这份匿名数据。

## 功能行为

- 英文页面保留英语句法，阅读掌握词项显示英文，其他目标词项显示中文。
- 中文页面转成英语句法框架，阅读掌握词项显示英文，其他目标词项保留中文。
- ChatGPT（chatgpt.com / chat.openai.com）的侧边栏和聊天历史面板保留原文，包括聊天标题与菜单；对话正文继续混合阅读。站点适配同时覆盖文本、输入提示和按钮型输入，不影响其他网站的侧边栏。
- ChatGPT 对话从最新一条向最早一条翻译；每条内先处理当前屏幕中的段落，再处理屏幕外的内容。网页中的段落和句子顺序不变。每处理完一个段落重新检查视口与对话顺序，新回复优先于尚未处理的旧对话；已经发出的翻译请求会正常完成。
- 中文整句译完后，按生成的英文词重新核对学习记录；中文同义表达与词表释义不同，也能识别已掌握词。返回页面前再核对一次掌握状态，避免慢翻译覆盖期间保存的阅读标记。
- 未收录使用细虚线，学习中使用细实线，阅读掌握显示普通英文；文字沿用网页本身的颜色，不加彩色底块。释义卡随所在页面适配浅色或深色。阅读分数达到 80 即为阅读掌握。
- 点击词项可看释义和原句。卡片会明确显示“加入学习”或“已收录”；检查本机记录期间显示查询提示，按钮暂时不可用。词卡只查询本机数据库，释义沿用本机学习项或页面的 Apple 翻译结果，不等待云端查词。
- 未收录词项可选“加入学习”或“我认识”；选择“我认识”会保存词项并仅标记阅读掌握。学习中词项可直接标记认识，已掌握词项显示“已认识”。查到最新状态、收录或标记认识后，同词在当前页面的文字与标记一并更新。网页原句不会自动保存为例句。
- 翻译失败时该句保留原文，可单独重试。
- 扩展所有标签页合计最多同时发出两个翻译请求；本机 API 使用独立翻译工作线程。查词、收录和阅读标记不排在翻译任务后面。

## 针对性验证

`node --test browser-extension/tests/*.test.cjs` 验证翻译请求并发限制、失败释放队列、本地操作通道，以及 ChatGPT 侧边栏的排除范围。

`python -m pytest -q api/tests/test_browser_reading.py` 使用隔离数据库和模拟 Apple 翻译，覆盖词汇状态、中文同义表达、翻译期间标记认识，以及慢翻译时的查词/收录/阅读标记。
