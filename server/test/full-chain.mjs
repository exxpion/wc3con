// Full-chain test: real server + real bot processes, HTTP map upload, WebSocket rooms, tunnel to the bot.
//   node test/full-chain.mjs   (run from server/, after `npm run build` and extract-war3-scripts)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';

const mapFile = '81917_Nrpg_3.1k17.w3x';
const mapSrc = path.resolve('../testmaps', mapFile);
const run = path.resolve('../tmp/run');
rmSync(run, { recursive: true, force: true });
mkdirSync(path.join(run, 'maps'), { recursive: true });
const env = {
  ...process.env, MAPS_DIR: path.join(run, 'maps'), BOT_DATA_DIR: path.resolve('bot-data'),
  BOT_UDP_PORT: '26112', BOT_TCP_PORT: '26113', BOT_HTTP_PORT: '26120', BOT_HTTP_URL: 'http://127.0.0.1:26120',
  PORT: '23001', HOST: '127.0.0.1', NODE_ENV: 'production', JWT_SECRET: randomBytes(24).toString('hex'),
};
const children = [];
function start(script) {
  const c = spawn(process.execPath, [path.resolve(script)], { cwd: run, env, stdio: ['ignore', 'pipe', 'pipe'] });
  c.out = '';
  c.stdout.on('data', (d) => { c.out += d; });
  c.stderr.on('data', (d) => { c.out += d; });
  children.push(c);
  return c;
}
const bot = start('dist/bot/index.js');
const server = start('dist/index.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(50); }
  throw new Error(`timeout waiting for ${what}`);
}
let failures = 0;
const check = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failures++; console.log(`  FAIL ${name}: ${e.message}`); } };
const api = 'http://127.0.0.1:23001';

class Ws {
  constructor(token) {
    this.msgs = []; this.bin = []; this.token = token;
    this.ws = new WebSocket('ws://127.0.0.1:23001/ws');
    this.ws.on('message', (d, isBin) => {
      if (isBin) this.bin.push(Buffer.from(d)); else this.msgs.push(JSON.parse(d.toString()));
    });
  }
  async auth() {
    await until(() => this.ws.readyState === 1, 3000, 'ws open');
    this.send({ type: 'auth', payload: { token: this.token } });
    await until(() => this.find('auth_success'), 3000, 'auth_success');
  }
  send(m) { this.ws.send(JSON.stringify({ ...m, protocolVersion: 2 })); }
  find(type) { return this.msgs.find((m) => m.type === type); }
  frame(op, conn, data = Buffer.alloc(0)) {
    const h = Buffer.alloc(9); h[0] = op; h.writeUInt32LE(conn, 1); h.writeUInt32LE(0, 5);
    this.ws.send(Buffer.concat([h, data]));
  }
  tunnelBytes(conn) {
    return Buffer.concat(this.bin.filter((b) => b[0] === 2 && b.readUInt32LE(1) === conn).map((b) => b.subarray(9)));
  }
}
function packets(buf) {
  const out = [];
  while (buf.length >= 4 && buf.length >= buf.readUInt16LE(2)) { const l = buf.readUInt16LE(2); out.push(buf.subarray(0, l)); buf = buf.subarray(l); }
  return out;
}
function reqJoin(name, hostCounter, entryKey) {
  const body = Buffer.concat([Buffer.alloc(4), Buffer.alloc(4), Buffer.from([0]), Buffer.alloc(2), Buffer.alloc(4), Buffer.from(name + '\0'), Buffer.alloc(4), Buffer.alloc(2), Buffer.alloc(4)]);
  body.writeUInt32LE(hostCounter, 0); body.writeUInt32LE(entryKey, 4);
  const head = Buffer.from([0xf7, 30, 0, 0]); head.writeUInt16LE(4 + body.length, 2);
  return Buffer.concat([head, body]);
}

