# 参与贡献

感谢你愿意改进词汇内化。提交 Pull Request 前，请先确认改动没有把本地密钥、SQLite 数据库、音频缓存或下载的原始试卷带入版本库。

## 本地开发

```bash
cp .env.example .env
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
npm ci
npm run dev
```

## 提交前检查

```bash
python -m ruff check api
python -m pytest -q
npm run build
```

功能改动建议同时补充后端测试或前端验收截图；涉及第三方数据时，请在 Pull Request 中注明来源与许可范围。
