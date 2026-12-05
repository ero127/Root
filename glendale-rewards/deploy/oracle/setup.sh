#!/usr/bin/env bash
# Sets up Classic Rewards on a fresh Ubuntu server (made for Oracle Cloud "Always Free").
# Run from the checked-out repository:  sudo bash glendale-rewards/deploy/oracle/setup.sh
# Safe to run again: it keeps the data and settings that are already there.
set -euo pipefail

APP_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"   # the glendale-rewards folder
APP_DIR=/opt/glendale-rewards
DATA_DIR=/var/lib/glendale-rewards
BACKUP_DIR=/var/backups/glendale-rewards
ENV_FILE=/etc/glendale-rewards.env
SVC=glendale-rewards

[ "$(id -u)" = 0 ] || { echo "Please run with sudo: sudo bash $0"; exit 1; }
[ -f "$APP_SRC/server.js" ] || { echo "Can't find the app next to this script ($APP_SRC)."; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || echo "Warning: made for Ubuntu; this is ${PRETTY_NAME:-unknown}. Continuing anyway."

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

# ---------- questions (only the first time) ----------
if [ ! -f "$ENV_FILE" ]; then
  PUBLIC_IP=$(curl -fsS --max-time 5 https://ifconfig.me || true)
  SUGGEST=""
  [ -n "$PUBLIC_IP" ] && SUGGEST="${PUBLIC_IP//./-}.sslip.io"
  echo
  echo "Web address for the rewards site."
  echo "  - If the rewards.glendalecarwash.com DNS record already points to this server, type that."
  echo "  - To try it first without touching the domain, press Enter to use ${SUGGEST:-<ip>.sslip.io} (free, works right away)."
  read -rp "Address [${SUGGEST}]: " DOMAIN
  DOMAIN=${DOMAIN:-$SUGGEST}
  [ -n "$DOMAIN" ] || { echo "An address is needed."; exit 1; }
  EMAIL_RE="^[^[:space:]\"'@]+@[^[:space:]\"'@]+\.[^[:space:]\"'@]+$"
  OWNER_EMAIL=""
  until [[ $OWNER_EMAIL =~ $EMAIL_RE ]]; do read -rp "Owner email (the business owner's login): " OWNER_EMAIL; done
  while :; do
    read -rsp "Owner password (8+ characters, a letter and a number): " OWNER_PASSWORD; echo
    if [[ $OWNER_PASSWORD == *"'"* || $OWNER_PASSWORD == *'\'* ]]; then echo "Please don't use ' or \ in the password."; continue; fi
    [[ ${#OWNER_PASSWORD} -ge 8 && $OWNER_PASSWORD =~ [A-Za-z] && $OWNER_PASSWORD =~ [0-9] ]] && break
    echo "Too weak, try again."
  done
  umask 077
  cat > "$ENV_FILE" <<ENV
NODE_ENV=production
TRUST_PROXY=1
PORT=3000
TZ=America/Los_Angeles
DATA_DIR=$DATA_DIR
PUBLIC_URL=https://$DOMAIN
OWNER_EMAIL='$OWNER_EMAIL'
OWNER_PASSWORD='$OWNER_PASSWORD'
# Wallet cards (optional, see README "Phone wallet cards"), e.g.:
# APPLE_PASS_TYPE_ID=pass.com.glendalecarwash.rewards
# GOOGLE_WALLET_ISSUER_ID=...
ENV
  umask 022
fi
DOMAIN=$(sed -n 's#^PUBLIC_URL=https://##p' "$ENV_FILE")

# ---------- system packages ----------
say "Installing updates and tools"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg sqlite3 unattended-upgrades iptables-persistent debian-keyring debian-archive-keyring apt-transport-https
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true   # automatic security updates

# The smallest free server has 1 GB of memory: add swap so installs never run out.
if ! swapon --show | grep -q .; then
  say "Adding 1 GB swap"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ---------- Node.js 22 ----------
NODE_OK=0
if command -v node >/dev/null; then
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' && NODE_OK=1
fi
if [ $NODE_OK = 0 ]; then
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# ---------- Caddy (web server with automatic free HTTPS) ----------
if ! command -v caddy >/dev/null; then
  say "Installing Caddy (automatic HTTPS)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
CADDY

# ---------- firewall: Oracle's Ubuntu images block web traffic by default ----------
say "Opening ports 80 and 443"
for p in 80 443; do
  iptables -C INPUT -p tcp -m state --state NEW --dport $p -j ACCEPT 2>/dev/null && continue
  # Insert above Oracle's catch-all REJECT rule (or append if there isn't one).
  n=$(iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')
  if [ -n "$n" ]; then iptables -I INPUT "$n" -p tcp -m state --state NEW --dport $p -j ACCEPT
  else iptables -A INPUT -p tcp -m state --state NEW --dport $p -j ACCEPT; fi
done
netfilter-persistent save >/dev/null

# ---------- the app ----------
say "Installing the rewards site"
id rewards >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin rewards
mkdir -p "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR"
cp -a "$APP_SRC/." "$APP_DIR/"
rm -rf "$APP_DIR/data" "$APP_DIR/screenshots"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
chown -R root:root "$APP_DIR"
chown -R rewards:rewards "$DATA_DIR"
chmod 700 "$DATA_DIR" "$BACKUP_DIR"

cat > /etc/systemd/system/$SVC.service <<UNIT
[Unit]
Description=Glendale Classic Car Wash rewards
After=network-online.target
Wants=network-online.target

[Service]
User=rewards
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
UNIT

# ---------- daily backups, kept 30 days ----------
cat > /usr/local/bin/glendale-rewards-backup <<BK
#!/usr/bin/env bash
set -euo pipefail
d=\$(date +%F)
sqlite3 $DATA_DIR/rewards.db ".backup '$BACKUP_DIR/rewards-\$d.db'"
cp $DATA_DIR/qr-secret.key $BACKUP_DIR/qr-secret.key 2>/dev/null || true
find $BACKUP_DIR -name 'rewards-*.db' -mtime +30 -delete
BK
chmod 755 /usr/local/bin/glendale-rewards-backup
echo "17 3 * * * root /usr/local/bin/glendale-rewards-backup" > /etc/cron.d/glendale-rewards-backup

say "Starting"
systemctl daemon-reload
systemctl enable --now $SVC
systemctl restart $SVC
systemctl reload caddy || systemctl restart caddy
sleep 3
journalctl -u $SVC -n 8 --no-pager || true

if curl -fsS --max-time 5 http://127.0.0.1:3000/api/public/program >/dev/null; then
  cat <<DONE

$(printf '\033[1;32m')All set!$(printf '\033[0m')
  Site:      https://$DOMAIN   (HTTPS can take a minute the first time)
  Admin:     https://$DOMAIN/admin   (sign in with the owner email and password)
  Register:  https://$DOMAIN/staff
  Backups:   $BACKUP_DIR (daily at 3:17am)

After you've signed in once, remove the password from $ENV_FILE:
  sudo sed -i '/^OWNER_PASSWORD=/d' $ENV_FILE

DONE
else
  echo "The app didn't start. See: sudo journalctl -u $SVC -n 50"
  exit 1
fi
