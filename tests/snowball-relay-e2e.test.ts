/**
 * Snowball client ↔ relay, end to end (#2209 acceptance): the real relay
 * (`snowball-relay/server.js`) on loopback, and 8 clients made of the real
 * `WsRoomTransport` + `SnowballCore`. No browser and no rendering.
 *
 * Checks: 8 players in one room see each other's poses; throws reach every
 * client and stay well under the 150 ms budget on loopback; a scored hit
 * lands identically on all 8 scoreboards; a repeated hit never double-counts;
 * after a free-for-all every scoreboard matches; when a round ends the final
 * scores are identical, frozen, and reset by the next round; killing the relay shows
 * `reconnecting` and every client rejoins the room without a reload.
 *
 * Needs the relay's own dependency: `cd snowball-relay && npm ci`. Skips
 * (exit 0) without it. Run: tsx tests/snowball-relay-e2e.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SnowPlayer } from '../src/systems/net/snowball-protocol.ts';
import { WsRoomTransport, type SocketLike } from '../src/systems/net/ws-transport.ts';
import type { Vec3 } from '../src/systems/snowball/ballistics.ts';
import { SnowballCore } from '../src/systems/snowball/core.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const relayDir = join(root, 'snowball-relay');
if (!existsSync(join(relayDir, 'node_modules', 'ws'))) {
    console.log('skip: snowball-relay/node_modules/ws missing (cd snowball-relay && npm ci)');
    process.exit(0);
}
const require = createRequire(join(relayDir, 'package.json'));
const WS = require('ws') as new (url: string, opts: { origin: string }) => SocketLike;
type Relay = {
    listen(): Promise<number>;
    close(): Promise<void>;
    rooms: Map<string, unknown>;
};
const { createRelay } = (await import(pathToFileURL(join(relayDir, 'server.js')).href)) as {
    createRelay(opts: Record<string, unknown>): Relay;
};

const ORIGIN = 'http://localhost:5173';
const N = 8;
const EYE_H = 1.8;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const ok = (name: string) => {
    passed++;
    console.log(`ok ${name}`);
};

async function until(pred: () => boolean, ms: number, what: string) {
    const t0 = Date.now();
    while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
        await sleep(5);
    }
}

let relay = createRelay({ port: 0, roundMs: 120_000, scoreboardMs: 2_000, log: () => {} });
const port = await relay.listen();
const url = `ws://127.0.0.1:${port}/snow`;

interface Client {
    name: string;
    tr: WsRoomTransport;
    core: SnowballCore;
    eye: Vec3;
    posesFrom: Set<number>;
    throwSeenAt: Map<string, number>;
    reconnects: number;
}

const clients: Client[] = [];
for (let k = 0; k < N; k++) {
    const tr = new WsRoomTransport({ url, socketFactory: (u) => new WS(u, { origin: ORIGIN }) });
    const core = new SnowballCore(tr, {
        groundHeight: () => 0,
        eyeHeight: EYE_H,
        now: () => performance.now(),
    });
    // Eight players on a 20 m circle, facing nowhere in particular.
    const a = (k / N) * Math.PI * 2;
    const c: Client = {
        name: `P${k}`,
        tr,
        core,
        eye: [Math.cos(a) * 20, EYE_H, Math.sin(a) * 20],
        posesFrom: new Set(),
        throwSeenAt: new Map(),
        reconnects: 0,
    };
    tr.on('pose', (p) => c.posesFrom.add(p.from));
    tr.on('throw', (m) => c.throwSeenAt.set(`${m.from}:${m.id}`, performance.now()));
    tr.on('reconnecting', () => c.reconnects++);
    clients.push(c);
}

// The game loop stand-in: poses out and ball/hit updates for everyone, ~60 Hz.
let running = true;
const loop = (async () => {
    while (running) {
        for (const c of clients) {
            c.tr.sendPose({ x: c.eye[0], y: c.eye[1], z: c.eye[2], yaw: 0, pitch: 0, seq: 0 });
            c.core.update(c.eye);
            c.core.effects.length = 0;
        }
        await sleep(16);
    }
})();

const boards = () => clients.map((c) => JSON.stringify(c.core.scoreboard()));
const allSame = () => new Set(boards()).size === 1;
const byIdx = (idx: number) => clients.find((c) => c.core.you === idx)!;

try {
    // ── 1. eight players join one room, the round starts ─────────────────────
    for (const c of clients) c.tr.join('xmas', c.name, '⛄');
    await until(() => clients.every((c) => c.tr.state === 'open'), 3000, 'all open');
    await until(
        () => clients.every((c) => c.core.round === 'round' && c.core.scoreboard().length === N),
        3000,
        'round with 8'
    );
    assert.equal(new Set(clients.map((c) => c.core.you)).size, N, 'unique player numbers');
    ok('8 clients join one room and the round starts');

    // ── 2. poses fan out to everyone ────────────────────────────────────────
    await until(
        () => clients.every((c) => c.posesFrom.size === N - 1),
        3000,
        'poses from all 7 others'
    );
    await sleep(200); // one interpolation delay plus a few frames
    for (const c of clients) {
        for (const [idx, s] of c.core.players) {
            const o = byIdx(idx);
            assert.ok(s.view.ok, `${c.name} has a pose for ${o.name}`);
            assert.ok(
                Math.abs(s.view.x - o.eye[0]) < 1e-3 && Math.abs(s.view.z - o.eye[2]) < 1e-3,
                `${c.name} sees ${o.name} at ${s.view.x},${s.view.z}, expected ${o.eye[0]},${o.eye[2]}`
            );
        }
    }
    ok('every client sees all 7 others at their positions');

    // ── 3. an aimed throw: visible everywhere, scored once, identical boards ─
    const A = clients[0];
    const B = clients[1];
    // Put B 6 m in front of A for this throw.
    B.eye = [A.eye[0], EYE_H, A.eye[2] - 6];
    await sleep(250); // let B's new pose reach everyone, 100 ms interp delay included
    const t0 = performance.now();
    assert.ok(A.core.throwSnowball(A.eye, [0, -0.15, -1], 1), 'A can throw');
    const key = `${A.core.you}:1`;
    await until(
        () => clients.every((c) => c === A || c.throwSeenAt.has(key)),
        2000,
        'throw everywhere'
    );
    const worst = Math.max(
        ...clients.filter((c) => c !== A).map((c) => c.throwSeenAt.get(key)! - t0)
    );
    assert.ok(worst < 150, `throw reached all in ${worst.toFixed(1)} ms`);
    await until(
        () =>
            clients.every((c) => c.core.scoreboard().find((p) => p.i === A.core.you)?.score === 1),
        2000,
        'score everywhere'
    );
    assert.ok(allSame(), 'identical scoreboards after the hit');
    const bRow = B.core.scoreboard().find((p) => p.i === B.core.you)!;
    assert.equal(bRow.hits, 1);
    ok(`aimed throw reaches all 7 in ${worst.toFixed(1)} ms; the hit scores once on every board`);

    // ── 4. a repeated hit report never double-counts ─────────────────────────
    B.tr.sendHit(A.core.you, 1);
    B.tr.sendHit(A.core.you, 1);
    await sleep(300);
    assert.ok(
        clients.every((c) => c.core.scoreboard().find((p) => p.i === A.core.you)!.score === 1)
    );
    ok('duplicate hit reports are ignored');

    // ── 5. free-for-all: everyone throws at a random other player ────────────
    // Gather everyone within 4–7 m so plenty of throws connect.
    clients.forEach((c, k) => {
        const a = (k / N) * Math.PI * 2;
        c.eye = [Math.cos(a) * 3.5, EYE_H, Math.sin(a) * 3.5];
    });
    await sleep(300);
    const t1 = Date.now();
    let thrown = 0;
    while (Date.now() - t1 < 3000) {
        for (const c of clients) {
            const target =
                clients[(clients.indexOf(c) + 1 + Math.floor(Math.random() * (N - 1))) % N];
            const aim: Vec3 = [
                target.eye[0] - c.eye[0],
                target.eye[1] - 0.9 - c.eye[1],
                target.eye[2] - c.eye[2],
            ];
            if (c.core.throwSnowball(c.eye, aim, 0.6 + Math.random() * 0.4)) thrown++;
        }
        await sleep(40);
    }
    await sleep(1500); // let the last balls land and scores arrive
    const board = clients[0].core.scoreboard();
    const totalScore = board.reduce((s, p) => s + p.score, 0);
    const totalHits = board.reduce((s, p) => s + p.hits, 0);
    assert.ok(allSame(), 'scoreboards identical after the free-for-all');
    assert.equal(totalScore, totalHits, 'every point is one hit taken');
    assert.ok(totalScore > 5, `some throws connected (${totalScore})`);
    ok(`free-for-all: ${thrown} throws, ${totalScore - 1} more hits, all 8 scoreboards identical`);

    // ── 6. kill the relay: clients show reconnecting and rejoin ──────────────
    await relay.close();
    await until(
        () => clients.every((c) => c.tr.state === 'reconnecting'),
        3000,
        'reconnecting shown'
    );
    ok('relay killed: every client shows reconnecting');
    relay = createRelay({ port, roundMs: 120_000, scoreboardMs: 2_000, log: () => {} });
    await relay.listen();
    await until(() => clients.every((c) => c.tr.state === 'open'), 15_000, 'all reconnected');
    try {
        await until(
            () => clients.every((c) => c.core.room === 'XMAS' && c.core.scoreboard().length === N),
            5000,
            'room rebuilt'
        );
    } catch (e) {
        for (const c of clients)
            console.log(
                c.name,
                c.tr.state,
                c.core.you,
                c.core.round,
                c.core
                    .scoreboard()
                    .map((p) => p.i)
                    .join(','),
                c.core.self ? 'self' : 'noself'
            );
        throw e;
    }
    await until(() => clients.every((c) => c.core.round === 'round'), 5000, 'round restarted');
    assert.equal(new Set(clients.map((c) => c.core.you)).size, N);
    assert.ok(allSame());
    const maxAttempts = Math.max(...clients.map((c) => c.reconnects));
    ok(`relay back: all 8 rejoined XMAS without a reload (most retries: ${maxAttempts})`);

    // ── 7. and the game goes on after the reconnect ──────────────────────────
    const C = clients[2];
    const D = clients[3];
    D.eye = [C.eye[0], EYE_H, C.eye[2] - 5];
    await sleep(250);
    assert.ok(C.core.throwSnowball(C.eye, [0, -0.15, -1], 1));
    await until(
        () =>
            clients.every((c) => c.core.scoreboard().find((p) => p.i === C.core.you)?.score === 1),
        2000,
        'score after reconnect'
    );
    assert.ok(allSame());
    ok('a hit after the reconnect scores identically everywhere');

    // ── 8. a whole round: play to the end, freeze, then start the next at 0 ───
    await relay.close();
    relay = createRelay({ port, roundMs: 2_500, scoreboardMs: 1_500, log: () => {} });
    // The first round starts at the second join, so watch one that has everyone in it.
    const finals = new Map<Client, string>();
    let playing = false;
    for (const c of clients) {
        c.tr.on('state', (m) => {
            if (playing && m.state === 'scoreboard' && !finals.has(c))
                finals.set(c, JSON.stringify(c.core.scoreboard()));
        });
    }
    await relay.listen();
    const full = () => clients.every((c) => c.core.scoreboard().length === N);
    await until(() => clients.every((c) => c.tr.state === 'open') && full(), 20_000, 'all back');
    await until(() => clients.every((c) => c.core.round === 'scoreboard'), 5_000, 'round over');
    await until(() => clients.every((c) => c.core.round === 'round'), 5_000, 'full round');
    playing = true;
    clients.forEach((c, k) => {
        const a = (k / N) * Math.PI * 2;
        c.eye = [Math.cos(a) * 3.5, EYE_H, Math.sin(a) * 3.5];
    });
    // Keep throwing right through the bell, so hits are in flight when it rings.
    while (finals.size < N) {
        for (const c of clients) c.core.throwSnowball(c.eye, [-c.eye[0], -0.9, -c.eye[2]], 0.8);
        await sleep(20);
    }
    const final = finals.get(clients[0])!;
    assert.equal(new Set(finals.values()).size, 1, 'final scores identical on all 8');
    assert.ok(
        (JSON.parse(final) as SnowPlayer[]).some((p) => p.score > 0),
        'the round had hits'
    );
    clients[1].tr.sendHit(clients[0].core.you, 1); // too late to count
    await sleep(500);
    assert.ok(
        boards().every((b) => b === final),
        'scores are frozen after the bell'
    );
    await until(() => clients.every((c) => c.core.round === 'round'), 5_000, 'next round');
    assert.ok(clients.every((c) => c.core.scoreboard().every((p) => p.score === 0)));
    ok('a full round ends with identical, frozen scores and the next starts at 0');
} finally {
    running = false;
    await loop;
    for (const c of clients) {
        c.core.dispose();
        c.tr.close();
    }
    await relay.close();
}

console.log(`\nsnowball relay e2e: ${passed} passed`);
