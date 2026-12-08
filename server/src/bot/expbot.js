"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ExpBot = void 0;
/**
 * expbot: Warcraft III 1.26 LAN host. Game logic follows GHost++ (Apache License 2.0).
 * The bot only listens on 127.0.0.1; players reach it through the connector server's tunnel.
 */
const dgram_1 = __importDefault(require("dgram"));
const net_1 = __importDefault(require("net"));
const crypto_1 = require("crypto");
const P = __importStar(require("./protocol.js"));
const map_js_1 = require("./map.js");
const UDP_PORT = Number(process.env.BOT_UDP_PORT ?? 6112);
const TCP_PORT = Number(process.env.BOT_TCP_PORT ?? 6113);
const LATENCY_MS = 100;
const MAX_DOWNLOAD_KB_PER_SEC = 1500;
const MAX_PACKET = 1460 * 8;
const VIRTUAL_HOST_NAME = 'ExpBot';
const NO_PID = 255;
const EXTERNAL_IP = Buffer.from([127, 0, 0, 1]);
const now = () => Date.now();
const log = (msg) => console.log(`[ExpBot] ${msg}`);
class ExpBot {
    udp = null;
    tcp = null;
    game = null;
    pending = new Set();
    timer = null;
    hostCounterSeq = 1;
    async start() {
        this.udp = dgram_1.default.createSocket('udp4');
        this.udp.on('message', (msg, rinfo) => this.onUdp(msg, rinfo));
        await new Promise((resolve, reject) => {
            this.udp.once('error', reject);
            this.udp.bind(UDP_PORT, '127.0.0.1', () => { log(`UDP listening on 127.0.0.1:${UDP_PORT}`); resolve(); });
        });
        this.tcp = net_1.default.createServer((s) => this.onConnection(s));
        await new Promise((resolve, reject) => {
            this.tcp.once('error', reject);
            this.tcp.listen(TCP_PORT, '127.0.0.1', () => { log(`TCP listening on 127.0.0.1:${TCP_PORT}`); resolve(); });
        });
        this.timer = setInterval(() => this.tick(), 50);
    }
    stop() {
        if (this.timer)
            clearInterval(this.timer);
        this.timer = null;
        this.closeGame();
        this.udp?.close();
        this.tcp?.close();
    }
    async createGame(name, mapFile) {
        const map = await (0, map_js_1.loadMap)(mapFile);
        this.closeGame();
        const g = {
            name, map,
            hostCounter: this.hostCounterSeq++ & 0x0fffffff,
            entryKey: (0, crypto_1.randomBytes)(4).readUInt32LE(0),
            randomSeed: now() & 0xffffffff,
            createdAt: now(),
            phase: 'lobby',
            slots: map.slots.map((s) => ({ ...s })),
            players: new Map(),
            virtualHostPid: NO_PID,
            slotInfoChanged: false,
            actions: [],
            lastActionAt: 0,
            lastPingAt: now(),
            lastSlotInfoAt: now(),
            downloadBytes: 0,
            downloadResetAt: now(),
        };
        this.game = g;
        this.createVirtualHost(g);
        log(`game "${name}" created: ${map.title} (${map.fileName}), ${g.slots.length} slots, size ${map.data.length}`);
        return { title: map.title, slots: g.slots.length };
    }
    closeGame() {
        const g = this.game;
        if (!g)
            return;
        this.game = null;
        for (const p of g.players.values())
            p.socket.destroy();
        for (const s of this.pending)
            s.destroy();
        this.pending.clear();
        log('game closed');
    }
    getStatus() {
        const g = this.game;
        if (!g)
            return { active: false };
        return { active: true, name: g.name, phase: g.phase, players: [...g.players.values()].map((p) => p.name), map: g.map.fileName };
    }
    // ── UDP: LAN search ───────────────────────────────────────────────────────
    onUdp(msg, rinfo) {
        const g = this.game;
        if (!g || g.phase !== 'lobby' || rinfo.address !== '127.0.0.1' || !P.parseSearchGame(msg))
            return;
        this.udp.send(this.gameInfoPacket(g), rinfo.port, rinfo.address);
    }
    gameInfoPacket(g) {
        return P.buildGameInfo({
            hostCounter: g.hostCounter, entryKey: g.entryKey, gameName: g.name, hostName: VIRTUAL_HOST_NAME,
            mapPath: g.map.mapPath, mapGameFlags: g.map.gameFlags, mapWidth: g.map.width, mapHeight: g.map.height,
            mapCrc: g.map.crc, upTimeSec: Math.floor((now() - g.createdAt) / 1000), port: TCP_PORT,
        });
    }
    // ── TCP: connections ──────────────────────────────────────────────────────
    onConnection(socket) {
        const g = this.game;
        if (!g || g.phase !== 'lobby') {
            socket.destroy();
            return;
        }
        socket.setNoDelay(true);
        this.pending.add(socket);
        let buf = Buffer.alloc(0);
        let player = null;
        socket.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.length > MAX_PACKET * 4) {
                socket.destroy();
                return;
            }
            while (buf.length >= 4) {
                if (buf[0] !== P.W3GS_HEADER) {
                    socket.destroy();
                    return;
                }
                const len = buf.readUInt16LE(2);
                if (len < 4) {
                    socket.destroy();
                    return;
                }
                if (buf.length < len)
                    break;
                const pkt = buf.subarray(0, len);
                buf = buf.subarray(len);
                try {
                    if (!player)
                        player = this.onPotentialPacket(socket, pkt);
                    else
                        this.onPlayerPacket(player, pkt);
                }
                catch (err) {
                    log(`packet error: ${err.message}`);
                    socket.destroy();
                    return;
                }
            }
        });
        socket.on('close', () => {
            this.pending.delete(socket);
            if (player)
                this.removePlayer(player, this.game?.phase === 'lobby' ? P.PlayerLeave.LOBBY : P.PlayerLeave.DISCONNECT, 'disconnected');
        });
        socket.on('error', () => socket.destroy());
    }
    onPotentialPacket(socket, pkt) {
        const g = this.game;
        if (!g || pkt[1] !== P.Pid.REQJOIN)
            return null;
        const req = P.parseReqJoin(pkt);
        if (!req) {
            socket.destroy();
            return null;
        }
        return this.acceptJoin(g, socket, req);
    }
    // ── join ──────────────────────────────────────────────────────────────────
    reject(socket, reason, why) {
        log(`join rejected: ${why}`);
        socket.write(P.buildRejectJoin(reason));
        socket.end();
        return null;
    }
    acceptJoin(g, socket, req) {
        if (!req.name || req.name.length > 15)
            return this.reject(socket, P.RejectJoin.FULL, `bad name length "${req.name}"`);
        if (g.phase !== 'lobby')
            return this.reject(socket, P.RejectJoin.STARTED, 'game already started');
        if (req.name === VIRTUAL_HOST_NAME)
            return this.reject(socket, P.RejectJoin.FULL, 'virtual host name');
        if ([...g.players.values()].some((p) => p.name.toLowerCase() === req.name.toLowerCase())) {
            return this.reject(socket, P.RejectJoin.FULL, `name taken "${req.name}"`);
        }
        if (req.entryKey !== g.entryKey)
            return this.reject(socket, P.RejectJoin.WRONGPASSWORD, `wrong entry key from "${req.name}"`);
        const sid = g.slots.findIndex((s) => s.status === P.SlotStatus.OPEN);
        if (sid < 0)
            return this.reject(socket, P.RejectJoin.FULL, 'no open slot');
        // Warcraft III allocates at most MAX_SLOTS PIDs, so the virtual host leaves when the lobby fills up
        if (g.players.size + (g.virtualHostPid !== NO_PID ? 1 : 0) >= P.MAX_SLOTS - 1)
            this.deleteVirtualHost(g);
        const pid = this.newPid(g);
        const player = {
            pid, name: req.name, socket, loaded: false, downloadStarted: false, downloadFinished: false,
            lastPartSent: 0, lastPartAcked: 0, numPings: 0, rtt: 0, gone: false,
        };
        this.pending.delete(socket);
        g.players.set(pid, player);
        const old = g.slots[sid];
        g.slots[sid] = P.newSlot({ pid, downloadStatus: 255, status: P.SlotStatus.OCCUPIED, team: old.team, colour: old.colour, race: old.race });
        log(`"${req.name}" joined as PID ${pid}, slot ${sid} (${g.players.size} players)`);
        socket.write(P.buildSlotInfoJoin(pid, EXTERNAL_IP, g.slots, g.randomSeed, g.map.layoutStyle, g.map.numPlayers));
        if (g.virtualHostPid !== NO_PID)
            socket.write(P.buildPlayerInfo(g.virtualHostPid, VIRTUAL_HOST_NAME));
        for (const other of g.players.values()) {
            if (other === player)
                continue;
            other.socket.write(P.buildPlayerInfo(pid, player.name));
            socket.write(P.buildPlayerInfo(other.pid, other.name));
        }
        socket.write(P.buildMapCheck(g.map.mapPath, g.map.size, g.map.info, g.map.crc, g.map.sha1));
        this.sendAllSlotInfo(g);
        this.chat(g, player.pid, `${VIRTUAL_HOST_NAME}: напишите !s в чате, чтобы запустить игру.`);
        return player;
    }
    newPid(g) {
        for (let pid = 1; pid < 255; pid++) {
            if (pid !== g.virtualHostPid && !g.players.has(pid))
                return pid;
        }
        return NO_PID;
    }
    createVirtualHost(g) {
        if (g.virtualHostPid !== NO_PID)
            return;
        g.virtualHostPid = this.newPid(g);
        this.sendAll(g, P.buildPlayerInfo(g.virtualHostPid, VIRTUAL_HOST_NAME));
    }
    deleteVirtualHost(g) {
        if (g.virtualHostPid === NO_PID)
            return;
        this.sendAll(g, P.buildPlayerLeave(g.virtualHostPid, P.PlayerLeave.LOBBY));
        g.virtualHostPid = NO_PID;
    }
    hostPid(g) {
        if (g.virtualHostPid !== NO_PID)
            return g.virtualHostPid;
        return g.players.keys().next().value ?? NO_PID;
    }
    // ── packets from joined players ────────────────────────────────────────────
    onPlayerPacket(p, pkt) {
        const g = this.game;
        if (!g || p.gone)
            return;
        switch (pkt[1]) {
            case P.Pid.LEAVEGAME: {
                const reason = pkt.length >= 8 ? pkt.readUInt32LE(4) : P.PlayerLeave.DISCONNECT;
                this.removePlayer(p, g.phase === 'lobby' ? P.PlayerLeave.LOBBY : reason, 'left the game');
                p.socket.end();
                break;
            }
            case P.Pid.GAMELOADED_SELF:
                if (g.phase === 'loading' && !p.loaded) {
                    p.loaded = true;
                    log(`"${p.name}" finished loading`);
                    this.sendAll(g, P.buildGameLoadedOthers(p.pid));
                }
                break;
            case P.Pid.OUTGOING_ACTION:
                if ((g.phase === 'loading' || g.phase === 'loaded') && pkt.length >= 8 && pkt.length - 8 <= 1027) {
                    g.actions.push({ pid: p.pid, action: Buffer.from(pkt.subarray(8)) });
                }
                else if (g.phase === 'lobby') {
                    this.removePlayer(p, P.PlayerLeave.LOST, 'invalid action packet');
                    p.socket.destroy();
                }
                break;
            case P.Pid.CHAT_TO_HOST:
                this.onChat(g, p, pkt);
                break;
            case P.Pid.MAPSIZE:
                this.onMapSize(g, p, pkt);
                break;
            case P.Pid.MAPPARTOK:
                p.lastPartAcked = P.parseMapPartOk(pkt);
                break;
            case P.Pid.PONG_TO_HOST: {
                const pong = P.parsePong(pkt);
                if (pong !== 1) {
                    p.rtt = ((now() >>> 0) - pong) >>> 0;
                    p.numPings++;
                }
                break;
            }
            default: break; // keepalive, drop requests, etc.
        }
    }
    onMapSize(g, p, pkt) {
        if (g.phase !== 'lobby')
            return;
        const ms = P.parseMapSize(pkt);
        if (!ms)
            return;
        const mapSize = g.map.data.length;
        if (ms.sizeFlag !== 1 || ms.mapSize !== mapSize) {
            if (!p.downloadStarted && ms.sizeFlag === 1) {
                log(`map download started for "${p.name}"`);
                p.socket.write(P.buildStartDownload(this.hostPid(g)));
                p.downloadStarted = true;
            }
            else {
                p.lastPartAcked = ms.mapSize;
            }
        }
        else if (p.downloadStarted && !p.downloadFinished) {
            p.downloadFinished = true;
            log(`map download finished for "${p.name}"`);
            this.chat(g, undefined, `${p.name} скачал карту.`);
        }
        const status = Math.min(100, Math.floor((ms.mapSize / mapSize) * 100));
        const slot = g.slots.find((s) => s.pid === p.pid && s.status === P.SlotStatus.OCCUPIED);
        if (slot && slot.downloadStatus !== status) {
            slot.downloadStatus = status;
            g.slotInfoChanged = true;
        }
    }
    // ── chat and lobby settings ────────────────────────────────────────────────
    onChat(g, p, pkt) {
        const c = P.parseChatToHost(pkt);
        if (!c || c.fromPid !== p.pid)
            return;
        if (c.type === 'message') {
            let relay = true;
            if (c.extraFlags.length === 0 && g.phase !== 'lobby')
                relay = false;
            if (c.extraFlags.length > 0 && g.phase !== 'loaded')
                relay = false;
            if (c.message.startsWith('!')) {
                if (this.onCommand(g, p, c.message))
                    relay = false;
            }
            if (relay)
                this.send(g, c.toPids, P.buildChatFromHost(c.fromPid, c.toPids, c.flag, c.extraFlags, c.message));
            return;
        }
        if (g.phase !== 'lobby')
            return;
        if (c.type === 'team')
            this.changeTeam(g, p, c.byte);
        else if (c.type === 'colour')
            this.changeColour(g, p, c.byte);
        else if (c.type === 'race')
            this.changeRace(g, p, c.byte);
        else if (c.type === 'handicap')
            this.changeHandicap(g, p, c.byte);
    }
    onCommand(g, p, message) {
        const [cmd, ...rest] = message.slice(1).trim().split(/\s+/);
        switch (cmd.toLowerCase()) {
            case 's':
            case 'start':
                if (g.phase === 'lobby')
                    this.startGame(g, rest[0] === 'f' || rest[0] === 'force');
                return true;
            default:
                return false;
        }
    }
    sidOf(g, p) {
        return g.slots.findIndex((s) => s.pid === p.pid && s.status === P.SlotStatus.OCCUPIED);
    }
    changeTeam(g, p, team) {
        const sid = this.sidOf(g, p);
        if (sid < 0)
            return;
        if (g.map.options & (1 << 6)) {
            // custom forces: move into an open slot of the requested team
            const order = [...g.slots.keys()];
            const start = g.slots[sid].team !== team ? 0 : sid;
            const cand = [...order.slice(start), ...order.slice(0, start)].find((i) => g.slots[i].status === P.SlotStatus.OPEN && g.slots[i].team === team);
            if (cand !== undefined)
                this.swapSlots(g, sid, cand);
            return;
        }
        if (team >= g.map.numPlayers)
            return;
        const others = g.slots.filter((s) => s.status === P.SlotStatus.OCCUPIED && s.pid !== p.pid && s.team !== P.MAX_SLOTS).length;
        if (others >= g.map.numPlayers)
            return;
        g.slots[sid].team = team;
        this.sendAllSlotInfo(g);
    }
    swapSlots(g, a, b) {
        if (a === b)
            return;
        const s1 = g.slots[a];
        const s2 = g.slots[b];
        if (g.map.options & (1 << 5)) {
            g.slots[a] = { ...s1, pid: s2.pid, downloadStatus: s2.downloadStatus, status: s2.status, computer: s2.computer, computerType: s2.computerType };
            g.slots[b] = { ...s2, pid: s1.pid, downloadStatus: s1.downloadStatus, status: s1.status, computer: s1.computer, computerType: s1.computerType };
        }
        else {
            const t1 = s1.team;
            const t2 = s2.team;
            g.slots[a] = { ...s2, team: t1 };
            g.slots[b] = { ...s1, team: t2 };
        }
        this.sendAllSlotInfo(g);
    }
    changeColour(g, p, colour) {
        if (g.map.options & (1 << 5) || colour > P.MAX_SLOTS - 1)
            return;
        const sid = this.sidOf(g, p);
        if (sid < 0 || g.slots[sid].team === P.MAX_SLOTS)
            return;
        const takenSid = g.slots.findIndex((s) => s.colour === colour);
        if (takenSid >= 0 && g.slots[takenSid].status !== P.SlotStatus.OCCUPIED) {
            g.slots[takenSid].colour = g.slots[sid].colour;
            g.slots[sid].colour = colour;
            this.sendAllSlotInfo(g);
        }
        else if (takenSid < 0) {
            g.slots[sid].colour = colour;
            this.sendAllSlotInfo(g);
        }
    }
    changeRace(g, p, race) {
        if (g.map.options & (1 << 5))
            return;
        if (![P.SlotRace.HUMAN, P.SlotRace.ORC, P.SlotRace.NIGHTELF, P.SlotRace.UNDEAD, P.SlotRace.RANDOM].includes(race))
            return;
        const sid = this.sidOf(g, p);
        if (sid < 0)
            return;
        g.slots[sid].race = race | P.SlotRace.SELECTABLE;
        this.sendAllSlotInfo(g);
    }
    changeHandicap(g, p, handicap) {
        if (g.map.options & (1 << 5) || ![50, 60, 70, 80, 90, 100].includes(handicap))
            return;
        const sid = this.sidOf(g, p);
        if (sid < 0)
            return;
        g.slots[sid].handicap = handicap;
        this.sendAllSlotInfo(g);
    }
    // ── start and load ─────────────────────────────────────────────────────────
    startGame(g, force) {
        if (g.phase !== 'lobby' || g.players.size === 0)
            return;
        const downloading = [...g.players.values()].filter((p) => g.slots.some((s) => s.pid === p.pid && s.downloadStatus !== 100));
        if (downloading.length > 0 && !force) {
            this.chat(g, undefined, `Ещё не все получили карту: ${downloading.map((p) => p.name).join(', ')}. Для принудительного старта: !s f`);
            return;
        }
        log(`game started loading with ${g.players.size} players`);
        if (g.slotInfoChanged)
            this.sendAllSlotInfo(g);
        g.phase = 'loading';
        this.sendAll(g, P.buildCountdownStart());
        this.deleteVirtualHost(g);
        this.sendAll(g, P.buildCountdownEnd());
    }
    // ── main loop ──────────────────────────────────────────────────────────────
    tick() {
        const g = this.game;
        if (!g)
            return;
        const t = now();
        if (g.phase === 'lobby') {
            if (t - g.lastPingAt >= 5000) {
                g.lastPingAt = t;
                this.sendAll(g, P.buildPingFromHost(t & 0xffffffff));
            }
            if (t - g.downloadResetAt >= 1000) {
                g.downloadBytes = 0;
                g.downloadResetAt = t;
            }
            if (g.slotInfoChanged && t - g.lastSlotInfoAt >= 1000)
                this.sendAllSlotInfo(g);
            this.pumpDownloads(g);
        }
        else if (g.phase === 'loading') {
            if (g.players.size > 0 && [...g.players.values()].every((p) => p.loaded)) {
                g.phase = 'loaded';
                g.lastActionAt = t;
                log('all players loaded, game running');
            }
        }
        else if (t - g.lastActionAt >= LATENCY_MS) {
            this.sendAllActions(g);
            g.lastActionAt = t;
        }
    }
    pumpDownloads(g) {
        const size = g.map.data.length;
        for (const p of g.players.values()) {
            if (!p.downloadStarted || p.downloadFinished)
                continue;
            while (p.lastPartSent < p.lastPartAcked + P.MAP_PART_SIZE * 100 && p.lastPartSent < size) {
                if (g.downloadBytes > MAX_DOWNLOAD_KB_PER_SEC * 1024)
                    return;
                p.socket.write(P.buildMapPart(this.hostPid(g), p.pid, p.lastPartSent, g.map.data));
                p.lastPartSent += P.MAP_PART_SIZE;
                g.downloadBytes += P.MAP_PART_SIZE;
            }
        }
    }
    sendAllActions(g) {
        let batch = [];
        let len = 0;
        for (const a of g.actions) {
            const alen = a.action.length + 3;
            if (batch.length > 0 && len + alen > 1452) {
                // overflow goes in INCOMING_ACTION2, which must precede the final INCOMING_ACTION
                this.sendAll(g, P.buildIncomingAction2(batch));
                batch = [];
                len = 0;
            }
            batch.push(a);
            len += alen;
        }
        g.actions = [];
        this.sendAll(g, P.buildIncomingAction(batch, LATENCY_MS));
    }
    // ── players leaving ────────────────────────────────────────────────────────
    removePlayer(p, reason, why) {
        const g = this.game;
        if (!g || p.gone)
            return;
        p.gone = true;
        g.players.delete(p.pid);
        log(`"${p.name}" removed: ${why}`);
        this.sendAll(g, P.buildPlayerLeave(p.pid, reason));
        if (g.phase === 'lobby') {
            const sid = g.slots.findIndex((s) => s.pid === p.pid && s.status === P.SlotStatus.OCCUPIED);
            if (sid >= 0) {
                const s = g.slots[sid];
                g.slots[sid] = P.newSlot({ status: P.SlotStatus.OPEN, team: s.team, colour: s.colour, race: s.race });
                this.sendAllSlotInfo(g);
            }
            this.createVirtualHost(g);
        }
        else if (g.players.size === 0) {
            log('all players left, closing game');
            this.closeGame();
        }
    }
    // ── sending ────────────────────────────────────────────────────────────────
    send(g, pids, data) {
        for (const pid of pids)
            g.players.get(pid)?.socket.write(data);
    }
    sendAll(g, data) {
        for (const p of g.players.values())
            if (!p.socket.destroyed)
                p.socket.write(data);
    }
    sendAllSlotInfo(g) {
        if (g.phase !== 'lobby')
            return;
        this.sendAll(g, P.buildSlotInfo(g.slots, g.randomSeed, g.map.layoutStyle, g.map.numPlayers));
        g.slotInfoChanged = false;
        g.lastSlotInfoAt = now();
    }
    /** Chat from the bot; `to` omitted means everyone. Uses the lobby flag before the game starts. */
    chat(g, to, message) {
        const from = this.hostPid(g);
        if (from === NO_PID)
            return;
        const loaded = g.phase === 'loaded';
        const targets = to === undefined ? [...g.players.keys()] : [to];
        if (targets.length === 0)
            return;
        const flag = loaded ? 32 : 16;
        const extra = loaded ? Buffer.alloc(4) : Buffer.alloc(0);
        this.send(g, targets, P.buildChatFromHost(from, targets, flag, extra, message.slice(0, 200)));
    }
}
exports.ExpBot = ExpBot;
//# sourceMappingURL=expbot.js.map