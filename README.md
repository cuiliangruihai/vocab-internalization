# 词汇内化

本项目已经从本地 Web MVP 迁移为 Flutter 多端应用，同时保留 React Web 客户端。
Flutter 客户端支持 Android、iOS、macOS、Windows 和 Web，FastAPI 提供账号、业务数据
与多设备同步服务。

## 功能

- 账号注册、登录、登录态恢复和账号隔离
- SQLite 本地缓存、离线乐观写入、恢复联网后自动补传
- 学习项完整增删改查、AI 补全、筛选排序和五维掌握度
- reading、listening、spelling、speaking、usage 与混合练习
- TTS 发音、麦克风录音、口语回放和自评
- CET4/6、独立 CET4、独立 CET6、考研英语、雅思英语词书、每日目标、批量补全和多技能强化

独立 CET4/CET6 词表基于公开的 [english-vocabulary 词库](https://github.com/KyleBing/english-vocabulary)，本地文件只保留英文词头，分别存放在 `data/cet4-word-list.txt` 和 `data/cet6-word-list.txt`。
雅思词书基于公开的 [IELTS-4000 Academic Word List](https://github.com/lzrk/nglsh/blob/master/IELTS-4000.txt)，本地导入文件只保留英文词头。
- 卡组树并集/交集组合、预览和组合练习
- 阅读粘贴/网址导入、推荐、查词、生熟词标记、长句解释和全文补全
- 学习助手、统计看板、渐进解锁设置
- Android、iOS、macOS、Windows 本地复习通知

## 目录

```text
app/                 Flutter 多端客户端
macos_widget/        独立 SwiftUI 菜单栏同步助手与 WidgetKit 小组件
api/                 FastAPI 路由、服务、SQLite 数据层
api/tests/           后端业务与账号隔离测试
src/                 保留的 React Web 客户端
mcp_server/          本地 MCP 服务
release/             已生成的安装/提交制品
work/                SQLite 数据库与 TTS 音频缓存
```

Codex 的本地 MCP 接入、批量补充词书资料与准备全量词书音频，见
[`mcp_server/README.md`](mcp_server/README.md)。

## 启动同步服务

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn api.main:app --host 0.0.0.0 --port 5174
```

API 文档位于 `http://127.0.0.1:5174/docs`。

## 启动 App

```bash
cd app
flutter pub get
flutter run
```

登录页可修改同步服务地址。手机真机应填写电脑局域网 IP，例如
`http://192.168.1.20:5174/api`，生产环境应使用 HTTPS。已经登录且缓存过的数据可以
离线学习；网络恢复后客户端每分钟自动同步，也可点击顶部同步按钮立即同步。

更完整的签名和商店构建说明见 [`app/README.md`](app/README.md)。

## Web 客户端

```bash
npm install
npm run dev
```

默认访问 `http://127.0.0.1:5173`。

## PDF 阅读材料

阅读库的“文件”导入支持 `.pdf`。扫描 PDF 会优先调用项目 `.venv` 中的
MinerU pipeline OCR；MinerU 不可用或运行失败时，自动回退到 Poppler + Tesseract。
也可以直接生成 Markdown：

```bash
python tools/pdf_to_markdown.py --engine auto input.pdf output.md
```

如需启用 MinerU，建议安装到项目隔离环境：

```bash
uv venv .venv
uv pip install --python .venv/bin/python "mineru[all]"
```

转换结果会保留章节、题号、选项和可识别的图片资源；扫描件仍建议对专有名词和数字做人工复核。

## PDF 在线试卷

Web 客户端的“试卷”模块与阅读库独立：上传不超过 50 MB 的英语试卷 PDF 后，系统会在本机用 MinerU 后台解析，并保留原 PDF、页面预览、题图、页码和坐标。首版识别单选题、A–G 共用选项题、填空/简答题、翻译题和写作题，支持练习/模考、断点续答、500ms 自动保存、按小节提交、模考计时、历史答卷和原页核对。

参考答案可上传 PDF、PNG、JPG、TXT、MD，或直接粘贴；手工修正答案优先于上传结果。没有参考答案时仍可作答，但不会显示客观题正确率；填空/简答、翻译和写作答案会保存到答卷中。试卷导入任务会持久化到 SQLite，服务重启后会自动恢复排队任务。

当前本地样卷库已包含：

- CET4 官方笔试样卷（12 页、55 题）
- IELTS Academic Reading 完整样卷（32 页、40 题，三篇阅读）

批量真题库还包含 2020–2026 年已发布的完整 CET4/CET6 整卷（各 27 张、每张 55 题）以及考研英语一、二各 7 张（英语一每张 52 题、英语二每张 48 题）。试卷页支持按 CET4、CET6、考研和雅思筛选，并可为每张试卷标记“已完成”。批量导入可重复执行：

```bash
python scripts/import_exam_batch.py
```

导入脚本会跳过只有听力或阅读共享部分的伴随 PDF，避免把半张卷子放入在线答题库；原始下载文件仍保留在 `data/exams/batch/`。CET 真题来自 [懒笔记 CET4 下载页](https://english-exam.lazynote.cn/cet4/downloads/) 和 [懒笔记 CET6 下载页](https://english-exam.lazynote.cn/cet6/downloads/)，考研真题来自 [懒笔记考研英语下载页](https://english-exam.lazynote.cn/kaoyan/downloads/)。

CET4/CET6 真题还会自动匹配并下载对应的真实听力音频，音频保存在 `work/exam-audio/`，不会使用 TTS 替代。同步全部已导入真题的音频：

```bash
python scripts/sync_exam_audio.py --workers 4
```

听力按 Section A、B、C 分节，并保留题目时间片段。学习模式可以重复播放、调速并随时查看原文；模考模式每个听力小节只允许播放一次，提交该小节后才显示原文。只要一套 CET4/CET6 真题缺少必需音频，整套试卷会显示“待补听力”并禁止开始答题。没有明确年份和套次、无法自动匹配真实音频的官方样卷也会保持不可作答，不会误配其他试卷音频。

CET4 样卷来源为 [中国教育考试网全国大学英语四级考试笔试样卷](https://cet.neea.edu.cn/res/Home/1704/55b02330ac17274664f06d9d3db8249d.pdf)，雅思完整样卷的正文册、题册和答案键来源为 [IELTS 官方 access arrangements sample materials](https://ielts.org/take-a-test/booking-your-test/access-arrangements)。

启动 Web 版：

```bash
npm run dev
```

然后打开 `http://127.0.0.1:5173`，点击顶部“试卷”并上传 PDF。答案或结构异常会进入校对页，确认后才允许开始作答。

## 验证

```bash
python -m pytest -q
cd app
flutter analyze
flutter test
flutter build apk --release
flutter build appbundle --release
flutter build ios --release --no-codesign
flutter build macos --release
flutter build web --release
```

Windows 原生构建必须在 Windows 主机执行：

```powershell
cd app
flutter build windows --release
```

macOS 桌面词汇进度小组件见 [`macos_widget/README.md`](macos_widget/README.md)。它独立于 Flutter，默认检测本机 `5173` Web 前端和 `5174` API 后端，每分钟更新共享进度快照。

App Store、Google Play 和 Windows 正式分发包需要使用发布者自己的证书或上传密钥。
