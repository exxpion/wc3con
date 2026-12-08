import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import * as path from 'path';
import { UDPBroadcaster } from './wc3/udp-broadcaster';
import { TCPProxy, HostTunnel } from './wc3/tcp-proxy';
import { WSRelayClient, TunnelMessage } from './wc3/ws-relay-client';

let mainWindow: BrowserWindow | null = null;
let chatWindow: BrowserWindow | null = null;
let udpBroadcaster: UDPBroadcaster | null = null;
let tcpProxy: TCPProxy | null = null;
let hostTunnel: HostTunnel | null = null;
let wsClient: WSRelayClient | null = null;

// Роль в текущей комнате
let role: 'host' | 'guest' | null = null;
// Хост: нашли ли мы уже игру в локальном WC3
let hostGameFound = false;
// Гость: показываем ли мы уже игру хоста в локальном WC3
let guestAnnounced = false;
let hostGamePort = 0;
let currentUserId: number | null = null;
let currentUsername: string | null = null;
// Участники текущей комнаты (для окна чата)
let roomPlayers: Array<{ userId: number; username: string }> = [];
// Текущий пинг (RTT в миллисекундах)
let currentPing: number | null = null;

// Отслеживание завершения игры (хост)
let lastGameInfoTime = 0;
let gameEndedTimer: NodeJS.Timeout | null = null;
const GAME_END_TIMEOUT_MS = 15_000; // 15 сек без GAMEINFO = игра закончилась
// Автозакрытие лобби при пропаже GAMEINFO ОТКЛЮЧЕНО: во время долгой загрузки карты
// Warcraft III перестаёт рассылать GAMEINFO, и лобби закрывалось до того, как все успевали
// загрузиться. Чтобы вернуть функцию, поставьте true.
const AUTO_CLOSE_ON_GAMEINFO_TIMEOUT = false;

// Тестовый сервер на VPS (pm2: wc3-server-test, порт 3001). Для локальной отладки
// адрес можно переопределить: WC3_SERVER_HTTP_URL=http://127.0.0.1:3001
const DEFAULT_TEST_SERVER_URL = 'http://185.125.101.19:3001';
const API_URL = process.env.WC3_SERVER_HTTP_URL || DEFAULT_TEST_SERVER_URL;
const SERVER_URL = process.env.WC3_SERVER_WS_URL || API_URL.replace(/^http/, 'ws') + '/ws';
// Порт самого Warcraft III. Коннектор его НЕ занимает — он только обращается к WC3 по этому порту.
const WC3_PORT = 6112;

// Иконка окон. Лежит в dist/assets (туда её копирует build-icon.js), поэтому
// попадает внутрь app.asar и находится и в dev-режиме, и в собранном .exe.
const APP_ICON_PATH = path.join(__dirname, '../assets/icon.ico');
function loadAppIcon() {
  const img = nativeImage.createFromPath(APP_ICON_PATH);
  if (img.isEmpty()) console.error('[ICON] не удалось загрузить иконку:', APP_ICON_PATH);
  return img;
}

// Нужен Windows для группировки окон и корректной иконки на панели задач.
// Значение совпадает с appId в package.json.
app.setAppUserModelId('com.wc3connector.app.test');
// Изолировать userData от прод-версии, чтобы токены теста и прода не перемешивались.
app.setPath('userData', path.join(app.getPath('appData'), 'WC3 Connector TEST'));

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 850,
    height: 650,
    resizable: false,
    title: 'WC3 Connector TEST',
    icon: loadAppIcon(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // Load renderer HTML
  const htmlPath = path.join(__dirname, '../renderer/index.html');
  mainWindow.setMenu(null);
  mainWindow.loadFile(htmlPath);
  if (!app.isPackaged) mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
    cleanup();
  });
}

function sendToRenderer(channel: string, data?: any) {
  mainWindow?.webContents.send(channel, data);
}

function sendToChat(channel: string, data?: any) {
  chatWindow?.webContents.send(channel, data);
}

