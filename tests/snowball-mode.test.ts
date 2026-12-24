/**
 * Snowball mode rules (#2210, #2211, #2213): ballistic arcs, hit volumes,
 * the interpolation buffer, and SnowballCore against a fake transport.
 * plus the throw/hit feel (#2214). No DOM, GPU or network.
 * Run: tsx tests/snowball-mode.test.ts
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type {
    RoomConnectionState,
    RoomTransport,
    RoomTransportEvent,
    RoomTransportEvents,
    RoomTransportHandler,
} from '../src/systems/net/room-transport.ts';
import { RoomEmitter } from '../src/systems/net/room-transport.ts';
import type { SnowPlayer, SnowThrowPayload } from '../src/systems/net/snowball-protocol.ts';
import {
    SNOWBALL,
    arcPosition,
    chargeFromHold,
    launchVelocity,
    segmentSegmentDistSq,
    sweptHitsPlayer,
    type Vec3,
} from '../src/systems/snowball/ballistics.ts';
import { SnowballCore, colorOfPlayer, playerColor } from '../src/systems/snowball/core.ts';
import {
    CameraKick,
    THROW_BUFFER,
    ThrowCharge,
    beatAccent,
    windUpPose,
} from '../src/systems/snowball/feel.ts';
import { PoseBuffer, lerpAngle } from '../src/systems/snowball/interp.ts';

let passed = 0;
function test(name: string, fn: () => void) {
    fn();
    passed++;
    console.log(`ok ${name}`);
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

// ── ballistics ───────────────────────────────────────────────────────────────

test('arc is closed-form, so frame rate cannot change it', () => {
    const o: Vec3 = [1, 2, 3];
    const d: Vec3 = [4, 10, -6];
    const out: Vec3 = [0, 0, 0];
    arcPosition(o, d, 0.5, out);
    near(out[0], 3);
    near(out[1], 2 + 5 + 0.5 * SNOWBALL.gravity * 0.25);
    near(out[2], 0);
    // 60 fps and 23 fps sampling land on the same point at t=1
    const a: Vec3 = [0, 0, 0];
    const b: Vec3 = [0, 0, 0];
    let t = 0;
    while (t < 1 - 1e-9) t += 1 / 60;
    arcPosition(o, d, 1, a);
    arcPosition(o, d, Math.round(t * 1e6) / 1e6, b);
    near(a[1], b[1], 1e-3);
});

test('launch velocity scales with charge and lofts a level aim', () => {
    const out: Vec3 = [0, 0, 0];
    launchVelocity([0, 0, -2], 0, out);
    near(out[2], -SNOWBALL.minSpeed);
    near(out[1], SNOWBALL.minSpeed * SNOWBALL.loftMin, 1e-3);
    launchVelocity([0, 0, -1], 1, out);
    near(out[2], -SNOWBALL.maxSpeed);
    launchVelocity([0, 0, -1], 7, out); // clamped
    near(out[2], -SNOWBALL.maxSpeed);
    assert.equal(chargeFromHold(0), 0);
    assert.equal(chargeFromHold(SNOWBALL.chargeTime * 2), 1);
    near(chargeFromHold(SNOWBALL.chargeTime / 2), 0.75);
});

test('level aim hits a standing player across the engagement range', () => {
    // Fly a real arc at a player `dist` away on flat ground; true if it connects.
    const connects = (charge: number, dist: number) => {
        const eye: Vec3 = [0, 1.8, 0];
        const o: Vec3 = [0, 1.6, -0.55]; // where throwSnowball() releases it
        const d = launchVelocity([0, 0, -1], charge, [0, 0, 0]);
        const target: Vec3 = [0, 1.8, -dist];
        const prev: Vec3 = [...o];
        const pos: Vec3 = [0, 0, 0];
        for (let t = 1 / 60; t < SNOWBALL.lifetime; t += 1 / 60) {
            arcPosition(o, d, t, pos);
            if (sweptHitsPlayer(prev, pos, target, eye[1])) return true;
            if (pos[1] < SNOWBALL.radius) return false;
            prev.splice(0, 3, ...pos);
        }
        return false;
    };
    for (let m = 2; m <= 11; m++) assert.ok(connects(0, m), `tap at ${m} m`);
    for (let m = 2; m <= 22; m++) assert.ok(connects(1, m), `full charge at ${m} m`);
    assert.ok(!connects(0, 16), 'a tap falls short at 16 m, so charging is worth it');
    assert.ok(connects(chargeFromHold(0.3), 16), 'a third of a second of charge reaches 16 m');
});

test('segment distance', () => {
    near(segmentSegmentDistSq([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]), 1);
    near(segmentSegmentDistSq([0, 0, 0], [2, 0, 0], [1, -1, 1], [1, 1, 1]), 1);
    near(segmentSegmentDistSq([0, 0, 0], [0, 0, 0], [3, 0, 0], [3, 0, 0]), 9);
});

test('player capsule: swept, feet to eye', () => {
    const eye: Vec3 = [0, 1.8, 0];
    assert.ok(
        sweptHitsPlayer([-5, 1.0, 0], [5, 1.0, 0], eye, 1.8),
        'through the chest in one frame'
    );
    assert.ok(!sweptHitsPlayer([-5, 1.0, 1.0], [5, 1.0, 1.0], eye, 1.8), 'a metre to the side');
    assert.ok(!sweptHitsPlayer([-5, 2.6, 0], [5, 2.6, 0], eye, 1.8), 'over the head');
    assert.ok(sweptHitsPlayer([0.5, 0.2, 0], [0.5, 0.25, 0], eye, 1.8), 'at the shins');
});

// ── interpolation ────────────────────────────────────────────────────────────

test('pose buffer renders 100 ms behind and interpolates', () => {
    const p = new PoseBuffer();
    const out = { t: 0, x: 0, y: 0, z: 0, yaw: 0 };
    assert.equal(p.sample(0, out), false);
    p.push(1000, 0, 0, 0, 0);
    p.push(1040, 4, 0, 0, 0);
    p.push(1080, 8, 0, 0, 0);
    p.sample(1160, out); // render time 1060
    near(out.x, 6);
    p.sample(1050, out); // before the first snapshot: hold it
    near(out.x, 0);
    p.sample(1400, out); // far past: extrapolate at most 120 ms then hold
    near(out.x, 8 + 4 * 3);
});

test('yaw takes the short way round', () => {
    near(lerpAngle(3, -3, 0.5), 3 + (2 * Math.PI - 6) / 2);
    near(lerpAngle(0.5, 1.5, 0.5), 1);
});

// ── SnowballCore ─────────────────────────────────────────────────────────────

class FakeTransport implements RoomTransport {
    state: RoomConnectionState = 'open';
    you = -1;
    room = '';
    clockOffset = 0;
    nowMs = 0;
    throws: SnowThrowPayload[] = [];
    hits: [number, number][] = [];
    acceptThrows = true;
    acceptHits = true;
    private _em = new RoomEmitter();
    join() {}
    sendPose() {}
    sendThrow(t: SnowThrowPayload) {
        if (!this.acceptThrows) return false;
        this.throws.push(JSON.parse(JSON.stringify(t)));
        return true;
    }
    sendHit(by: number, id: number) {
        if (!this.acceptHits) return false;
        this.hits.push([by, id]);
        return true;
    }
    serverNow() {
        return this.nowMs + this.clockOffset;
    }
    on<K extends RoomTransportEvent>(e: K, h: RoomTransportHandler<K>) {
        return this._em.on(e, h);
    }
    off<K extends RoomTransportEvent>(e: K, h: RoomTransportHandler<K>) {
        this._em.off(e, h);
    }
    emit<K extends RoomTransportEvent>(e: K, ev: RoomTransportEvents[K]) {
        this._em.emit(e, ev);
    }
    close() {}
}

const P = (i: number, name: string, score = 0, hits = 0): SnowPlayer => ({
    i,
    name,
    emoji: '⛄',
    score,
    hits,
});

function setup(you = 0) {
    const tr = new FakeTransport();
    const clock = { t: 10_000 };
    tr.nowMs = 1_000_000;
    const core = new SnowballCore(tr, {
        groundHeight: () => 0,
        eyeHeight: 1.8,
        now: () => clock.t,
    });
    tr.you = you;
    tr.emit('welcome', {
        t: 'welcome',
        you,
        room: 'XMAS',
        now: tr.nowMs,
        state: 'round',
        endsAt: tr.nowMs + 120_000,
        players: [P(0, 'A'), P(1, 'B'), P(2, 'C')],
    });
    const step = (ms: number) => {
        clock.t += ms;
        tr.nowMs += ms;
    };
    return { tr, core, clock, step };
}

test('welcome builds the roster without the local player', () => {
    const { core } = setup(0);
    assert.equal(core.you, 0);
    assert.deepEqual([...core.players.keys()], [1, 2]);
    assert.equal(core.self?.name, 'A');
    assert.equal(core.secondsLeft(), 120);
    assert.deepEqual(
        core.scoreboard().map((p) => p.i),
        [0, 1, 2]
    );
});

test('throws need a round, respect cooldown, and send numeric ids', () => {
    const { tr, core, step } = setup(0);
    const eye: Vec3 = [0, 1.8, 0];
    assert.ok(core.throwSnowball(eye, [0, 0, -1], 0.5));
    assert.ok(!core.throwSnowball(eye, [0, 0, -1], 0.5), 'cooldown');
    step(SNOWBALL.cooldown * 1000);
    assert.ok(core.throwSnowball(eye, [0, 0, -1], 0));
    assert.deepEqual(
        tr.throws.map((t) => t.id),
        [1, 2]
    );
    assert.equal(typeof tr.throws[0].id, 'number');
    assert.equal(tr.throws[0].c, 0.5);
    assert.equal(core.liveCount(), 2);
    tr.emit('state', {
        t: 'state',
        state: 'scoreboard',
        endsAt: tr.nowMs + 10_000,
        now: tr.nowMs,
        players: [],
    });
    step(1000);
    assert.ok(!core.throwSnowball(eye, [0, 0, -1], 0), 'no throws on the scoreboard');
    // a relay-side rate-limit refusal does not spawn or burn the id
    tr.emit('state', {
        t: 'state',
        state: 'round',
        endsAt: tr.nowMs + 120_000,
        now: tr.nowMs,
        players: [P(0, 'A')],
    });
    tr.acceptThrows = false;
    assert.ok(!core.throwSnowball(eye, [0, 0, -1], 0));
    tr.acceptThrows = true;
    assert.ok(core.throwSnowball(eye, [0, 0, -1], 0));
    assert.equal(tr.throws.at(-1)!.id, 3);
});

test('a remote throw at me is reported once, by me', () => {
    const { tr, core, step } = setup(0);
    const eye: Vec3 = [0, 1.8, 0];
    // Player 1 stands 10 m away and throws straight at my chest.
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 7,
        o: [0, 1.2, -10],
        d: [0, 0.5 * 14 * 0.5, 20],
        c: 0,
        ts: tr.nowMs,
    });
    assert.equal(core.liveCount(), 1);
    for (let i = 0; i < 60 && core.liveCount(); i++) {
        step(16);
        core.update(eye);
    }
    assert.deepEqual(tr.hits, [[1, 7]]);
    assert.ok(core.effects.some((e) => e.kind === 'hit-me' && e.by === 1));
    // The same throw arriving again (e.g. duplicated) is not respawned while alive,
    // and is reported at most once more only if it hits again: the relay dedupes.
    assert.equal(core.liveCount(), 0);
});

test('a hit on me splats where the ball met me, even when fast-forwarded', () => {
    const { tr, core } = setup(0);
    // 0.25 s of catch-up carries this ball 5 m, from 2 m in front to 3 m behind.
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 1,
        o: [0, 1.2, -2],
        d: [0, 1.75, 20],
        c: 0,
        ts: tr.nowMs - 250,
    });
    core.update([0, 1.8, 0]);
    assert.deepEqual(tr.hits, [[1, 1]]);
    const splats = core.effects.filter((e) => e.kind === 'splat');
    assert.equal(splats.length, 1);
    near(splats[0].z, -0.58, 0.05); // capsule radius + ball radius, on the near side
    near(splats[0].y, 1.2, 0.3);
});

test('a hit the transport refuses splats but does not claim a hit', () => {
    const { tr, core } = setup(0);
    tr.acceptHits = false;
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 1,
        o: [0, 1.2, -2],
        d: [0, 1.75, 20],
        c: 0,
        ts: tr.nowMs - 250,
    });
    core.update([0, 1.8, 0]);
    assert.equal(core.liveCount(), 0);
    assert.ok(core.effects.some((e) => e.kind === 'splat'));
    assert.ok(!core.effects.some((e) => e.kind === 'hit-me'));
});

test('my own throw never hits me', () => {
    const { tr, core, step } = setup(0);
    const eye: Vec3 = [0, 1.8, 0];
    core.throwSnowball(eye, [0, 1, 0], 0); // straight up, falls back on my head
    for (let i = 0; i < 300 && core.liveCount(); i++) {
        step(16);
        core.update(eye);
    }
    assert.equal(tr.hits.length, 0);
});

test('hits outside a round are not reported', () => {
    const { tr, core, step } = setup(0);
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 1,
        o: [0, 1.2, -3],
        d: [0, 3, 20],
        c: 0,
        ts: tr.nowMs,
    });
    tr.emit('state', {
        t: 'state',
        state: 'scoreboard',
        endsAt: 0,
        now: tr.nowMs,
        players: [P(0, 'A'), P(1, 'B')],
    });
    for (let i = 0; i < 60; i++) {
        step(16);
        core.update([0, 1.8, 0]);
    }
    assert.equal(tr.hits.length, 0);
});

test('late remote throws are fast-forwarded, capped', () => {
    const { tr, core } = setup(0);
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 1,
        o: [0, 5, 0],
        d: [10, 0, 0],
        c: 0,
        ts: tr.nowMs - 100,
    });
    tr.emit('throw', {
        t: 'throw',
        from: 2,
        id: 1,
        o: [0, 5, 0],
        d: [10, 0, 0],
        c: 0,
        ts: tr.nowMs - 5000,
    });
    core.update([100, 1.8, 100]);
    const [a, b] = core.balls.filter((x) => x.alive);
    near(a.pos[0], 1, 0.05);
    near(b.pos[0], SNOWBALL.maxCatchUp * 10, 0.05);
});

test('a duplicate throw event does not spawn twice', () => {
    const { tr, core } = setup(0);
    const m = {
        t: 'throw' as const,
        from: 1,
        id: 4,
        o: [0, 5, 0] as Vec3,
        d: [1, 0, 0] as Vec3,
        c: 0,
        ts: tr.nowMs,
    };
    tr.emit('throw', m);
    tr.emit('throw', m);
    assert.equal(core.liveCount(), 1);
});

test('score events update everyone identically and despawn the ball', () => {
    const a = setup(0);
    const b = setup(1);
    const scores = [P(0, 'A', 1, 0), P(1, 'B', 0, 1), P(2, 'C')];
    a.core.throwSnowball([0, 1.8, 0], [0, 0, -1], 0);
    for (const s of [a, b]) s.tr.emit('score', { t: 'score', by: 0, victim: 1, id: 1, scores });
    assert.deepEqual(a.core.scoreboard(), b.core.scoreboard());
    assert.equal(a.core.scoreboard()[0].i, 0);
    assert.equal(a.core.liveCount(), 0);
    assert.ok(a.core.effects.some((e) => e.kind === 'scored' && e.victim === 1));
    assert.ok(!b.core.effects.some((e) => e.kind === 'scored'));
});

test('balls land on the ground and the pool never grows', () => {
    const { tr, core, step } = setup(0);
    for (let i = 0; i < 100; i++) {
        tr.emit('throw', {
            t: 'throw',
            from: 1,
            id: i + 1,
            o: [50, 3, 50],
            d: [0, 0, 1],
            c: 0,
            ts: tr.nowMs,
        });
    }
    assert.equal(core.balls.length, SNOWBALL.poolSize);
    assert.equal(core.liveCount(), SNOWBALL.poolSize);
    for (let i = 0; i < 120; i++) {
        step(16);
        core.update([0, 1.8, 0]);
    }
    assert.equal(core.liveCount(), 0);
    assert.ok(core.effects.filter((e) => e.kind === 'splat').length >= SNOWBALL.poolSize);
});

test('balls splat on remote snowmen without scoring', () => {
    const { tr, core, step } = setup(0);
    const s1 = core.players.get(1)!;
    for (let k = 0; k < 5; k++) s1.poses.push(10_000 - 200 + k * 40, 0, 1.8, -10, 0);
    core.throwSnowball([0, 1.8, 0], [0, 0, -1], 1);
    for (let i = 0; i < 60 && core.liveCount(); i++) {
        step(16);
        core.update([0, 1.8, 0]);
    }
    assert.equal(core.liveCount(), 0);
    assert.equal(tr.hits.length, 0);
    assert.ok(core.effects.some((e) => e.kind === 'splat'));
});

test('roster follows joined / left / state, and a new round clears balls', () => {
    const { tr, core } = setup(0);
    tr.emit('joined', { t: 'joined', player: P(5, 'E') });
    assert.ok(core.players.has(5));
    tr.emit('left', { t: 'left', i: 2 });
    assert.ok(!core.players.has(2));
    tr.emit('state', {
        t: 'state',
        state: 'scoreboard',
        endsAt: tr.nowMs + 10_000,
        now: tr.nowMs,
        players: [P(0, 'A'), P(5, 'E')],
    });
    assert.deepEqual([...core.players.keys()], [5]);
    tr.emit('throw', {
        t: 'throw',
        from: 5,
        id: 1,
        o: [0, 5, 0],
        d: [1, 0, 0],
        c: 0,
        ts: tr.nowMs,
    });
    assert.equal(core.liveCount(), 0, 'throws outside a round are ignored');
    core.throwSnowball([0, 1.8, 0], [0, 0, 1], 0);
    tr.emit('state', {
        t: 'state',
        state: 'round',
        endsAt: tr.nowMs + 120_000,
        now: tr.nowMs,
        players: [P(0, 'A'), P(5, 'E')],
    });
    assert.equal(core.liveCount(), 0);
});

test('a rejoin after reconnect resets the throw counter and roster', () => {
    const { tr, core } = setup(0);
    core.throwSnowball([0, 1.8, 0], [0, 0, 1], 0);
    tr.emit('welcome', {
        t: 'welcome',
        you: 9,
        room: 'XMAS',
        now: tr.nowMs,
        state: 'round',
        endsAt: tr.nowMs + 50_000,
        players: [P(1, 'B'), P(9, 'A')],
    });
    assert.equal(core.you, 9);
    assert.deepEqual([...core.players.keys()], [1]);
    assert.equal(core.liveCount(), 0);
    core.throwSnowball([0, 1.8, 0], [0, 0, 1], 0);
    assert.equal(tr.throws.at(-1)!.id, 1);
});

test('a rejoin that takes over a former remote index never lists me twice', () => {
    const { tr, core } = setup(0);
    // Before the drop, player 2 was someone else; after it, the relay hands index 2 to me.
    tr.emit('welcome', {
        t: 'welcome',
        you: 2,
        room: 'XMAS',
        now: tr.nowMs,
        state: 'round',
        endsAt: tr.nowMs + 50_000,
        players: [P(0, 'B'), P(1, 'C'), P(2, 'A')],
    });
    assert.deepEqual([...core.players.keys()].sort(), [0, 1]);
    assert.deepEqual(
        core.scoreboard().map((p) => p.i),
        [0, 1, 2]
    );
    assert.equal(core.self?.name, 'A');
});

test('player colours are stable per index', () => {
    assert.equal(playerColor(0), playerColor(12));
    assert.notEqual(playerColor(0), playerColor(1));
});

test('a joined colour wins over the index palette, for snowmen, balls and splats', () => {
    const { tr, core } = setup(0);
    tr.emit('joined', { t: 'joined', player: { ...P(1, 'B'), color: 0x123456 } });
    tr.emit('joined', { t: 'joined', player: { ...P(0, 'A'), color: 0xabcdef } });
    assert.equal(colorOfPlayer(core.players.get(1)!.info), 0x123456);
    assert.equal(core.colorOf(1), 0x123456);
    assert.equal(core.colorOf(0), 0xabcdef, 'own colour comes from the relay row too');
    assert.equal(core.colorOf(2), playerColor(2), 'no colour: palette by index');
    assert.equal(core.colorOf(99), playerColor(99), 'unknown player: palette by index');
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 7,
        o: [50, 5, 50],
        d: [0, 0, 1],
        c: 0,
        ts: tr.nowMs,
    });
    assert.equal(core.balls.find((b) => b.alive && b.from === 1)!.color, 0x123456);
});

// ── throw and hit feel (#2214) ───────────────────────────────────────────────

const DOWN = { pressed: true, justReleased: false };
const RELEASE = { pressed: false, justReleased: true };
const UP = { pressed: false, justReleased: false };

test('hold charges, release throws once with that charge', () => {
    const c = new ThrowCharge();
    const thrown: number[] = [];
    const go = (v: number) => (thrown.push(v), true);
    assert.equal(c.charge, -1);
    for (let i = 0; i <= 27; i++) c.step(1 / 60, DOWN, true, go); // 0.45 s
    near(c.charge, 0.75, 1e-3);
    c.step(1 / 60, RELEASE, true, go);
    c.step(1 / 60, UP, true, go);
    assert.equal(thrown.length, 1);
    near(thrown[0], 0.75, 1e-3);
    assert.equal(c.charge, -1);
});

test('a release during the cooldown is thrown when it ends, or dropped', () => {
    const c = new ThrowCharge();
    let ready = false;
    let thrown = 0;
    const go = () => ready && (thrown++, true);
    c.step(0.016, DOWN, true, go);
    c.step(0.016, RELEASE, true, go);
    c.step(0.1, UP, true, go);
    assert.equal(thrown, 0);
    ready = true;
    c.step(0.016, UP, true, go);
    c.step(0.016, UP, true, go);
    assert.equal(thrown, 1, 'buffered throw goes out exactly once');

    ready = false;
    c.step(0.016, DOWN, true, go);
    c.step(0.016, RELEASE, true, go);
    c.step(THROW_BUFFER, UP, true, go);
    ready = true;
    c.step(0.016, UP, true, go);
    assert.equal(thrown, 1, 'a stale click does not fire late');
});

test('leaving play drops the wind-up without throwing', () => {
    const c = new ThrowCharge();
    let thrown = 0;
    const go = () => (thrown++, true);
    c.step(0.2, DOWN, true, go);
    c.step(0.2, DOWN, true, go);
    c.step(0.016, UP, false, go); // pause menu opened
    assert.equal(c.charge, -1);
    c.step(0.016, RELEASE, true, go);
    assert.equal(thrown, 0);
});

test('the wound-up ball stays on screen, down to a portrait phone', () => {
    const out = { x: 0, y: 0, z: 0, scale: 0 };
    for (const halfW of [0.35, 0.75, 1.4]) {
        for (const charge of [0, 0.5, 1]) {
            windUpPose(0.5, charge, halfW, true, out);
            assert.ok(out.z < -0.4, 'in front of the camera');
            assert.ok(out.x > 0 && out.x < halfW * -out.z, `x ${out.x} at half width ${halfW}`);
        }
    }
    const small = windUpPose(0.5, 0, 1, true, out).scale;
    assert.ok(windUpPose(0.5, 1, 1, true, out).scale > small, 'grows with charge');
});

const eulerOf = (cam: THREE.Camera) => new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ');

test('camera kick peaks briefly, settles, and leaves the look untouched', () => {
    const cam = new THREE.PerspectiveCamera();
    cam.quaternion.setFromEuler(new THREE.Euler(0.2, 1.1, 0, 'YXZ'));
    const look = cam.quaternion.clone();
    const kick = new CameraKick();
    kick.add(0.036, -0.02);
    let peak = 0;
    let peakAt = 0;
    for (let i = 1; i <= 60; i++) {
        kick.lift(cam);
        assert.ok(cam.quaternion.angleTo(look) < 1e-5, 'aim is read without the kick');
        kick.apply(cam, 1 / 60);
        const p = eulerOf(cam).x - 0.2;
        if (p > peak) {
            peak = p;
            peakAt = i / 60;
        }
        if (i === 30) assert.ok(cam.quaternion.angleTo(look) < 0.002, 'over within half a second');
    }
    near(peak, 0.036, 0.002);
    assert.ok(peakAt < 0.1, `peaks fast (${peakAt} s)`);
    kick.lift(cam);
    assert.ok(cam.quaternion.angleTo(look) < 1e-5);
});

test('camera kick: mouse look during it is kept, and a flurry does not add up', () => {
    const cam = new THREE.PerspectiveCamera();
    const kick = new CameraKick();
    let peak = 0;
    for (let i = 0; i < 120; i++) {
        kick.lift(cam);
        kick.add(0.036, 0.036);
        kick.apply(cam, 1 / 60);
        // PointerLockControls edits the kicked rotation between frames.
        const e = eulerOf(cam);
        peak = Math.max(peak, Math.abs(e.z));
        e.y -= 0.01;
        e.x += 0.001;
        cam.quaternion.setFromEuler(e);
    }
    kick.lift(cam);
    const e = eulerOf(cam);
    near(e.y, -1.2, 1e-4);
    near(e.x, 0.12, 1e-4);
    near(e.z, 0, 1e-6);
    assert.ok(peak < 0.036 * 1.25, `sustained fire stays bounded (${peak})`);
});

test('camera kick never flips the view over the top', () => {
    const cam = new THREE.PerspectiveCamera();
    cam.quaternion.setFromEuler(new THREE.Euler(Math.PI / 2 - 0.03, 0.5, 0, 'YXZ'));
    const look = cam.quaternion.clone();
    const kick = new CameraKick();
    kick.add(0.2, 0);
    for (let i = 0; i < 40; i++) {
        kick.apply(cam, 1 / 60);
        near(eulerOf(cam).y, 0.5, 1e-3);
        kick.lift(cam);
    }
    assert.ok(cam.quaternion.angleTo(look) < 1e-4);
});

test('beat accent follows the kick drum and is off without music', () => {
    assert.equal(beatAccent(null), 0);
    assert.equal(beatAccent({}), 0);
    assert.equal(beatAccent({ kickTrigger: 0.4 }), 0.4);
    assert.equal(beatAccent({ kickTrigger: 3 }), 1);
});

test('splats know which way to burst, and hits which way they came from', () => {
    const { tr, core, step } = setup(0);
    // Into the ground, far from everyone.
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 1,
        o: [50, 1, 50],
        d: [0, 0, 5],
        c: 0,
        ts: tr.nowMs,
    });
    // At me, along +z.
    tr.emit('throw', {
        t: 'throw',
        from: 1,
        id: 2,
        o: [0, 1.2, -6],
        d: [0, 1.75, 20],
        c: 0,
        ts: tr.nowMs,
    });
    for (let i = 0; i < 60; i++) {
        step(16);
        core.update([0, 1.8, 0]);
    }
    assert.equal(core.effects.filter((e) => e.kind === 'remote-throw').length, 2);
    const splats = core.effects.filter((e) => e.kind === 'splat');
    const me = splats.find((s) => s.onMe)!;
    const ground = splats.find((s) => !s.onMe)!;
    assert.deepEqual([ground.nx, ground.ny, ground.nz], [0, 1, 0]);
    near(Math.hypot(me.nx, me.ny, me.nz), 1);
    assert.ok(me.nz < -0.9, 'back toward the thrower');
    const hit = core.effects.find((e) => e.kind === 'hit-me')!;
    near(hit.dx, 0);
    near(hit.dz, 1);
});

test('only my own scored hits are marked mine', () => {
    const { tr, core } = setup(0);
    for (const idx of [1, 2])
        for (let k = 0; k < 5; k++)
            core.players.get(idx)!.poses.push(9_800 + k * 40, idx, 1.8, -10, 0);
    core.update([0, 1.8, 0]);
    const scores = [P(0, 'A', 1, 0), P(1, 'B', 1, 1), P(2, 'C', 0, 1)];
    tr.emit('score', { t: 'score', by: 0, victim: 1, id: 1, scores });
    tr.emit('score', { t: 'score', by: 1, victim: 2, id: 1, scores });
    assert.deepEqual(
        core.effects.filter((e) => e.kind === 'splat').map((e) => e.mine),
        [true, false]
    );
});

console.log(`\nsnowball mode: ${passed} passed`);
