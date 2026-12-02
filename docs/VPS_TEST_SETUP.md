# Инструкция: развёртывание тестового сервера на VPS

> **Ветка:** `test/bot-host`  
> **Каталог:** `/opt/wc3con-test`  
> **Порт:** `3001`  
> **pm2-процесс:** `wc3-server-test`

---

## ⚠️ Предупреждения

- **Не используйте** `deploy.sh` из репозитория — он делает `pm2 delete wc3-server` и удалит прод.
- **Никогда** не используйте `pm2 restart all`, `pm2 stop all`, `pm2 delete all`, `pm2 kill` — всегда указывайте имя `wc3-server-test`.
- **Не меняйте** прод-каталог `/opt/wc3con`, прод-порт `3000` и pm2-процесс `wc3-server`.

---

## 0. Перед началом — проверить прод

```bash
pm2 list
```

Убедитесь, что `wc3-server` работает: `status = online`, `↺ 0` (не перезапускался). Запомните значения `uptime` и `↺`.

---

## 1. Проверить swap

Сборка TypeScript на 1 CPU без swap может вызвать скачки пинга на проде.

```bash
swapon --show
free -h
```

Если swap пуст (нет строк после заголовка), создайте 2 ГБ:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
swapon --show
```

---

## 2. Клонировать ветку

```bash
cd /opt
git clone --branch test/bot-host https://github.com/exxpion/wc3con.git wc3con-test
cd wc3con-test
```

---

## 3. Создать `.env`

Создайте файл `/opt/wc3con-test/server/.env` вручную — **не копируйте** прод-файл:

```bash
cat > /opt/wc3con-test/server/.env << 'EOF'
PORT=3001
HOST=0.0.0.0
NODE_ENV=production
JWT_SECRET=ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_СТРОКУ_МИН_32_СИМВОЛА
EOF
```

> Сгенерировать JWT_SECRET можно командой:  
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
>
> SMTP-переменные (`SMTP_HOST`, `SMTP_USER` и т.д.) не задавайте: в тесте письма не нужны.

**Не коммитьте `.env` в git.**

---

## 4. Установить зависимости и собрать сервер

Запускайте через `nice -n 19`, чтобы не нагружать прод. **Не собирайте во время активной игры на проде.**

```bash
cd /opt/wc3con-test
nice -n 19 npm ci --workspace=server --include-workspace-root=false
nice -n 19 npm run build --workspace=server
```

---

## 5. Запустить через pm2

```bash
pm2 start /opt/wc3con-test/server/dist/index.js \
  --name wc3-server-test \
  --cwd /opt/wc3con-test/server \
  --max-memory-restart 300M

pm2 save
```

---

## 6. Открыть порт в файрволе

```bash
sudo ufw allow 3001/tcp
sudo ufw status
```

---

## 7. Проверка

**Здоровье обоих серверов:**

```bash
curl 127.0.0.1:3001/health
curl 127.0.0.1:3000/health
```

Оба должны вернуть `{"status":"ok","timestamp":...}`.

**Прод не пострадал:**

```bash
pm2 list
```

Сравните `uptime` и `↺` у `wc3-server` с тем, что было до начала. Они не должны измениться.

**exec cwd тестового сервера:**

```bash
pm2 describe wc3-server-test | grep "exec cwd"
```

Должно быть `/opt/wc3con-test/server` (не `/opt/wc3con`).

**База данных создана только в тестовом каталоге:**

```bash
ls /opt/wc3con-test/server/wc3connector.db
ls /opt/wc3con/server/wc3connector.db  # должен быть старый, не затронутый
```

---

## 8. Откат (при необходимости)

```bash
pm2 delete wc3-server-test
pm2 save
sudo ufw delete allow 3001/tcp
```

Удалять каталог `/opt/wc3con-test` только после вашего явного решения:

```bash
# Только если вы уверены:
# rm -rf /opt/wc3con-test
```

---

## Итоговая таблица изоляции

| | Прод | Тест |
|---|---|---|
| Ветка git | `main` | `test/bot-host` |
| Каталог | `/opt/wc3con` | `/opt/wc3con-test` |
| Порт | `3000` | `3001` |
| pm2 | `wc3-server` | `wc3-server-test` |
| База данных | `/opt/wc3con/server/wc3connector.db` | `/opt/wc3con-test/server/wc3connector.db` |
| `JWT_SECRET` | прод | новый, отдельный |
| Electron `appId` | `com.wc3connector.app` | `com.wc3connector.app.test` |
| `userData` | `%APPDATA%\WC3 Connector` | `%APPDATA%\WC3 Connector TEST` |
| WS Protocol Version | `1` | `2` |
