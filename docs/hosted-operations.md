# 托管站部署与备份

## 首次部署

从干净的发布快照构建。快照应包含同一版本的 `hosted/`、`api/`、Web 源码及公共学习数据。发布时用 `git archive <发布提交>` 生成源码快照，不打包开发工作区。Docker 构建有独立的允许清单，不带真题、个人数据、桌面或移动端产物；Web 构建只复用 `mobile/runtime/encoding.ts`。不要把 Docker 忽略规则当成 `gitignore` 的通用替代品。

在发布目录之外根据 `deploy/hosted/hosted.env.example` 写托管站专用配置，设置 `VOCAB_PUBLIC_ORIGIN`（浏览器看到的完整 HTTPS 源，包含非默认端口，不加末尾斜线）。每个版本用不同的 `VOCAB_HOST_IMAGE` 标签，如 `learn-english-hosted:r1`，不覆盖旧标签。不传入供应商密钥，不复制本机 `.env`。以下在发布目录内用 Bash 执行，`cfg` 换成托管配置的绝对路径：

```bash
cfg=/path/outside-release/hosted.env
dc() { docker compose -f deploy/hosted/compose.yml --env-file "$cfg" "$@"; }
dc config --quiet
dc up -d --build
dc logs --tail=50 app
```

默认只映射 `127.0.0.1:18749` 到容器 `8000`，单个 Uvicorn worker，无热重载。容器以 UID/GID `10001:10001` 运行，根文件系统只读，`/tmp` 使用临时卷，`/state` 使用命名卷。不要绑定 Mac 的 `work/`，不要用 `down -v`。若新卷权限不符，先检查卷是否误指向已有卷，不要以 root 启动应用来绕过。

优先为学习站使用独立域名；也可以用同一台机器另一个 Funnel HTTPS 端口。Cookie 本身不按端口隔离，因此生产 Compose 强制启用来源绑定：浏览器的专用 Service Worker 持有该来源的随机密钥，不缓存学习内容；其他端口收到的加密 Cookie 无法作为登录令牌使用。浏览器须支持 Service Worker 和 IndexedDB。HTTPS 反向代理后端指向 `127.0.0.1:18749`。先检查端口未占用，不替换已有站的代理、证书或 Funnel 规则。仅本机验收可设 `VOCAB_PUBLIC_ORIGIN=http://127.0.0.1:18749`，账号入口目前只接受这个 HTTP 环回主机名。用独立测试卷和端口，且不打开公网入口；改端口时同步修改验收源。

只用合成资料验收。检查首页和静态资源，再生成站主邀请：

```bash
dc exec app python -m hosted.manage invite --owner
```

邀请链接只发给本人，不写入日志或工单。公网邀请前，按[托管学习产品说明](product/hosted-learning.md)用两个新账号验收登录、练习、进度与个人材料隔离，再重启确认数据保留。镜像带 `pdfplumber` 读取普通 PDF 文本层，扫描件回退用 Poppler 和英文 Tesseract；同时带 FFmpeg。用合成文本 PDF 和自制短音频做正常流程验收。Compose 不传付费服务密钥；验收时还要确认账号不能配置付费语音、转写和 Agent。设备语音是否可用由浏览器决定，镜像不预装转写模型。

## 预构建 Web 快速发布

在与服务器后端相同的发布快照中，用 Node 22.12 或更新的版本执行 `npm ci --ignore-scripts` 和 `npm run build`。把干净生成的 `dist/` 放在服务器发布快照根目录，保留隐藏的 `dist/.vite/manifest.json`；不要从旧版增量覆盖。配置 `VOCAB_HOST_TARGET=prebuilt` 后执行 `dc up -d --build`。此目标直接复制 `dist/`，不执行 Node 构建。首次仍需构建 Python 运行时，后续可复用依赖层。要改回镜像内构建，设 `VOCAB_HOST_TARGET=production`。两种方式都使用同一个 `app` 服务和状态卷。

## 仅为站主迁入 Mac 的单人资料

站主先注册，用测试账户验收隔离后再决定迁入。在 Mac 桌面端导出一致性的 .vocab-backup 副本；密钥不在备份中。把副本放在服务器的私有目录，让容器内的 UID 10001 可读（不要设全员可读）。停站后只读挂载副本。先预检，不会替换学习资料：

