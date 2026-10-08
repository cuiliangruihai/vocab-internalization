# 问题跟踪：GitHub

本仓库的问题和规格说明保存在 GitHub Issues 中。所有操作都使用 `gh` CLI。

## 约定

- **创建议题：** `gh issue create --title "..." --body "..."`。多行正文请使用 heredoc。
- **读取议题：** `gh issue view <number> --comments`，用 `jq` 筛选评论，并同时获取标签。
- **列出议题：** 使用 `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，并根据需要添加 `--label` 和 `--state` 筛选条件。
- **评论议题：** `gh issue comment <number> --body "..."`
- **添加或移除标签：** `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **关闭议题：** `gh issue close <number> --comment "..."`

通过 `git remote -v` 确认仓库；在克隆目录中运行 `gh` 时，它会自动识别仓库。

## 将拉取请求用于问题分流

**PR 是否作为需求入口：否。** 如果本仓库将外部 PR 视为功能请求，请将其设为 `yes`。`/triage` 会读取此标记。

设为 `yes` 后，PR 与议题使用相同的标签和状态，并使用对应的 `gh pr` 命令：

- **读取 PR：** `gh pr view <number> --comments` 和 `gh pr diff <number>`。
- **列出待分流的外部 PR：** 运行 `gh pr list --state open --json number,title,body,labels,author,authorAssociation,comments`，然后仅保留 `authorAssociation` 为 `CONTRIBUTOR`、`FIRST_TIME_CONTRIBUTOR` 或 `NONE` 的结果，排除 `OWNER`、`MEMBER` 和 `COLLABORATOR`。
- **评论、添加或移除标签、关闭 PR：** 使用 `gh pr comment`、`gh pr edit --add-label` / `--remove-label` 和 `gh pr close`。

GitHub 的议题和 PR 共用编号，因此单独的 `#42` 可能指其中任意一种。先运行 `gh pr view 42`，若不是 PR，再运行 `gh issue view 42`。

## 技能要求“发布到问题跟踪器”时

创建一个 GitHub issue。

## 技能要求“获取相关工单”时

运行 `gh issue view <number> --comments`。

## 路线图操作

供 `/wayfinder` 使用。**总览议题**是一条标记为 `wayfinder:map` 的议题，正文包含 Notes（记录）、Decisions-so-far（已有决策）和 Fog（待澄清事项）三部分。使用 `gh issue create --label wayfinder:map` 创建。

- **子工单：** 将子工单作为 GitHub 子议题关联到总览议题，使用 `gh api` 调用子议题接口。如果仓库未启用子议题，可在总览议题正文的任务列表中添加子工单，并在子工单正文开头写上 `Part of #<map>`。标签使用 `wayfinder:<type>`，其中 `<type>` 可以是 `research`、`prototype`、`grilling` 或 `task`。工单被认领后，分配给负责推进的开发者。
- **阻塞关系：** 使用 GitHub 原生议题依赖关系。这是界面中可见的标准记录方式。通过 `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>` 添加依赖，其中 `<blocker-db-id>` 必须是阻塞议题的数字 **数据库 ID**，可用 `gh api repos/<owner>/<repo>/issues/<n> --jq .id` 查询，不能使用 `#编号` 或 `node_id`。GitHub 返回的 `issue_dependencies_summary.blocked_by` 只包含仍未关闭的阻塞项，可用它判断当前是否受阻。如果无法使用依赖关系，则在子工单正文开头添加 `Blocked by: #<n>, #<n>`。
- **查找可推进工单：** 列出总览议题下尚未关闭的子工单（使用 `gh issue list --state open`，范围限定为该总览议题的子议题或任务列表）。排除存在未关闭阻塞项的工单（`issue_dependencies_summary.blocked_by > 0`，或 `Blocked by` 中列出的议题尚未关闭），以及已分配负责人的工单。按总览议题中的顺序选择第一条。
- **认领：** `gh issue edit <n> --add-assignee @me`。这是本次会话首次写入 GitHub 的操作。
- **解决：** 先运行 `gh issue comment <n> --body "<answer>"`，再运行 `gh issue close <n>`，最后将上下文链接（GitHub Gist 和链接）附加到总览议题的 Decisions-so-far 部分。
