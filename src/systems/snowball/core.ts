/**
 * @file core.ts
 * @brief Snowball fight rules on the client: players, round, live throws, hits
 * (#2210, #2213). No three.js and no DOM, so tests drive it with a fake transport.
 *
 * Authority: the relay owns the round clock and the score. A hit counts only
 * when the *victim's* client reports it, which the relay dedupes per
 * thrower/throw/victim. Every other client despawns a ball that touches a
 * remote snowman purely for looks; only the relay's `score` moves the board.
 */

import type { RoomConnectionState, RoomTransport } from '../net/room-transport.ts';
import type { SnowPlayer, SnowRoundState, SnowThrowMsg } from '../net/snowball-protocol.ts';
import {
    PLAYER_CAPSULE,
    SNOWBALL,
    arcPosition,
    arcVelocity,
    launchVelocity,
    round3,
    sweptHitsPlayer,
    type Vec3,
} from './ballistics.ts';
import { PoseBuffer, type PoseSnapshot } from './interp.ts';

/** Candy palette, one per relay index; snowmen scarves and their snowballs' tint. */
export const SNOW_PLAYER_COLORS = [
    0xff69b4, 0x87cefa, 0x98fb98, 0xffb347, 0xc8a2ff, 0xff8fa3, 0x7fffd4, 0xffe066, 0xa0c4ff,
    0xffadad, 0xbdb2ff, 0xcaffbf,
] as const;
export const SNOW_WHITE = 0xf4fbff;

export function playerColor(idx: number): number {
    return SNOW_PLAYER_COLORS[
        ((idx % SNOW_PLAYER_COLORS.length) + SNOW_PLAYER_COLORS.length) % SNOW_PLAYER_COLORS.length
    ];
}

/** A player's colour: the one they joined with, else the palette entry for their index. */
export function colorOfPlayer(p: Readonly<SnowPlayer>): number {
    return p.color ?? playerColor(p.i);
}

export interface Ball {
    alive: boolean;
    from: number;
    id: number;
    o: Vec3;
    d: Vec3;
    /** Local `now()` (ms) at age 0. */
    bornMs: number;
    pos: Vec3;
    prev: Vec3;
    /** Velocity at `pos` (m/s), for the flight stretch and the splat direction. */
    vel: Vec3;
    color: number;
    /** Charge 0..1, for size and sparkle. */
    charge: number;
}

export interface RemoteSnowman {
    info: SnowPlayer;
    poses: PoseBuffer;
    /** Last sample, refreshed by `update()`; `ok` is false until a pose arrives. */
    view: PoseSnapshot & { ok: boolean };
}

export type SnowEffect =
    | {
          kind: 'splat';
          x: number;
          y: number;
          z: number;
          /** Unit direction the snow bursts out: up off the ground, back off a body. */
          nx: number;
          ny: number;
          nz: number;
          color: number;
          big: boolean;
          /** Burst on the local player, right in front of the camera. */
          onMe?: boolean;
          /** Relay index of the snowman that was splatted, if a scored hit. */
          victim?: number;
          /** A scored hit thrown by this client. */
          mine?: boolean;
      }
    /** This client was hit. `by` is the thrower's index, (dx, dz) the ball's level heading. */
    | { kind: 'hit-me'; by: number; dx: number; dz: number }
    /** The relay credited this client with a hit. */
    | { kind: 'scored'; victim: number }
    | { kind: 'throw'; id: number; charge: number }
    /** A remote player's throw arrived. */
    | { kind: 'remote-throw'; from: number };

export interface SnowballCoreHooks {
    /** Terrain height under (x, z); NaN if unknown (then the ball never lands). */
    groundHeight(x: number, z: number): number;
    /** Camera height above the feet (`CONFIG.player.eyeHeight`). */
    eyeHeight: number;
    /** Local monotonic clock in ms (`performance.now()`). */
    now(): number;
}

const _from: Vec3 = [0, 0, 0];
const _eyeV: Vec3 = [0, 0, 0];

/**
 * Pull `b.pos` back along this frame's sweep to about where the ball met the
 * player at `eye`. A fast-forwarded ball can end its sweep metres behind them.
 */
