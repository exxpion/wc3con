# Тестовый сервер с ботом-хостом (ветка `test/bot-host`)

Тест: `/opt/wc3con-test`, порт `3001`, pm2 `wc3-server-test`, бот — отдельный процесс pm2 `expbot`.
Прод (`/opt/wc3con`, порт 3000, `wc3-server`, ветка `main`) **не трогаем**.

Запрещено: `pm2 restart all|stop all|delete all|kill`, `deploy.sh`, любые команды в `/opt/wc3con`.

## Как это работает

```
WC3 гостя ─TCP→ коннектор (127.0.0.1:случайный порт) ─WebSocket→ wc3-server-test (:3001)
                                                                     │ TCP 127.0.0.1:6113
                                                                     ▼
                                                               expbot (бот-хост)
```

- `wc3-server-test` принимает комнаты/WebSocket и туннелирует TCP игроков к боту.
- `expbot` слушает **только 127.0.0.1**: UDP 6112 (поиск игры), TCP 6113 (игроки), HTTP 6120 (управление).
  Наружу эти порты открывать **не нужно**. В `ufw` нужен только `3001/tcp`.
- Сервер ходит к боту по `http://127.0.0.1:6120`. Если `expbot` не запущен, при создании комнаты
  будет ошибка «Бот не смог создать игру: fetch failed».

## Файлы, которых нет в git (кладём вручную)

| Что | Куда на VPS | Откуда |
|-----|-------------|--------|
| `common.j`, `blizzard.j` | `/opt/wc3con-test/server/bot-data/` | папка `server/bot-data` из локального проекта (или `node scripts/extract-war3-scripts.mjs`) |
| `server/.env` | `/opt/wc3con-test/server/.env` | создать вручную, см. ниже |

Без `bot-data` загрузка карты падает с ошибкой «Нет common.j/blizzard.j».

```bash
mkdir -p /opt/wc3con-test/server/bot-data /opt/wc3con-test/server/maps
# с локального ПК:
scp server/bot-data/common.j server/bot-data/blizzard.j root@185.125.101.19:/opt/wc3con-test/server/bot-data/
```

`/opt/wc3con-test/server/.env` (не копировать с локального ПК и с прода!):

```env
PORT=3001
HOST=0.0.0.0
NODE_ENV=production
JWT_SECRET=<node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
```

Важно: `HOST=127.0.0.1` сделает сервер недоступным снаружи (клиенты не подключатся).

## Обновление (безопасный порядок)

Не собирать, пока на проде идёт игра. Всё через `nice`, чтобы не нагружать VPS.

```bash
cd /opt/wc3con-test
git fetch origin
git checkout test/bot-host
git pull --ff-only origin test/bot-host

# НЕ копировать package-lock.json с прода: в нём нет stormlib-js и @fastify/multipart,
# из-за чего `npm ci` падает ("package.json and package-lock.json are not in sync").
nice -n 19 npm install --workspace=server --include-workspace-root=false
nice -n 19 npm run build --workspace=server

pm2 restart wc3-server-test
pm2 describe expbot >/dev/null 2>&1 \
  && pm2 restart expbot \
  || pm2 start /opt/wc3con-test/server/dist/bot/index.js --name expbot --cwd /opt/wc3con-test/server
pm2 save
```

Или одной командой: `bash /opt/wc3con-test/scripts/vps-update-test.sh`.

## Проверка

```bash
pm2 list                                   # wc3-server-test и expbot: online; wc3-server (прод) не перезапускался
curl -s 127.0.0.1:3001/health              # {"status":"ok",...}
curl -s 127.0.0.1:6120/health              # {"status":"ok"}
curl -s 127.0.0.1:6120/status              # {"active":false} пока игры нет
pm2 logs expbot --lines 20 --nostream      # UDP listening on 127.0.0.1:6112 / TCP ... :6113
pm2 describe wc3-server-test | grep "exec cwd"   # /opt/wc3con-test/server
```

## Частые ошибки

| Сообщение | Причина |
|-----------|---------|
| `Бот не смог создать игру: fetch failed` | `expbot` не запущен или упал (`pm2 logs expbot`) |
| `Нет common.j/blizzard.j в ...` | не скопирована папка `bot-data` |
| `ENOENT ... maps/<файл>` | карта не загружена (кнопка «Карта» в коннекторе делает upload) |
| `Недопустимое имя карты` | имя > 39 символов или не латиница/цифры/`._-()[]` |
| `Bot is busy: a bot room already exists` | бот держит одну игру; закройте существующую комнату |
| EADDRINUSE 6112/6113/6120 | порт занят: другой экземпляр бота; `BOT_UDP_PORT`/`BOT_TCP_PORT`/`BOT_HTTP_PORT` в `.env` (читается и сервером, и ботом) |
| Клиент не подключается | `HOST=127.0.0.1` в `.env`, закрыт `3001/tcp` в ufw, либо exe собран со старым адресом |

## Откат

```bash
pm2 delete expbot && pm2 save
git -C /opt/wc3con-test checkout <прежний_коммит>
nice -n 19 npm run build --workspace=server
pm2 restart wc3-server-test
```
