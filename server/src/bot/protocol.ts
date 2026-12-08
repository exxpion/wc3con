/**
 * Warcraft III 1.26 W3GS protocol. Ported from GHost++ (Apache License 2.0,
 * https://github.com/uakfdotb/ghostpp): gameprotocol.cpp/h, gameslot.cpp, util.cpp.
 */

export const W3GS_HEADER = 0xf7;

export const Pid = {
  PING_FROM_HOST: 1,
  SLOTINFOJOIN: 4,
  REJECTJOIN: 5,
  PLAYERINFO: 6,
  PLAYERLEAVE_OTHERS: 7,
  GAMELOADED_OTHERS: 8,
  SLOTINFO: 9,
  COUNTDOWN_START: 10,
  COUNTDOWN_END: 11,
  INCOMING_ACTION: 12,
  CHAT_FROM_HOST: 15,
  REQJOIN: 30,
  LEAVEGAME: 33,
  GAMELOADED_SELF: 35,
  OUTGOING_ACTION: 38,
  OUTGOING_KEEPALIVE: 39,
  CHAT_TO_HOST: 40,
  DROPREQ: 41,
  SEARCHGAME: 47,
  GAMEINFO: 48,
  MAPCHECK: 61,
  STARTDOWNLOAD: 63,
  MAPSIZE: 66,
  MAPPART: 67,
  MAPPARTOK: 68,
  PONG_TO_HOST: 70,
  INCOMING_ACTION2: 72,
} as const;

export const RejectJoin = { FULL: 9, STARTED: 10, WRONGPASSWORD: 27 } as const;
export const PlayerLeave = { DISCONNECT: 1, LOST: 7, LOBBY: 13 } as const;

export const SlotStatus = { OPEN: 0, CLOSED: 1, OCCUPIED: 2 } as const;
export const SlotRace = { HUMAN: 1, ORC: 2, NIGHTELF: 4, UNDEAD: 8, RANDOM: 32, SELECTABLE: 64 } as const;

export const MAX_SLOTS = 12;
export const WAR3_VERSION = 26;
const PRODUCT_TFT = Buffer.from([80, 88, 51, 87]); // "PX3W"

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

export function newSlot(partial: Partial<Slot> = {}): Slot {
  return {
    pid: 0, downloadStatus: 255, status: SlotStatus.OPEN, computer: 0, team: 0,
    colour: 1, race: SlotRace.RANDOM, computerType: 1, handicap: 100, ...partial,
  };
}

export function slotBytes(s: Slot): Buffer {
  return Buffer.from([s.pid, s.downloadStatus, s.status, s.computer, s.team, s.colour, s.race, s.computerType, s.handicap]);
}

// ── helpers ──────────────────────────────────────────────────────────────

export function u16(n: number): Buffer { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff, 0); return b; }
export function u32(n: number): Buffer { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; }
export function cstr(s: string): Buffer { return Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]); }

function packet(type: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.from([W3GS_HEADER, type, 0, 0]);
  head.writeUInt16LE(4 + body.length, 2);
  return Buffer.concat([head, body]);
}

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array, start = 0, end = data.length): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** GHost++ UTIL_EncodeStatString: removes even bytes so the string has no zeros. */
export function encodeStatString(data: Buffer): Buffer {
  let mask = 1;
  const out: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (data[i] % 2 === 0) out.push(data[i] + 1);
    else { out.push(data[i]); mask |= 1 << ((i % 7) + 1); }
    if (i % 7 === 6 || i === data.length - 1) {
      out.splice(out.length - 1 - (i % 7), 0, mask);
      mask = 1;
    }
  }
  return Buffer.from(out);
}

export function decodeStatString(data: Buffer): Buffer {
  const out: number[] = [];
  let mask = 0;
  for (let i = 0; i < data.length; i++) {
    if (i % 8 === 0) mask = data[i];
    else out.push((mask & (1 << (i % 8))) === 0 ? data[i] - 1 : data[i]);
  }
  return Buffer.from(out);
}

// ── packets sent by the host ───────────────────────────────────────────────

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

