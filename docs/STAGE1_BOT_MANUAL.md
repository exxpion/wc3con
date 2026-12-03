# Этап 1: ручной эксперимент с ботом на VPS

Все команды выполняет владелец. Прод (`/opt/wc3con`, порт 3000, `wc3-server`) не трогаем.

## 0. Перед началом
- Не собирать и не обновлять ничего, пока на проде идёт игра.
- `pm2 list`: запомнить `uptime` и `↺` у `wc3-server`.
- `swapon --show`: если пусто, создать swap 2 ГБ.

## 1. Обновить тестовый сервер (только wc3-server-test)
```bash
cd /opt/wc3con-test && git fetch origin && git checkout test/bot-host && git pull
npm run build --workspace=server
pm2 restart wc3-server-test
curl 127.0.0.1:3001/health
```
Не использовать `deploy.sh`, `pm2 restart all`, `pm2 stop all`, `pm2 delete all` и `pm2 kill`.

## 2. Собрать и настроить бота (Aura)
```bash
cd /opt && git clone https://github.com/Josko/aura-bot.git aura-test
cd aura-test && make -j1
```
В `aura.cfg` проверить по комментариям в самом файле (названия ключей зависят от версии):
- порт игры (TCP) не должен совпадать с 3000/3001;
- каталог с War3-файлами (нужна версия 1.26);
- LAN-вещание только на localhost; порт бота наружу не открывать (`ufw` не трогать).

Положить карту в каталог карт бота и запустить бота (в `screen`/`tmux`, не через pm2 restart all).

## 3. Проверка бота
- В консоли бота создать игру на нужной карте (`!pub <карта>` или `!priv <карта>`).
- Проверить, что бот отвечает на UDP SEARCHGAME на 127.0.0.1:6112. Если порт другой, задать его в переменной окружения `BOT_UDP_PORT` для `wc3-server-test`.

## 4. Игра
- Каждый игрок запускает `WC3-Connector-TEST.exe`, входит и жмёт «Создать комнату» с режимом «бот».
- Остальные заходят в эту комнату, как обычно.
- Игра появляется в Warcraft III → Локальная сеть. Играть не меньше 10 минут.

## 5. Что прислать мне
- `pm2 list` до и после;
- `pm2 logs wc3-server-test --lines 100 --nostream`;
- пинг в игре у каждого игрока, сравнение с режимом «хост».

## Откат
```bash
git -C /opt/wc3con-test checkout <прежний_коммит>
npm run build --workspace=server
pm2 restart wc3-server-test
```
