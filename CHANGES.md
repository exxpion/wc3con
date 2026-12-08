# Исправления тестовой сборки (ветка test/bot-host)

## Клиент (коннектор)
1. `connector/src/main/index.ts`: адрес сервера по умолчанию был `http://127.0.0.1:3001` (локальная отладка),
   поэтому собранный exe не мог подключиться к VPS. Теперь по умолчанию `http://185.125.101.19:3001`
   (переопределяется `WC3_SERVER_HTTP_URL` / `WC3_SERVER_WS_URL`).
2. `ws-relay-client.ts` + `index.ts`: причина закрытия комнаты (`reason`) доходит до клиента; при `bot_error`
   ошибка бота больше не затирается текстом «Хост закрыл комнату».
3. `connector/public/index.html`: `showPanel` и обработчик Enter обращались к несуществующим элементам
   (`registerCodeFields`, `forgotEmailFields`, `forgotCodeFields`) и бросали TypeError. Добавлены проверки на null.
4. `connector/build-exe.cmd`: сборка `out\WC3-Connector-TEST.exe` одной командой.

## Сервер
5. `server/src/env.ts` (новый, импортируется первым в `index.ts` и `bot/index.ts`): `.env` читался уже после
   загрузки модулей и вообще не читался процессом бота, поэтому `MAPS_DIR`, `BOT_DATA_DIR`, `BOT_*_PORT`
   из `.env` игнорировались.
6. `server/src/index.ts`: pino-pretty (devDependency) подключается, только если установлен. Раньше при
   `NODE_ENV != production` и отсутствии dev-пакетов сервер падал при старте.

## Репозиторий и деплой
7. `scripts/check-protocol.cjs` требовал версию протокола 1, в тестовой ветке она 2 — проверка всегда падала.
8. Удалено 66 мусорных скомпилированных файлов рядом с исходниками (`*.js`, `*.d.ts`, `*.map` в `src/`,
   `connector/vite.config.js`): `vite.config.js` перекрывал `vite.config.ts`. Добавлены правила в `.gitignore`.
9. `docs/VPS_BOT_DEPLOY.md` переписан: бот слушает только 127.0.0.1 (порты 6112/6113 не открывать), `bot-data`
   нужно копировать вручную (в git его нет), `package-lock.json` с прода копировать нельзя (`npm ci` падает),
   таблица типичных ошибок. Добавлен `scripts/vps-update-test.sh` (только тест, без `pm2 ... all`).

## Что проверено / не проверено
- Проверено: компиляция (emit) сервера и клиента, `check:protocol`, `test:protocol` (3/3), e2e бота на протоколе
  WC3 (лобби, join, скачивание карты, `!s`, игра, выход) — с заглушкой разбора MPQ.
- Не проверено: разбор настоящей карты (нужен `stormlib-js`), работа WebSocket-сервера, сборка Electron, игра в WC3.
