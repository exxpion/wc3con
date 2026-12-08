"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BotTunnel = void 0;
const net_1 = __importDefault(require("net"));
const BOT_HOST = '127.0.0.1';
const MAX_CONNS_PER_ROOM = 64;
class BotTunnel {
    cb;
    conns = new Map();
    roomPorts = new Map();
    constructor(cb) {
        this.cb = cb;
    }
    key(roomId, userId, conn) {
        return `${roomId}:${userId}:${conn}`;
    }
    setPort(roomId, port) { this.roomPorts.set(roomId, port); }
    open(roomId, userId, conn) {
        const port = this.roomPorts.get(roomId);
        if (!port) {
            this.cb.onClose(roomId, userId, conn);
            return;
        }
        const key = this.key(roomId, userId, conn);
        this.conns.get(key)?.destroy();
        const inRoom = [...this.conns.keys()].filter((k) => k.startsWith(`${roomId}:`)).length;
        if (inRoom >= MAX_CONNS_PER_ROOM) {
            this.cb.onClose(roomId, userId, conn);
            return;
        }
        const socket = net_1.default.connect({ host: BOT_HOST, port });
        socket.setNoDelay(true);
        this.conns.set(key, socket);
        socket.on('data', (chunk) => this.cb.onData(roomId, userId, conn, chunk));
        const done = () => {
            if (this.conns.get(key) !== socket)
                return;
            this.conns.delete(key);
            this.cb.onClose(roomId, userId, conn);
        };
        socket.on('close', done);
        socket.on('error', () => socket.destroy());
    }
    data(roomId, userId, conn, data) {
        this.conns.get(this.key(roomId, userId, conn))?.write(data);
    }
    close(roomId, userId, conn) {
        const key = this.key(roomId, userId, conn);
        const socket = this.conns.get(key);
        if (!socket)
            return;
        this.conns.delete(key);
        socket.destroy();
    }
    closeUser(roomId, userId) {
        const prefix = `${roomId}:${userId}:`;
        for (const [key, socket] of this.conns) {
            if (key.startsWith(prefix)) {
                this.conns.delete(key);
                socket.destroy();
            }
        }
    }
    closeRoom(roomId) {
        for (const [key, socket] of this.conns) {
            if (key.startsWith(`${roomId}:`)) {
                this.conns.delete(key);
                socket.destroy();
            }
        }
        this.roomPorts.delete(roomId);
    }
}
exports.BotTunnel = BotTunnel;
//# sourceMappingURL=bot-tunnel.js.map