function contactPoint(b: Ball, eye: Readonly<Vec3>): void {
    const dx = b.pos[0] - b.prev[0];
    const dz = b.pos[2] - b.prev[2];
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 1e-6) return;
    const closest = ((eye[0] - b.prev[0]) * dx + (eye[2] - b.prev[2]) * dz) / lenSq;
    const reach = (PLAYER_CAPSULE.radius + SNOWBALL.radius) / Math.sqrt(lenSq);
    const t = Math.max(0, Math.min(1, closest - reach));
    for (let k = 0; k < 3; k++) b.pos[k] = b.prev[k] + (b.pos[k] - b.prev[k]) * t;
}

export class SnowballCore {
    readonly balls: Ball[] = [];
    readonly players = new Map<number, RemoteSnowman>();
    /** Effects raised by the last `update()` or relay event; the caller drains it. */
    readonly effects: SnowEffect[] = [];

    you = -1;
    room = '';
    round: SnowRoundState = 'lobby';
    /** Relay clock (ms) when the current round or scoreboard ends; 0 in the lobby. */
    endsAt = 0;
    /** The local player's own row as the relay last reported it. */
    self: SnowPlayer | null = null;

    private _throwId = 0;
    private _lastThrowMs = -Infinity;
    private _offs: (() => void)[] = [];
    private readonly _launch: Vec3 = [0, 0, 0];
    private readonly _origin: Vec3 = [0, 0, 0];

    constructor(
        readonly transport: RoomTransport,
        private readonly _hooks: SnowballCoreHooks
    ) {
        for (let i = 0; i < SNOWBALL.poolSize; i++) {
            this.balls.push({
                alive: false,
                from: -1,
                id: 0,
                o: [0, 0, 0],
                d: [0, 0, 0],
                bornMs: 0,
                pos: [0, 0, 0],
                prev: [0, 0, 0],
                vel: [0, 0, 0],
                color: SNOW_WHITE,
                charge: 0,
            });
        }
        const t = transport;
        this._offs.push(
            t.on('welcome', (m) => {
                this.you = m.you;
                this.room = m.room;
                this._throwId = 0;
                // A rejoin can hand us an index a remote player held before: start clean.
                this.players.clear();
                this.self = null;
                this._setRoster(m.players, m.state, m.endsAt);
                this._clearBalls();
            }),
            t.on('state', (m) => {
                if (m.state === 'round' && this.round !== 'round') this._clearBalls();
                this._setRoster(m.players, m.state, m.endsAt);
            }),
            t.on('joined', (m) => this._upsert(m.player)),
            t.on('left', (m) => this.players.delete(m.i)),
            t.on('pose', (p) => {
                const s = this.players.get(p.from);
                if (s) s.poses.push(this._hooks.now(), p.x, p.y, p.z, p.yaw);
            }),
            t.on('throw', (m) => this._onRemoteThrow(m)),
            t.on('score', (m) => {
                this._applyScores(m.scores);
                const ball = this._findBall(m.by, m.id);
                if (ball) ball.alive = false;
                if (m.by === this.you) this.effects.push({ kind: 'scored', victim: m.victim });
                const v = m.victim === this.you ? null : this.players.get(m.victim);
                if (v?.view.ok) {
                    this.effects.push({
                        kind: 'splat',
                        x: v.view.x,
                        y: v.view.y - 0.4,
                        z: v.view.z,
                        nx: 0,
                        ny: 1,
                        nz: 0,
                        color: this.colorOf(m.by),
                        big: true,
                        victim: m.victim,
                        mine: m.by === this.you,
                    });
                }
            }),
            t.on('status', () => {
                if (this.transport.state === 'reconnecting') this._clearBalls();
            })
        );
    }

    get connection(): RoomConnectionState {
        return this.transport.state;
    }

    /** Whole seconds left in the round or scoreboard (0 in the lobby). */
    secondsLeft(): number {
        if (!this.endsAt) return 0;
        return Math.max(0, Math.ceil((this.endsAt - this.transport.serverNow()) / 1000));
    }

    /** Everyone, best score first (ties: fewer hits taken, then join order). */
    scoreboard(): SnowPlayer[] {
        const rows: SnowPlayer[] = [];
        if (this.self) rows.push(this.self);
        for (const p of this.players.values()) rows.push(p.info);
        return rows.sort((a, b) => b.score - a.score || a.hits - b.hits || a.i - b.i);
    }

    /** In a live round and connected: holding the button winds up a throw. */
    canCharge(): boolean {
        return this.round === 'round' && this.you >= 0 && this.transport.state === 'open';
    }

