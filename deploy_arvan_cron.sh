#!/usr/bin/env bash
# Isolated setup for BBS_bargh Python fetchers on Ubuntu 24.04 (e.g., Arvan VPS day-menu).
# - Does NOT touch existing services (e.g., day-menu) or system Python packages.
# - Stores secrets in /opt/bbs-bargh-fetcher/.env with chmod 600.
# - Uses flock to prevent overlapping cron runs.
#
# Usage:
#   bash deploy_arvan_cron.sh --check          # connectivity test only
#   bash deploy_arvan_cron.sh --install        # create /opt/bbs-bargh-fetcher + venv + wrappers
#   bash deploy_arvan_cron.sh --install-cron   # install/update idempotent crontab entries

set -euo pipefail

APP_DIR="/opt/bbs-bargh-fetcher"
LOG_DIR="/var/log/bbs-bargh"
REPO_RAW="https://raw.githubusercontent.com/sajjadka21/BBS_bargh/main"
MODE="${1:---check}"

check_connectivity() {
  echo "=== Connectivity Check ==="
  for url in \
    "https://khamooshi.maztozi.ir/" \
    "https://uiapi2.saapa.ir/" \
    "https://bbs-bargh-bot.sajadkazemi1380.workers.dev/health"; do
    code="$(curl -s -o /dev/null -w "%{http_code}" --max-time 12 "$url" || echo "FAIL")"
    echo "  $code  <-  $url"
  done
  echo "=========================="
  echo "(Note: HTTP 404 on uiapi2.saapa.ir root means TLS & host are reachable.)"
}

install_fetcher() {
  check_connectivity
  echo ""
  echo "Creating isolated directory: $APP_DIR"
  sudo mkdir -p "$APP_DIR" "$LOG_DIR"
  sudo chown -R "$(id -u):$(id -g)" "$APP_DIR" "$LOG_DIR"

  echo "Fetching lightweight Python scripts from main..."
  for file in khamooshi_config.py khamooshi_notify.py bargheman_special_fetch.py; do
    if [[ -f "./$file" ]]; then
      cp "./$file" "$APP_DIR/$file"
    else
      curl -fsSL "$REPO_RAW/$file" -o "$APP_DIR/$file"
    fi
  done

  if [[ ! -d "$APP_DIR/.venv" ]]; then
    echo "Creating isolated Python virtualenv..."
    python3 -m venv "$APP_DIR/.venv"
  fi

  echo "Installing lightweight dependencies (requests, jdatetime, tzdata, truststore)..."
  "$APP_DIR/.venv/bin/pip" install --quiet --upgrade pip
  "$APP_DIR/.venv/bin/pip" install --quiet requests jdatetime tzdata truststore

  if [[ ! -f "$APP_DIR/.env" ]]; then
    cat > "$APP_DIR/.env" <<'EOF'
WORKER_SYNC_URL="https://bbs-bargh-bot.sajadkazemi1380.workers.dev/sync"
WORKER_SYNC_SECRET=""
FETCH_SOURCE="arvan-vps-cron"
AUTO_DISCOVER_MAZTOZI_SOURCES="0"
BARGHEMAN_AUTHORIZATION=""
BARGHEMAN_PLANNED_TEMPLATE=""
EOF
    chmod 600 "$APP_DIR/.env"
    echo "Created $APP_DIR/.env (chmod 600). Fill in your secrets before enabling cron."
  else
    chmod 600 "$APP_DIR/.env"
    echo "Keeping existing $APP_DIR/.env untouched."
  fi

  cat > "$APP_DIR/run_maztozi.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd /opt/bbs-bargh-fetcher
set -a
source ./.env
set +a
exec /usr/bin/flock -n /tmp/bbs-bargh-maztozi.lock \
  ./.venv/bin/python ./khamooshi_notify.py \
  >> /var/log/bbs-bargh/maztozi.log 2>&1
EOF

  cat > "$APP_DIR/run_bargheman.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd /opt/bbs-bargh-fetcher
set -a
source ./.env
set +a
exec /usr/bin/flock -n /tmp/bbs-bargh-bargheman.lock \
  ./.venv/bin/python ./bargheman_special_fetch.py \
  >> /var/log/bbs-bargh/bargheman.log 2>&1
EOF

  chmod +x "$APP_DIR/run_maztozi.sh" "$APP_DIR/run_bargheman.sh"

  echo ""
  echo "Install complete!"
  echo "Next steps:"
  echo "  1) Edit secrets:   nano $APP_DIR/.env"
  echo "  2) Test Maztozi:   $APP_DIR/run_maztozi.sh && tail -n 30 $LOG_DIR/maztozi.log"
  echo "  3) Test Bargheman: $APP_DIR/run_bargheman.sh && tail -n 30 $LOG_DIR/bargheman.log"
  echo "  4) Enable cron:    bash deploy_arvan_cron.sh --install-cron"
}

install_cron() {
  local tmp_cron
  tmp_cron="$(mktemp)"
  crontab -l 2>/dev/null | grep -v "bbs-bargh-fetcher" > "$tmp_cron" || true
  {
    echo "# BBS_bargh hourly Maztozi sync (UTC :17)"
    echo "17 * * * * /opt/bbs-bargh-fetcher/run_maztozi.sh"
    echo "# BBS_bargh Bargheman special sync (00:30, 06:00, 12:00, 18:00 Asia/Tehran = 21:00, 02:30, 08:30, 14:30 UTC)"
    echo "0 21 * * * /opt/bbs-bargh-fetcher/run_bargheman.sh"
    echo "30 2,8,14 * * * /opt/bbs-bargh-fetcher/run_bargheman.sh"
  } >> "$tmp_cron"
  crontab "$tmp_cron"
  rm -f "$tmp_cron"
  echo "Crontab updated cleanly:"
  crontab -l | grep -A1 "BBS_bargh"
}

case "$MODE" in
  --check) check_connectivity ;;
  --install) install_fetcher ;;
  --install-cron) install_cron ;;
  *)
    echo "Usage: bash deploy_arvan_cron.sh [--check|--install|--install-cron]"
    exit 1
    ;;
esac
