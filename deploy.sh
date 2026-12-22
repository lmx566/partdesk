#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ -f "${SCRIPT_DIR}/.deploy.env" ]]; then
  # shellcheck disable=SC1091
  source "${SCRIPT_DIR}/.deploy.env"
fi

NAS_HOST="${NAS_HOST:-}"
NAS_USER="${NAS_USER:-admin}"
NAS_DIR="${NAS_DIR:-/opt/partdesk}"
NAS_PORT="${NAS_PORT:-18300}"
NAS_HTTPS_PORT="${NAS_HTTPS_PORT:-18343}"

if [[ -z "$NAS_HOST" ]]; then
  echo "请先创建 .deploy.env 或传入环境变量 NAS_HOST，例如："
  echo "  NAS_HOST=192.168.1.100 NAS_USER=admin NAS_DIR=/vol2/1000/partdesk ./deploy.sh"
  exit 1
fi

REMOTE="${NAS_USER}@${NAS_HOST}"

echo "==> [1/3] 同步代码到 NAS (${REMOTE}:${NAS_DIR})..."
ssh "$REMOTE" "mkdir -p '${NAS_DIR}/data'"

rsync -avz --delete \
  --exclude 'data/' \
  --exclude 'backups/' \
  --exclude 'caddy_data/' \
  --exclude 'caddy_config/' \
  --exclude 'node_modules/' \
  --exclude '**/node_modules/' \
  --exclude '**/dist/' \
  --exclude '.git/' \
  --exclude '.deploy.env' \
  --exclude '.env' \
  --exclude '.env.local' \
  --exclude '.DS_Store' \
  --exclude '*.log' \
  "${SCRIPT_DIR}/" "${REMOTE}:${NAS_DIR}/"

echo "==> [2/3] 在飞牛上增量构建并重启容器..."
ssh "$REMOTE" "cd '${NAS_DIR}' && docker compose up -d --build --remove-orphans"

echo "==> [3/3] 检查服务健康状态..."
for i in {1..15}; do
  if curl -fsS "http://${NAS_HOST}:${NAS_PORT}/api/v1/health" >/dev/null 2>&1; then
    echo ""
    echo "✅ 部署成功："
    echo "   HTTP : http://${NAS_HOST}:${NAS_PORT}"
    if curl -kfsS "https://${NAS_HOST}:${NAS_HTTPS_PORT}/api/v1/health" >/dev/null 2>&1; then
      echo "   HTTPS: https://${NAS_HOST}:${NAS_HTTPS_PORT}"
    fi
    exit 0
  fi
  sleep 1
done

echo "⚠️ 容器已启动，但健康检查超时，请查看日志："
ssh "$REMOTE" "cd '${NAS_DIR}' && docker compose logs --tail=30"
exit 1
