/**
 * @file ws-transport.ts
 * @brief `RoomTransport` over the self-hosted snowball relay (#2212).
 *
 * Speaks `snowball-protocol.ts`: binary poses, JSON for everything else.
 * Drops reconnect with exponential backoff and rejoins the same room code.
 * The relay hands out a new player index on every join, so consumers must
 * treat each `welcome` as a fresh session (scores restart for this player).
 *
 * Timers, the clock and the socket constructor are injectable so the whole
 * state machine runs under Node tests without a network.
 */

import {
    RoomEmitter,
    type RoomConnectionState,
    type RoomTransport,
    type RoomTransportEvent,
    type RoomTransportHandler,
} from './room-transport.ts';
import {
    ClockOffset,
    SNOW_FATAL_ERRORS,
    SNOW_LIMITS,
    SNOW_POSE_IN_BYTES,
    decodePoseOut,
    encodePose,
    normalizeRoomCode,
    normalizeSnowColor,
    parseServerMessage,
    reconnectDelayMs,
    seqNewer,
    snowRelayUrl,
    type SnowPose,
    type SnowRemotePose,
    type SnowThrowPayload,
} from './snowball-protocol.ts';

/** The slice of the browser `WebSocket` this transport uses. */
export interface SocketLike {
    binaryType: string;
    readonly readyState: number;
    send(data: string | ArrayBufferView | ArrayBuffer): void;
    close(code?: number, reason?: string): void;
    onopen: ((ev: unknown) => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onclose: ((ev: { code: number }) => void) | null;
    onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

export interface TransportTimers {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(h: unknown): void;
    setInterval(fn: () => void, ms: number): unknown;
    clearInterval(h: unknown): void;
}

export interface WsTransportOptions {
    /** Defaults to `snowRelayUrl()`. */
    url?: string;
    socketFactory?: SocketFactory;
    timers?: TransportTimers;
    /** Local wall clock (ms since epoch). */
    now?: () => number;
    random?: () => number;
    /** App-level ping for the clock offset; the relay's own WS ping keeps the link alive. */
    pingIntervalMs?: number;
    /** Consecutive failed connects (no `welcome`) before an `unreachable` error is raised. */
    unreachableAfter?: number;
}

const OPEN = 1;
/**
 * Pings in a row with nothing heard back before the link counts as dead. A lost
 * network often never fires `close`. Counted in ticks, not elapsed time, so a
 * throttled background tab is not mistaken for a dead link.
 */
const MAX_SILENT_PINGS = 3;
/** Client-side caps stay under the relay's per-second buckets despite jitter. */
const POSE_MIN_INTERVAL_MS = 1000 / 25;
const THROWS_PER_SECOND = SNOW_LIMITS.throwPerSecond - 1;
const HITS_PER_SECOND = SNOW_LIMITS.hitPerSecond - 2;

const defaultTimers: TransportTimers = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

function defaultSocketFactory(url: string): SocketLike {
    return new WebSocket(url) as unknown as SocketLike;
}

/** Sliding one-second window counter. */
class RateWindow {
    private _stamps: number[] = [];
    private readonly _max: number;
    constructor(max: number) {
        this._max = max;
    }
    take(now: number): boolean {
        while (this._stamps.length && now - this._stamps[0] >= 1000) this._stamps.shift();
        if (this._stamps.length >= this._max) return false;
        this._stamps.push(now);
        return true;
    }
    reset(): void {
        this._stamps.length = 0;
    }
}

export class WsRoomTransport implements RoomTransport {
    private readonly _url: string;
    private readonly _factory: SocketFactory;
    private readonly _timers: TransportTimers;
    private readonly _now: () => number;
    private readonly _random: () => number;
    private readonly _pingMs: number;
    private readonly _unreachableAfter: number;
    private readonly _emitter = new RoomEmitter();
    private readonly _clock = new ClockOffset();

    private _ws: SocketLike | null = null;
    private _state: RoomConnectionState = 'idle';
    private _you = -1;
    private _room = '';
    private _join: { room: string; name: string; emoji: string; color?: number } | null = null;
    private _attempt = 0;
    private _failedConnects = 0;
    private _reconnectTimer: unknown = null;
    private _pingTimer: unknown = null;
    /** Pings sent since the last frame from the relay. */
    private _silentPings = 0;
    private _ended = false;

    private _poseSeq = 0;
    private _lastPoseAt = -Infinity;
    private readonly _poseBuf = new Uint8Array(SNOW_POSE_IN_BYTES);
    private readonly _throws = new RateWindow(THROWS_PER_SECOND);
    private readonly _hits = new RateWindow(HITS_PER_SECOND);

    private readonly _rxPose: SnowRemotePose = {
        from: 0,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        pitch: 0,
        seq: 0,
    };
    /** Last pose seq per relay index, to drop late packets. */
    private readonly _lastSeq = new Map<number, number>();

    constructor(opts: WsTransportOptions = {}) {
        this._url = opts.url ?? snowRelayUrl();
        this._factory = opts.socketFactory ?? defaultSocketFactory;
        this._timers = opts.timers ?? defaultTimers;
        this._now = opts.now ?? Date.now;
        this._random = opts.random ?? Math.random;
        this._pingMs = opts.pingIntervalMs ?? 5_000;
        this._unreachableAfter = opts.unreachableAfter ?? 4;
    }

    get state(): RoomConnectionState {
        return this._state;
    }
    get you(): number {
        return this._you;
    }
    get room(): string {
        return this._room;
    }
    /** Best round-trip time seen recently (ms), NaN before the first pong. */
    get rttMs(): number {
        return this._clock.rtt;
    }

    on<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): () => void {
        return this._emitter.on(event, handler);
    }
    off<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): void {
        this._emitter.off(event, handler);
    }

