/**
 * Map loading for the bot. Ported from GHost++ map.cpp (Apache License 2.0):
 * map_size, map_info (CRC32), map_crc (xor/rotate algorithm), map_sha1, war3map.w3i slots.
 */
import { createHash } from 'crypto';
import { readFile, mkdir, access, stat, constants } from 'fs/promises';
import path from 'path';
import { MpqArchive } from 'stormlib-js/browser';
import { Slot, SlotStatus, SlotRace, newSlot, crc32, u32, u16 } from './protocol.js';

export const MAPS_DIR = process.env.MAPS_DIR || path.join(process.cwd(), 'maps');
export const BOT_DATA_DIR = process.env.BOT_DATA_DIR || path.join(process.cwd(), 'bot-data');
export const MAP_NAME_MAX = 39; // "Maps\Download\" + name must stay within GHost++'s 53 character limit
const MAP_PATH_PREFIX = 'Maps\\Download\\';

const MAPOPT_MELEE = 1 << 2;
const MAPOPT_FIXEDPLAYERSETTINGS = 1 << 5;
const MAPOPT_CUSTOMFORCES = 1 << 6;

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

export async function ensureMapsDir(): Promise<void> {
  try { await access(MAPS_DIR, constants.R_OK | constants.W_OK); } catch { await mkdir(MAPS_DIR, { recursive: true }); }
}

export function safeMapName(name: string): string | null {
  const base = path.basename(name);
  if (!/^[\w.\- ()\[\]]+\.(w3x|w3m)$/i.test(base) || base.length > MAP_NAME_MAX) return null;
  return base;
}

export function mapFilePath(fileName: string): string { return path.join(MAPS_DIR, fileName); }

export async function mapExists(fileName: string, size?: number): Promise<boolean> {
  try {
    const s = await stat(mapFilePath(fileName));
    return size === undefined || s.size === size;
  } catch { return false; }
}

const rotl = (x: number, n: number) => (((x << n) | (x >>> (32 - n))) >>> 0);

function xorRotateLeft(data: Uint8Array): number {
  let i = 0;
  let val = 0;
  if (data.length > 3) {
    while (i < data.length - 3) {
      const word = (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)) >>> 0;
      val = rotl((val ^ word) >>> 0, 3);
      i += 4;
    }
  }
  while (i < data.length) { val = rotl((val ^ data[i]) >>> 0, 3); i++; }
  return val;
}

