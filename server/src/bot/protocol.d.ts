/**
 * Warcraft III 1.26 W3GS protocol. Ported from GHost++ (Apache License 2.0,
 * https://github.com/uakfdotb/ghostpp): gameprotocol.cpp/h, gameslot.cpp, util.cpp.
 */
export declare const W3GS_HEADER = 247;
export declare const Pid: {
    readonly PING_FROM_HOST: 1;
    readonly SLOTINFOJOIN: 4;
    readonly REJECTJOIN: 5;
    readonly PLAYERINFO: 6;
    readonly PLAYERLEAVE_OTHERS: 7;
    readonly GAMELOADED_OTHERS: 8;
    readonly SLOTINFO: 9;
    readonly COUNTDOWN_START: 10;
    readonly COUNTDOWN_END: 11;
    readonly INCOMING_ACTION: 12;
    readonly CHAT_FROM_HOST: 15;
    readonly REQJOIN: 30;
    readonly LEAVEGAME: 33;
    readonly GAMELOADED_SELF: 35;
    readonly OUTGOING_ACTION: 38;
    readonly OUTGOING_KEEPALIVE: 39;
    readonly CHAT_TO_HOST: 40;
    readonly DROPREQ: 41;
    readonly SEARCHGAME: 47;
    readonly GAMEINFO: 48;
    readonly MAPCHECK: 61;
    readonly STARTDOWNLOAD: 63;
    readonly MAPSIZE: 66;
    readonly MAPPART: 67;
    readonly MAPPARTOK: 68;
    readonly PONG_TO_HOST: 70;
    readonly INCOMING_ACTION2: 72;
};
export declare const RejectJoin: {
    readonly FULL: 9;
    readonly STARTED: 10;
    readonly WRONGPASSWORD: 27;
};
export declare const PlayerLeave: {
    readonly DISCONNECT: 1;
    readonly LOST: 7;
    readonly LOBBY: 13;
};
export declare const SlotStatus: {
    readonly OPEN: 0;
    readonly CLOSED: 1;
    readonly OCCUPIED: 2;
};
export declare const SlotRace: {
    readonly HUMAN: 1;
    readonly ORC: 2;
    readonly NIGHTELF: 4;
    readonly UNDEAD: 8;
    readonly RANDOM: 32;
    readonly SELECTABLE: 64;
};
export declare const MAX_SLOTS = 12;
export declare const WAR3_VERSION = 26;
export interface Slot {
    pid: number;
    downloadStatus: number;
    status: number;
    computer: number;
    team: number;
    colour: number;
    race: number;
    computerType: number;
    handicap: number;
}
export declare function newSlot(partial?: Partial<Slot>): Slot;
export declare function slotBytes(s: Slot): Buffer;
export declare function u16(n: number): Buffer;
export declare function u32(n: number): Buffer;
export declare function cstr(s: string): Buffer;
export declare function crc32(data: Uint8Array, start?: number, end?: number): number;
/** GHost++ UTIL_EncodeStatString: removes even bytes so the string has no zeros. */
export declare function encodeStatString(data: Buffer): Buffer;
export declare function decodeStatString(data: Buffer): Buffer;
export interface GameInfoParams {
    hostCounter: number;
    entryKey: number;
    gameName: string;
    hostName: string;
    mapPath: string;
    mapGameFlags: number;
    mapWidth: Buffer;
    mapHeight: Buffer;
    mapCrc: Buffer;
    upTimeSec: number;
    port: number;
}
export declare function buildGameInfo(p: GameInfoParams): Buffer;
export declare function buildSlotInfoJoin(pid: number, externalIp: Buffer, slots: Slot[], randomSeed: number, layoutStyle: number, playerSlots: number): Buffer;
export declare function buildSlotInfo(slots: Slot[], randomSeed: number, layoutStyle: number, playerSlots: number): Buffer;
export declare function buildRejectJoin(reason: number): Buffer;
export declare function buildPlayerInfo(pid: number, name: string): Buffer;
export declare function buildPlayerLeave(pid: number, reason: number): Buffer;
export declare function buildGameLoadedOthers(pid: number): Buffer;
export declare function buildCountdownStart(): Buffer;
export declare function buildCountdownEnd(): Buffer;
export declare function buildPingFromHost(ticks: number): Buffer;
export declare function buildChatFromHost(fromPid: number, toPids: number[], flag: number, extra: Buffer, message: string): Buffer;
export interface IncomingAction {
    pid: number;
    action: Buffer;
}
export declare function buildIncomingAction(actions: IncomingAction[], sendInterval: number): Buffer;
export declare function buildIncomingAction2(actions: IncomingAction[]): Buffer;
export declare function buildMapCheck(mapPath: string, size: Buffer, info: Buffer, crc: Buffer, sha1: Buffer): Buffer;
export declare function buildStartDownload(fromPid: number): Buffer;
export declare const MAP_PART_SIZE = 1442;
export declare function buildMapPart(fromPid: number, toPid: number, start: number, mapData: Buffer): Buffer;
export declare function validateLength(data: Buffer): boolean;
export interface JoinRequest {
    hostCounter: number;
    entryKey: number;
    name: string;
}
export declare function parseReqJoin(data: Buffer): JoinRequest | null;
export interface ChatToHost {
    type: 'message' | 'team' | 'colour' | 'race' | 'handicap';
    fromPid: number;
    toPids: number[];
    flag: number;
    message: string;
    extraFlags: Buffer;
    byte: number;
}
export declare function parseChatToHost(data: Buffer): ChatToHost | null;
export declare function parseMapSize(data: Buffer): {
    sizeFlag: number;
    mapSize: number;
} | null;
export declare function parseMapPartOk(data: Buffer): number;
export declare function parsePong(data: Buffer): number;
export declare function parseSearchGame(data: Buffer): boolean;
