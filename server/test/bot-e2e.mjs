// End-to-end test of expbot against a real map. Run after `npm run build`:
//   node test/bot-e2e.mjs "<map.w3x>"   (map must be in MAPS_DIR; defaults to ../testmaps)
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const mapFile = process.argv[2] || '81917_Nrpg_3.1k17.w3x';
process.env.MAPS_DIR ||= path.resolve('../testmaps');
process.env.BOT_UDP_PORT = '16112';
process.env.BOT_TCP_PORT = '16113';

const require = createRequire(import.meta.url);
const { ExpBot } = await import('../dist/bot/expbot.js');
const P = await import('../dist/bot/protocol.js');
const connectorProto = require('../../connector/dist/main/wc3/protocol.js');

let failures = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(
  () => console.log(`  ok   ${name}`),
  (e) => { failures++; console.log(`  FAIL ${name}: ${e.message}`); },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(20); }
  throw new Error(`timeout waiting for ${what}`);
}

// ── unit checks ──
console.log('unit');
await check('crc32("123456789") = 0xCBF43926', () => assert.equal(P.crc32(Buffer.from('123456789')), 0xcbf43926));
await check('stat string encode/decode round trip, no zero bytes', () => {
  const data = Buffer.from([...Array(200).keys()].map((i) => (i * 37) & 0xff));
  const enc = P.encodeStatString(data);
  assert.ok(!enc.includes(0));
  assert.deepEqual(P.decodeStatString(enc), data);
});

// ── bot ──
const bot = new ExpBot();
await bot.start();
console.log('map + lobby');
let info;
await check('createGame loads the real map', async () => {
  info = await bot.createGame('E2E Test', mapFile);
  console.log(`       map "${info.title}", ${info.slots} slots`);
  assert.ok(info.slots >= 1 && info.slots <= 12);
});

function searchGame() {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    const t = setTimeout(() => { s.close(); reject(new Error('no GAMEINFO reply')); }, 2000);
    s.on('message', (m) => { clearTimeout(t); s.close(); resolve(m); });
    const req = Buffer.concat([Buffer.from([0xf7, 0x2f, 0x10, 0x00]), Buffer.from('PX3W'), P.u32(26), P.u32(0)]);
    s.send(req, 16112, '127.0.0.1');
  });
}

let gameInfo;
await check('SEARCHGAME gets a GAMEINFO that the connector parser accepts', async () => {
  gameInfo = await searchGame();
  const parsed = connectorProto.parseGameInfo(gameInfo);
  assert.ok(parsed, 'connector parseGameInfo rejected the packet');
  assert.equal(parsed.version, 26);
  assert.equal(parsed.gameName, 'E2E Test');
  assert.equal(parsed.port, 16113);
  const rewritten = connectorProto.rewriteGameInfoPort(gameInfo, 5555);
  assert.equal(connectorProto.parseGameInfo(rewritten).port, 5555);
});
await check('stat string decodes to flags, size, CRC, map path', () => {
  const nameEnd = gameInfo.indexOf(0, 20);
  const statEnd = gameInfo.indexOf(0, nameEnd + 2);
  const dec = P.decodeStatString(gameInfo.subarray(nameEnd + 2, statEnd));
  const pathEnd = dec.indexOf(0, 13);
  assert.equal(dec.toString('latin1', 13, pathEnd), `Maps\\Download\\${mapFile}`);
  console.log(`       flags 0x${dec.readUInt32LE(0).toString(16)}, ${dec.readUInt16LE(5)}x${dec.readUInt16LE(7)}, map_crc ${dec.readUInt32LE(9).toString(16)}`);
});

