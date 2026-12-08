"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupWebSocketServer = setupWebSocketServer;
const ws_1 = require("ws");
const dgram_1 = __importDefault(require("dgram"));
const index_js_1 = require("../types/index.js");
const rooms_js_1 = require("../game/rooms.js");
const bot_tunnel_js_1 = require("../game/bot-tunnel.js");
const PROTOCOL_VERSION = 2;
const RECONNECT_GRACE_MS = 180_000;
const GAMEINFO_MAX_AGE_MS = 9_000;
const expiredRoomByUser = new Map();
const MAX_TUNNEL_CHUNK = 700_000;
const MAX_GAMEINFO_BASE64 = 4096;
// Binary tunnel frame: [1 op][4 conn LE][4 userId LE][data?]
const BIN_OP_OPEN = 1;
const BIN_OP_DATA = 2;
const BIN_OP_CLOSE = 3;
const BIN_OP_CLOSE_ALL = 4;
const BIN_HEADER = 9;
function setupWebSocketServer(app) {
    const wss = new ws_1.WebSocketServer({ noServer: true, maxPayload: 800_000, perMessageDeflate: false });
    app.server.on('upgrade', (request, socket, head) => {
        if (request.url === '/ws') {
            wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
        }
        else
            socket.destroy();
    });
    wss.on('connection', (ws) => {
        let client = null;
        ws.on('message', async (data, isBinary) => {
            try {
                const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
                if (isBinary) {
                    if (client)
                        handleBinaryTunnel(ws, raw, client);
                    return;
                }
                const message = JSON.parse(raw.toString('utf8'));
                if (!message || typeof message.type !== 'string')
                    throw new Error('Message must contain a type');
                await handleMessage(ws, message, client, (next) => { client = next; });
            }
            catch (err) {
                app.log.warn({ err }, 'Rejected malformed WebSocket message');
                send(ws, { type: index_js_1.WSMessageType.ERROR, payload: { error: 'Invalid message format' } });
            }
        });
        ws.on('close', (code) => {
            if (!client || client.ws !== ws || rooms_js_1.clients.get(client.user_id) !== client)
                return;
            if (code === 1000) {
                // Explicit client logout/normal close is intentional, not a transient network loss.
                removeFromRoom(client, true);
                rooms_js_1.clients.delete(client.user_id);
            }
            else {
                markUnexpectedDisconnect(client);
            }
        });
        ws.on('error', (err) => app.log.warn({ err }, 'WebSocket transport error'));
    });
    function sendBinaryTunnel(target, op, conn, userId, data) {
        if (!target || target.readyState !== ws_1.WebSocket.OPEN)
            return;
        const header = Buffer.allocUnsafe(BIN_HEADER);
        header[0] = op;
        header.writeUInt32LE(conn, 1);
        header.writeUInt32LE(userId, 5);
        target.send(data ? Buffer.concat([header, data]) : header);
    }
    // ── Режим «бот»: TCP-туннель к боту на localhost + опрос GAMEINFO ──
    const botTunnel = new bot_tunnel_js_1.BotTunnel({
        onData: (roomId, userId, conn, data) => {
            const member = rooms_js_1.clients.get(userId);
            if (member?.connected && member.room_id === roomId)
                sendBinaryTunnel(member.ws, BIN_OP_DATA, conn, 0, data);
        },
        onClose: (roomId, userId, conn) => {
            const member = rooms_js_1.clients.get(userId);
            if (member?.connected && member.room_id === roomId)
                sendBinaryTunnel(member.ws, BIN_OP_CLOSE, conn, 0);
        },
    });
    const BOT_HTTP = process.env.BOT_HTTP_URL || 'http://127.0.0.1:6120';
    const BOT_UDP_PORT = Number(process.env.BOT_UDP_PORT ?? 6112);
    const BOT_TCP_PORT = Number(process.env.BOT_TCP_PORT ?? 6113);
    const botPollers = new Map();
    async function callBotHttp(method, path, body) {
        const res = await fetch(`${BOT_HTTP}${path}`, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok)
            throw new Error(data?.error || `Bot HTTP ${method} ${path} failed: ${res.status}`);
        return data;
    }
    function closeBotGameIfIdle() {
        // the bot hosts one game at a time: never close it if another bot room already took over
        if ([...rooms_js_1.rooms.values()].some((r) => r.mode === 'bot'))
            return;
        callBotHttp('POST', '/close', {}).catch(() => { });
    }
    async function queryBotGameInfo(timeoutMs = 1500) {
        return new Promise((resolve) => {
            const sock = dgram_1.default.createSocket('udp4');
            let done = false;
            const finish = (result) => {
                if (done)
                    return;
                done = true;
                clearTimeout(timer);
                try {
                    sock.close();
                }
                catch { }
                resolve(result);
            };
            const timer = setTimeout(() => finish(null), timeoutMs);
            sock.on('error', () => finish(null));
            sock.on('message', (msg) => {
                if (msg.length >= 42 && msg[0] === 0xf7 && msg[1] === 0x30 && msg.readUInt16LE(2) === msg.length)
                    finish(Buffer.from(msg));
            });
            const SEARCHGAME = Buffer.from([0xf7, 0x2f, 0x10, 0x00, 0x50, 0x58, 0x33, 0x57, 0x1a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
            sock.send(SEARCHGAME, BOT_UDP_PORT, '127.0.0.1', (err) => { if (err)
                finish(null); });
        });
    }
    function stopBotPoll(roomId) {
        const timer = botPollers.get(roomId);
        if (timer)
            clearInterval(timer);
        botPollers.delete(roomId);
    }
    async function startBotPoll(roomId, mapName) {
        stopBotPoll(roomId);
        const room = rooms_js_1.rooms.get(roomId);
        if (!room)
            return;
        try {
            await callBotHttp('POST', '/create', { name: room.name, mapFile: mapName });
        }
        catch (err) {
            app.log.error({ err }, 'Failed to create bot game');
            const creator = rooms_js_1.clients.get(room.host_user_id);
            if (creator?.ws)
                sendError(creator.ws, `Бот не смог создать игру: ${err.message}`);
            closeRoomAndNotify(roomId, 'bot_error');
            return;
        }
        let busy = false;
        const tick = async () => {
            if (busy)
                return;
            busy = true;
            try {
                if (!rooms_js_1.rooms.has(roomId)) {
                    stopBotPoll(roomId);
                    botTunnel.closeRoom(roomId);
                    closeBotGameIfIdle();
                    return;
                }
                const packet = await queryBotGameInfo();
                const room = rooms_js_1.rooms.get(roomId);
                if (!room) {
                    stopBotPoll(roomId);
                    botTunnel.closeRoom(roomId);
                    return;
                }
                if (!packet) {
                    if (rooms_js_1.roomGameInfo.has(roomId)) {
                        rooms_js_1.roomGameInfo.delete(roomId);
                        room.game_info_updated_at = undefined;
                        if (room.game_session_status !== 'relay_paused')
                            room.game_session_status = 'unavailable';
                        notifyRoomClients(roomId, { type: index_js_1.WSMessageType.ROOM_GAMEINFO_LOST, payload: { roomId } });
                    }
                    return;
                }
                botTunnel.setPort(roomId, packet.readUInt16LE(packet.length - 2));
                const encoded = packet.toString('base64');
                rooms_js_1.roomGameInfo.set(roomId, encoded);
                room.game_info_updated_at = Date.now();
                if (room.game_session_status !== 'relay_paused') {
                    room.game_session_status = 'available';
                    notifyRoomClients(roomId, { type: index_js_1.WSMessageType.ROOM_GAMEINFO, payload: { data: encoded } });
                }
            }
            catch (err) {
                app.log.warn({ err }, 'Bot GAMEINFO poll failed');
            }
            finally {
                busy = false;
            }
        };
        const timer = setInterval(() => { void tick(); }, 3000);
        timer.unref?.();
        botPollers.set(roomId, timer);
        void tick();
    }
    function handleBinaryTunnel(ws, buf, currentClient) {
        if (!currentClient.connected || currentClient.ws !== ws)
            return;
        if (buf.length < BIN_HEADER)
            return;
        const op = buf[0];
        if (op < BIN_OP_OPEN || op > BIN_OP_CLOSE_ALL)
            return;
        const conn = buf.readUInt32LE(1);
        const userId = buf.readUInt32LE(5);
        const data = buf.length > BIN_HEADER ? buf.subarray(BIN_HEADER) : undefined;
        if (op === BIN_OP_DATA && (!data || data.length > MAX_TUNNEL_CHUNK))
            return;
        const roomId = currentClient.room_id;
        if (!roomId)
            return;
        const room = rooms_js_1.rooms.get(roomId);
        if (!room || room.game_session_status === 'relay_paused')
            return;
        if (room.mode === 'bot') {
            // Все участники — гости: кадры идут к боту на сервере, userId из кадра игнорируем
            const uid = currentClient.user_id;
            if (op === BIN_OP_OPEN)
                botTunnel.open(roomId, uid, conn);
            else if (op === BIN_OP_DATA && data)
                botTunnel.data(roomId, uid, conn, data);
            else if (op === BIN_OP_CLOSE)
                botTunnel.close(roomId, uid, conn);
            else if (op === BIN_OP_CLOSE_ALL)
                botTunnel.closeUser(roomId, uid);
            return;
        }
        if (currentClient.is_host) {
            if (!userId)
                return;
            const target = rooms_js_1.clients.get(userId);
            if (!target?.connected || target.room_id !== roomId || target.is_host)
                return;
            sendBinaryTunnel(target.ws, op, conn, 0, data);
        }
        else {
            const host = rooms_js_1.clients.get(room.host_user_id);
            if (!host?.connected || host.room_id !== roomId || !host.is_host)
                return;
            sendBinaryTunnel(host.ws, op, conn, currentClient.user_id, data);
        }
    }
    function send(ws, message) {
        if (ws?.readyState === ws_1.WebSocket.OPEN) {
            ws.send(JSON.stringify({ ...message, protocolVersion: PROTOCOL_VERSION }));
        }
    }
    function sendError(ws, error) {
        send(ws, { type: index_js_1.WSMessageType.ERROR, payload: { error } });
    }
    function sendAuthError(ws, error) {
        send(ws, { type: index_js_1.WSMessageType.AUTH_ERROR, payload: { error } });
    }
    function notifyRoomClients(roomId, message) {
        for (const member of (0, rooms_js_1.getConnectedClientsInRoom)(roomId))
            send(member.ws, message);
    }
    function broadcastRoomList() {
        const message = { type: index_js_1.WSMessageType.ROOM_LIST, payload: (0, rooms_js_1.getRoomList)() };
        for (const member of rooms_js_1.clients.values())
            if (member.connected)
                send(member.ws, message);
    }
    function closeRoomAndNotify(roomId, reason) {
        stopBotPoll(roomId);
        botTunnel.closeRoom(roomId);
        const wasBotRoom = rooms_js_1.rooms.get(roomId)?.mode === 'bot';
        const members = (0, rooms_js_1.getClientsInRoom)(roomId);
        for (const member of members) {
            if (!member.connected) {
                expiredRoomByUser.set(member.user_id, roomId);
                setTimeout(() => expiredRoomByUser.delete(member.user_id), 10 * 60_000).unref?.();
            }
            if (member.disconnect_timer)
                clearTimeout(member.disconnect_timer);
            member.disconnect_timer = undefined;
            member.disconnect_deadline = undefined;
            member.room_id = undefined;
            member.is_host = false;
            send(member.ws, { type: index_js_1.WSMessageType.ROOM_CLOSED, payload: { roomId, reason } });
        }
        (0, rooms_js_1.closeRoom)(roomId);
        if (wasBotRoom)
            closeBotGameIfIdle();
        broadcastRoomList();
    }
    function maybeResumeRelay(roomId) {
        const room = rooms_js_1.rooms.get(roomId);
        if (!room || room.game_session_status !== 'relay_paused')
            return;
        const members = (0, rooms_js_1.getClientsInRoom)(roomId);
        if (members.some((member) => !member.connected))
            return;
        // Если все подключены, возобновляем трансляцию. Не удаляем информацию об игре,
        // чтобы лобби не падало во время загрузки карты.
        room.game_session_status = 'available';
        notifyRoomClients(roomId, {
            type: index_js_1.WSMessageType.GAME_RELAY_RESUMED,
            payload: { roomId, gameSessionStatus: room.game_session_status },
        });
        const freshGameInfo = rooms_js_1.roomGameInfo.get(roomId);
        if (freshGameInfo) {
            for (const guest of (0, rooms_js_1.getConnectedClientsInRoom)(roomId)) {
                if (!guest.is_host)
                    send(guest.ws, { type: index_js_1.WSMessageType.ROOM_GAMEINFO, payload: { data: freshGameInfo } });
            }
        }
    }
    function removeFromRoom(member, intentional = false) {
        const roomId = member.room_id;
        if (!roomId)
            return;
        const room = rooms_js_1.rooms.get(roomId);
        if (!room) {
            member.room_id = undefined;
            member.is_host = false;
            return;
        }
        if (room.mode !== 'bot' && room.host_user_id === member.user_id) {
            closeRoomAndNotify(roomId, intentional ? 'host_left' : 'host_timeout');
            return;
        }
        const username = member.username;
        if (room.mode === 'bot')
            botTunnel.closeUser(roomId, member.user_id);
        const host = rooms_js_1.clients.get(room.host_user_id);
        if (host?.connected && host.room_id === roomId) {
            sendBinaryTunnel(host.ws, BIN_OP_CLOSE_ALL, 0, member.user_id);
        }
        (0, rooms_js_1.leaveRoom)(roomId, member.user_id);
        member.room_id = undefined;
        member.is_host = false;
        notifyRoomClients(roomId, {
            type: index_js_1.WSMessageType.ROOM_UPDATE,
            payload: { action: 'player_left', userId: member.user_id, username },
        });
        maybeResumeRelay(roomId);
        broadcastRoomList();
    }
    function markUnexpectedDisconnect(member) {
        if (member.disconnect_timer)
            clearTimeout(member.disconnect_timer);
        member.connected = false;
        member.ws = null;
        member.disconnect_deadline = Date.now() + RECONNECT_GRACE_MS;
        const roomId = member.room_id;
        if (roomId) {
            const room = rooms_js_1.rooms.get(roomId);
            if (room && (room.game_session_status === 'available' || room.game_session_status === 'relay_paused')) {
                room.game_session_status = 'relay_paused';
                notifyRoomClients(roomId, {
                    type: index_js_1.WSMessageType.GAME_RELAY_PAUSED,
                    payload: {
                        roomId, userId: member.user_id, username: member.username,
                        isHost: member.is_host, reconnectDeadline: member.disconnect_deadline,
                        gracePeriodMs: RECONNECT_GRACE_MS,
                        disconnectedPlayers: (0, rooms_js_1.getClientsInRoom)(roomId).filter((entry) => !entry.connected).length,
                    },
                });
            }
            notifyRoomClients(roomId, {
                type: index_js_1.WSMessageType.ROOM_UPDATE,
                payload: {
                    action: 'player_disconnected', userId: member.user_id,
                    username: member.username, reconnectDeadline: member.disconnect_deadline,
                },
            });
        }
        member.disconnect_timer = setTimeout(() => {
            if (rooms_js_1.clients.get(member.user_id) !== member || member.connected)
                return;
            if (member.room_id) {
                const expiredRoomId = member.room_id;
                removeFromRoom(member, false);
                expiredRoomByUser.set(member.user_id, expiredRoomId);
                setTimeout(() => expiredRoomByUser.delete(member.user_id), 10 * 60_000).unref?.();
            }
            rooms_js_1.clients.delete(member.user_id);
            broadcastRoomList();
        }, RECONNECT_GRACE_MS);
        broadcastRoomList();
    }
    function validBase64(value, maxLength) {
        return typeof value === 'string' && value.length > 0 && value.length <= maxLength &&
            /^[A-Za-z0-9+/]*={0,2}$/.test(value) && value.length % 4 === 0;
    }
    async function handleMessage(ws, message, currentClient, setClient) {
        const { type, payload } = message;
        if (type !== index_js_1.WSMessageType.TUNNEL) {
            app.log.debug({ direction: 'client_to_server', type, protocolVersion: message.protocolVersion, payloadKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [] }, 'WebSocket message');
        }
        if (type === index_js_1.WSMessageType.AUTH) {
            if (!payload || typeof payload.token !== 'string' || payload.token.length > 8192) {
                sendAuthError(ws, 'Invalid authentication payload');
                return;
            }
            try {
                const decoded = app.jwt.verify(payload.token);
                if (!Number.isInteger(decoded.userId) || typeof decoded.username !== 'string')
                    throw new Error('Invalid token claims');
                let restored = rooms_js_1.clients.get(decoded.userId);
                const wasDisconnected = !!restored && !restored.connected;
                if (restored?.disconnect_timer)
                    clearTimeout(restored.disconnect_timer);
                if (restored?.connected && restored.ws && restored.ws !== ws) {
                    // A newer authenticated connection replaces the previous one.
                    const oldSocket = restored.ws;
                    restored.ws = ws;
                    restored.connected = true;
                    oldSocket.close(4001, 'replaced by a newer session');
                }
                else if (restored) {
                    restored.ws = ws;
                    restored.connected = true;
                }
                else {
                    restored = {
                        user_id: decoded.userId, username: decoded.username,
                        ws, is_host: false, connected: true,
                    };
                    rooms_js_1.clients.set(decoded.userId, restored);
                }
                restored.disconnect_timer = undefined;
                restored.disconnect_deadline = undefined;
                setClient(restored);
                send(ws, { type: index_js_1.WSMessageType.AUTH_SUCCESS, payload: { username: restored.username } });
                const expiredRoomId = expiredRoomByUser.get(restored.user_id);
                if (expiredRoomId) {
                    expiredRoomByUser.delete(restored.user_id);
                    send(ws, { type: index_js_1.WSMessageType.ROOM_CLOSED, payload: { roomId: expiredRoomId, reason: 'reconnect_timeout' } });
                }
                if (restored.room_id) {
                    const room = rooms_js_1.rooms.get(restored.room_id);
                    if (room) {
                        const info = rooms_js_1.roomGameInfo.get(room.id);
                        const freshInfo = info;
                        send(ws, {
                            type: index_js_1.WSMessageType.ROOM_RESTORED,
                            payload: {
                                room, role: restored.is_host ? 'host' : 'guest', game_info: freshInfo,
                                members: (0, rooms_js_1.getClientsInRoom)(room.id).map((m) => ({ userId: m.user_id, username: m.username })),
                            },
                        });
                        // Отправить сообщения которые пришли пока пользователь был в комнате (включая disconnect)
                        const userJoinedAt = rooms_js_1.roomChatJoinedAt.get(room.id)?.get(restored.user_id) ?? 0;
                        const missed = (rooms_js_1.roomChat.get(room.id) ?? []).filter((m) => m.ts > userJoinedAt);
                        if (missed.length > 0) {
                            send(ws, { type: index_js_1.WSMessageType.CHAT_HISTORY, payload: { messages: missed } });
                        }
                        notifyRoomClients(room.id, {
                            type: index_js_1.WSMessageType.ROOM_UPDATE,
                            payload: { action: 'player_reconnected', userId: restored.user_id, username: restored.username },
                        });
                        if (wasDisconnected)
                            maybeResumeRelay(room.id);
                    }
                    else {
                        restored.room_id = undefined;
                        restored.is_host = false;
                    }
                }
                broadcastRoomList();
            }
            catch {
                sendAuthError(ws, 'Invalid or expired token');
            }
            return;
        }
        if (!currentClient || !currentClient.connected || currentClient.ws !== ws) {
            sendError(ws, 'Authentication required');
            return;
        }
        switch (type) {
            case index_js_1.WSMessageType.CREATE_ROOM: {
                if (!payload || typeof payload.name !== 'string' || payload.name.trim().length < 1 || payload.name.length > 64 ||
                    typeof payload.map !== 'string' || payload.map.trim().length < 1 || payload.map.length > 128 ||
                    !Number.isInteger(payload.maxPlayers) || payload.maxPlayers < 2 || payload.maxPlayers > 12) {
                    sendError(ws, 'Invalid create_room payload');
                    return;
                }
                if (currentClient.room_id)
                    removeFromRoom(currentClient, true);
                const mode = payload.mode === 'bot' ? 'bot' : 'host';
                if (mode === 'bot' && Array.from(rooms_js_1.rooms.values()).some((r) => r.mode === 'bot')) {
                    sendError(ws, 'Bot is busy: a bot room already exists');
                    return;
                }
                const room = (0, rooms_js_1.createRoom)(payload.name.trim(), payload.map.trim(), currentClient.user_id, payload.maxPlayers, mode);
                currentClient.room_id = room.id;
                currentClient.is_host = mode !== 'bot';
                // Хост тоже участник чата — фиксируем время входа
                if (!rooms_js_1.roomChatJoinedAt.has(room.id))
                    rooms_js_1.roomChatJoinedAt.set(room.id, new Map());
                rooms_js_1.roomChatJoinedAt.get(room.id).set(currentClient.user_id, room.created_at);
                send(ws, { type: index_js_1.WSMessageType.ROOM_CREATED, payload: room });
                if (mode === 'bot')
                    void startBotPoll(room.id, payload.map.trim());
                broadcastRoomList();
                break;
            }
            case index_js_1.WSMessageType.JOIN_ROOM: {
                if (!payload || typeof payload.roomId !== 'string' || payload.roomId.length > 64) {
                    sendError(ws, 'Invalid join_room payload');
                    return;
                }
                if (currentClient.room_id)
                    removeFromRoom(currentClient, true);
                const room = (0, rooms_js_1.joinRoom)(payload.roomId);
                if (!room) {
                    sendError(ws, 'Room not found or full');
                    return;
                }
                currentClient.room_id = room.id;
                currentClient.is_host = false;
                // Запомнить момент входа, чтобы при reconnect отправить пропущенные сообщения
                if (!rooms_js_1.roomChatJoinedAt.has(room.id))
                    rooms_js_1.roomChatJoinedAt.set(room.id, new Map());
                rooms_js_1.roomChatJoinedAt.get(room.id).set(currentClient.user_id, Date.now());
                const info = rooms_js_1.roomGameInfo.get(room.id);
                const freshInfo = info && room.game_info_updated_at && Date.now() - room.game_info_updated_at <= GAMEINFO_MAX_AGE_MS
                    ? info : undefined;
                const members = (0, rooms_js_1.getClientsInRoom)(room.id).map((m) => ({ userId: m.user_id, username: m.username }));
                send(ws, { type: index_js_1.WSMessageType.ROOM_JOINED, payload: { ...room, game_info: freshInfo, members } });
                notifyRoomClients(room.id, {
                    type: index_js_1.WSMessageType.ROOM_UPDATE,
                    payload: { action: 'player_joined', userId: currentClient.user_id, username: currentClient.username },
                });
                broadcastRoomList();
                break;
            }
            case index_js_1.WSMessageType.LEAVE_ROOM:
                removeFromRoom(currentClient, true);
                break;
            case index_js_1.WSMessageType.ROOM_LIST:
                send(ws, { type: index_js_1.WSMessageType.ROOM_LIST, payload: (0, rooms_js_1.getRoomList)() });
                break;
            case index_js_1.WSMessageType.ROOM_GAMEINFO: {
                if (!currentClient.room_id || !currentClient.is_host || !payload || !validBase64(payload.data, MAX_GAMEINFO_BASE64)) {
                    sendError(ws, 'Invalid room_gameinfo payload or host role');
                    return;
                }
                const packet = Buffer.from(payload.data, 'base64');
                if (packet.length < 42 || packet.length > 3072 || packet[0] !== 0xf7 || packet[1] !== 0x30 || packet.readUInt16LE(2) !== packet.length || packet.readUInt32LE(8) !== 26) {
                    sendError(ws, 'Invalid W3GS GAMEINFO packet');
                    return;
                }
                const room = rooms_js_1.rooms.get(currentClient.room_id);
                if (!room)
                    return;
                rooms_js_1.roomGameInfo.set(room.id, payload.data);
                room.game_info_updated_at = Date.now();
                const hasDisconnectedMember = (0, rooms_js_1.getClientsInRoom)(room.id).some((member) => !member.connected);
                room.game_session_status = hasDisconnectedMember ? 'relay_paused' : 'available';
                if (room.game_session_status === 'available') {
                    for (const guest of (0, rooms_js_1.getConnectedClientsInRoom)(room.id)) {
                        if (!guest.is_host)
                            send(guest.ws, { type: index_js_1.WSMessageType.ROOM_GAMEINFO, payload: { data: payload.data } });
                    }
                }
                break;
            }
            case index_js_1.WSMessageType.ROOM_GAMEINFO_LOST: {
                if (!currentClient.room_id || !currentClient.is_host) {
                    sendError(ws, 'Host role required');
                    return;
                }
                const room = rooms_js_1.rooms.get(currentClient.room_id);
                if (!room)
                    return;
                rooms_js_1.roomGameInfo.delete(room.id);
                room.game_info_updated_at = undefined;
                room.game_session_status = (0, rooms_js_1.getClientsInRoom)(room.id).some((member) => !member.connected) ? 'relay_paused' : 'unavailable';
                notifyRoomClients(room.id, { type: index_js_1.WSMessageType.ROOM_GAMEINFO_LOST, payload: { roomId: room.id } });
                break;
            }
            case index_js_1.WSMessageType.GAME_ENDED: {
                if (!currentClient.room_id || !currentClient.is_host) {
                    sendError(ws, 'Host role required');
                    return;
                }
                const room = rooms_js_1.rooms.get(currentClient.room_id);
                if (!room)
                    return;
                const roomId = room.id;
                notifyRoomClients(roomId, { type: index_js_1.WSMessageType.GAME_ENDED, payload: { roomId } });
                setTimeout(() => {
                    closeRoomAndNotify(roomId, 'game_ended');
                }, 10_000);
                break;
            }
            case index_js_1.WSMessageType.CHAT_MESSAGE: {
                if (!currentClient.room_id) {
                    sendError(ws, 'You are not in a room');
                    return;
                }
                const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
                if (!text || text.length > rooms_js_1.CHAT_MAX_LENGTH) {
                    sendError(ws, 'Invalid chat message');
                    return;
                }
                const roomId = currentClient.room_id;
                const room = rooms_js_1.rooms.get(roomId);
                if (!room)
                    return;
                const history = rooms_js_1.roomChat.get(roomId) ?? [];
                history.push({ userId: currentClient.user_id, username: currentClient.username, text, ts: Date.now() });
                if (history.length > rooms_js_1.CHAT_MAX_MESSAGES)
                    history.splice(0, history.length - rooms_js_1.CHAT_MAX_MESSAGES);
                rooms_js_1.roomChat.set(roomId, history);
                notifyRoomClients(roomId, {
                    type: index_js_1.WSMessageType.CHAT_MESSAGE,
                    payload: { userId: currentClient.user_id, username: currentClient.username, text, ts: Date.now() },
                });
                break;
            }
            case index_js_1.WSMessageType.PING: {
                if (typeof payload?.ts !== 'number') {
                    sendError(ws, 'Invalid ping payload');
                    return;
                }
                send(ws, { type: index_js_1.WSMessageType.PONG, payload: { ts: payload.ts } });
                break;
            }
            default:
                sendError(ws, `Unknown message type: ${type}`);
        }
    }
}
//# sourceMappingURL=index.js.map