export function buildGameInfo(p: GameInfoParams): Buffer {
  const stat = encodeStatString(Buffer.concat([
    u32(p.mapGameFlags), Buffer.from([0]), p.mapWidth, p.mapHeight, p.mapCrc,
    cstr(p.mapPath), cstr(p.hostName), Buffer.from([0]),
  ]));
  // LAN broadcasts use game type UNKNOWN0 only; slots total/open are always MAX_SLOTS
  // because Warcraft III assumes the host occupies one slot (see game_base.cpp).
  return packet(
    Pid.GAMEINFO, PRODUCT_TFT, u32(WAR3_VERSION), u32(p.hostCounter & 0x0fffffff), u32(p.entryKey),
    cstr(p.gameName), Buffer.from([0]), stat, Buffer.from([0]),
    u32(MAX_SLOTS), u32(1), u32(1), u32(MAX_SLOTS), u32(p.upTimeSec), u16(p.port),
  );
}

function encodeSlotInfo(slots: Slot[], randomSeed: number, layoutStyle: number, playerSlots: number): Buffer {
  return Buffer.concat([
    Buffer.from([slots.length]), ...slots.map(slotBytes), u32(randomSeed), Buffer.from([layoutStyle, playerSlots]),
  ]);
}

export function buildSlotInfoJoin(
  pid: number, externalIp: Buffer, slots: Slot[], randomSeed: number, layoutStyle: number, playerSlots: number,
): Buffer {
  const info = encodeSlotInfo(slots, randomSeed, layoutStyle, playerSlots);
  return packet(
    Pid.SLOTINFOJOIN, u16(info.length), info, Buffer.from([pid, 2, 0, 0, 0]), externalIp, u32(0), u32(0),
  );
}

export function buildSlotInfo(slots: Slot[], randomSeed: number, layoutStyle: number, playerSlots: number): Buffer {
  const info = encodeSlotInfo(slots, randomSeed, layoutStyle, playerSlots);
  return packet(Pid.SLOTINFO, u16(info.length), info);
}

export function buildRejectJoin(reason: number): Buffer { return packet(Pid.REJECTJOIN, u32(reason)); }

const BLANK_IP = Buffer.alloc(4);
export function buildPlayerInfo(pid: number, name: string): Buffer {
  return packet(
    Pid.PLAYERINFO, u32(2), Buffer.from([pid]), cstr(name), Buffer.from([1, 0, 2, 0, 0, 0]), BLANK_IP,
    u32(0), u32(0), Buffer.from([2, 0, 0, 0]), BLANK_IP, u32(0), u32(0),
  );
}

export function buildPlayerLeave(pid: number, reason: number): Buffer {
  return packet(Pid.PLAYERLEAVE_OTHERS, Buffer.from([pid]), u32(reason));
}

export function buildGameLoadedOthers(pid: number): Buffer { return packet(Pid.GAMELOADED_OTHERS, Buffer.from([pid])); }
export function buildCountdownStart(): Buffer { return packet(Pid.COUNTDOWN_START); }
export function buildCountdownEnd(): Buffer { return packet(Pid.COUNTDOWN_END); }
export function buildPingFromHost(ticks: number): Buffer { return packet(Pid.PING_FROM_HOST, u32(ticks)); }

export function buildChatFromHost(fromPid: number, toPids: number[], flag: number, extra: Buffer, message: string): Buffer {
  return packet(
    Pid.CHAT_FROM_HOST, Buffer.from([toPids.length, ...toPids, fromPid, flag]), extra, cstr(message),
  );
}

export interface IncomingAction { pid: number; action: Buffer }

function actionsSubpacket(actions: IncomingAction[]): Buffer {
  const sub = Buffer.concat(actions.map((a) => Buffer.concat([Buffer.from([a.pid]), u16(a.action.length), a.action])));
  return Buffer.concat([u16(crc32(sub) & 0xffff), sub]);
}

export function buildIncomingAction(actions: IncomingAction[], sendInterval: number): Buffer {
  return packet(Pid.INCOMING_ACTION, u16(sendInterval), actions.length ? actionsSubpacket(actions) : Buffer.alloc(0));
}

