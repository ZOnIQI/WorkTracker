#!/usr/bin/env bash
set -euo pipefail

# Work Tracker v2 - Linux Server Installer & Safe Updater
# Preserves existing db.json, config.json, and backups/ on upgrades.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TARGET_DIR="${1:-${HOME}/work-tracker}"
APP_NAME="${WT_APP_NAME:-work-tracker}"
PORT="${PORT:-1234}"
HOST="${HOST:-0.0.0.0}"

echo "=== Work Tracker v2 Server Installer / Updater ==="
echo "Source : ${SRC_DIR}"
echo "Target : ${TARGET_DIR}"
echo "Listen : ${HOST}:${PORT}"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed. Please install Node.js 18+ (LTS) first." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 18 ]; then
  echo "ERROR: Node.js 18+ is required (found $(node -v))." >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}/public"

# Safety backup of existing db.json before updating files
if [ -f "${TARGET_DIR}/db.json" ]; then
  STAMP="$(date +%Y%m%d_%H%M%S)"
  mkdir -p "${TARGET_DIR}/backups"
  cp -a "${TARGET_DIR}/db.json" "${TARGET_DIR}/backups/pre_upgrade_db_${STAMP}.json"
  echo "[OK] Backed up existing db.json to backups/pre_upgrade_db_${STAMP}.json"
fi

# Copy application files (never overwrite db.json or config.json)
cp -f "${SRC_DIR}/server.js" "${TARGET_DIR}/server.js"
cp -f "${SRC_DIR}/package.json" "${TARGET_DIR}/package.json"
cp -rf "${SRC_DIR}/public/." "${TARGET_DIR}/public/"

if [ ! -f "${TARGET_DIR}/config.json" ]; then
  cat > "${TARGET_DIR}/config.json" <<JSONCFG
{
  "port": ${PORT},
  "host": "${HOST}",
  "lanAccess": true,
  "backupDir": "",
  "backupPassword": ""
}
JSONCFG
  echo "[OK] Created default config.json"
else
  echo "[OK] Preserved existing config.json"
fi

echo "[..] Installing production dependencies..."
(cd "${TARGET_DIR}" && npm install --omit=dev --no-audit --no-fund)

if command -v pm2 >/dev/null 2>&1; then
  echo "[..] Configuring PM2 service (${APP_NAME})..."
  if pm2 describe "${APP_NAME}" >/dev/null 2>&1; then
    pm2 restart "${APP_NAME}" --update-env
  else
    (cd "${TARGET_DIR}" && HOST="${HOST}" PORT="${PORT}" pm2 start server.js --name "${APP_NAME}")
  fi
  pm2 save || true
  echo "[OK] PM2 service '${APP_NAME}' is running."
else
  echo "[INFO] PM2 not found. You can start manually with:"
  echo "  cd "${TARGET_DIR}" && HOST=${HOST} PORT=${PORT} node server.js"
  echo "Or install PM2 with: npm install -g pm2"
fi

sleep 1
if command -v curl >/dev/null 2>&1; then
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[OK] Health check passed: http://127.0.0.1:${PORT}/api/health"
  else
    echo "[WARN] Server did not respond to health check yet. Check logs (pm2 logs ${APP_NAME})."
  fi
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
echo ""
echo "Done! Access Work Tracker at:"
echo "  Local : http://127.0.0.1:${PORT}"
if [ -n "${LAN_IP}" ]; then
  echo "  LAN   : http://${LAN_IP}:${PORT}"
fi