```bash
dc stop app
dc run --rm --no-deps --pull never -T --volume /private/owner-copy.vocab-backup:/import.vocab-backup:ro \
  app python -m hosted.owner_import --email owner@example.com /import.vocab-backup
```

核对目标邮箱、词条数和历史练习数，再重复同一命令加 `--apply`，之后 `dc start app`。只允许已注册的站主邮箱；多身份资料不猜测、不合并。替换前自动保存站主当前托管资料的独立备份，工具打印恢复路径；需要撤回时用该备份再次停站导入。操作既不改其他学习者，也不动 Mac 原件。已经开始在两边做练习时不要直接替换：这是一次切换，不是进度合并。

## 人工离线备份

把 `/state` 整卷归档，包含托管账号、SQLite（包括尚存的 WAL 文件）、个人上传和其他运行状态。退出维护窗口前，确保没有第二个服务、临时容器或管理命令写入该卷。先停写入方，再运行备份；只接受干净退出。备份包含个人数据，使用私有加密存储，不放入仓库或公开网盘。另行保留对应镜像（本地标签和镜像 ID；需要跨机器回滚时保存镜像副本）与不含密钥的发布配置。

```bash
BACKUP_ROOT=/path/to/private/encrypted/backup-directory
archive_state() {
  dc run --rm --no-deps --pull never -T --entrypoint python \
    app /opt/hosted/state_archive.py "$1"
}
(
  set -eu
  umask 077
  pack=$(mktemp -d "$BACKUP_ROOT/hosted-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
  container=$(dc ps -q app)
  test -n "$container"
  dc stop app
  case "$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$container")" in
    'exited 0 false') ;;
    'exited 143 false') docker logs --tail 15 "$container" 2>&1 | awk '/Application shutdown complete/{ok=1} END{exit !ok}' ;;
    *) echo '服务未正常停止，不归档' >&2; exit 1 ;;
  esac
  docker inspect --format '{{.Config.Image}} {{.Image}}' "$container" > "$pack/image.txt"
  archive_state backup > "$pack/state.tar.gz.partial"
  (cd "$pack" && gzip -t state.tar.gz.partial && mv state.tar.gz.partial state.tar.gz &&
    sha256sum state.tar.gz > SHA256SUMS)
  printf 'Backup: %s\n' "$pack"
  dc start app
)
```

若备份失败，先查失败阶段。不要用 `.partial` 或没有校验清单的归档，也不要自动启动服务；确认状态后再决定是否 `dc start app`。站主可手动把加密备份副本留在 Mac，并在 Mac 用 `shasum -a 256 -c SHA256SUMS` 核对。Mac 原有学习资料与托管备份分开放，保留原件不改，本次不导入任何账号。没有自动定时，也不改现有定时任务。

## 恢复与回滚

恢复前停止当前站，保留原卷和原镜像。核对备份校验与 `image.txt`，配置对应版本的 `VOCAB_HOST_IMAGE`，并确认本机已有该镜像。恢复只用新的卷名（先确认未被其他实例使用），不要覆盖当前卷。不要将 Mac 数据目录或任意 tar 当托管备份使用。

```bash
pack=/path/to/verified/backup-directory
(
  set -eu
  (cd "$pack" && sha256sum -c SHA256SUMS)
  dc stop app
  export VOCAB_HOST_VOLUME=learn-english-hosted-restore-r1
  archive_state restore < "$pack/state.tar.gz"
)
```

恢复成功后，将新卷名持久写入托管配置，再用 `dc up -d --no-build --pull never --force-recreate app` 切换。先做本机验收，再重新开放该站入口。工具拒绝非空目标卷；只写普通文件和目录，不恢复归档内指定的用户或权限。若恢复中断，保留旧卷，弃用这次的目标卷并换新卷重试。

升级前先备份并保留旧镜像。如果确认没有状态格式变更，可以配置回旧镜像后用同一启动命令回滚；否则用旧镜像以及升级前的备份恢复到新卷。恢复旧备份会丢失备份之后的写入，切换前单独备份当前版本。不要靠重建旧标签来替代保留旧镜像。
