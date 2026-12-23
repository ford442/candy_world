/**
 * Snowball relay client (#2212): wire format and the WebSocket transport's
 * state machine, against a scripted in-memory relay. No network, no `ws`.
 * Run: tsx tests/snowball-transport.test.ts
 */
import assert from 'node:assert/strict';
import {
    ClockOffset,
    SNOW_POSE_IN,
    SNOW_POSE_IN_BYTES,
    SNOW_POSE_OUT,
    decodePoseOut,
    encodePose,
    normalizeRoomCode,
    parseServerMessage,
    randomRoomCode,
    reconnectDelayMs,
    seqNewer,
    type SnowRemotePose,
} from '../src/systems/net/snowball-protocol.ts';
import { WsRoomTransport, type SocketLike } from '../src/systems/net/ws-transport.ts';

let passed = 0;
function test(name: string, fn: () => void) {
    fn();
    passed++;
    console.log(`ok ${name}`);
}

/** What `snowball-relay/server.js` does to a pose before fanning it out. */
function relayPose(inBuf: Uint8Array, idx: number): Uint8Array {
    const out = new Uint8Array(inBuf.length + 1);
    out[0] = SNOW_POSE_OUT;
    out[1] = idx;
    out.set(inBuf.subarray(1), 2);
    return out;
}

const blankPose = (): SnowRemotePose => ({ from: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, seq: 0 });

// ── wire format ──────────────────────────────────────────────────────────────

test('pose encodes to the relay layout', () => {
    const buf = encodePose({ x: 1.5, y: -2, z: 300.25, yaw: 1, pitch: -0.5, seq: 7 });
    assert.equal(buf.length, SNOW_POSE_IN_BYTES);
    assert.equal(buf[0], SNOW_POSE_IN);
    const v = new DataView(buf.buffer);
    assert.equal(v.getFloat32(1, true), 1.5); // same offset the relay test reads
    assert.equal(v.getUint16(17, true), 7);
});

test('pose round-trips through the relay transform', () => {
    const out = blankPose();
    const ok = decodePoseOut(
        relayPose(encodePose({ x: 4, y: 5, z: -6, yaw: -3, pitch: 1.2, seq: 65535 }), 9),
        out
    );
    assert.ok(ok);
    assert.equal(out.from, 9);
    assert.deepEqual([out.x, out.y, out.z], [4, 5, -6]);
    assert.ok(Math.abs(out.yaw + 3) < 1e-3, `yaw ${out.yaw}`);
    assert.ok(Math.abs(out.pitch - 1.2) < 1e-3, `pitch ${out.pitch}`);
    assert.equal(out.seq, 65535);
});

test('yaw wraps, pitch clamps, NaN stays finite', () => {
    const out = blankPose();
    decodePoseOut(
        relayPose(encodePose({ x: 0, y: 0, z: 0, yaw: Math.PI * 3 + 0.25, pitch: 9, seq: 0 }), 0),
        out
    );
    assert.ok(Math.abs(out.yaw - (-Math.PI + 0.25)) < 1e-3, `yaw ${out.yaw}`);
    assert.ok(Math.abs(out.pitch - Math.PI) < 1e-3);
    decodePoseOut(
        relayPose(encodePose({ x: 0, y: 0, z: 0, yaw: NaN, pitch: NaN, seq: 0 }), 0),
        out
    );
    assert.equal(out.yaw, 0);
    assert.equal(out.pitch, 0);
});

test('bad pose packets are rejected', () => {
    const out = blankPose();
    assert.equal(decodePoseOut(new Uint8Array(19), out), false);
    const wrongType = relayPose(encodePose({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, seq: 0 }), 1);
    wrongType[0] = 0x01;
    assert.equal(decodePoseOut(wrongType, out), false);
    const nan = relayPose(encodePose({ x: NaN, y: 0, z: 0, yaw: 0, pitch: 0, seq: 0 }), 1);
    assert.equal(decodePoseOut(nan, out), false);
});

