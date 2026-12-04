/** Warcraft III 1.26 W3GS LAN protocol constants and packet builders */

export const W3GS_HEADER = 0xf7;
export const W3GS_PING_FROM_HOST = 0x01;
export const W3GS_SLOTINFOJOIN = 0x04;
export const W3GS_REJECTJOIN = 0x05;
export const W3GS_PLAYERINFO = 0x06;
export const W3GS_PLAYERLEAVE_OTHERS = 0x07;
export const W3GS_GAMELOADED_SELF = 0x08;
export const W3GS_GAMELOADED_OTHERS = 0x09;
export const W3GS_SLOTINFO = 0x09;
export const W3GS_COUNTDOWN_START = 0x0a;
export const W3GS_COUNTDOWN_END = 0x0b;
export const W3GS_INCOMING_ACTION = 0x0c;
export const W3GS_CHAT_FROM_HOST = 0x0f;
export const W3GS_LEAVEGAME = 0x1b;
export const W3GS_REQJOIN = 0x1e;
export const W3GS_LEAVEREQ = 0x21;
export const W3GS_GAMELOADED_REQ = 0x23;
export const W3GS_OUTGOING_ACTION = 0x26;
export const W3GS_OUTGOING_KEEPALIVE = 0x27;
export const W3GS_CHAT_TO_HOST = 0x28;
export const W3GS_SEARCHGAME = 0x2f;
export const W3GS_GAMEINFO = 0x30;
export const W3GS_CREATEGAME = 0x31;
export const W3GS_MAPCHECK = 0x3d;
export const W3GS_STARTDOWNLOAD = 0x3f;
export const W3GS_MAPSIZE = 0x42;
export const W3GS_MAPPART = 0x43;
export const W3GS_INCOMING_ACTION2 = 0x48;
export const W3GS_PONG_TO_HOST = 0x46;

export const GAME_PRIVATE = 0x01;
export const GAME_FULL = 0x02;
export const GAME_STARTED = 0x04;

export const SLOT_OPEN = 0x00;
export const SLOT_CLOSED = 0x01;
export const SLOT_OCCUPIED = 0x02;

export const SLOT_STATUS_EMPTY = 0x00;
export const SLOT_STATUS_OCCUPIED = 0x02;

export const WC3_VERSION = 26;
export const PRODUCT_TFT = Buffer.from('PX3W', 'ascii');

export interface GameInfo {
  gameId: number;
  name: string;
  mapPath: string;
  gameFlags: number;
  slotsTotal: number;
  slotsUsed: number;
  port: number;
}

export function buildGameInfo(info: GameInfo): Buffer {
  const nameBuf = Buffer.from(info.name, 'utf8');
  const mapBuf = Buffer.from(info.mapPath, 'utf8');
  const statString = Buffer.alloc(13);
  statString.writeUInt32LE(0, 0); // game settings
  statString.writeUInt32LE(info.slotsTotal, 4);
  statString.writeUInt32LE(0, 8); // unused
  statString[12] = 0;

  const fixedTail = Buffer.alloc(22);
  fixedTail.writeUInt32LE(info.slotsTotal, 0);
  fixedTail.writeUInt32LE(WC3_VERSION, 4);
  fixedTail.writeUInt32LE(0x00010003, 8); // unknown1
  fixedTail.writeUInt32LE(info.slotsUsed, 12);
  fixedTail.writeUInt32LE(0, 16); // unknown2
  fixedTail.writeUInt16LE(info.port, 20);

  const totalLen = 4 + 4 + 4 + nameBuf.length + 1 + 1 + statString.length + fixedTail.length;
  const buf = Buffer.alloc(totalLen);
  let offset = 0;
  buf.writeUInt8(W3GS_HEADER, offset++);
  buf.writeUInt8(W3GS_GAMEINFO, offset++);
  buf.writeUInt16LE(totalLen, offset); offset += 2;
  PRODUCT_TFT.copy(buf, offset); offset += 4;
  buf.writeUInt32LE(WC3_VERSION, offset); offset += 4;
  buf.writeUInt32LE(info.gameId, offset); offset += 4;
  nameBuf.copy(buf, offset); offset += nameBuf.length;
  buf.writeUInt8(0, offset++);
  buf.writeUInt8(0, offset++); // password null-term
  statString.copy(buf, offset); offset += statString.length;
  fixedTail.copy(buf, offset);
  return buf;
}