    canThrow(): boolean {
        return (
            this.canCharge() && this._hooks.now() - this._lastThrowMs >= SNOWBALL.cooldown * 1000
        );
    }

    /**
     * Throw from the eye along `aim`. Spawns locally at once and tells the relay.
     * Returns false if not allowed right now (wrong phase, cooldown, rate limit).
     */
    throwSnowball(eye: Readonly<Vec3>, aim: Readonly<Vec3>, charge: number): boolean {
        if (!this.canThrow()) return false;
        const len = Math.hypot(aim[0], aim[1], aim[2]) || 1;
        const o = this._origin;
        o[0] = round3(eye[0] + (aim[0] / len) * 0.55);
        o[1] = round3(eye[1] + (aim[1] / len) * 0.55 - 0.2);
        o[2] = round3(eye[2] + (aim[2] / len) * 0.55);
        const d = launchVelocity(aim, charge, this._launch);
        const c = round3(Math.max(0, Math.min(1, charge || 0)));
        const id = ++this._throwId;
        if (!this.transport.sendThrow({ id, o: [o[0], o[1], o[2]], d: [d[0], d[1], d[2]], c })) {
            this._throwId--;
            return false;
        }
        this._lastThrowMs = this._hooks.now();
        this._spawn(this.you, id, o, d, c, this._lastThrowMs);
        this.effects.push({ kind: 'throw', id, charge: c });
        return true;
    }

    /**
     * Advance live balls to now and run hit tests against the local player
     * (eye position `eye`) and every remote snowman.
     */
    update(eye: Readonly<Vec3>): void {
        const now = this._hooks.now();
        const eh = this._hooks.eyeHeight;

        for (const s of this.players.values()) {
            s.view.ok = s.poses.sample(now, s.view);
        }

        for (const b of this.balls) {
            if (!b.alive) continue;
            const age = (now - b.bornMs) / 1000;
            if (age > SNOWBALL.lifetime) {
                b.alive = false;
                continue;
            }
            b.prev[0] = b.pos[0];
            b.prev[1] = b.pos[1];
            b.prev[2] = b.pos[2];
            arcPosition(b.o, b.d, age, b.pos);
            arcVelocity(b.d, age, b.vel);

            // The local player: only this client may report its own hits.
            if (b.from !== this.you && sweptHitsPlayer(b.prev, b.pos, eye, eh)) {
                b.alive = false;
                contactPoint(b, eye);
                this._splat(b, true, true);
                // Only claim a hit that was really reported: a refused one never scores.
                if (
                    this.round === 'round' &&
                    this.you >= 0 &&
                    this.transport.sendHit(b.from, b.id)
                ) {
                    const h = Math.hypot(b.vel[0], b.vel[2]) || 1;
                    this.effects.push({
                        kind: 'hit-me',
                        by: b.from,
                        dx: b.vel[0] / h,
                        dz: b.vel[2] / h,
                    });
                }
                continue;
            }

            // Remote snowmen: despawn for looks; the victim's client decides the score.
            let hitRemote = false;
            for (const [idx, s] of this.players) {
                if (idx === b.from || !s.view.ok) continue;
                _eyeV[0] = s.view.x;
                _eyeV[1] = s.view.y;
                _eyeV[2] = s.view.z;
                if (sweptHitsPlayer(b.prev, b.pos, _eyeV, eh)) {
                    hitRemote = true;
                    break;
                }
            }
            if (hitRemote) {
                b.alive = false;
                contactPoint(b, _eyeV);
                this._splat(b, true);
                continue;
            }

            const g = this._hooks.groundHeight(b.pos[0], b.pos[2]);
            if (Number.isFinite(g) && b.pos[1] - SNOWBALL.radius <= g) {
                b.alive = false;
                b.pos[1] = g;
                this._splat(b, false);
            }
        }
    }

    /** Number of balls in flight. */
    liveCount(): number {
        let n = 0;
        for (const b of this.balls) if (b.alive) n++;
        return n;
    }

    dispose(): void {
        for (const off of this._offs) off();
        this._offs = [];
        this._clearBalls();
        this.players.clear();
    }

    // ── internals ────────────────────────────────────────────────────────────