try {
  await until(async () => (await fetch(`${api}/health`)).ok && (await fetch('http://127.0.0.1:26120/health')).ok, 15000, 'server + bot up');
  console.log('http');
  const reg = async (u) => (await (await fetch(`${api}/api/auth/register/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'secret12' }),
  })).json());
  const t1 = (await reg('fc_one')).token;
  const t2 = (await reg('fc_two')).token;
  assert.ok(t1 && t2, 'registration did not return tokens');
  const auth = { Authorization: `Bearer ${t1}` };

  await check('upload requires auth', async () => {
    const r = await fetch(`${api}/api/maps/check?name=${mapFile}&size=1`);
    assert.equal(r.status, 401);
  });
  await check('map not on server yet', async () => {
    const j = await (await fetch(`${api}/api/maps/check?name=${mapFile}&size=${readFileSync(mapSrc).length}`, { headers: auth })).json();
    assert.equal(j.exists, false);
  });
  await check('garbage file is rejected with a clear error', async () => {
    const f = new FormData(); f.append('file', new Blob([randomBytes(5000)]), 'garbage.w3x');
    const r = await fetch(`${api}/api/maps/upload`, { method: 'POST', headers: auth, body: f });
    assert.equal(r.status, 422);
    console.log(`       -> ${(await r.json()).error}`);
  });
  await check('bad file name is rejected', async () => {
    const f = new FormData(); f.append('file', new Blob([Buffer.from('x')]), '../evil.exe');
    const r = await fetch(`${api}/api/maps/upload`, { method: 'POST', headers: auth, body: f });
    assert.equal(r.status, 400);
  });
  await check('real map uploads and validates', async () => {
    const f = new FormData(); f.append('file', new Blob([readFileSync(mapSrc)]), mapFile);
    const r = await fetch(`${api}/api/maps/upload`, { method: 'POST', headers: auth, body: f });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    console.log(`       -> "${j.title}", ${j.players} slots, ${j.size} bytes`);
  });
  await check('second check says the map already exists (no re-upload)', async () => {
    const j = await (await fetch(`${api}/api/maps/check?name=${mapFile}&size=${readFileSync(mapSrc).length}`, { headers: auth })).json();
    assert.equal(j.exists, true);
  });

  console.log('rooms + tunnel');
  const w1 = new Ws(t1); const w2 = new Ws(t2);
  await w1.auth(); await w2.auth();
  w1.send({ type: 'create_room', payload: { name: 'Chain', map: mapFile, maxPlayers: 12, mode: 'bot' } });
  await check('create_room (bot): ROOM_CREATED and the bot lobby gets created', async () => {
    const created = await until(() => w1.find('room_created'), 5000, 'room_created');
    assert.equal(created.payload.mode, 'bot');
    await until(async () => (await (await fetch('http://127.0.0.1:26120/status')).json()).active, 8000, 'bot lobby');
  });
  let gi;
  await check('GAMEINFO is broadcast to the room', async () => {
    gi = await until(() => w1.find('room_gameinfo'), 8000, 'room_gameinfo');
    const pkt = Buffer.from(gi.payload.data, 'base64');
    assert.equal(pkt[1], 0x30);
  });
  w2.send({ type: 'join_room', payload: { roomId: w1.find('room_created').payload.id } });
  await until(() => w2.find('room_joined'), 5000, 'room_joined');
  const pkt = Buffer.from(gi.payload.data, 'base64');
  const hostCounter = pkt.readUInt32LE(12); const entryKey = pkt.readUInt32LE(16);

  for (const [w, name, conn] of [[w1, 'ChainOne', 1], [w2, 'ChainTwo', 1]]) {
    w.frame(1, conn);
    w.frame(2, conn, reqJoin(name, hostCounter, entryKey));
  }
  await check('both players join the bot through the server tunnel', async () => {
    await until(() => [w1, w2].every((w) => packets(w.tunnelBytes(1)).some((p) => p[1] === 61)), 5000, 'MAPCHECK via tunnel');
    for (const w of [w1, w2]) {
      const types = packets(w.tunnelBytes(1)).map((p) => p[1]);
      assert.ok(types.includes(4) && types.includes(6) && types.includes(9), `got packet types ${types}`);
    }
    const st = await (await fetch('http://127.0.0.1:26120/status')).json();
    assert.deepEqual(st.players.sort(), ['ChainOne', 'ChainTwo']);
  });

  await check('closing the tunnel connection removes the player from the bot lobby', async () => {
    w2.frame(3, 1);
    await until(async () => (await (await fetch('http://127.0.0.1:26120/status')).json()).players.length === 1, 4000, 'player removed');
  });
  await check('everyone leaving closes the room and the bot lobby', async () => {
    w2.send({ type: 'leave_room', payload: {} });
    w1.send({ type: 'leave_room', payload: {} });
    await until(async () => !(await (await fetch('http://127.0.0.1:26120/status')).json()).active, 6000, 'bot lobby closed');
  });
  w1.ws.close(); w2.ws.close();
} catch (e) {
  failures++;
  console.log(`  FAIL setup: ${e.message}`);
}
if (failures) { console.log('\n--- bot log ---\n' + bot.out.slice(-1500) + '\n--- server log ---\n' + server.out.slice(-1500)); }
for (const c of children) c.kill();
await sleep(800);
try { rmSync(run, { recursive: true, force: true }); } catch { /* files may still be locked on Windows */ }
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
