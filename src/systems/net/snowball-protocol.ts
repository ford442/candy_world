/**
 * @file snowball-protocol.ts
 * @brief Wire format of the snowball relay (`snowball-relay/server.js`, #2209 / #2212).
 *
 * Pure and DOM-free, so Node tests import it directly. Binary poses travel as
 * little-endian packets; everything else is JSON with a `t` field.
 *
 *   pose in  (client -> relay, 19 B): 0x01 | x,y,z f32 | yaw,pitch i16 | seq u16
 *   pose out (relay -> client, 20 B): 0x81 | sender idx u8 | the same 18 bytes
 *
 * The relay never inspects yaw or pitch; this file owns their quantization.
 */

export const SNOW_POSE_IN = 0x01;
export const SNOW_POSE_OUT = 0x81;
export const SNOW_POSE_IN_BYTES = 19;
export const SNOW_POSE_OUT_BYTES = 20;

/** Default public endpoint (`docs/SNOWBALL.md`). The path must be exactly `/snow`. */
export const SNOW_RELAY_DEFAULT_URL = 'wss://storage.noahcohn.com/snow';

/** Build-time override (`VITE_SNOW_RELAY_URL`, e.g. a local relay), else the public one. */
export function snowRelayUrl(): string {
    const v = import.meta.env?.VITE_SNOW_RELAY_URL;
    return typeof v === 'string' && v.length > 0 ? v : SNOW_RELAY_DEFAULT_URL;
}

/** Relay limits, mirrored so the client never trips them (`snowball-relay/README.md`). */
export const SNOW_LIMITS = {
    posePerSecond: 30,
    throwPerSecond: 4,
    hitPerSecond: 10,
    maxRoomSize: 12,
    maxRoomCodeLength: 8,
    nameLength: 16,
    /** Hits on a throw older than this are dropped by the relay. */
    throwTtlMs: 6_000,
} as const;

const ANGLE_SCALE = 32767 / Math.PI;

export interface SnowPose {
    x: number;
    y: number;
    z: number;
    /** Radians; wrapped to [-PI, PI] on the wire. */
    yaw: number;
    /** Radians; clamped to [-PI, PI] on the wire. */
    pitch: number;
    /** u16 sequence, wraps. Lets the receiver drop out-of-order packets. */
    seq: number;
}

export interface SnowRemotePose extends SnowPose {
    /** Relay player index of the sender. */
    from: number;
}

export type SnowRoundState = 'lobby' | 'round' | 'scoreboard';

export interface SnowPlayer {
    i: number;
    name: string;
    emoji: string;
    score: number;
    /** Times this player was hit this round. */
    hits: number;
    /**
     * Candy colour picked in the join panel (0xRRGGBB). Absent when the player
     * picked none, or on a relay older than the `color` join field: then the
     * colour comes from the relay index.
     */
    color?: number;
}

/** A join colour as the relay accepts it: an integer 0..0xFFFFFF, else undefined. */
export function normalizeSnowColor(v: unknown): number | undefined {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : undefined;
}

export type SnowVec3 = [number, number, number];

export interface SnowThrowPayload {
    /** Per-thrower id; the relay drops a repeated `from:id`. */
    id: number;
    /** Origin. */
    o: SnowVec3;
    /** Launch velocity (m/s). The arc is simulated identically on every client. */
    d: SnowVec3;
    /** Charge 0..1 (#2214). */
    c: number;
}

export interface SnowWelcomeMsg {
    t: 'welcome';
    you: number;
    room: string;
    now: number;
    state: SnowRoundState;
    endsAt: number;
    players: SnowPlayer[];
}
export interface SnowJoinedMsg {
    t: 'joined';
    player: SnowPlayer;
}
export interface SnowLeftMsg {
    t: 'left';
    i: number;
}
export interface SnowStateMsg {
    t: 'state';
    state: SnowRoundState;
    endsAt: number;
    now: number;
    players: SnowPlayer[];
}
export interface SnowThrowMsg extends SnowThrowPayload {
    t: 'throw';
    from: number;
    /** Relay clock when it accepted the throw. */
    ts: number;
}
export interface SnowScoreMsg {
    t: 'score';
    by: number;
    victim: number;
    id: number;
    scores: SnowPlayer[];
}
export interface SnowErrorMsg {
    t: 'error';
    reason: string;
}
export interface SnowPongMsg {
    t: 'pong';
    c: number;
    now: number;
}