class W3iReader {
  private o = 0;
  constructor(private b: Buffer) {}
  u32(): number { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  skip(n: number): void { this.o += n; }
  str(): string {
    const end = this.b.indexOf(0, this.o);
    if (end < 0) throw new Error('war3map.w3i: unterminated string');
    const s = this.b.toString('utf8', this.o, end);
    this.o = end + 1;
    return s;
  }
}

function tryExtract(mpq: MpqArchive, name: string): Buffer | null {
  try { return mpq.hasFile(name) ? Buffer.from(mpq.extractFile(name)) : null; } catch { return null; }
}

export async function loadMap(fileName: string): Promise<BotMap> {
  const safe = safeMapName(fileName);
  if (!safe) throw new Error(`Недопустимое имя карты (до ${MAP_NAME_MAX} символов, .w3x/.w3m): ${fileName}`);
  return loadMapFile(mapFilePath(safe), safe);
}

export async function loadMapFile(filePath: string, safe: string): Promise<BotMap> {
  const data = await readFile(filePath);
  const commonJ = await readFile(path.join(BOT_DATA_DIR, 'common.j')).catch(() => null);
  const blizzardJ = await readFile(path.join(BOT_DATA_DIR, 'blizzard.j')).catch(() => null);
  if (!commonJ || !blizzardJ) throw new Error(`Нет common.j/blizzard.j в ${BOT_DATA_DIR} (см. docs/VPS_BOT_DEPLOY.md)`);

  // stormlib-js decrypts archive tables in place, so give it a copy and keep `data` pristine
  let mpq: MpqArchive;
  try {
    mpq = MpqArchive.openFromBuffer(Buffer.from(data), { forceMpqV1: true });
  } catch {
    throw new Error('Файл не является картой Warcraft III (не удалось прочитать MPQ-архив)');
  }
  try {
    // map_crc / map_sha1; maps may override common.j / blizzard.j with their own copies
    const sha = createHash('sha1');
    const common = tryExtract(mpq, 'Scripts\\common.j') ?? commonJ;
    const blizzard = tryExtract(mpq, 'Scripts\\blizzard.j') ?? blizzardJ;
    let val = (xorRotateLeft(common) ^ xorRotateLeft(blizzard)) >>> 0;
    sha.update(common);
    sha.update(blizzard);
    val = rotl(val, 3);
    val = rotl((val ^ 0x03f1379e) >>> 0, 3);
    sha.update(Buffer.from([0x9e, 0x37, 0xf1, 0x03]));

    let foundScript = false;
    for (const f of ['war3map.j', 'scripts\\war3map.j', 'war3map.w3e', 'war3map.wpm', 'war3map.doo', 'war3map.w3u',
      'war3map.w3b', 'war3map.w3d', 'war3map.w3a', 'war3map.w3q']) {
      if (foundScript && f === 'scripts\\war3map.j') continue;
      const buf = tryExtract(mpq, f);
      if (!buf || buf.length === 0) continue;
      if (f === 'war3map.j' || f === 'scripts\\war3map.j') foundScript = true;
      val = rotl((val ^ xorRotateLeft(buf)) >>> 0, 3);
      sha.update(buf);
    }
    if (!foundScript) throw new Error('В карте нет war3map.j: контрольные суммы были бы неверными');

    // war3map.w3i: dimensions, flags, slots, teams
    const w3i = tryExtract(mpq, 'war3map.w3i');
    if (!w3i) throw new Error('В карте нет war3map.w3i');
    const r = new W3iReader(w3i);
    const format = r.u32();
    if (format !== 18 && format !== 25) {
      throw new Error(`Формат war3map.w3i ${format} не поддерживается (нужна карта для Warcraft III 1.26)`);
    }
    r.skip(4); // number of saves
    r.skip(4); // editor version
    const title = r.str(); r.str(); r.str(); r.str();
    r.skip(32 + 16);
    const rawWidth = r.u32();
    const rawHeight = r.u32();
    const rawFlags = r.u32();
    r.skip(1);
    if (format === 18) r.skip(4); else { r.skip(4); r.str(); }
    r.str(); r.str(); r.str();
    if (format === 18) r.skip(4); else { r.skip(4); r.str(); }
    r.str(); r.str(); r.str();
    if (format === 25) { r.skip(24); r.str(); r.skip(5); }
    const rawPlayers = r.u32();
    const slots: Slot[] = [];
    let closed = 0;
    for (let i = 0; i < rawPlayers; i++) {
      const slot = newSlot({ colour: 1, race: SlotRace.RANDOM });
      slot.colour = r.u32();
      const status = r.u32();
      if (status === 1) slot.status = SlotStatus.OPEN;
      else if (status === 2) { slot.status = SlotStatus.OCCUPIED; slot.computer = 1; slot.computerType = 1; }
      else { slot.status = SlotStatus.CLOSED; closed++; }
      const race = r.u32();
      slot.race = race === 1 ? SlotRace.HUMAN : race === 2 ? SlotRace.ORC : race === 3 ? SlotRace.UNDEAD
        : race === 4 ? SlotRace.NIGHTELF : SlotRace.RANDOM;
      r.skip(4); r.str(); r.skip(16);
      if (slot.status !== SlotStatus.CLOSED) slots.push(slot);
    }
    const rawTeams = r.u32();
    for (let t = 0; t < rawTeams; t++) {
      r.skip(4);
      let mask = r.u32();
      r.str();
      for (let j = 0; j < 32; j++) {
        if (mask & 1) for (const s of slots) if (s.colour === j) s.team = t;
        mask >>>= 1;
      }
    }

    const options = rawFlags & (MAPOPT_MELEE | MAPOPT_FIXEDPLAYERSETTINGS | MAPOPT_CUSTOMFORCES);
    if (options & MAPOPT_MELEE) {
      slots.forEach((s, i) => { s.team = i; s.race = SlotRace.RANDOM; });
    }
    if (!(options & MAPOPT_FIXEDPLAYERSETTINGS)) slots.forEach((s) => { s.race |= SlotRace.SELECTABLE; });
    if (slots.length === 0 || slots.length > 12) throw new Error(`Неподходящее число слотов в карте: ${slots.length}`);

    const layoutStyle = !(options & MAPOPT_CUSTOMFORCES) ? 0 : !(options & MAPOPT_FIXEDPLAYERSETTINGS) ? 1 : 3;
    return {
      fileName: safe,
      mapPath: MAP_PATH_PREFIX + safe,
      data,
      size: u32(data.length),
      info: u32(crc32(data)),
      crc: u32(val),
      sha1: sha.digest(),
      width: u16(rawWidth),
      height: u16(rawHeight),
      // speed fast | default visibility | teams together | fixed teams (GHost++ defaults)
      gameFlags: 0x00000002 | 0x00000800 | 0x00004000 | 0x00060000,
      options,
      layoutStyle,
      numPlayers: rawPlayers - closed,
      numTeams: rawTeams,
      slots,
      title,
    };
  } finally {
    mpq.close();
  }
}