    serverNow(): number {
        return this._now() + this._clock.offset;
    }

    join(room: string, name: string, emoji: string, color?: number): void {
        if (this._ended) return;
        const code = normalizeRoomCode(room);
        if (!code) {
            this._fail('bad_room');
            return;
        }
        const changed = !this._join || this._join.room !== code;
        this._join = {
            room: code,
            name: String(name ?? '').slice(0, SNOW_LIMITS.nameLength) || 'Explorer',
            emoji: String(emoji ?? '') || '⛄',
        };
        const c = normalizeSnowColor(color);
        if (c !== undefined) this._join.color = c;
        // The relay ignores a second join on one socket, so a new room needs a new socket.
        if (this._ws && changed && this._you >= 0) this._dropSocket();
        if (!this._ws && this._reconnectTimer === null) this._connect();
    }

    sendPose(pose: SnowPose): void {
        const ws = this._ws;
        if (!ws || ws.readyState !== OPEN || this._you < 0) return;
        const now = this._now();
        if (now - this._lastPoseAt < POSE_MIN_INTERVAL_MS) return;
        this._lastPoseAt = now;
        pose.seq = this._poseSeq = (this._poseSeq + 1) & 0xffff;
        ws.send(encodePose(pose, this._poseBuf));
    }

    sendThrow(t: SnowThrowPayload): boolean {
        if (!this._canSend() || !this._throws.take(this._now())) return false;
        this._sendJson({ t: 'throw', id: t.id | 0, o: t.o, d: t.d, c: t.c });
        return true;
    }

    sendHit(by: number, id: number): boolean {
        if (!this._canSend() || by === this._you || !this._hits.take(this._now())) return false;
        this._sendJson({ t: 'hit', by: by | 0, id: id | 0 });
        return true;
    }

    close(): void {
        if (this._ended) return;
        this._ended = true;
        this._clearReconnect();
        this._dropSocket();
        this._you = -1;
        this._setState('closed');
    }

    // ── internals ────────────────────────────────────────────────────────────

    private _canSend(): boolean {
        return !!this._ws && this._ws.readyState === OPEN && this._you >= 0;
    }

    private _sendJson(obj: object): void {
        this._ws?.send(JSON.stringify(obj));
    }

    private _setState(state: RoomConnectionState): void {
        if (this._state === state) return;
        this._state = state;
        this._emitter.emit('status', { state });
    }