function openChatWindow() {
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.focus();
    return;
  }
  chatWindow = new BrowserWindow({
    width: 700,
    height: 500,
    minWidth: 500,
    minHeight: 350,
    title: '[TEST] Чат лобби',
    icon: loadAppIcon(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'chat-preload.js'),
    },
  });
  chatWindow.setMenu(null);
  chatWindow.loadFile(path.join(__dirname, '../renderer/chat.html'));
  if (!app.isPackaged) chatWindow.webContents.openDevTools({ mode: 'detach' });
  chatWindow.on('closed', () => { chatWindow = null; });
  // Отправить текущий список участников как только окно загрузится
  chatWindow.webContents.once('did-finish-load', () => {
    sendToChat('chat:players', roomPlayers);
  });
}

function closeChatWindow() {
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.webContents.send('chat:room-closed');
    // Небольшая задержка, чтобы рендерер успел показать уведомление
    setTimeout(() => { chatWindow?.close(); chatWindow = null; }, 1500);
  }
}

function notice(text: string) {
  console.log('NOTICE:', text);
  sendToRenderer('connector:notice', text);
}

/** Сбросить всё, что связано с текущей комнатой (сетевой стек остаётся) */
function resetRoomState() {
  udpBroadcaster?.reset();
  tcpProxy?.closeAll();
  hostTunnel?.closeAll();
  if (gameEndedTimer) clearTimeout(gameEndedTimer);
  gameEndedTimer = null;
  lastGameInfoTime = 0;
  role = null;
  hostGameFound = false;
  guestAnnounced = false;
  hostGamePort = 0;
  roomPlayers = [];
  closeChatWindow();
}

function cleanup() {
  resetRoomState();

  udpBroadcaster?.stop();
  udpBroadcaster = null;

  tcpProxy?.stop();
  tcpProxy = null;

  hostTunnel = null;

  wsClient?.disconnect();
  wsClient = null;
}

// ─── Сетевой стек (создаётся при входе) ──────────────────────────────────────

