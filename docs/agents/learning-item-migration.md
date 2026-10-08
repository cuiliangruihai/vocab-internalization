# 历史重复学习项迁移

请在应用停止运行时离线执行迁移。命令默认只预览，并且只输出汇总数量：

```sh
python -m scripts.merge_duplicate_learning_items --db work/vocab_mvp.sqlite
```

检查汇总数量后，显式指定 `--execute`。命令会在合并前于 `work/backups/` 下创建带时间戳的完整 SQLite 备份。默认数据库路径可以省略；使用 `--backup-dir` 可选择其他备份目录。

```sh
python -m scripts.merge_duplicate_learning_items --db work/vocab_mvp.sqlite --execute
```

请保留备份，直到检查完合并后的应用数据。迁移会保留磁盘上的音频文件，并按需更新数据库中的对应记录。应用启动时不会运行此迁移。
