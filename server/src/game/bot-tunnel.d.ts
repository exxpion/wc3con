export interface BotTunnelCallbacks {
    onData(roomId: string, userId: number, conn: number, data: Buffer): void;
    onClose(roomId: string, userId: number, conn: number): void;
}
export declare class BotTunnel {
    private cb;
    private conns;
    private roomPorts;
    constructor(cb: BotTunnelCallbacks);
    private key;
    setPort(roomId: string, port: number): void;
    open(roomId: string, userId: number, conn: number): void;
    data(roomId: string, userId: number, conn: number, data: Buffer): void;
    close(roomId: string, userId: number, conn: number): void;
    closeUser(roomId: string, userId: number): void;
    closeRoom(roomId: string): void;
}