export function buildIncomingAction2(actions: IncomingAction[]): Buffer {
  return packet(Pid.INCOMING_ACTION2, u16(0), actions.length ? actionsSubpacket(actions) : Buffer.alloc(0));
}

export function buildMapCheck(mapPath: string, size: Buffer, info: Buffer, crc: Buffer, sha1: Buffer): Buffer {
  return packet(Pid.MAPCHECK, u32(1), cstr(mapPath), size, info, crc, sha1);
}

export function buildStartDownload(fromPid: number): Buffer { return packet(Pid.STARTDOWNLOAD, u32(1), Buffer.from([fromPid])); }

export const MAP_PART_SIZE = 1442;
export function buildMapPart(fromPid: number, toPid: number, start: number, mapData: Buffer): Buffer {
  const end = Math.min(start + MAP_PART_SIZE, mapData.length);
  return packet(
    Pid.MAPPART, Buffer.from([toPid, fromPid]), u32(1), u32(start), u32(crc32(mapData, start, end)), mapData.subarray(start, end),
  );
}

// ── packets received from clients ──────────────────────────────────────────

export function validateLength(data: Buffer): boolean {
  return data.length >= 4 && data.readUInt16LE(2) === data.length;
}

export interface JoinRequest { hostCounter: number; entryKey: number; name: string }

export function parseReqJoin(data: Buffer): JoinRequest | null {
  if (!validateLength(data) || data.length < 20) return null;
  const nameEnd = data.indexOf(0, 19);
  if (nameEnd < 0 || nameEnd === 19 || data.length < nameEnd - 19 + 30) return null;
  return { hostCounter: data.readUInt32LE(4), entryKey: data.readUInt32LE(8), name: data.toString('utf8', 19, nameEnd) };
}

export interface ChatToHost {
  type: 'message' | 'team' | 'colour' | 'race' | 'handicap';
  fromPid: number;
  toPids: number[];
  flag: number;
  message: string;
  extraFlags: Buffer;
  byte: number;
}

export function parseChatToHost(data: Buffer): ChatToHost | null {
  if (!validateLength(data) || data.length < 6) return null;
  const total = data[4];
  if (total === 0 || total > MAX_SLOTS * 2 || data.length < 5 + total + 2) return null;
  let i = 5;
  const toPids = [...data.subarray(i, i + total)];
  i += total;
  const fromPid = data[i];
  const flag = data[i + 1];
  i += 2;
  const base = { fromPid, toPids, flag, message: '', extraFlags: Buffer.alloc(0), byte: 0 };
  const readStr = (from: number) => {
    const end = data.indexOf(0, from);
    return data.toString('utf8', from, end < 0 ? data.length : end);
  };
  if (flag === 16 && data.length >= i + 1) return { ...base, type: 'message', message: readStr(i) };
  if (flag >= 17 && flag <= 20 && data.length >= i + 1) {
    const type = (['team', 'colour', 'race', 'handicap'] as const)[flag - 17];
    return { ...base, type, byte: data[i] };
  }
  if (flag === 32 && data.length >= i + 5) {
    return { ...base, type: 'message', extraFlags: data.subarray(i, i + 4), message: readStr(i + 4) };
  }
  return null;
}

export function parseMapSize(data: Buffer): { sizeFlag: number; mapSize: number } | null {
  if (!validateLength(data) || data.length < 13) return null;
  return { sizeFlag: data[8], mapSize: data.readUInt32LE(9) };
}

export function parseMapPartOk(data: Buffer): number {
  return validateLength(data) && data.length >= 14 ? data.readUInt32LE(10) : 0;
}

export function parsePong(data: Buffer): number {
  return validateLength(data) && data.length >= 8 ? data.readUInt32LE(4) : 1;
}

export function parseSearchGame(data: Buffer): boolean {
  return validateLength(data) && data.length >= 16 && data.readUInt32LE(4) === PRODUCT_TFT.readUInt32LE(0) &&
    data.readUInt32LE(8) === WAR3_VERSION && data.readUInt32LE(12) === 0;
}