async function startNetworkStack(): Promise<{ success: boolean; error?: string }> {
  try {
    udpBroadcaster = new UDPBroadcaster(WC3_PORT);

    // Режим гостя: WC3 подключается к нашему прокси (порт выбирает система, НЕ 6112)
    tcpProxy = new TCPProxy({
      onOpen: (conn) => wsClient?.sendTunnel({ conn, op: 'open' }),
      onData: (conn, data) => wsClient?.sendTunnel({ conn, op: 'data', data }),
      onClose: (conn) => wsClient?.sendTunnel({ conn, op: 'close' }),
    });
    await tcpProxy.start();

    // Режим хоста: туннели к нашему собственному WC3
    hostTunnel = new HostTunnel({
      wc3Port: WC3_PORT,
      onData: (userId, conn, data) => wsClient?.sendTunnel({ to: userId, conn, op: 'data', data }),
      onClose: (userId, conn) => wsClient?.sendTunnel({ to: userId, conn, op: 'close' }),
    });

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

// ─── Отслеживание завершения игры ───────────────────────────────────────────

function resetGameEndedTimer() {
  if (gameEndedTimer) clearTimeout(gameEndedTimer);
  gameEndedTimer = null;
  lastGameInfoTime = Date.now();

  if (!AUTO_CLOSE_ON_GAMEINFO_TIMEOUT) return;

  if (role === 'host') {
    gameEndedTimer = setTimeout(() => {
      if (role === 'host' && lastGameInfoTime > 0 && Date.now() - lastGameInfoTime >= GAME_END_TIMEOUT_MS) {
        console.log('[GAME] Host detected game end after 15s without GAMEINFO');
        wsClient?.sendGameEnded();
        resetRoomState();
        sendToRenderer('connector:room-left');
        notice('Игра завершена — лобби закрыто');
      }
    }, GAME_END_TIMEOUT_MS);
  }
}

// ─── Обработка туннельного трафика ───────────────────────────────────────────

function handleTunnel(msg: TunnelMessage) {
  if (role === 'host') {
    // гость -> наш WC3
    const userId = msg.from;
    if (userId === undefined) return;
    switch (msg.op) {
      case 'open':
        if (hostGamePort > 0) {
          hostTunnel?.open(userId, msg.conn, hostGamePort);
        } else {
          // hostGamePort может быть 0 если WC3 перестал отвечать на SEARCHGAME
          // (например во время загрузки карты). Используем дефолтный порт WC3.
          console.warn('[TUNNEL] hostGamePort not set, falling back to WC3_PORT:', WC3_PORT);
          hostTunnel?.open(userId, msg.conn, WC3_PORT);
        }
        break;
      case 'data':
        if (msg.data) hostTunnel?.write(userId, msg.conn, msg.data);
        break;
      case 'close':
        hostTunnel?.close(userId, msg.conn);
        break;
      case 'close_all':
        hostTunnel?.closeAllForUser(userId);
        break;
    }
  } else if (role === 'guest') {
    // хост -> наш WC3
    switch (msg.op) {
      case 'data':
        if (msg.data) tcpProxy?.write(msg.conn, msg.data);
        break;
      case 'close':
        tcpProxy?.close(msg.conn);
        break;
    }
  }
}

// ─── Подключение к серверу после входа ───────────────────────────────────────

function connectWSClient(token: string) {
  wsClient = new WSRelayClient({
    serverUrl: SERVER_URL,
    token,

    onConnected: () => {
      console.log('Connected to relay server');
      sendToRenderer('connector:status', { connected: true });
    },

    onReconnectExpired: () => {
      console.warn('Relay reconnect grace period expired locally');
      resetRoomState();
      sendToRenderer('connector:room-left');
      notice('Время переподключения истекло. Вы исключены из комнаты');
    },

    onDisconnected: () => {
      console.log('Disconnected from relay server; preserving room and TCP sockets during reconnect grace period');
      // Stop advertising stale GAMEINFO, but keep TCP endpoints alive so queued relay data
      // can be flushed if the WebSocket returns within the server's 180s grace period.
      udpBroadcaster?.reset();
      guestAnnounced = false;
      sendToRenderer('connector:status', { connected: false });
      notice('Связь с игровым relay потеряна. Ожидаем переподключения (до 180 секунд)');
    },

    // ── Мы создали комнату: мы ХОСТ ──
    onRoomCreated: (roomId, room) => {
      console.log('Room created:', roomId);
      if (room?.mode === 'bot') {
        // Режим «бот»: создатель — такой же гость, probe не запускаем
        role = 'guest';
        guestAnnounced = false;
        currentPing = null;
        roomPlayers = currentUserId && currentUsername
          ? [{ userId: currentUserId, username: currentUsername }] : [];
        openChatWindow();
        wsClient?.sendPing();
        sendToRenderer('connector:banner', {
          title: 'Комната-бот создана — ждём игру бота',
          hint: 'Когда бот создаст игру, она появится в Warcraft III → Локальная сеть',
        });
        sendToRenderer('connector:room-created', roomId);
        return;
      }
      role = 'host';
      hostGameFound = false;
      roomPlayers = currentUserId && currentUsername
        ? [{ userId: currentUserId, username: currentUsername }] : [];
      openChatWindow();

      // Ищем игру, которую хост создаст в своём Warcraft III
      udpBroadcaster?.probe((packet, info) => {
        hostGamePort = info.port;
        wsClient?.sendGameInfo(packet);
        if (!hostGameFound) {
          hostGameFound = true;
          notice(`Игра «${info.gameName}» найдена — гости могут подключаться`);
        }
      }, () => {
        hostGameFound = false;
        // Не сбрасываем hostGamePort в 0: во время загрузки карты WC3 перестаёт
        // отвечать на SEARCHGAME, но TCP-соединения должны оставаться живыми.
        // Если WC3 переподключится, hostGamePort всё ещё нужен.
        wsClient?.sendGameInfoLost();
        notice('Игра Warcraft III больше не обнаруживается. Комната остаётся открытой');
      });

      sendToRenderer('connector:banner', {
        title: 'Комната создана — теперь создайте игру в Warcraft III',
        hint: 'Создайте LAN-игру вручную с выбранной картой. Автопроверка несовпадения карты пока не включена.',
      });
      sendToRenderer('connector:room-created', roomId);
    },

    // ── Мы вошли в чужую комнату: мы ГОСТЬ ──
    onRoomJoined: (roomId, room, gameInfo) => {
      console.log('Joined room:', roomId);
      role = 'guest';
      guestAnnounced = false;
      currentPing = null;
      roomPlayers = Array.isArray(room.members) ? room.members : [];
      openChatWindow();
      wsClient?.sendPing();

      if (room.game_session_status !== 'relay_paused' && gameInfo && tcpProxy && udpBroadcaster) {
        udpBroadcaster.announce(gameInfo, tcpProxy.port);
        guestAnnounced = true;
        sendToRenderer('connector:banner', {
          title: 'Вы в комнате — запустите Warcraft III',
          hint: 'Warcraft III → Локальная сеть → игра уже в списке (появится через пару секунд)',
        });
      } else {
        sendToRenderer('connector:banner', {
          title: room.game_session_status === 'relay_paused' ? 'Игровой relay временно приостановлен' : 'Вы в комнате — ждём, пока хост создаст игру',
          hint: 'Когда хост создаст игру в Warcraft III, она сама появится в вашем списке «Локальная сеть»',
        });
      }
      sendToRenderer('connector:room-joined', roomId);
    },

    onRoomRestored: (roomId, room, gameInfo) => {
      console.log('[ROOM] restored after relay reconnect:', roomId);
      role = room.mode !== 'bot' && room.host_user_id === currentUserId ? 'host' : 'guest';
      currentPing = null;
      if (Array.isArray(room.members)) {
        roomPlayers = room.members;
        sendToChat('chat:players', roomPlayers);
      }
      openChatWindow();
      if (role === 'guest') {
        wsClient?.sendPing();
      }
      if (role === 'host') {
        hostGameFound = false;
        hostGamePort = 0;
        udpBroadcaster?.probe((packet, info) => {
          hostGamePort = info.port;
          wsClient?.sendGameInfo(packet);
          if (!hostGameFound) {
            hostGameFound = true;
            notice(`Связь восстановлена. Игра «${info.gameName}» снова доступна`);
          }
        }, () => {
          hostGameFound = false;
          // Не обнуляем hostGamePort — нужен на случай переподключения WC3 при загрузке
          wsClient?.sendGameInfoLost();
        });
      } else if (room.game_session_status !== 'relay_paused' && gameInfo && tcpProxy && udpBroadcaster) {
        try {
          udpBroadcaster.announce(gameInfo, tcpProxy.port);
          guestAnnounced = true;
        } catch (err: any) {
          notice(`Не удалось восстановить объявление игры: ${err.message}`);
        }
      }
      sendToRenderer('connector:room-restored', { roomId, role });
      notice('Соединение с relay восстановлено');
    },

    onRoomClosed: (reason) => {
      resetRoomState();
      // При ошибке бота причина уже показана отдельным сообщением (connector:error):
      // не затираем её общим текстом.
      if (reason !== 'bot_error') {
        notice(reason === 'game_ended' ? 'Игра завершена — комната закрыта' : 'Хост закрыл комнату');
      }
      sendToRenderer('connector:room-left');
    },

    onRoomList: (rooms) => {
      sendToRenderer('connector:room-list', rooms);
    },

    // Хост прислал (свежий) GAMEINFO
    onGameInfo: (gameInfo) => {
      console.log(`[GAMEINFO RECEIVED] role=${role}, tcpProxy=${!!tcpProxy}, udpBroadcaster=${!!udpBroadcaster}, guestAnnounced=${guestAnnounced}, gameInfoSize=${gameInfo.length}`);
      if (role === 'host') {
        resetGameEndedTimer();
      }
      if (role !== 'guest' || !tcpProxy || !udpBroadcaster) {
        console.warn('[GAMEINFO SKIP] Not in guest mode or network stack not ready');
        return;
      }
      if (!guestAnnounced) {
        console.log(`[GAMEINFO] First announce: proxy port=${tcpProxy.port}`);
        udpBroadcaster.announce(gameInfo, tcpProxy.port);
        guestAnnounced = true;
        sendToRenderer('connector:banner', {
          title: 'Вы в комнате — запустите Warcraft III',
          hint: 'Warcraft III → Локальная сеть → игра уже в списке (появится через пару секунд)',
        });
        notice('Хост создал игру — она появится в списке «Локальная сеть»');
      } else {
        console.log('[GAMEINFO] Updating game info');
        udpBroadcaster.updateGame(gameInfo);
      }
    },

    onGameInfoLost: () => {
      if (role === 'guest') {
        // НЕ сбрасываем анонс полностью: во время загрузки карты WC3 перестаёт
        // рассылать GAMEINFO, но игра должна оставаться видимой в LAN-списке,
        // чтобы клиент мог переподключиться если соединение оборвётся.
        // Останавливаем только активную рассылку, но не «забываем» игру.
        console.log('[GAMEINFO_LOST] Guest: game announcement paused (map loading?)');
        notice('Игра Warcraft III больше не рассылается. Текущее соединение сохраняется');
      }
      if (role === 'host') {
        resetGameEndedTimer();
      }
    },

    onGameEnded: () => {
      if (role === 'host') {
        console.log('[GAME] Server confirmed game ended');
        resetRoomState();
        sendToRenderer('connector:room-left');
        notice('Игра завершена — лобби закрыто');
      }
    },

    onChatMessage: (msg) => {
      sendToChat('chat:message', msg);
    },

    onChatHistory: (messages) => {
      sendToChat('chat:history', messages);
    },

    onRoomUpdate: (action, userId, username) => {
      if (action === 'player_joined' || action === 'player_reconnected') {
        if (!roomPlayers.find((p) => p.userId === userId)) {
          roomPlayers.push({ userId, username });
        }
      } else if (action === 'player_left') {
        roomPlayers = roomPlayers.filter((p) => p.userId !== userId);
      }
      sendToChat('chat:players', roomPlayers);
    },

    onRelayState: (state, payload) => {
      if (state === 'paused') {
        udpBroadcaster?.reset();
        guestAnnounced = false;
        const seconds = Math.max(0, Math.ceil(((payload?.reconnectDeadline ?? Date.now() + 180000) - Date.now()) / 1000));
        notice(`Потеряна связь с игровым relay. Ожидание переподключения: до ${seconds} сек.`);
      } else {
        notice('Связь участников с игровым relay восстановлена');
        if (role === 'host') {
          hostGameFound = false;
          hostGamePort = 0;
          udpBroadcaster?.probe((packet, info) => {
            hostGamePort = info.port;
            wsClient?.sendGameInfo(packet);
            hostGameFound = true;
          }, () => {
            hostGameFound = false;
            // Не обнуляем hostGamePort — нужен на случай переподключения WC3 при загрузке
            wsClient?.sendGameInfoLost();
          });
        }
      }
    },

    onPingResult: (rtt) => {
      currentPing = rtt;
      sendToRenderer('connector:ping', rtt);
    },

    onTunnel: handleTunnel,

    onError: (error) => {
      console.error('WS error:', error);
      if (/invalid|expired token|connected from another connector instance/i.test(error)) {
        resetRoomState();
        sendToRenderer('connector:room-left');
      }
      sendToRenderer('connector:error', error);
    },
  });

  wsClient.connect();
}

// ─── IPC Handlers ─────────────────────────────────────────────────────────────

ipcMain.handle('connector:register-start', async (_e, username: string, password: string, email: string) => {
  try {
    const res = await fetch(`${API_URL}/api/auth/register/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, email }),
    });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error };

    // Режим без подтверждения по почте: сервер сразу вернул токен — входим.
    // (Чтобы вернуть проверку кодом, включите REQUIRE_EMAIL_VERIFICATION=true на сервере.)
    if (data.token && data.user) {
      cleanup();
      const networkResult = await startNetworkStack();
      if (!networkResult.success) {
        return { success: false, error: `Не удалось запустить локальный прокси: ${networkResult.error}` };
      }
      currentUserId = data.user.id;
      currentUsername = data.user.username;
      connectWSClient(data.token);
      return { success: true, user: data.user };
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:register-confirm', async (_e, username: string, code: string) => {
  try {
    const res = await fetch(`${API_URL}/api/auth/register/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, code }),
    });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error };

    const { token, user } = data;

    cleanup();

    const networkResult = await startNetworkStack();
    if (!networkResult.success) {
      return { success: false, error: `Не удалось запустить локальный прокси: ${networkResult.error}` };
    }

    currentUserId = user.id;
    currentUsername = user.username;
    connectWSClient(token);

    return { success: true, user };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:login', async (_e, username: string, password: string) => {
  try {
    const res = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error };

    const { token, user } = data;

    // Если уже были подключены — аккуратно всё остановить
    cleanup();

    const networkResult = await startNetworkStack();
    if (!networkResult.success) {
      return { success: false, error: `Не удалось запустить локальный прокси: ${networkResult.error}` };
    }

    currentUserId = user.id;
    currentUsername = user.username;
    connectWSClient(token);

    return { success: true, user };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:logout', async () => {
  cleanup();
  currentUserId = null;
  currentUsername = null;
  return { success: true };
});

