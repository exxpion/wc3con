import dgram from 'dgram';
import net from 'net';
import { randomBytes } from 'crypto';
import path from 'path';
import {
  buildGameInfo, buildRejectJoin, buildSlotInfo, buildCountdownStart,
  buildGameLoadedSelf, buildChatFromHost, parseReqJoin, parseChatToHost,
  W3GS_HEADER, W3GS_LEAVEGAME, W3GS_GAMELOADED_REQ, W3GS_PONG_TO_HOST,
  SLOT_OPEN, SLOT_CLOSED, SLOT_OCCUPIED, WC3_VERSION,
} from './protocol.js';

import { ensureMapsDir, getMapPath, parseMapInfo } from './map-parser.js';

const MAPS_DIR = process.env.MAPS_DIR || path.join(process.cwd(), 'maps');
const UDP_PORT = Number(process.env.BOT_UDP_PORT ?? 6112);
const TCP_PORT = Number(process.env.BOT_TCP_PORT ?? 6113);
const BROADCAST_INTERVAL_MS = 2000;
const MAX_PLAYERS = 12;

interface Player {
  id: number;
  name: string;
  socket: net.Socket;
  loaded: boolean;
}

interface GameState {
  id: number;
  name: string;
  mapPath: string;
  mapName: string;
  maxPlayers: number;
  players: Map<number, Player>;
  started: boolean;
  countdown: boolean;
}

export class ExpBot {
  private udpSocket: dgram.Socket | null = null;
  private tcpServer: net.Server | null = null;
  private game: GameState | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private nextPlayerId = 1;

  async start(): Promise<void> {
    this.udpSocket = dgram.createSocket('udp4');
    this.udpSocket.on('message', (msg, rinfo) => this.handleUdp(msg, rinfo));
    await new Promise<void>((resolve, reject) => {
      this.udpSocket!.bind(UDP_PORT, '127.0.0.1', () => {
        console.log(`[ExpBot] UDP listening on 127.0.0.1:${UDP_PORT}`);
        resolve();
      });
      this.udpSocket!.once('error', reject);
    });

    this.tcpServer = net.createServer((socket) => this.handleConnection(socket));
    await new Promise<void>((resolve, reject) => {
      this.tcpServer!.listen(TCP_PORT, '127.0.0.1', () => {
        console.log(`[ExpBot] TCP listening on 127.0.0.1:${TCP_PORT}`);
        resolve();
      });
      this.tcpServer!.once('error', reject);
    });
  }

  stop(): void {
    this.stopBroadcast();
    this.closeGame();
    this.udpSocket?.close();
    this.tcpServer?.close();
    console.log('[ExpBot] stopped');
  }

  createGame(name: string, mapPath: string, mapName: string, maxPlayers = 12): void {
    if (this.game) this.closeGame();
    const fullMapPath = getMapPath(mapPath);
    parseMapInfo(fullMapPath).then((info) => {
      if (info) {
        this.game!.maxPlayers = Math.min(maxPlayers, info.players);
        console.log(`[ExpBot] parsed map: ${info.name} by ${info.author}, ${info.players} players`);
      }
    }).catch(() => {});
    
    this.game = {
      id: randomBytes(4).readUInt32LE(0),
      name,
      mapPath: fullMapPath,
      mapName,
      maxPlayers,
      players: new Map(),
      started: false,
      countdown: false,
    };
    this.nextPlayerId = 1;
    this.startBroadcast();
    console.log(`[ExpBot] game created: ${name} (${mapName})`);
  }

  closeGame(): void {
    if (!this.game) return;
    this.stopBroadcast();
    for (const player of this.game.players.values()) player.socket.destroy();
    this.game = null;
    console.log('[ExpBot] game closed');
  }

  getStatus(): { active: boolean; name?: string; players?: number; maxPlayers?: number } {
    if (!this.game) return { active: false };
    return { active: true, name: this.game.name, players: this.game.players.size, maxPlayers: this.game.maxPlayers };
  }

  private startBroadcast(): void {
    if (this.broadcastTimer) return;
    const send = () => {
      if (!this.game || !this.udpSocket) return;
      const packet = buildGameInfo({
        gameId: this.game.id,
        name: this.game.name,
        mapPath: this.game.mapPath,
        gameFlags: 0,
        slotsTotal: this.game.maxPlayers,
        slotsUsed: this.game.players.size,
        port: TCP_PORT,
      });
      this.udpSocket.send(packet, UDP_PORT, '127.0.0.1');
    };
    send();
    this.broadcastTimer = setInterval(send, BROADCAST_INTERVAL_MS);
  }

  private stopBroadcast(): void {
    if (this.broadcastTimer) clearInterval(this.broadcastTimer);
    this.broadcastTimer = null;
  }

  private handleUdp(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    if (!this.game || rinfo.address !== '127.0.0.1') return;
    // Respond to SEARCHGAME (0x2F) only
    if (msg.length >= 4 && msg[0] === W3GS_HEADER && msg[1] === 0x2f) {
      const packet = buildGameInfo({
        gameId: this.game.id,
        name: this.game.name,
        mapPath: this.game.mapPath,
        gameFlags: 0,
        slotsTotal: this.game.maxPlayers,
        slotsUsed: this.game.players.size,
        port: TCP_PORT,
      });
      this.udpSocket!.send(packet, rinfo.port, rinfo.address);
    }
  }