export type SnowServerMsg =
    | SnowWelcomeMsg
    | SnowJoinedMsg
    | SnowLeftMsg
    | SnowStateMsg
    | SnowThrowMsg
    | SnowScoreMsg
    | SnowErrorMsg
    | SnowPongMsg;

/** Relay errors that end the session: rejoining would get the same answer. */
export const SNOW_FATAL_ERRORS: ReadonlySet<string> = new Set([
    'bad_room',
    'room_full',
    'server_full',
]);

/** Same normalization the relay applies, so the UI shows the code players will share. */
export function normalizeRoomCode(raw: string): string {
    return String(raw ?? '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, SNOW_LIMITS.maxRoomCodeLength);
}

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

/** A random 5-character code that reads aloud without ambiguity. */
export function randomRoomCode(rand: () => number = Math.random): string {
    let s = '';
    for (let i = 0; i < 5; i++) s += ROOM_ALPHABET[Math.floor(rand() * ROOM_ALPHABET.length)];
    return s;
}

function wrapAngle(a: number): number {
    if (!Number.isFinite(a)) return 0;
    const twoPi = Math.PI * 2;
    let w = (a + Math.PI) % twoPi;
    if (w < 0) w += twoPi;
    return w - Math.PI;
}

function quantizeAngle(a: number): number {
    return Math.max(-32767, Math.min(32767, Math.round(a * ANGLE_SCALE)));
}

/**
 * Encode a local pose into `out` (19 bytes, reused by the caller to stay
 * allocation-free at 30 Hz). Returns `out`.
 */
export function encodePose(pose: SnowPose, out: Uint8Array = new Uint8Array(SNOW_POSE_IN_BYTES)) {
    const v = new DataView(out.buffer, out.byteOffset, SNOW_POSE_IN_BYTES);
    v.setUint8(0, SNOW_POSE_IN);
    v.setFloat32(1, pose.x, true);
    v.setFloat32(5, pose.y, true);
    v.setFloat32(9, pose.z, true);
    v.setInt16(13, quantizeAngle(wrapAngle(pose.yaw)), true);
    v.setInt16(15, quantizeAngle(Math.max(-Math.PI, Math.min(Math.PI, pose.pitch || 0))), true);
    v.setUint16(17, pose.seq & 0xffff, true);
    return out;
}

/**
 * Decode a relayed pose. Returns false (and leaves `out` alone) for anything
 * that is not a 20-byte 0x81 packet with finite coordinates.
 */
export function decodePoseOut(data: ArrayBuffer | ArrayBufferView, out: SnowRemotePose): boolean {
    const v =
        data instanceof ArrayBuffer
            ? new DataView(data)
            : new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (v.byteLength !== SNOW_POSE_OUT_BYTES || v.getUint8(0) !== SNOW_POSE_OUT) return false;
    const x = v.getFloat32(2, true);
    const y = v.getFloat32(6, true);
    const z = v.getFloat32(10, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    out.from = v.getUint8(1);
    out.x = x;
    out.y = y;
    out.z = z;
    out.yaw = v.getInt16(14, true) / ANGLE_SCALE;
    out.pitch = v.getInt16(16, true) / ANGLE_SCALE;
    out.seq = v.getUint16(18, true);
    return true;
}

/** True if u16 sequence `a` is newer than `b`, across wraparound. */
export function seqNewer(a: number, b: number): boolean {
    const d = (a - b) & 0xffff;
    return d !== 0 && d < 0x8000;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVec3 = (v: unknown): v is SnowVec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isState = (v: unknown): v is SnowRoundState =>
    v === 'lobby' || v === 'round' || v === 'scoreboard';

function isPlayer(v: unknown): v is SnowPlayer {
    if (!v || typeof v !== 'object') return false;
    const p = v as Record<string, unknown>;
    return (
        isNum(p.i) &&
        typeof p.name === 'string' &&
        typeof p.emoji === 'string' &&
        isNum(p.score) &&
        isNum(p.hits) &&
        (p.color === undefined || normalizeSnowColor(p.color) !== undefined)
    );
}
const isPlayers = (v: unknown): v is SnowPlayer[] => Array.isArray(v) && v.every(isPlayer);

/**
 * Parse and validate one JSON frame from the relay. Unknown or malformed
 * frames return null, so a relay upgrade that adds a message type cannot
 * crash an older client.
 */
export function parseServerMessage(text: string): SnowServerMsg | null {
    let m: unknown;
    try {
        m = JSON.parse(text);
    } catch {
        return null;
    }
    if (!m || typeof m !== 'object') return null;
    const o = m as Record<string, unknown>;
    switch (o.t) {
        case 'welcome':
            return isNum(o.you) &&
                typeof o.room === 'string' &&
                isNum(o.now) &&
                isState(o.state) &&
                isNum(o.endsAt) &&
                isPlayers(o.players)
                ? (o as unknown as SnowWelcomeMsg)
                : null;
        case 'joined':
            return isPlayer(o.player) ? (o as unknown as SnowJoinedMsg) : null;
        case 'left':
            return isNum(o.i) ? (o as unknown as SnowLeftMsg) : null;
        case 'state':
            return isState(o.state) && isNum(o.endsAt) && isNum(o.now) && isPlayers(o.players)
                ? (o as unknown as SnowStateMsg)
                : null;
        case 'throw':
            return isNum(o.from) &&
                isNum(o.id) &&
                isVec3(o.o) &&
                isVec3(o.d) &&
                isNum(o.c) &&
                isNum(o.ts)
                ? (o as unknown as SnowThrowMsg)
                : null;
        case 'score':
            return isNum(o.by) && isNum(o.victim) && isNum(o.id) && isPlayers(o.scores)
                ? (o as unknown as SnowScoreMsg)
                : null;
        case 'error':
            return typeof o.reason === 'string' ? (o as unknown as SnowErrorMsg) : null;
        case 'pong':
            return isNum(o.c) && isNum(o.now) ? (o as unknown as SnowPongMsg) : null;
        default:
            return null;
    }
}

/**
 * Server-minus-local clock offset from one ping/pong round trip, assuming the
 * relay stamped `now` halfway through. `sentAt` and `receivedAt` are local
 * `Date.now()` values.
 */
export function clockOffsetSample(sentAt: number, receivedAt: number, serverNow: number) {
    const rtt = Math.max(0, receivedAt - sentAt);
    return { offset: serverNow - (sentAt + rtt / 2), rtt };
}

/**
 * Keeps the offset from the lowest-RTT sample of the last few, which is the
 * one least distorted by queueing.
 */
export class ClockOffset {
    private _samples: { offset: number; rtt: number }[] = [];
    private _best: { offset: number; rtt: number } | null = null;
    private readonly _window: number;

    constructor(window = 8) {
        this._window = window;
    }

    add(sentAt: number, receivedAt: number, serverNow: number): void {
        this._samples.push(clockOffsetSample(sentAt, receivedAt, serverNow));
        if (this._samples.length > this._window) this._samples.shift();
        this._best = this._samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    }

    /** Seed from a `welcome` or `state` stamp before any pong has arrived. */
    seed(receivedAt: number, serverNow: number): void {
        if (!this._best) this._best = { offset: serverNow - receivedAt, rtt: Infinity };
    }

    get offset(): number {
        return this._best?.offset ?? 0;
    }

    get rtt(): number {
        return this._best?.rtt ?? NaN;
    }

    reset(): void {
        this._samples = [];
        this._best = null;
    }
}

/** Reconnect delay for attempt `n` (1-based): exponential, capped, with jitter. */
export function reconnectDelayMs(
    attempt: number,
    rand: () => number = Math.random,
    baseMs = 500,
    maxMs = 8_000
): number {
    const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
    return Math.round(exp * (0.75 + rand() * 0.5));
}