// ── clients ──
class Client {
  constructor(name) { this.name = name; this.pkts = []; this.buf = Buffer.alloc(0); this.closed = false; this.pid = 0; this.parts = []; }
  connect() {
    return new Promise((resolve) => {
      this.s = net.connect(16113, '127.0.0.1', resolve);
      this.s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        while (this.buf.length >= 4 && this.buf.length >= this.buf.readUInt16LE(2)) {
          const len = this.buf.readUInt16LE(2);
          const p = this.buf.subarray(0, len);
          this.buf = this.buf.subarray(len);
          this.pkts.push(p);
          this.onPacket(p);
        }
      });
      this.s.on('close', () => { this.closed = true; });
      this.s.on('error', () => {});
    });
  }
  onPacket(p) {
    if (p[1] === P.Pid.SLOTINFOJOIN) { const l = p.readUInt16LE(4); this.pid = p[6 + l]; }
    if (p[1] === P.Pid.MAPPART) {
      const start = p.readUInt32LE(10);
      const body = p.subarray(18);
      assert.equal(P.crc32(body), p.readUInt32LE(14), 'MAPPART crc');
      this.parts.push({ start, body });
      this.dl = (this.dl ?? 0) + body.length;
      this.send(Buffer.concat([Buffer.from([0xf7, P.Pid.MAPPARTOK, 14, 0, p[5], p[4]]), P.u32(1), P.u32(start + body.length)]));
    }
  }
  send(b) { this.s.write(b); }
  join(entryKey, hostCounter) {
    const name = Buffer.from(this.name + '\0');
    const body = Buffer.concat([P.u32(hostCounter), P.u32(entryKey), Buffer.from([0]), P.u16(6112), P.u32(0), name, P.u32(0), P.u16(6112), Buffer.from([192, 168, 0, 5])]);
    const head = Buffer.from([0xf7, P.Pid.REQJOIN, 0, 0]);
    head.writeUInt16LE(4 + body.length, 2);
    this.send(Buffer.concat([head, body]));
  }
  has(type) { return this.pkts.some((p) => p[1] === type); }
  count(type) { return this.pkts.filter((p) => p[1] === type).length; }
  last(type) { return [...this.pkts].reverse().find((p) => p[1] === type); }
  chat(text) {
    const body = Buffer.concat([Buffer.from([1, 1, this.pid, 16]), Buffer.from(text + '\0')]);
    const head = Buffer.from([0xf7, P.Pid.CHAT_TO_HOST, 0, 0]);
    head.writeUInt16LE(4 + body.length, 2);
    this.send(Buffer.concat([head, body]));
  }
  mapSize(n) { this.send(Buffer.concat([Buffer.from([0xf7, P.Pid.MAPSIZE, 13, 0]), P.u32(0), Buffer.from([1]), P.u32(n)])); }
  raw(type, ...parts) { const body = Buffer.concat(parts); const h = Buffer.from([0xf7, type, 0, 0]); h.writeUInt16LE(4 + body.length, 2); this.send(Buffer.concat([h, body])); }
}

const entryKey = gameInfo.readUInt32LE(16);
const hostCounter = gameInfo.readUInt32LE(12);
const mapSize = readFileSync(path.join(process.env.MAPS_DIR, mapFile)).length;

console.log('join');
const a = new Client('Alpha');
const b = new Client('Bravo');
const c = new Client('Charlie');
await a.connect();
a.join(entryKey ^ 1, hostCounter);
await check('wrong entry key is rejected (27)', async () => {
  await until(() => a.has(P.Pid.REJECTJOIN), 2000, 'REJECTJOIN');
  assert.equal(a.last(P.Pid.REJECTJOIN).readUInt32LE(4), 27);
});
const a2 = new Client('Alpha'); await a2.connect(); a2.join(entryKey, hostCounter);
await check('valid join: SLOTINFOJOIN, virtual host PLAYERINFO, MAPCHECK, SLOTINFO', async () => {
  await until(() => a2.has(P.Pid.MAPCHECK) && a2.has(P.Pid.SLOTINFO), 2000, 'join sequence');
  assert.ok(a2.has(P.Pid.SLOTINFOJOIN) && a2.has(P.Pid.PLAYERINFO));
  assert.ok(a2.pid >= 1);
  const mc = a2.last(P.Pid.MAPCHECK);
  assert.equal(mc.readUInt32LE(mc.length - 32), mapSize, 'map size in MAPCHECK');
});
const a3 = new Client('alpha'); await a3.connect(); a3.join(entryKey, hostCounter);
await check('duplicate name is rejected', async () => { await until(() => a3.has(P.Pid.REJECTJOIN), 2000, 'REJECTJOIN'); });
await b.connect(); b.join(entryKey, hostCounter);
await check('second player: both see each other', async () => {
  await until(() => b.has(P.Pid.MAPCHECK), 2000, 'B join');
  await until(() => a2.count(P.Pid.PLAYERINFO) >= 2, 2000, 'A sees B');
  assert.notEqual(a2.pid, b.pid);
});
await check('lobby chat is relayed, slot change (race) updates everyone', async () => {
  const n = b.count(P.Pid.CHAT_FROM_HOST);
  const pkt = Buffer.concat([Buffer.from([0xf7, P.Pid.CHAT_TO_HOST, 0, 0, 1, b.pid, a2.pid, 16]), Buffer.from('hello\0')]);
  pkt.writeUInt16LE(pkt.length, 2);
  a2.send(pkt);
  await until(() => b.count(P.Pid.CHAT_FROM_HOST) > n, 2000, 'chat relay');
  const before = a2.count(P.Pid.SLOTINFO);
  a2.raw(P.Pid.CHAT_TO_HOST, Buffer.from([1, 1, a2.pid, 19, P.SlotRace.ORC]));
  await sleep(400);
  const { loadMap } = await import('../dist/bot/map.js');
  const fixed = ((await loadMap(mapFile)).options & 32) !== 0;
  console.log(`       fixed player settings: ${fixed} -> race change ${fixed ? 'must be ignored' : 'must be applied'}`);
  assert.equal(a2.count(P.Pid.SLOTINFO) > before, !fixed);
});