test('sequence comparison survives wraparound', () => {
    assert.ok(seqNewer(1, 0));
    assert.ok(seqNewer(0, 65535));
    assert.ok(!seqNewer(65535, 0));
    assert.ok(!seqNewer(5, 5));
});

test('room codes normalize like the relay', () => {
    assert.equal(normalizeRoomCode(' xmas-2026! party '), 'XMAS2026');
    assert.equal(normalizeRoomCode('---'), '');
    const code = randomRoomCode(() => 0.5);
    assert.equal(code.length, 5);
    assert.equal(normalizeRoomCode(code), code);
});

test('server messages are validated', () => {
    assert.equal(parseServerMessage('not json'), null);
    assert.equal(parseServerMessage('{"t":"mystery"}'), null);
    assert.equal(
        parseServerMessage('{"t":"throw","from":1,"id":2,"o":[0,0],"d":[0,0,1],"c":0,"ts":1}'),
        null
    );
    const th = parseServerMessage(
        '{"t":"throw","from":1,"id":2,"o":[0,1,0],"d":[0,0,1],"c":0.5,"ts":10}'
    );
    assert.equal(th?.t, 'throw');
    const sc = parseServerMessage(
        '{"t":"score","by":1,"victim":2,"id":3,"scores":[{"i":1,"name":"A","emoji":"⛄","score":1,"hits":0}]}'
    );
    assert.equal(sc?.t, 'score');
    assert.equal(
        parseServerMessage('{"t":"score","by":1,"victim":2,"id":3,"scores":[{"i":1}]}'),
        null
    );
});

test('clock offset keeps the lowest-RTT sample', () => {
    const c = new ClockOffset();
    c.seed(1000, 6000);
    assert.equal(c.offset, 5000);
    c.add(1000, 1200, 6150); // rtt 200 -> offset 5050
    c.add(2000, 2020, 7000); // rtt 20  -> offset 4990
    c.add(3000, 3400, 9000); // rtt 400, ignored
    assert.equal(c.offset, 4990);
    assert.equal(c.rtt, 20);
});

test('reconnect backoff grows and caps', () => {
    const mid = () => 0.5;
    assert.equal(reconnectDelayMs(1, mid), 500);
    assert.equal(reconnectDelayMs(2, mid), 1000);
    assert.equal(reconnectDelayMs(10, mid), 8000);
    assert.ok(reconnectDelayMs(10, () => 1) <= 10000);
});

// ── transport state machine ──────────────────────────────────────────────────

class FakeTimers {
    t = 0;
    private _id = 0;
    private _q = new Map<number, { at: number; fn: () => void; every: number }>();
    setTimeout = (fn: () => void, ms: number) => this._add(fn, ms, 0);
    setInterval = (fn: () => void, ms: number) => this._add(fn, ms, ms);
    clearTimeout = (h: unknown) => void this._q.delete(h as number);
    clearInterval = (h: unknown) => void this._q.delete(h as number);
    private _add(fn: () => void, ms: number, every: number) {
        const id = ++this._id;
        this._q.set(id, { at: this.t + ms, fn, every });
        return id;
    }
    advance(ms: number) {
        const end = this.t + ms;
        for (;;) {
            let next: [number, { at: number; fn: () => void; every: number }] | null = null;
            for (const e of this._q)
                if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
            if (!next) break;
            const [id, job] = next;
            this.t = job.at;
            if (job.every) job.at += job.every;
            else this._q.delete(id);
            job.fn();
        }
        this.t = end;
    }
    pending() {
        return this._q.size;
    }
}

class FakeSocket implements SocketLike {
    binaryType = 'blob';
    readyState = 0;
    sent: (string | Uint8Array)[] = [];
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    closedByClient = false;
    send(data: string | ArrayBufferView | ArrayBuffer) {
        this.sent.push(
            typeof data === 'string'
                ? data
                : new Uint8Array(
                      data instanceof ArrayBuffer
                          ? data
                          : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
                  )
        );
    }
    close() {
        this.closedByClient = true;
        this.readyState = 3;
    }
    // server-side helpers
    open() {
        this.readyState = 1;
        this.onopen?.({});
    }
    deliver(obj: object | Uint8Array) {
        this.onmessage?.({
            data: obj instanceof Uint8Array ? obj.buffer.slice(0) : JSON.stringify(obj),
        });
    }
    drop() {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
    }
    json() {
        return this.sent
            .filter((s): s is string => typeof s === 'string')
            .map((s) => JSON.parse(s));
    }
}

