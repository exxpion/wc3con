# Запуск бота expbot на VPS (тестовая ветка)

Все команды выполняет владелец. Прод (`/opt/wc3con`, порт 3000, `wc3-server`) не трогаем.

## 0. Перед началом
- Не собирать и не обновлять ничего, пока на проде идёт игра.
- `pm2 list`: запомнить `uptime` и `↺` у `wc3-server`.

## 1. Обновить тестовый сервер
```bash
cd /opt/wc3con-test && git fetch origin && git checkout test/bot-host && git pull
npm run build --workspace=server
pm2 restart wc3-server-test
curl 127.0.0.1:3001/health
```

## 2. Запустить бота expbot
Бот — это отдельный процесс, который создаёт LAN-игры Warcraft III по команде от сервера коннектора.

```bash
cd /opt/wc3con-test/server
pm2 start dist/bot/index.js --name expbot --cwd /opt/wc3con-test/server
pm2 save
pm2 logs expbot --lines 20
curl 127.0.0.1:6120/health
```

Если порты 6112 (UDP) или 6113 (TCP) заняты, задать переменные окружения:
```bash
pm2 delete expbot
pm2 start dist/bot/index.js --name expbot --cwd /opt/wc3con-test/server \
  -- BOT_UDP_PORT=6115 BOT_TCP_PORT=6116
pm2 save
```
И обновить `/opt/wc3con-test/server/.env`:
```
BOT_UDP_PORT=6115
BOT_TCP_PORT=6116
```

## 3. Игра
- Игрок запускает `WC3-Connector-TEST.exe`, входит, создаёт лобби и выбирает карту.
- Бот автоматически создаёт LAN-игру в Warcraft III (эмулирует хост).
- Остальные игроки заходят в комнату, как обычно.
- Игра появляется в Warcraft III → Локальная сеть.
- В игровом чате любой игрок может написать `!s` → бот стартует карту моментально.
- Играть не меньше 10 минут, сравнить пинг с режимом «хост».

## 4. Что прислать мне
- `pm2 list` до и после;
- `pm2 logs expbot --lines 50 --nostream`;
- `pm2 logs wc3-server-test --lines 50 --nostream`;
- пинг в игре у каждого игрока, сравнение с режимом «хост».

## Откат
```bash
pm2 delete expbot && pm2 save
git -C /opt/wc3con-test checkout <прежний_коммит>
npm run build --workspace=server
pm2 restart wc3-server-test
```

## Важно
- Порты бота (6112 UDP, 6113 TCP) слушают только `127.0.0.1` — наружу их не открывать (`ufw` не трогать).
- Не использовать `deploy.sh`, `pm2 restart all`, `pm2 stop all`, `pm2 delete all`, `pm2 kill`.