console.log('map download');
await c.connect(); c.join(entryKey, hostCounter);
await until(() => c.has(P.Pid.MAPCHECK), 2000, 'C join');
c.mapSize(0);
await check('player without the map gets STARTDOWNLOAD and the whole map via MAPPART', async () => {
  await until(() => c.has(P.Pid.STARTDOWNLOAD), 2000, 'STARTDOWNLOAD');
  await until(() => (c.dl ?? 0) >= mapSize, 60000, 'download');
  const out = Buffer.alloc(mapSize);
  for (const p of c.parts) p.body.copy(out, p.start);
  assert.ok(out.equals(readFileSync(path.join(process.env.MAPS_DIR, mapFile))), 'downloaded map differs from source');
  c.mapSize(mapSize);
});

console.log('start + game');
a2.mapSize(mapSize); b.mapSize(mapSize);
await sleep(300);
a2.chat('!s');
await check('!s starts the game: COUNTDOWN_START/END and virtual host leaves', async () => {
  await until(() => a2.has(P.Pid.COUNTDOWN_END) && b.has(P.Pid.COUNTDOWN_END) && c.has(P.Pid.COUNTDOWN_END), 3000, 'countdown');
  assert.ok(a2.has(P.Pid.COUNTDOWN_START) && a2.has(P.Pid.PLAYERLEAVE_OTHERS));
  assert.equal(bot.getStatus().phase, 'loading');
});
await check('SEARCHGAME no longer answered after start', async () => {
  await assert.rejects(searchGame(), /no GAMEINFO/);
});
for (const cl of [a2, b, c]) cl.raw(P.Pid.GAMELOADED_SELF);
await check('all loaded -> GAMELOADED_OTHERS for everyone, then INCOMING_ACTION ticks', async () => {
  await until(() => bot.getStatus().phase === 'loaded', 3000, 'loaded phase');
  assert.ok(a2.count(P.Pid.GAMELOADED_OTHERS) >= 3);
  await until(() => a2.count(P.Pid.INCOMING_ACTION) >= 5, 3000, 'ticks');
});
await check('player action is broadcast to everyone', async () => {
  const marker = Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55]);
  a2.raw(P.Pid.OUTGOING_ACTION, P.u32(0), marker);
  await until(() => [a, b, c].every(() => true) && b.pkts.some((p) => p[1] === P.Pid.INCOMING_ACTION && p.includes(marker)), 2000, 'action echo');
  await until(() => c.pkts.some((p) => p[1] === P.Pid.INCOMING_ACTION && p.includes(marker)), 2000, 'action echo C');
});
await check('leaving player is announced; game closes when everyone left', async () => {
  const n = a2.count(P.Pid.PLAYERLEAVE_OTHERS);
  b.raw(P.Pid.LEAVEGAME, P.u32(7));
  await until(() => a2.count(P.Pid.PLAYERLEAVE_OTHERS) > n, 2000, 'leave broadcast');
  a2.raw(P.Pid.LEAVEGAME, P.u32(7)); c.raw(P.Pid.LEAVEGAME, P.u32(7));
  await until(() => !bot.getStatus().active, 2000, 'game closed');
});

bot.stop();
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
