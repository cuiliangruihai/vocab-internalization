# 领域文档

说明探索代码库时如何使用本项目的领域文档。

## 开始探索前，请阅读以下文档

- 仓库根目录的 `CONTEXT.md`；或
- 如果根目录存在 `CONTEXT-MAP.md`，请先阅读它。该文件会列出每个上下文对应的 `CONTEXT.md`。根据当前主题，阅读相关上下文文档。
- `docs/adr/`：阅读与当前工作相关的 ADR。在多上下文仓库中，还要检查 `src/<context>/docs/adr/` 下按上下文划分的决策。

如果这些文件不存在，请直接继续。不要指出文件缺失，也不要预先建议创建它们。`/domain-modeling` 技能（可通过 `/grill-with-docs` 和 `/improve-codebase-architecture` 使用）会在术语或决策实际明确后，按需创建这些文件。

## 文件结构

单上下文仓库（大多数仓库）：

```text
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库（根目录存在 `CONTEXT-MAP.md`）：

```text
/
├── CONTEXT-MAP.md
├── docs/adr/                          ← 全系统决策
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                  ← 上下文专属决策
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/
```

## 使用词汇表中的术语

在输出中提到领域概念时，例如问题标题、重构提案、假设或测试名称，请使用 `CONTEXT.md` 中定义的术语。不要改用词汇表明确避免的同义词。

如果词汇表中没有所需概念，这可能说明你正在引入项目未使用的说法，请重新考虑；也可能说明词汇表确有缺项，可以记录下来交由 `/domain-modeling` 处理。

## 指出 ADR 冲突

如果输出内容与现有 ADR 冲突，请明确指出，不要默默覆盖：

> _这与 ADR-0007（订单使用事件溯源）冲突，但……值得重新讨论。_
