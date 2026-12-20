import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createRelay, POSE_IN, POSE_OUT } from './server.js';

const relay = createRelay({ port: 0, roundMs: 600, scoreboardMs: 200, throwTtlMs: 1000, limits: { pose: 30, throw: 4, hit: 10 } });
const port = await relay.listen();
const url = `ws://127.0.0.1:${port}/snow`;
const ORIGIN = 'https://test.1ink.us';

function client(name, origin = ORIGIN) {
  const ws = new WebSocket(url, { origin });
  const c = { ws, msgs: [], bin: [] };
  ws.on('message', (d, isBin) => (isBin ? c.bin : c.msgs).push(isBin ? d : JSON.parse(d.toString())));
  c.open = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); ws.on('unexpected-response', (_, r) => rej(new Error('http ' + r.statusCode))); });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.wait = async (pred, ms = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { const f = c.msgs.find(pred); if (f) return f; await new Promise(r => setTimeout(r, 10)); } throw new Error('timeout waiting for message'); };
  return c;
}
const pose = (x) => { const b = Buffer.alloc(19); b[0] = POSE_IN; b.writeFloatLE(x, 1); return b; };

// 1. origin check
await assert.rejects(client('evil', 'https://evil.example').open, /403/);
console.log('ok origin rejected');

// 2. join, welcome, auto-start at 2 players
const a = client('a'), b = client('b'), c = client('c');
await Promise.all([a.open, b.open, c.open]);
a.send({ t: 'join', room: 'xmas', name: 'A' });
const wa = await a.wait(m => m.t === 'welcome');
b.send({ t: 'join', room: 'xmas', name: 'B' });
const wb = await b.wait(m => m.t === 'welcome');
assert.notEqual(wa.you, wb.you);
await a.wait(m => m.t === 'state' && m.state === 'round');
console.log('ok join + round start');

// 3. pose fan-out, not echoed
a.ws.send(pose(1.5));
await new Promise(r => setTimeout(r, 100));
assert.equal(b.bin.length, 1); assert.equal(a.bin.length, 0);
assert.equal(b.bin[0][0], POSE_OUT); assert.equal(b.bin[0][1], wa.you); assert.equal(b.bin[0].readFloatLE(2), 1.5);
console.log('ok pose relay');

// 4. throw -> hit -> score; duplicate hit ignored; self hit ignored
a.send({ t: 'throw', id: 1, o: [0, 1, 0], d: [0, 0, -1], c: 0.5 });
const t = await b.wait(m => m.t === 'throw');
assert.equal(t.from, wa.you);
b.send({ t: 'hit', by: wa.you, id: 1 });
const s = await a.wait(m => m.t === 'score');
assert.equal(s.scores.find(p => p.i === wa.you).score, 1);
b.send({ t: 'hit', by: wa.you, id: 1 });          // duplicate
a.send({ t: 'hit', by: wa.you, id: 1 });          // self
b.send({ t: 'hit', by: wa.you, id: 99 });         // never thrown
await new Promise(r => setTimeout(r, 100));
assert.equal(a.msgs.filter(m => m.t === 'score').length, 1);
console.log('ok scoring + dedupe');

// 5. throw rate limit (4/s)
for (let i = 10; i < 20; i++) a.send({ t: 'throw', id: i, o: [0, 0, 0], d: [0, 0, 1] });
await new Promise(r => setTimeout(r, 150));
assert.ok(b.msgs.filter(m => m.t === 'throw').length <= 5, 'throws should be rate-limited');
console.log('ok throw rate limit');

// 6. round ends -> scoreboard -> next round; late joiner; room cap
await a.wait(m => m.t === 'state' && m.state === 'scoreboard');
await a.wait(m => m.t === 'state' && m.state === 'round' && m.endsAt > 0 && a.msgs.filter(x => x.t === 'state' && x.state === 'round').length >= 2);
console.log('ok round loop');
c.send({ t: 'join', room: 'xmas', name: 'C' });
await c.wait(m => m.t === 'welcome');
b.ws.close();
await a.wait(m => m.t === 'left');
console.log('ok late join + leave');

// 7. garbage input doesn't crash
a.ws.send('not json'); a.ws.send(Buffer.from([1, 2, 3])); a.send({ t: 'throw', id: 'x', o: 'bad', d: null });
await new Promise(r => setTimeout(r, 100));
assert.equal(a.ws.readyState, 1);
console.log('ok garbage tolerated');

// 8. empty room is freed
a.ws.close(); c.ws.close();
await new Promise(r => setTimeout(r, 150));
assert.equal(relay.rooms.size, 0);
console.log('ok room freed');

await relay.close();
console.log('ALL PASS');
