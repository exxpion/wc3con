import dgram from 'dgram';
import net from 'net';

const BOT_HOST = '127.0.0.1';
const BOT_UDP_PORT = Number(process.env.BOT_UDP_PORT ?? 6112);
const MAX_CONNS_PER_ROOM = 64;

// W3GS SEARCHGAME: F7 2F len(2) product 'PX3W' (TFT) version 26 counter 0
const SEARCHGAME = Buffer.from([0xf7, 0x2f, 0x10, 0x00, 0x50, 0x58, 0x33, 0x57, 0x1a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);

export function queryBotGameInfo(timeoutMs = 1500): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (result: Buffer | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch { /* already closed */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('error', () => finish(null));
    sock.on('message', (msg, rinfo) => {
      if (rinfo.address !== BOT_HOST) return;
      if (msg.length >= 42 && msg[0] === 0xf7 && msg[1] === 0x30 && msg.readUInt16LE(2) === msg.length) finish(Buffer.from(msg));
    });
    sock.send(SEARCHGAME, BOT_UDP_PORT, BOT_HOST, (err) => { if (err) finish(null); });
  });
}

// Game TCP port is the last WORD of the GAMEINFO packet
export function gameInfoPort(packet: Buffer): number {
  return packet.readUInt16LE(packet.length - 2);
}

export interface BotTunnelCallbacks {
  onData(roomId: string, userId: number, conn: number, data: Buffer): void;
  onClose(roomId: string, userId: number, conn: number): void;
}

export class BotTunnel {
  private conns = new Map<string, net.Socket>();
  private roomPorts = new Map<string, number>();

  constructor(private cb: BotTunnelCallbacks) {}

  private key(roomId: string, userId: number, conn: number): string {
    return `${roomId}:${userId}:${conn}`;
  }

  setPort(roomId: string, port: number): void { this.roomPorts.set(roomId, port); }

  open(roomId: string, userId: number, conn: number): void {
    const port = this.roomPorts.get(roomId);
    if (!port) { this.cb.onClose(roomId, userId, conn); return; }
    const key = this.key(roomId, userId, conn);
    this.conns.get(key)?.destroy();
    const inRoom = [...this.conns.keys()].filter((k) => k.startsWith(`${roomId}:`)).length;
    if (inRoom >= MAX_CONNS_PER_ROOM) { this.cb.onClose(roomId, userId, conn); return; }
    const socket = net.connect({ host: BOT_HOST, port });
    socket.setNoDelay(true);
    this.conns.set(key, socket);
    socket.on('data', (chunk) => this.cb.onData(roomId, userId, conn, chunk));
    const done = () => {
      if (this.conns.get(key) !== socket) return;
      this.conns.delete(key);
      this.cb.onClose(roomId, userId, conn);
    };
    socket.on('close', done);
    socket.on('error', () => socket.destroy());
  }

  data(roomId: string, userId: number, conn: number, data: Buffer): void {
    this.conns.get(this.key(roomId, userId, conn))?.write(data);
  }

  close(roomId: string, userId: number, conn: number): void {
    const key = this.key(roomId, userId, conn);
    const socket = this.conns.get(key);
    if (!socket) return;
    this.conns.delete(key);
    socket.destroy();
  }

  closeUser(roomId: string, userId: number): void {
    const prefix = `${roomId}:${userId}:`;
    for (const [key, socket] of this.conns) {
      if (key.startsWith(prefix)) { this.conns.delete(key); socket.destroy(); }
    }
  }

  closeRoom(roomId: string): void {
    for (const [key, socket] of this.conns) {
      if (key.startsWith(`${roomId}:`)) { this.conns.delete(key); socket.destroy(); }
    }
    this.roomPorts.delete(roomId);
  }
}
