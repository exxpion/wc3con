"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CHAT_MAX_LENGTH = exports.CHAT_MAX_MESSAGES = exports.roomChatJoinedAt = exports.roomChat = exports.roomGameInfo = exports.clients = exports.rooms = void 0;
exports.generateRoomId = generateRoomId;
exports.createRoom = createRoom;
exports.joinRoom = joinRoom;
exports.leaveRoom = leaveRoom;
exports.closeRoom = closeRoom;
exports.getRoomList = getRoomList;
exports.getClientsInRoom = getClientsInRoom;
exports.getConnectedClientsInRoom = getConnectedClientsInRoom;
const crypto_1 = require("crypto");
exports.rooms = new Map();
exports.clients = new Map();
exports.roomGameInfo = new Map();
// Чат комнаты: хранится пока комната жива, удаляется при закрытии
exports.roomChat = new Map();
// Время входа каждого пользователя в комнату: chat виден только с этого момента
exports.roomChatJoinedAt = new Map();
exports.CHAT_MAX_MESSAGES = 50;
exports.CHAT_MAX_LENGTH = 512;
function generateRoomId() {
    return (0, crypto_1.randomBytes)(8).toString('hex');
}
function createRoom(name, map, hostUserId, maxPlayers = 12, mode = 'host') {
    const room = {
        id: generateRoomId(), name, map, host_user_id: hostUserId,
        max_players: maxPlayers, current_players: 1, created_at: Date.now(),
        status: 'waiting', game_session_status: 'not_created', mode,
    };
    exports.rooms.set(room.id, room);
    return room;
}
function joinRoom(roomId) {
    const room = exports.rooms.get(roomId);
    if (!room || room.current_players >= room.max_players)
        return null;
    room.current_players++;
    return room;
}
function leaveRoom(roomId, userId) {
    const room = exports.rooms.get(roomId);
    if (!room)
        return;
    if (room.host_user_id === userId && room.mode !== 'bot') {
        closeRoom(roomId);
        return;
    }
    room.current_players = Math.max(0, room.current_players - 1);
    if (room.current_players === 0)
        closeRoom(roomId);
}
function closeRoom(roomId) {
    exports.rooms.delete(roomId);
    exports.roomGameInfo.delete(roomId);
    exports.roomChat.delete(roomId);
    exports.roomChatJoinedAt.delete(roomId);
}
function getRoomList() {
    return Array.from(exports.rooms.values()).filter((room) => room.status === 'waiting');
}
function getClientsInRoom(roomId) {
    return Array.from(exports.clients.values()).filter((client) => client.room_id === roomId);
}
function getConnectedClientsInRoom(roomId) {
    return getClientsInRoom(roomId).filter((client) => client.connected && client.ws);
}
//# sourceMappingURL=rooms.js.map