ipcMain.handle('connector:forgot-password', async (_e, email: string) => {
  try {
    const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error };
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:reset-password', async (_e, email: string, code: string, newPassword: string) => {
  try {
    const res = await fetch(`${API_URL}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code, newPassword }),
    });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error };
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:create-room', async (_e, name: string, map: string) => {
  if (!wsClient?.isConnected()) {
    return { success: false, error: 'Not connected to server' };
  }
  const sent = wsClient.createRoom(name, map, 12, 'bot');
  return sent ? { success: true } : { success: false, error: 'Relay authentication is not complete yet' };
});

ipcMain.handle('connector:upload-map', async (_e, filePath: string) => {
  const fs = require('fs');
  if (!wsClient?.isConnected()) {
    return { success: false, error: 'Not connected to server' };
  }
  try {
    const name = path.basename(filePath);
    const size = fs.statSync(filePath).size;
    const auth = { Authorization: `Bearer ${wsClient.getToken()}` };
    // The server keeps uploaded maps: skip the upload if the same file is already there
    const checkRes = await fetch(`${API_URL}/api/maps/check?name=${encodeURIComponent(name)}&size=${size}`, { headers: auth });
    const check: any = await checkRes.json();
    if (!checkRes.ok) return { success: false, error: check.error || 'Map check failed' };
    if (check.exists) return { success: true, filename: check.filename, reused: true };

    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(filePath)]), name);
    const res = await fetch(`${API_URL}/api/maps/upload`, { method: 'POST', headers: auth, body: form });
    const data: any = await res.json();
    if (!res.ok) return { success: false, error: data.error || 'Upload failed' };
    return { success: true, ...data };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('connector:join-room', async (_e, roomId: string) => {
  if (!wsClient?.isConnected()) {
    return { success: false, error: 'Not connected to server' };
  }
  const sent = wsClient.joinRoom(roomId);
  return sent ? { success: true } : { success: false, error: 'Relay authentication is not complete yet' };
});

ipcMain.handle('connector:leave-room', async () => {
  wsClient?.leaveRoom();
  resetRoomState();
  sendToRenderer('connector:room-left');
  return { success: true };
});

ipcMain.handle('connector:select-map-path', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Выберите карту Warcraft III',
    filters: [{ name: 'Карты Warcraft III', extensions: ['w3x', 'w3m'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return { success: false };
  return { success: true, path: result.filePaths[0], name: path.basename(result.filePaths[0]) };
});

ipcMain.handle('connector:select-wc3-path', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow!, {
    title: 'Выберите Warcraft III.exe',
    filters: [{ name: 'Warcraft III', extensions: ['exe'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { success: false };
  }
  return { success: true, path: result.filePaths[0] };
});

ipcMain.handle('connector:launch-wc3', async (_e, wc3Path: string) => {
  const { spawn } = require('child_process');
  const fs = require('fs');

  if (!fs.existsSync(wc3Path)) {
    return { success: false, error: 'Файл Warcraft III.exe не найден' };
  }

  try {
    spawn(wc3Path, [], { detached: true, stdio: 'ignore' }).unref();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
});

// ─── App lifecycle ─────────────────────────────────────────────────────────────

ipcMain.handle('chat:send', (_e, text: string) => {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().slice(0, 512);
  if (trimmed) wsClient?.sendChatMessage(trimmed);
});

ipcMain.handle('chat:open', () => {
  openChatWindow();
});

ipcMain.handle('connector:send-ping', () => {
  wsClient?.sendPing();
  return { success: true };
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  cleanup();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
