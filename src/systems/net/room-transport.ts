/**
 * @file room-transport.ts
 * @brief Transport-agnostic room session for snowball mode (#2212).
 *
 * Snowball code talks to a `RoomTransport`, never to a socket, so the
 * self-hosted relay (`ws-transport.ts`) and a later Supabase Broadcast
 * fallback are interchangeable. Shared Worlds presence stays on Supabase
 * (`presence.ts`) and does not use this.
 */

import type {
    SnowJoinedMsg,
    SnowLeftMsg,
    SnowPose,
    SnowRemotePose,
    SnowScoreMsg,
    SnowStateMsg,
    SnowThrowMsg,
    SnowThrowPayload,
    SnowWelcomeMsg,
} from './snowball-protocol.ts';

export type RoomConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface RoomTransportEvents {
    /** Joined (or rejoined after a reconnect: `you` can change). */
    welcome: SnowWelcomeMsg;
    joined: SnowJoinedMsg;
    left: SnowLeftMsg;
    state: SnowStateMsg;
    throw: SnowThrowMsg;
    score: SnowScoreMsg;
    /** A remote pose. The object is reused between calls: copy what you keep. */
    pose: SnowRemotePose;
    /** `fatal` errors end the session (room full, bad code, server full, closed). */
    error: { reason: string; fatal: boolean };
    /** The link dropped; another attempt starts after `delayMs`. */
    reconnecting: { attempt: number; delayMs: number };
    /** Connection state changed. */
    status: { state: RoomConnectionState };
}

export type RoomTransportEvent = keyof RoomTransportEvents;
export type RoomTransportHandler<K extends RoomTransportEvent> = (
    ev: RoomTransportEvents[K]
) => void;

export interface RoomTransport {
    readonly state: RoomConnectionState;
    /** Relay index of this client, or -1 before `welcome`. */
    readonly you: number;
    /** Normalized room code once joined, else ''. */
    readonly room: string;

    /** Connect (if needed) and join `room`. Rejoins the same room after each reconnect. */
    join(room: string, name: string, emoji: string, color?: number): void;
    /** Rate-limited to the relay's 30/s; extra calls are dropped. */
    sendPose(pose: SnowPose): void;
    /** Returns false if dropped (not joined, or over 4/s). */
    sendThrow(t: SnowThrowPayload): boolean;
    /** Victim-reported hit: this client was hit by throw `id` of player `by`. */
    sendHit(by: number, id: number): boolean;

    /** Relay clock estimate (ms since epoch), from ping/pong offset. */
    serverNow(): number;

    on<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): () => void;
    off<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): void;

    /** Leave and stop reconnecting. Idempotent. */
    close(): void;
}

/** Tiny typed emitter shared by transports. */
export class RoomEmitter {
    private _handlers = new Map<RoomTransportEvent, Set<(ev: never) => void>>();

    on<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): () => void {
        let set = this._handlers.get(event);
        if (!set) {
            set = new Set();
            this._handlers.set(event, set);
        }
        set.add(handler);
        return () => this.off(event, handler);
    }

    off<K extends RoomTransportEvent>(event: K, handler: RoomTransportHandler<K>): void {
        this._handlers.get(event)?.delete(handler);
    }

    emit<K extends RoomTransportEvent>(event: K, ev: RoomTransportEvents[K]): void {
        const set = this._handlers.get(event);
        if (!set) return;
        for (const h of set) {
            try {
                (h as RoomTransportHandler<K>)(ev);
            } catch (err) {
                console.error(`[snowball] ${event} handler failed`, err);
            }
        }
    }

    clear(): void {
        this._handlers.clear();
    }
}