    private _connect(): void {
        if (this._ended || !this._join) return;
        this._setState(this._attempt === 0 ? 'connecting' : 'reconnecting');
        let ws: SocketLike;
        try {
            ws = this._factory(this._url);
        } catch (err) {
            console.warn('[snowball] socket creation failed', err);
            this._scheduleReconnect();
            return;
        }
        ws.binaryType = 'arraybuffer';
        this._ws = ws;
        this._silentPings = 0;
        ws.onopen = () => {
            if (ws !== this._ws || !this._join) return;
            this._sendJson({ t: 'join', ...this._join });
            this._ping();
            this._pingTimer = this._timers.setInterval(() => this._ping(), this._pingMs);
        };
        ws.onmessage = (ev) => {
            if (ws !== this._ws) return;
            this._silentPings = 0;
            this._onMessage(ev.data);
        };
        ws.onerror = () => {
            /* close follows; handled there */
        };
        ws.onclose = () => {
            if (ws !== this._ws) return;
            this._detach();
            if (!this._ended) this._scheduleReconnect();
        };
    }

    private _ping(): void {
        if (this._silentPings >= MAX_SILENT_PINGS) {
            this._abandonSocket();
            this._scheduleReconnect();
            return;
        }
        if (this._ws?.readyState !== OPEN) return;
        this._silentPings++;
        this._sendJson({ t: 'ping', c: this._now() });
    }

    private _onMessage(data: unknown): void {
        if (typeof data !== 'string') {
            if (!(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) return;
            const p = this._rxPose;
            if (!decodePoseOut(data, p) || p.from === this._you) return;
            const last = this._lastSeq.get(p.from);
            if (last !== undefined && !seqNewer(p.seq, last)) return;
            this._lastSeq.set(p.from, p.seq);
            this._emitter.emit('pose', p);
            return;
        }
        const m = parseServerMessage(data);
        if (!m) return;
        const now = this._now();
        switch (m.t) {
            case 'welcome':
                this._you = m.you;
                this._room = m.room;
                this._attempt = 0;
                this._failedConnects = 0;
                this._lastSeq.clear();
                this._throws.reset();
                this._hits.reset();
                this._clock.seed(now, m.now);
                this._setState('open');
                this._emitter.emit('welcome', m);
                return;
            case 'state':
                this._clock.seed(now, m.now);
                this._emitter.emit('state', m);
                return;
            case 'pong':
                this._clock.add(m.c, now, m.now);
                return;
            case 'left':
                this._lastSeq.delete(m.i);
                this._emitter.emit('left', m);
                return;
            case 'joined':
                this._lastSeq.delete(m.player.i);
                this._emitter.emit('joined', m);
                return;
            case 'throw':
                this._emitter.emit('throw', m);
                return;
            case 'score':
                this._emitter.emit('score', m);
                return;
            case 'error':
                if (SNOW_FATAL_ERRORS.has(m.reason)) this._fail(m.reason);
                else this._emitter.emit('error', { reason: m.reason, fatal: false });
                return;
        }
    }

    /** End the session with a fatal error; no reconnect. */
    private _fail(reason: string): void {
        this._emitter.emit('error', { reason, fatal: true });
        this.close();
    }

    private _scheduleReconnect(): void {
        if (this._ended || this._reconnectTimer !== null) return;
        if (this._you < 0 && ++this._failedConnects === this._unreachableAfter) {
            // Never got (back) in: likely offline, relay down, or this origin isn't allowed.
            this._emitter.emit('error', { reason: 'unreachable', fatal: false });
        }
        this._you = -1;
        this._attempt++;
        const delayMs = reconnectDelayMs(this._attempt, this._random);
        this._setState('reconnecting');
        this._emitter.emit('reconnecting', { attempt: this._attempt, delayMs });
        this._reconnectTimer = this._timers.setTimeout(() => {
            this._reconnectTimer = null;
            this._connect();
        }, delayMs);
    }

    private _clearReconnect(): void {
        if (this._reconnectTimer !== null) this._timers.clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
    }

    /** Forget the current socket's handlers and timers without scheduling anything. */
    private _detach(): void {
        if (this._pingTimer !== null) this._timers.clearInterval(this._pingTimer);
        this._pingTimer = null;
        const ws = this._ws;
        this._ws = null;
        if (ws) {
            ws.onopen = ws.onmessage = ws.onerror = null;
            ws.onclose = null;
        }
    }

    private _dropSocket(): void {
        this._abandonSocket();
        this._you = -1;
    }

    /** Detach and close the socket without waiting for its close handshake. */
    private _abandonSocket(): void {
        const ws = this._ws;
        this._detach();
        try {
            ws?.close(1000, 'leave');
        } catch {
            /* already closed */
        }
    }
}