export function buildRejectJoin(reason: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt8(W3GS_HEADER, 0);
  buf.writeUInt8(W3GS_REJECTJOIN, 1);
  buf.writeUInt16LE(8, 2);
  buf.writeUInt32LE(reason, 4);
  return buf;
}

export function buildSlotInfo(slots: Array<{ playerId: number; status: number; computer: number; team: number; color: number; race: number; aiStrength: number; handicap: number }>): Buffer {
  const slotCount = slots.length;
  const totalLen = 6 + slotCount * 9 + 3;
  const buf = Buffer.alloc(totalLen);
  let offset = 0;
  buf.writeUInt8(W3GS_HEADER, offset++);
  buf.writeUInt8(W3GS_SLOTINFOJOIN, offset++);
  buf.writeUInt16LE(totalLen, offset); offset += 2;
  buf.writeUInt16LE(slotCount, offset); offset += 2;
  for (const slot of slots) {
    buf.writeUInt8(slot.playerId, offset++);
    buf.writeUInt8(0, offset++); // download status
    buf.writeUInt8(slot.status, offset++);
    buf.writeUInt8(slot.computer, offset++);
    buf.writeUInt8(slot.team, offset++);
    buf.writeUInt8(slot.color, offset++);
    buf.writeUInt8(slot.race, offset++);
    buf.writeUInt8(slot.aiStrength, offset++);
    buf.writeUInt8(slot.handicap, offset++);
  }
  buf.writeUInt8(0, offset++); // random seed
  buf.writeUInt8(0x01, offset++); // slot layout
  buf.writeUInt8(slotCount, offset++);
  return buf;
}

export function buildCountdownStart(): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt8(W3GS_HEADER, 0);
  buf.writeUInt8(W3GS_COUNTDOWN_START, 1);
  buf.writeUInt16LE(8, 2);
  buf.writeUInt32LE(0, 4); // countdown time (0 = instant)
  return buf;
}

export function buildGameLoadedSelf(): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt8(W3GS_HEADER, 0);
  buf.writeUInt8(W3GS_GAMELOADED_SELF, 1);
  buf.writeUInt16LE(4, 2);
  return buf;
}

export function buildChatFromHost(fromPlayerId: number, toPlayerIds: number[], message: string): Buffer {
  const msgBuf = Buffer.from(message, 'utf8');
  const totalLen = 4 + 1 + 1 + toPlayerIds.length + msgBuf.length + 1;
  const buf = Buffer.alloc(totalLen);
  let offset = 0;
  buf.writeUInt8(W3GS_HEADER, offset++);
  buf.writeUInt8(W3GS_CHAT_FROM_HOST, offset++);
  buf.writeUInt16LE(totalLen, offset); offset += 2;
  buf.writeUInt8(toPlayerIds.length, offset++);
  for (const id of toPlayerIds) buf.writeUInt8(id, offset++);
  buf.writeUInt8(fromPlayerId, offset++);
  msgBuf.copy(buf, offset); offset += msgBuf.length;
  buf.writeUInt8(0, offset);
  return buf;
}

export function parseReqJoin(data: Buffer): { hostCounter: number; name: string } | null {
  if (data.length < 20 || data[0] !== W3GS_HEADER || data[1] !== W3GS_REQJOIN) return null;
  const hostCounter = data.readUInt32LE(4);
  const nameStart = 20;
  const nameEnd = data.indexOf(0, nameStart);
  if (nameEnd < 0) return null;
  const name = data.toString('utf8', nameStart, nameEnd);
  return { hostCounter, name };
}

export function parseChatToHost(data: Buffer): { fromPlayerId: number; toPlayerIds: number[]; message: string } | null {
  if (data.length < 6 || data[0] !== W3GS_HEADER || data[1] !== W3GS_CHAT_TO_HOST) return null;
  const toCount = data.readUInt8(4);
  if (data.length < 5 + toCount + 2) return null;
  const toPlayerIds: number[] = [];
  for (let i = 0; i < toCount; i++) toPlayerIds.push(data.readUInt8(5 + i));
  const fromPlayerId = data.readUInt8(5 + toCount);
  const msgStart = 6 + toCount;
  const msgEnd = data.indexOf(0, msgStart);
  if (msgEnd < 0) return null;
  const message = data.toString('utf8', msgStart, msgEnd);
  return { fromPlayerId, toPlayerIds, message };
}