function harness() {
    const timers = new FakeTimers();
    const sockets: FakeSocket[] = [];
    const urls: string[] = [];
    const t = new WsRoomTransport({
        url: 'wss://relay.test/snow',
        timers,
        now: () => 1_000_000 + timers.t,
        random: () => 0.5,
        socketFactory: (url) => {
            urls.push(url);
            const s = new FakeSocket();
            sockets.push(s);
            return s;
        },
    });
    const events: [string, unknown][] = [];
    for (const e of [
        'welcome',
        'joined',
        'left',
        'state',
        'throw',
        'score',
        'pose',
        'error',
        'reconnecting',
        'status',
    ] as const) {
        t.on(e, (ev) => events.push([e, e === 'pose' ? { ...(ev as object) } : ev]));
    }
    const welcome = (s: FakeSocket, you: number, room = 'XMAS') =>
        s.deliver({
            t: 'welcome',
            you,
            room,
            now: 2_000_000 + timers.t,
            state: 'lobby',
            endsAt: 0,
            players: [],
        });
    return { t, timers, sockets, urls, events, welcome };
}

test('join sends join + ping on open and reaches open on welcome', () => {
    const h = harness();
    h.t.join('xmas', 'Noah', '⛄');
    assert.equal(h.urls[0], 'wss://relay.test/snow');
    assert.equal(h.t.state, 'connecting');
    const s = h.sockets[0];
    assert.equal(s.binaryType, 'arraybuffer');
    s.open();
    const [join, ping] = s.json();
    assert.deepEqual(join, { t: 'join', room: 'XMAS', name: 'Noah', emoji: '⛄' });
    assert.equal(ping.t, 'ping');
    h.welcome(s, 3);
    assert.equal(h.t.state, 'open');
    assert.equal(h.t.you, 3);
    assert.equal(h.t.room, 'XMAS');
    // welcome seeds the relay clock: ~1_000_000 ahead
    assert.ok(Math.abs(h.t.serverNow() - (2_000_000 + h.timers.t)) < 5);
});

test('a join colour rides on the join frame; a bad one is left out', () => {
    const h = harness();
    h.t.join('xmas', 'Noah', '🍭', 0xff69b4);
    h.sockets[0].open();
    assert.deepEqual(h.sockets[0].json()[0], {
        t: 'join',
        room: 'XMAS',
        name: 'Noah',
        emoji: '🍭',
        color: 0xff69b4,
    });
    const bad = harness();
    bad.t.join('xmas', 'Noah', '🍭', 0x1000000);
    bad.sockets[0].open();
    assert.ok(!('color' in (bad.sockets[0].json()[0] as object)));
});

test('player rows accept an optional colour and reject a malformed one', () => {
    const row = (color: string) =>
        `{"t":"joined","player":{"i":1,"name":"B","emoji":"⛄","score":0,"hits":0${color}}}`;
    assert.ok(parseServerMessage(row('')));
    assert.ok(parseServerMessage(row(',"color":8900346')));
    assert.equal(parseServerMessage(row(',"color":"red"')), null);
    assert.equal(parseServerMessage(row(',"color":-1')), null);
});

test('pong refines the clock offset', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.welcome(s, 0);
    const sentAt = s.json().find((m) => m.t === 'ping').c;
    h.timers.advance(40); // 40 ms RTT, relay stamps the midpoint
    s.deliver({ t: 'pong', c: sentAt, now: sentAt + 20 + 777 });
    assert.ok(Math.abs(h.t.serverNow() - (1_000_000 + h.timers.t + 777)) < 2);
    assert.equal(h.t.rttMs, 40);
});