  private handleConnection(socket: net.Socket): void {
    if (!this.game) { socket.destroy(); return; }
    socket.setNoDelay(true);
    let buffer = Buffer.alloc(0);
    let player: Player | null = null;

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const len = buffer.readUInt16LE(2);
        if (buffer.length < len) break;
        const packet = buffer.subarray(0, len);
        buffer = buffer.subarray(len);
        this.handlePacket(socket, packet, player, (p) => { player = p; });
      }
    });

    socket.on('close', () => {
      if (player && this.game?.players.has(player.id)) {
        this.game.players.delete(player.id);
        console.log(`[ExpBot] ${player.name} left (${this.game.players.size}/${this.game.maxPlayers})`);
        this.broadcast(this.buildPlayerLeave(player.id), player.id);
      }
    });

    socket.on('error', () => socket.destroy());
  }

  private handlePacket(socket: net.Socket, packet: Buffer, currentPlayer: Player | null, setPlayer: (p: Player) => void): void {
    if (!this.game) return;
    const type = packet[1];

    if (type === 0x1e) { // REQJOIN
      const req = parseReqJoin(packet);
      if (!req || req.hostCounter !== this.game.id || this.game.players.size >= this.game.maxPlayers) {
        socket.write(buildRejectJoin(0x09)); // REJECTJOIN_FULL
        socket.destroy();
        return;
      }
      const playerId = this.nextPlayerId++;
      const player: Player = { id: playerId, name: req.name, socket, loaded: false };
      this.game.players.set(playerId, player);
      setPlayer(player);
      socket.write(this.buildSlotInfoJoin(playerId));
      console.log(`[ExpBot] ${req.name} joined (${this.game.players.size}/${this.game.maxPlayers})`);
      this.broadcast(this.buildPlayerInfo(player), playerId);
    } else if (type === 0x28 && currentPlayer) { // CHAT_TO_HOST
      const chat = parseChatToHost(packet);
      if (chat && chat.message.trim() === '!s' && !this.game.started) {
        this.startGame();
      } else if (chat) {
        this.broadcast(buildChatFromHost(currentPlayer.id, chat.toPlayerIds, chat.message));
      }
    } else if (type === 0x23 && currentPlayer) { // GAMELOADED_REQ
      currentPlayer.loaded = true;
      this.broadcast(this.buildGameLoadedOthers(currentPlayer.id));
      if ([...this.game.players.values()].every((p) => p.loaded)) {
        console.log('[ExpBot] all players loaded, game starting');
      }
    } else if (type === W3GS_PONG_TO_HOST) {
      // ignore pong
    }
  }

  private startGame(): void {
    if (!this.game || this.game.started || this.game.countdown) return;
    this.game.countdown = true;
    this.broadcast(buildCountdownStart());
    setTimeout(() => {
      if (!this.game) return;
      this.game.started = true;
      this.broadcast(buildGameLoadedSelf());
      console.log('[ExpBot] game started');
    }, 100);
  }

  private buildSlotInfoJoin(joinedPlayerId: number): Buffer {
    if (!this.game) return Buffer.alloc(0);
    const slots = [];
    for (let i = 0; i < this.game.maxPlayers; i++) {
      const player = [...this.game.players.values()].find((p) => p.id === i + 1);
      slots.push({
        playerId: player ? player.id : 0,
        status: player ? SLOT_OCCUPIED : (i < this.game.players.size ? SLOT_OPEN : SLOT_CLOSED),
        computer: 0,
        team: 0,
        color: i,
        race: 0x01 | 0x40, // random + selectable
        aiStrength: 0,
        handicap: 100,
      });
    }
    return buildSlotInfo(slots);
  }

  private buildPlayerInfo(player: Player): Buffer {
    const buf = Buffer.alloc(8 + player.name.length + 1);
    buf.writeUInt8(W3GS_HEADER, 0);
    buf.writeUInt8(0x06, 1); // PLAYERINFO
    buf.writeUInt16LE(buf.length, 2);
    buf.writeUInt8(player.id, 4);
    buf.write(player.name, 5, 'utf8');
    buf.writeUInt8(0, 5 + player.name.length);
    buf.writeUInt16LE(0, 5 + player.name.length + 1); // padding
    return buf;
  }

  private buildPlayerLeave(playerId: number): Buffer {
    const buf = Buffer.alloc(8);
    buf.writeUInt8(W3GS_HEADER, 0);
    buf.writeUInt8(0x07, 1); // PLAYERLEAVE_OTHERS
    buf.writeUInt16LE(8, 2);
    buf.writeUInt8(playerId, 4);
    buf.writeUInt32LE(0x01, 5); // reason: left
    return buf;
  }

  private buildGameLoadedOthers(playerId: number): Buffer {
    const buf = Buffer.alloc(5);
    buf.writeUInt8(W3GS_HEADER, 0);
    buf.writeUInt8(0x09, 1); // GAMELOADED_OTHERS
    buf.writeUInt16LE(5, 2);
    buf.writeUInt8(playerId, 4);
    return buf;
  }

  private broadcast(packet: Buffer, excludePlayerId?: number): void {
    if (!this.game) return;
    for (const player of this.game.players.values()) {
      if (excludePlayerId !== undefined && player.id === excludePlayerId) continue;
      player.socket.write(packet);
    }
  }
}
