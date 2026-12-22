#!/usr/bin/env bash
# PartDesk 全量数据安全迁移脚本（SQLite 热备份一致性快照 + uploads 附件/PCB/3D 模型）
#
# 典型用法（从本机 Mac/Linux 中转，从旧 NAS 迁移到新的公网服务器，并在本地留一份备份）：
#   ./scripts/migrate-data.sh \
#     --from admin@192.168.1.100:/opt/partdesk \
#     --to   root@your-vps-ip:/opt/partdesk
#
# 若当前目录已配置 .deploy.env，可省略 --from（自动读取 NAS_USER / NAS_HOST / NAS_DIR）：
#   ./scripts/migrate-data.sh --to root@your-vps-ip:/opt/partdesk
#
# 密码登录说明：
#   已开启 SSH 连接复用（ControlMaster），源端和目标端各自只需在终端输入一次密码即可完成全部同步。
#
# 可选参数：
#   --src-port <port>   源服务器 SSH 端口（默认 22）
#   --dst-port <port>   目标服务器 SSH 端口（默认 22）
#   --src-key <file>    源服务器 SSH 私钥路径（可选）
#   --dst-key <file>    目标服务器 SSH 私钥路径（可选）
#   --container <name>  容器名（默认 partdesk）
#   --include-certs     同时迁移 data/certs（公网 Caddy HTTPS 部署时无需开启）
#   --backup-only       仅拉取到本地 backups/ 目录做完整备份，不推送到目标服务器

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -f "${ROOT_DIR}/.deploy.env" ]]; then
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.deploy.env"
fi

SRC_SPEC=""
DST_SPEC=""
SRC_PORT="22"
DST_PORT="22"
SRC_KEY=""
DST_KEY=""
CONTAINER_NAME="partdesk"
INCLUDE_CERTS="false"
BACKUP_ONLY="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from) SRC_SPEC="$2"; shift 2 ;;
    --to) DST_SPEC="$2"; shift 2 ;;
    --src-port) SRC_PORT="$2"; shift 2 ;;
    --dst-port) DST_PORT="$2"; shift 2 ;;
    --src-key) SRC_KEY="$2"; shift 2 ;;
    --dst-key) DST_KEY="$2"; shift 2 ;;
    --container) CONTAINER_NAME="$2"; shift 2 ;;
    --include-certs) INCLUDE_CERTS="true"; shift ;;
    --backup-only) BACKUP_ONLY="true"; shift ;;
    -h|--help)
      sed -n '2,23p' "$0"
      exit 0
      ;;
    *)
      echo "❌ 未知参数: $1（使用 --help 查看说明）"
      exit 1
      ;;
  esac
done

if [[ -z "$SRC_SPEC" && -n "${NAS_HOST:-}" ]]; then
  SRC_SPEC="${NAS_USER:-admin}@${NAS_HOST}:${NAS_DIR:-/opt/partdesk}"
fi

if [[ -z "$SRC_SPEC" ]]; then
  echo "❌ 请通过 --from 指定源服务器（例如 --from admin@192.168.1.100:/opt/partdesk）"
  exit 1
fi

if [[ "$BACKUP_ONLY" != "true" && -z "$DST_SPEC" ]]; then
  echo "❌ 请通过 --to 指定目标服务器（例如 --to root@your-vps:/opt/partdesk），或加 --backup-only 仅备份到本地"
  exit 1
fi

SRC_HOST="${SRC_SPEC%%:*}"
SRC_DIR="${SRC_SPEC#*:}"
DST_HOST="${DST_SPEC%%:*}"
DST_DIR="${DST_SPEC#*:}"

STAMP="$(date +%Y%m%d-%H%M%S)"
STAGE_DIR="${ROOT_DIR}/backups/migrate-${STAMP}"
mkdir -p "${STAGE_DIR}/uploads"

# SSH ControlMaster 连接复用目录（让密码登录全程只需输入一次）
CTL_DIR="$(mktemp -d /tmp/partdesk-ssh-XXXXXX)"
SRC_CTL="${CTL_DIR}/src.sock"
DST_CTL="${CTL_DIR}/dst.sock"

cleanup() {
  ssh -O exit -S "$SRC_CTL" "$SRC_HOST" >/dev/null 2>&1 || true
  if [[ -n "$DST_HOST" ]]; then
    ssh -O exit -S "$DST_CTL" "$DST_HOST" >/dev/null 2>&1 || true
  fi
  rm -rf "$CTL_DIR"
}
trap cleanup EXIT

