#!/usr/bin/env bash
# Обновление ТЕСТОВОГО сервера на VPS. Прод (/opt/wc3con, wc3-server) не затрагивается.
set -euo pipefail

TEST_DIR=/opt/wc3con-test
BRANCH=test/bot-host
SERVER_PM2=wc3-server-test
BOT_PM2=expbot
PORT=3001

cd "$TEST_DIR"
[[ "$(pwd)" == "$TEST_DIR" ]] || { echo "Не тот каталог"; exit 1; }

git fetch origin
git checkout "$BRANCH"
git pull --ff-only origin "$BRANCH"

[[ -f server/.env ]] || { echo "Нет server/.env (см. docs/VPS_BOT_DEPLOY.md)"; exit 1; }
[[ -f server/bot-data/common.j && -f server/bot-data/blizzard.j ]] || {
  echo "Нет server/bot-data/common.j и blizzard.j (см. docs/VPS_BOT_DEPLOY.md)"; exit 1; }
if grep -q '^HOST=127.0.0.1' server/.env; then
  echo "ВНИМАНИЕ: в server/.env HOST=127.0.0.1 — клиенты снаружи не подключатся (нужно 0.0.0.0)"
fi

nice -n 19 npm install --workspace=server --include-workspace-root=false
nice -n 19 npm run build --workspace=server

pm2 restart "$SERVER_PM2"
if pm2 describe "$BOT_PM2" >/dev/null 2>&1; then
  pm2 restart "$BOT_PM2"
else
  pm2 start "$TEST_DIR/server/dist/bot/index.js" --name "$BOT_PM2" --cwd "$TEST_DIR/server"
fi
pm2 save

sleep 3
curl --fail -s "http://127.0.0.1:$PORT/health" && echo
curl --fail -s "http://127.0.0.1:6120/health" && echo
pm2 list