test('nothing is sent before welcome', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.t.sendPose({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0, seq: 0 });
    assert.equal(h.t.sendThrow({ id: 1, o: [0, 0, 0], d: [0, 0, 1], c: 0 }), false);
    assert.equal(s.sent.filter((d) => typeof d !== 'string').length, 0);
});

test('poses are rate-limited and sequenced; remote poses decode, drop stale and own', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.welcome(s, 2);
    const pose = { x: 1, y: 2, z: 3, yaw: 0, pitch: 0, seq: 0 };
    for (let i = 0; i < 100; i++) {
        h.t.sendPose(pose);
        h.timers.advance(10); // 100 Hz attempts for 1 s
    }
    const bins = s.sent.filter((d): d is Uint8Array => typeof d !== 'string');
    assert.ok(bins.length >= 20 && bins.length <= 26, `sent ${bins.length} poses in 1 s`);
    assert.equal(new DataView(bins[1].buffer).getUint16(17, true), 2);

    const remote = (seq: number, from = 5) =>
        relayPose(encodePose({ x: seq, y: 0, z: 0, yaw: 0, pitch: 0, seq }), from);
    s.deliver(remote(10));
    s.deliver(remote(9)); // late, dropped
    s.deliver(remote(11));
    s.deliver(remote(12, 2)); // our own index, dropped
    const poses = h.events.filter(([e]) => e === 'pose').map(([, p]) => p as SnowRemotePose);
    assert.deepEqual(
        poses.map((p) => [p.from, p.seq]),
        [
            [5, 10],
            [5, 11],
        ]
    );
});

test('throws and hits respect client caps and never self-hit', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.welcome(s, 1);
    let ok = 0;
    for (let i = 0; i < 10; i++)
        if (h.t.sendThrow({ id: i, o: [0, 1, 0], d: [0, 2, -9], c: 0.3 })) ok++;
    assert.equal(ok, 3);
    h.timers.advance(1000);
    assert.ok(h.t.sendThrow({ id: 50, o: [0, 1, 0], d: [0, 2, -9], c: 0 }));
    assert.deepEqual(
        s.json().find((m) => m.t === 'throw'),
        { t: 'throw', id: 0, o: [0, 1, 0], d: [0, 2, -9], c: 0.3 }
    );
    assert.equal(h.t.sendHit(1, 4), false, 'self hit');
    assert.ok(h.t.sendHit(7, 4));
    assert.deepEqual(s.json().at(-1), { t: 'hit', by: 7, id: 4 });
});

test('relay events are re-emitted', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.welcome(s, 1);
    s.deliver({ t: 'joined', player: { i: 4, name: 'B', emoji: '🎄', score: 0, hits: 0 } });
    s.deliver({ t: 'state', state: 'round', endsAt: 5, now: 1, players: [] });
    s.deliver({ t: 'throw', from: 4, id: 1, o: [0, 1, 0], d: [0, 0, 1], c: 0, ts: 3 });
    s.deliver({ t: 'score', by: 4, victim: 1, id: 1, scores: [] });
    s.deliver({ t: 'left', i: 4 });
    s.deliver({ t: 'bogus' });
    const names = h.events.map(([e]) => e).filter((e) => e !== 'status');
    assert.deepEqual(names, ['welcome', 'joined', 'state', 'throw', 'score', 'left']);
});