    private _onRemoteThrow(m: SnowThrowMsg): void {
        if (m.from === this.you || this.round !== 'round') return;
        if (this._findBall(m.from, m.id)) return;
        // Fast-forward by the time the throw spent reaching us, so its arc lines
        // up with the thrower's, but never jump far enough to skip a hit.
        const lagS = (this.transport.serverNow() - m.ts) / 1000;
        const ageS = Math.max(0, Math.min(SNOWBALL.maxCatchUp, lagS));
        this._spawn(m.from, m.id, m.o, m.d, m.c, this._hooks.now() - ageS * 1000);
        this.effects.push({ kind: 'remote-throw', from: m.from });
    }

    private _spawn(
        from: number,
        id: number,
        o: Readonly<Vec3>,
        d: Readonly<Vec3>,
        c: number,
        bornMs: number
    ): void {
        let b = this.balls.find((x) => !x.alive);
        if (!b) {
            // Pool full: recycle the oldest ball rather than grow.
            b = this.balls.reduce((a, x) => (x.bornMs < a.bornMs ? x : a));
        }
        b.alive = true;
        b.from = from;
        b.id = id;
        b.o[0] = o[0];
        b.o[1] = o[1];
        b.o[2] = o[2];
        b.d[0] = d[0];
        b.d[1] = d[1];
        b.d[2] = d[2];
        b.charge = c;
        b.bornMs = bornMs;
        b.color = this.colorOf(from);
        const age = Math.max(0, (this._hooks.now() - bornMs) / 1000);
        arcPosition(o, d, age, b.pos);
        arcVelocity(d, age, b.vel);
        // Sweep the catch-up span too, so a fast-forwarded ball can still hit.
        arcPosition(o, d, 0, _from);
        b.prev[0] = _from[0];
        b.prev[1] = _from[1];
        b.prev[2] = _from[2];
        if (age > 0) {
            b.pos[0] = b.prev[0];
            b.pos[1] = b.prev[1];
            b.pos[2] = b.prev[2];
        }
    }

    private _findBall(from: number, id: number): Ball | undefined {
        return this.balls.find((b) => b.alive && b.from === from && b.id === id);
    }

    /** Burst where `b` stopped: back along its flight off a body, else up off the ground. */
    private _splat(b: Ball, onBody: boolean, onMe = false): void {
        const v = b.vel;
        const k = onBody ? -1 / (Math.hypot(v[0], v[1], v[2]) || 1) : 0;
        this.effects.push({
            kind: 'splat',
            x: b.pos[0],
            y: b.pos[1],
            z: b.pos[2],
            nx: v[0] * k,
            ny: onBody ? v[1] * k : 1,
            nz: v[2] * k,
            color: b.color,
            big: false,
            onMe,
        });
    }

    private _clearBalls(): void {
        for (const b of this.balls) b.alive = false;
    }

    private _upsert(p: SnowPlayer): void {
        if (p.i === this.you) {
            this.self = { ...p };
            return;
        }
        const s = this.players.get(p.i);
        if (s) {
            Object.assign(s.info, p);
        } else {
            this.players.set(p.i, {
                info: { ...p },
                poses: new PoseBuffer(),
                view: { t: 0, x: 0, y: 0, z: 0, yaw: 0, ok: false },
            });
        }
    }

    private _setRoster(players: SnowPlayer[], round: SnowRoundState, endsAt: number): void {
        this.round = round;
        this.endsAt = endsAt;
        const seen = new Set<number>();
        for (const p of players) {
            seen.add(p.i);
            this._upsert(p);
        }
        for (const idx of [...this.players.keys()]) {
            if (idx === this.you || !seen.has(idx)) this.players.delete(idx);
        }
        if (!seen.has(this.you)) this.self = null;
    }

    private _applyScores(scores: SnowPlayer[]): void {
        for (const p of scores) this._upsert(p);
    }

    /** Colour of a relay index (scarf, hat, snowballs, splats). */
    colorOf(idx: number): number {
        const p = idx === this.you ? this.self : this.players.get(idx)?.info;
        return p ? colorOfPlayer(p) : playerColor(idx);
    }

    /** For the HUD: name of a relay index, or a fallback. */
    nameOf(idx: number): string {
        if (idx === this.you) return this.self?.name ?? 'You';
        const p = this.players.get(idx)?.info;
        return p ? `${p.emoji} ${p.name}` : 'Someone';
    }
}
