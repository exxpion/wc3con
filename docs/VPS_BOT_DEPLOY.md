# Инструкция по установке бота expbot на VPS (тестовый сервер)

## 1. Создание каталога для карт

```bash
mkdir -p /opt/wc3con-test/server/maps
```

## 2. Обновление кода на VPS

```bash
cd /opt/wc3con-test
git fetch origin
git checkout test/bot-host
git pull origin test/bot-host
```

## 3. Установка зависимостей

**Важно:** Копируем `package-lock.json` из prod-сервера (корень), чтобы зависимости совпадали:

```bash
cp /opt/wc3con/package-lock.json /opt/wc3con-test/
npm ci --workspace=server
```

## 4. Компиляция серверного кода

```bash
cd /opt/wc3con-test/server
npx tsc
```

## 5. Запуск expbot через pm2

Бот запускается как **отдельный процесс** `expbot`:

```bash
cd /opt/wc3con-test/server
pm2 start dist/bot/index.js --name expbot --time
pm2 save
```

**Переменные окружения** (если нужны):
- `BOT_UDP_PORT=6112` (UDP порт для SEARCHGAME, по умолчанию 6112)
- `BOT_TCP_PORT=6113` (TCP порт для подключения игроков, по умолчанию 6113)
- `BOT_HTTP_PORT=6120` (HTTP API для управления ботом, localhost, по умолчанию 6120)
- `MAPS_DIR=/opt/wc3con-test/server/maps` (каталог карт, по умолчанию `./maps`)

Если переменные не заданы, используются дефолтные значения.

## 6. Перезапуск основного сервера

```bash
pm2 restart wc3-server-test
```

## 7. Проверка статуса

```bash
pm2 list
pm2 logs expbot --lines 20
pm2 logs wc3-server-test --lines 20
```

Ожидается:
- `expbot` — online
- `wc3-server-test` — online
- В логах expbot: `[ExpBot UDP] listening on 0.0.0.0:6112`, `[ExpBot TCP] listening on 0.0.0.0:6113`, `[ExpBot HTTP] listening on 127.0.0.1:6120`

## 8. Открытие портов бота

**UDP 6112** и **TCP 6113** должны быть открыты для входящих подключений (это порты, куда игроки подключаются из Warcraft III):

```bash
sudo ufw allow 6112/udp
sudo ufw allow 6113/tcp
sudo ufw status | grep 611
```

## 9. Тестирование бота

**Проверка HTTP API (localhost):**

```bash
curl http://127.0.0.1:6120/health
# Ожидается: {"status":"ok"}

curl http://127.0.0.1:6120/status
# Ожидается: {"active":false,"gameName":null,"mapName":null,"playerCount":0}
```

**Проверка UDP SEARCHGAME (локально на VPS, ncat/nc):**

```bash
echo -ne '\xf7\x2f\x00\x00' | nc -u -w 1 127.0.0.1 6112 | xxd
```

Если игра не создана, ответа не будет. После создания игры через коннектор ожидается бинарный пакет `GAMEINFO`.

## 10. Загрузка карт с клиента

Карты загружаются **автоматически** из коннектора:
1. Игрок нажимает **«Карта»** → выбирает `.w3x` или `.w3m` файл
2. Коннектор отправляет файл на сервер через `POST /api/maps/upload`
3. Сервер сохраняет карту в `/opt/wc3con-test/server/maps/<имя_файла>`
4. При создании комнаты бот использует эту карту

**Ручная загрузка (если нужно):**

```bash
scp mymap.w3x root@185.125.101.19:/opt/wc3con-test/server/maps/
```

---

## Порты тестового сервера (сводка)

| Порт | Протокол | Назначение | Доступ |
|------|----------|------------|--------|
| 3001 | HTTP | Fastify API сервера (регистрация, auth, /health) | Внешний |
| 3001 | WebSocket | WS relay для коннектора | Внешний |
| 6112 | UDP | Бот: SEARCHGAME (обнаружение игры в WC3) | Внешний |
| 6113 | TCP | Бот: подключение игроков (W3GS протокол) | Внешний |
| 6120 | HTTP | Бот: HTTP API (управление ботом) | Localhost |

---

## Как создать игру через коннектор

1. Запустить `WC3-Connector-TEST.exe`
2. Залогиниться
3. Нажать **«Карта»** → выбрать `.w3x` / `.w3m`
4. Ввести название игры
5. Нажать **«Создать»**
6. Бот автоматически создаст LAN-игру в Warcraft III
7. Все игроки (включая создателя) нажимают **«Запустить WC3»** → Локальная сеть → видят игру
8. Любой игрок в игровом чате пишет `!s` → игра стартует мгновенно

---

## Команды pm2

```bash
# Список процессов
pm2 list

# Логи бота
pm2 logs expbot

# Перезапуск бота
pm2 restart expbot

# Остановка бота
pm2 stop expbot

# Удаление процесса бота
pm2 delete expbot

# Перезапуск сервера
pm2 restart wc3-server-test

# Показать детали процесса
pm2 show expbot
pm2 show wc3-server-test
```

---

## Проверка прода (что он не пострадал)

```bash
pm2 show wc3-server | grep -E "uptime|restarts"
curl http://185.125.101.19:3000/health
```

`restarts` должен остаться 0 (или прежним), uptime не должен обнулиться.

---

## Откат (если что-то пошло не так)

```bash
pm2 delete expbot
pm2 restart wc3-server-test
# Вернуться на main:
cd /opt/wc3con-test
git checkout main
git pull origin main
npm ci --workspace=server
cd server && npx tsc
pm2 restart wc3-server-test
```

---

## Следующие этапы

- **Этап 2:** Невидимый слот бота (сейчас бот не занимает слот в игре)
- **Этап 3:** Загрузка `.w3x` / `.w3m` карт и парсинг слотов (сейчас бот не читает файлы карт)
- **Этап 4:** Команды в игровом чате (`!ping`, `!kick`, `!start` с отсчётом)