test('a dropped link reconnects with backoff and rejoins the same room', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    h.sockets[0].open();
    h.welcome(h.sockets[0], 1);
    h.sockets[0].drop();
    assert.equal(h.t.state, 'reconnecting');
    assert.equal(h.t.you, -1);
    const rec = h.events.filter(([e]) => e === 'reconnecting');
    assert.deepEqual(rec.at(-1)?.[1], { attempt: 1, delayMs: 500 });
    assert.equal(h.sockets.length, 1);
    h.timers.advance(499);
    assert.equal(h.sockets.length, 1);
    h.timers.advance(1);
    assert.equal(h.sockets.length, 2);
    // relay still down: second failure backs off further
    h.sockets[1].drop();
    assert.deepEqual(h.events.filter(([e]) => e === 'reconnecting').at(-1)?.[1], {
        attempt: 2,
        delayMs: 1000,
    });
    h.timers.advance(1000);
    const s = h.sockets[2];
    s.open();
    assert.deepEqual(s.json()[0], { t: 'join', room: 'XMAS', name: 'A', emoji: '⛄' });
    h.welcome(s, 6); // relay assigns a new index
    assert.equal(h.t.state, 'open');
    assert.equal(h.t.you, 6);
    // backoff resets after a successful rejoin
    s.drop();
    assert.deepEqual(h.events.filter(([e]) => e === 'reconnecting').at(-1)?.[1], {
        attempt: 1,
        delayMs: 500,
    });
});

test('the ping interval stops with its socket', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    h.sockets[0].open();
    h.welcome(h.sockets[0], 1);
    h.timers.advance(10_000);
    assert.equal(h.sockets[0].json().filter((m) => m.t === 'ping').length, 3);
    h.t.close();
    assert.equal(h.timers.pending(), 0);
    assert.ok(h.sockets[0].closedByClient);
    assert.equal(h.t.state, 'closed');
});

test('a link that goes silent without a close reconnects', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    const s = h.sockets[0];
    s.open();
    h.welcome(s, 1);
    // answered pings keep the link up
    for (let i = 0; i < 10; i++) {
        h.timers.advance(5_000);
        s.deliver({ t: 'pong', c: 1_000_000 + h.timers.t, now: 2_000_000 + h.timers.t });
    }
    assert.equal(h.t.state, 'open');
    // then nothing arrives, and the browser never fires close
    h.timers.advance(15_000);
    assert.equal(h.t.state, 'open');
    h.timers.advance(5_000);
    assert.equal(h.t.state, 'reconnecting');
    assert.ok(s.closedByClient);
    h.timers.advance(500);
    h.sockets[1].open();
    h.welcome(h.sockets[1], 2);
    assert.equal(h.t.state, 'open');
    assert.equal(h.t.room, 'XMAS');
    // the new socket starts with a clean count
    h.timers.advance(10_000);
    assert.equal(h.t.state, 'open');
});

test('never connecting raises a non-fatal unreachable error once', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    for (let i = 0; i < 6; i++) {
        h.sockets.at(-1)!.drop();
        h.timers.advance(10_000);
    }
    const errs = h.events.filter(([e]) => e === 'error').map(([, v]) => v);
    assert.deepEqual(errs, [{ reason: 'unreachable', fatal: false }]);
    assert.equal(h.t.state, 'reconnecting');
});

test('fatal relay errors end the session without reconnecting', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    h.sockets[0].open();
    h.sockets[0].deliver({ t: 'error', reason: 'room_full' });
    assert.deepEqual(
        h.events.filter(([e]) => e === 'error').map(([, v]) => v),
        [{ reason: 'room_full', fatal: true }]
    );
    assert.equal(h.t.state, 'closed');
    h.timers.advance(60_000);
    assert.equal(h.sockets.length, 1);
    h.t.join('other', 'A', '⛄'); // ended transports stay ended
    assert.equal(h.sockets.length, 1);
});

test('an empty room code fails fast', () => {
    const h = harness();
    h.t.join('!!!', 'A', '⛄');
    assert.equal(h.sockets.length, 0);
    assert.deepEqual(h.events.find(([e]) => e === 'error')?.[1], {
        reason: 'bad_room',
        fatal: true,
    });
});

test('switching rooms opens a fresh socket', () => {
    const h = harness();
    h.t.join('xmas', 'A', '⛄');
    h.sockets[0].open();
    h.welcome(h.sockets[0], 1);
    h.t.join('elves', 'A', '⛄');
    assert.ok(h.sockets[0].closedByClient);
    assert.equal(h.sockets.length, 2);
    h.sockets[1].open();
    assert.equal(h.sockets[1].json()[0].room, 'ELVES');
});

console.log(`\nsnowball transport: ${passed} passed`);
