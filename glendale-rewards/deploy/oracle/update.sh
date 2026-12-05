#!/usr/bin/env bash
# Installs the latest version after `git pull`:  sudo bash glendale-rewards/deploy/oracle/update.sh
# Customer data in /var/lib/glendale-rewards is not touched (and is backed up first).
set -euo pipefail
APP_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR=/opt/glendale-rewards
[ "$(id -u)" = 0 ] || { echo "Please run with sudo."; exit 1; }
/usr/local/bin/glendale-rewards-backup
cp -a "$APP_SRC/." "$APP_DIR/"
rm -rf "$APP_DIR/data" "$APP_DIR/screenshots"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
systemctl restart glendale-rewards
sleep 3
curl -fsS --max-time 5 http://127.0.0.1:3000/api/public/program >/dev/null && echo "Updated and running." || { echo "Problem starting. See: sudo journalctl -u glendale-rewards -n 50"; exit 1; }