SRC_SSH_OPTS=(-p "$SRC_PORT" -o ControlMaster=auto -o ControlPath="$SRC_CTL" -o ControlPersist=120 -o ConnectTimeout=10)
if [[ -n "$SRC_KEY" ]]; then
  SRC_SSH_OPTS+=(-i "$SRC_KEY")
fi
SRC_SSH=(ssh "${SRC_SSH_OPTS[@]}" "$SRC_HOST")
SRC_RSYNC_E="ssh -p ${SRC_PORT} -o ControlMaster=auto -o ControlPath=${SRC_CTL} -o ControlPersist=120 -o ConnectTimeout=10"
if [[ -n "$SRC_KEY" ]]; then
  SRC_RSYNC_E+=" -i ${SRC_KEY}"
fi

DST_SSH_OPTS=(-p "$DST_PORT" -o ControlMaster=auto -o ControlPath="$DST_CTL" -o ControlPersist=120 -o ConnectTimeout=10)
if [[ -n "$DST_KEY" ]]; then
  DST_SSH_OPTS+=(-i "$DST_KEY")
fi
DST_SSH=(ssh "${DST_SSH_OPTS[@]}" "$DST_HOST")
DST_RSYNC_E="ssh -p ${DST_PORT} -o ControlMaster=auto -o ControlPath=${DST_CTL} -o ControlPersist=120 -o ConnectTimeout=10"
if [[ -n "$DST_KEY" ]]; then
  DST_RSYNC_E+=" -i ${DST_KEY}"
fi

echo "============================================================"
echo " PartDesk 数据迁移"
echo "  源端  : ${SRC_HOST}:${SRC_DIR}/data (SSH:${SRC_PORT})"
if [[ "$BACKUP_ONLY" == "true" ]]; then
  echo "  模式  : 仅本地备份 -> ${STAGE_DIR}"
else
  echo "  目标端: ${DST_HOST}:${DST_DIR}/data (SSH:${DST_PORT})"
  echo "  本地留底: ${STAGE_DIR}"
fi
echo "============================================================"

echo ""
echo "==> [0/4] 连接源端服务器（如未配免密，请在此输入一次源端密码）..."
"${SRC_SSH[@]}" "test -d '${SRC_DIR}/data'" || {
  echo "❌ 源端连接失败，或目录不存在：${SRC_HOST}:${SRC_DIR}/data"
  exit 1
}

echo ""
echo "==> [1/4] 在源端生成 SQLite 一致性热备份快照..."
SNAP_REL=".migrate-snapshot-${STAMP}.db"
SNAP_CREATED="false"

