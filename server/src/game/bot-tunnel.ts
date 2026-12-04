import net from 'net';

const BOT_HOST = '127.0.0.1';
const MAX_CONNS_PER_ROOM = 64;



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
