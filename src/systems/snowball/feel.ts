/**
 * @file feel.ts
 * @brief Throw and hit feel that needs no scene (#2214): the hold-to-charge
 * state, the wind-up pose, the camera kick and the music accent.
 */

import * as THREE from 'three';
import { chargeFromHold } from './ballistics.ts';

/** A release that cannot throw yet (cooldown, rate cap) is kept this long (s). */
export const THROW_BUFFER = 0.4;

/** Hold to charge, release to throw. */
export class ThrowCharge {
    private _holdS = -1;
    private _queued = -1;
    private _queuedS = 0;

    /** Seconds held, or -1 while the button is up. */
    get holdS(): number {
        return this._holdS;
    }

    /** 0..1 while held, else -1. */
    get charge(): number {
        return this._holdS < 0 ? -1 : chargeFromHold(this._holdS);
    }

    /**
     * Advance one frame. `throwNow(charge)` returns false if the throw is not
     * allowed yet; it is then retried for `THROW_BUFFER` seconds, so clicking a
     * little faster than the cooldown does not swallow throws.
     */
    step(
        dt: number,
        button: Readonly<{ pressed: boolean; justReleased: boolean }>,
        playing: boolean,
        throwNow: (charge: number) => boolean
    ): void {
        if (!playing) {
            this._holdS = this._queued = -1;
            return;
        }
        if (this._queued >= 0) {
            this._queuedS += dt;
            if (throwNow(this._queued) || this._queuedS >= THROW_BUFFER) this._queued = -1;
        }
        if (button.pressed) {
            this._holdS = this._holdS < 0 ? 0 : this._holdS + dt;
        } else if (this._holdS >= 0) {
            const c = chargeFromHold(this._holdS);
            this._holdS = -1;
            if (button.justReleased && !throwNow(c)) {
                this._queued = c;
                this._queuedS = 0;
            }
        }
    }
}

export interface WindUp {
    /** Camera space (x right, y up, -z forward), metres. */
    x: number;
    y: number;
    z: number;
    /** Of the ball's normal size. */
    scale: number;
}

/**
 * Where the snowball in hand sits: it pops in, packs on snow and draws back as
 * the charge builds, then trembles at full charge. `halfW` is half the view's
 * width at 1 m, so the ball stays on a narrow phone screen.
 */
export function windUpPose(
    holdS: number,
    charge: number,
    halfW: number,
    still: boolean,
    out: WindUp
): WindUp {
    const pop = Math.min(1, holdS / 0.09);
    const tremble = still || charge < 1 ? 0 : 0.004;
    out.z = -(0.66 - 0.14 * charge);
    out.x = Math.min(0.3 + 0.05 * charge, halfW * -out.z * 0.6) + tremble * Math.sin(holdS * 71);
    out.y = -0.27 + 0.03 * charge + tremble * Math.sin(holdS * 83 + 1);
    out.scale = pop * (2 - pop) * (0.34 + 0.17 * charge);
    return out;
}

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const KICK_RATE = 17; // 1/s: peaks after 60 ms and is gone by 0.4 s
const MAX_PITCH = Math.PI / 2 - 0.02;

/** Spring velocity that carries `x` to about `peak`, or `v` if that is already faster. */
function impulse(x: number, v: number, peak: number): number {
    if (peak === 0) return v;
    const room = THREE.MathUtils.clamp(1 - x / peak, 0, 1);
    const want = peak * room * KICK_RATE * Math.E;
    return Math.abs(want) > Math.abs(v) ? want : v;
}

/**
 * A short, sprung nudge of the view. It is an offset on top of the player's
 * look: `lift()` takes it off before aim is read, `apply()` puts it back for the
 * render, so mouse look in between is kept and the kick never moves the aim.
 */
export class CameraKick {
    private _pitch = 0;
    private _pitchV = 0;
    private _roll = 0;
    private _rollV = 0;
    private _appliedPitch = 0;
    private _applied = false;

    /**
     * Nudge by `pitch` and `roll` radians at the peak. While an earlier kick is
     * still running only the rest of the way is added, so a flurry of hits holds
     * the view near that peak instead of adding up.
     */
    add(pitch: number, roll: number): void {
        this._pitchV = impulse(this._pitch, this._pitchV, pitch);
        this._rollV = impulse(this._roll, this._rollV, roll);
    }

    /** Take the last `apply()` back off the camera. */
    lift(camera: THREE.Camera): void {
        if (!this._applied) return;
        this._applied = false;
        _euler.setFromQuaternion(camera.quaternion);
        _euler.x -= this._appliedPitch;
        _euler.z = 0; // the player's look never rolls
        camera.quaternion.setFromEuler(_euler);
    }

    /** Advance the spring by `dt` and offset the camera. */
    apply(camera: THREE.Camera, dt: number): void {
        // Exact step of a critically damped spring: the same at any frame rate.
        const e = Math.exp(-KICK_RATE * dt);
        const p = (this._pitchV + KICK_RATE * this._pitch) * dt;
        const r = (this._rollV + KICK_RATE * this._roll) * dt;
        this._pitch = (this._pitch + p) * e;
        this._pitchV = (this._pitchV - KICK_RATE * p) * e;
        this._roll = (this._roll + r) * e;
        this._rollV = (this._rollV - KICK_RATE * r) * e;
        if (Math.abs(this._pitch) + Math.abs(this._roll) < 1e-5) return;
        _euler.setFromQuaternion(camera.quaternion);
        const before = _euler.x;
        _euler.x = THREE.MathUtils.clamp(before + this._pitch, -MAX_PITCH, MAX_PITCH);
        this._appliedPitch = _euler.x - before;
        _euler.z = this._roll;
        camera.quaternion.setFromEuler(_euler);
        this._applied = true;
    }
}

/** 0..1: how hard the music is hitting right now (0 when nothing plays). */
export function beatAccent(audio: Readonly<{ kickTrigger?: number }> | null | undefined): number {
    const k = audio?.kickTrigger ?? 0;
    return k > 0 ? Math.min(1, k) : 0;
}

let _motionQuery: MediaQueryList | null = null;

/** Same two signals as the rest of the app: the accessibility setting and the OS one. */
export function prefersReducedMotion(): boolean {
    _motionQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)');
    return _motionQuery.matches || document.body.classList.contains('a11y-motion-reduced');
}