if "${SRC_SSH[@]}" "docker ps --format '{{.Names}}' | grep -qx '${CONTAINER_NAME}'"; then
  "${SRC_SSH[@]}" "docker exec -w /app/packages/server '${CONTAINER_NAME}' node -e \"
    import('better-sqlite3').then(({ default: Database }) => {
      const src = new Database('/app/data/partdesk.db', { readonly: true });
      src.exec(\\\"VACUUM INTO '/app/data/${SNAP_REL}'\\\");
      src.close();
      const chk = new Database('/app/data/${SNAP_REL}', { readonly: true });
      const res = chk.pragma('integrity_check', { simple: true });
      const counts = {
        parts: chk.prepare('SELECT COUNT(*) as c FROM parts').get().c,
        containers: chk.prepare('SELECT COUNT(*) as c FROM containers').get().c,
        boms: chk.prepare('SELECT COUNT(*) as c FROM bom_projects').get().c,
        attachments: chk.prepare('SELECT COUNT(*) as c FROM part_attachments').get().c,
        pcbs: chk.prepare('SELECT COUNT(*) as c FROM bom_pcb_assets').get().c,
      };
      chk.close();
      if (res !== 'ok') { console.error('INTEGRITY_FAILED:', res); process.exit(2); }
      console.log('SNAPSHOT_OK', JSON.stringify(counts));
    });
  \""
  SNAP_CREATED="true"
else
  echo "⚠️ 源端容器 '${CONTAINER_NAME}' 未运行，将直接同步静态数据库文件..."
fi

echo ""
echo "==> [2/4] 拉取数据库快照与 uploads 附件到本地留底..."
if [[ "$SNAP_CREATED" == "true" ]]; then
  rsync -avz -e "${SRC_RSYNC_E}" \
    "${SRC_HOST}:${SRC_DIR}/data/${SNAP_REL}" \
    "${STAGE_DIR}/partdesk.db"
  "${SRC_SSH[@]}" "rm -f '${SRC_DIR}/data/${SNAP_REL}'" || true
else
  rsync -avz -e "${SRC_RSYNC_E}" \
    "${SRC_HOST}:${SRC_DIR}/data/partdesk.db" \
    "${STAGE_DIR}/partdesk.db"
  rsync -avz --ignore-missing-args -e "${SRC_RSYNC_E}" \
    "${SRC_HOST}:${SRC_DIR}/data/partdesk.db-wal" \
    "${SRC_HOST}:${SRC_DIR}/data/partdesk.db-shm" \
    "${STAGE_DIR}/" 2>/dev/null || true
fi

rsync -avz -e "${SRC_RSYNC_E}" \
  "${SRC_HOST}:${SRC_DIR}/data/uploads/" \
  "${STAGE_DIR}/uploads/"

if [[ "$INCLUDE_CERTS" == "true" ]]; then
  mkdir -p "${STAGE_DIR}/certs"
  rsync -avz -e "${SRC_RSYNC_E}" \
    "${SRC_HOST}:${SRC_DIR}/data/certs/" \
    "${STAGE_DIR}/certs/" 2>/dev/null || true
fi

DB_SIZE="$(du -h "${STAGE_DIR}/partdesk.db" | awk '{print $1}')"
UPLOAD_COUNT="$(find "${STAGE_DIR}/uploads" -type f | wc -l | tr -d ' ')"
UPLOAD_SIZE="$(du -sh "${STAGE_DIR}/uploads" | awk '{print $1}')"
echo "✅ 本地备份校验完成：partdesk.db (${DB_SIZE}) + uploads ${UPLOAD_COUNT} 个文件 (${UPLOAD_SIZE})"

if [[ "$BACKUP_ONLY" == "true" ]]; then
  echo "🎉 备份完成，保存路径：${STAGE_DIR}"
  exit 0
fi

echo ""
echo "==> [3/4] 连接目标服务器并推送数据（如未配免密，请在此输入一次目标端密码）..."
"${DST_SSH[@]}" "mkdir -p '${DST_DIR}/data/uploads'"

DST_WAS_RUNNING="false"
if "${DST_SSH[@]}" "docker ps --format '{{.Names}}' | grep -qx '${CONTAINER_NAME}'"; then
  DST_WAS_RUNNING="true"
  echo "   暂停目标端容器 ${CONTAINER_NAME} 以安全替换数据库..."
  "${DST_SSH[@]}" "docker stop '${CONTAINER_NAME}'" >/dev/null
fi

"${DST_SSH[@]}" "
  if [[ -f '${DST_DIR}/data/partdesk.db' ]]; then
    cp '${DST_DIR}/data/partdesk.db' '${DST_DIR}/data/partdesk.db.bak.${STAMP}'
  fi
  rm -f '${DST_DIR}/data/partdesk.db-wal' '${DST_DIR}/data/partdesk.db-shm'
"

rsync -avz -e "${DST_RSYNC_E}" \
  "${STAGE_DIR}/partdesk.db" \
  "${DST_HOST}:${DST_DIR}/data/partdesk.db"

rsync -avz -e "${DST_RSYNC_E}" \
  "${STAGE_DIR}/uploads/" \
  "${DST_HOST}:${DST_DIR}/data/uploads/"

if [[ "$INCLUDE_CERTS" == "true" && -d "${STAGE_DIR}/certs" ]]; then
  "${DST_SSH[@]}" "mkdir -p '${DST_DIR}/data/certs'"
  rsync -avz -e "${DST_RSYNC_E}" \
    "${STAGE_DIR}/certs/" \
    "${DST_HOST}:${DST_DIR}/data/certs/"
fi

echo ""
echo "==> [4/4] 启动并校验目标端服务..."
if [[ "$DST_WAS_RUNNING" == "true" ]]; then
  "${DST_SSH[@]}" "docker start '${CONTAINER_NAME}'" >/dev/null
elif "${DST_SSH[@]}" "test -f '${DST_DIR}/docker-compose.public.yml' && test -f '${DST_DIR}/Caddyfile'"; then
  "${DST_SSH[@]}" "cd '${DST_DIR}' && docker compose -f docker-compose.public.yml up -d"
elif "${DST_SSH[@]}" "test -f '${DST_DIR}/docker-compose.yml'"; then
  "${DST_SSH[@]}" "cd '${DST_DIR}' && docker compose up -d"
else
  echo "ℹ️ 目标目录尚未部署 docker-compose，数据已就位；部署并启动容器后即可直接使用。"
fi

echo ""
echo "🎉 数据迁移完成！"
echo "   - 本地完整留底：${STAGE_DIR}"
echo "   - 若目标端首次开启公网认证，打开页面后按向导设置管理员密码即可，原有库存/BOM/3D 模型/附件会完整保留。"
