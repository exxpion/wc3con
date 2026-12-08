import { Slot } from './protocol.js';
export declare const MAPS_DIR: string;
export declare const BOT_DATA_DIR: string;
export declare const MAP_NAME_MAX = 39;
export interface BotMap {
    fileName: string;
    mapPath: string;
    data: Buffer;
    size: Buffer;
    info: Buffer;
    crc: Buffer;
    sha1: Buffer;
    width: Buffer;
    height: Buffer;
    gameFlags: number;
    options: number;
    layoutStyle: number;
    numPlayers: number;
    numTeams: number;
    slots: Slot[];
    title: string;
}
export declare function ensureMapsDir(): Promise<void>;
export declare function safeMapName(name: string): string | null;
export declare function mapFilePath(fileName: string): string;
export declare function mapExists(fileName: string, size?: number): Promise<boolean>;
export declare function loadMap(fileName: string): Promise<BotMap>;
export declare function loadMapFile(filePath: string, safe: string): Promise<BotMap>;
