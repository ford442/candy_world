/**
 * @file ballistics.ts
 * @brief Snowball arcs and hit volumes (#2210, #2213). Pure math, no three.js.
 *
 * A throw is fully described by its origin `o` and launch velocity `d`, so
 * every client evaluates the same closed-form arc from the throw's age:
 *
 *   p(t) = o + d·t + ½·g·t²   (gravity on y only, no drag)
 *
 * Positions come from the age, never from accumulated per-frame steps, so the
 * arc does not depend on frame rate and no per-frame traffic is needed.
 */

export type Vec3 = [number, number, number];

export const SNOWBALL = {
    /**
     * m/s². A little stronger than Earth so arcs read clearly at short range.
     * Not on the wire, so changing it desyncs arcs with players on an older build;
     * tune speed and loft instead, which travel inside the throw's `d`.
     */
    gravity: -14,
    /** Launch speed for an untouched click (charge 0) and a full charge. */
    minSpeed: 17,
    maxSpeed: 32,
    /**
     * Extra upward launch, as a fraction of speed, so a level aim still arcs. A
     * tap lobs; a full charge flies flat and fast. Level aim hits a standing
     * player out to about 11 m on a tap and 22 m on a full charge.
     */
    loftMin: 0.15,
    loftMax: 0.09,
    /** Seconds before an unexploded ball is dropped. */
    lifetime: 3.5,
    /** Visual and collision radius of a ball (m). */
    radius: 0.16,
    /** Seconds of hold for a full charge (#2214). */
    chargeTime: 0.9,
    /** Minimum seconds between two local throws. */
    cooldown: 0.3,
    /** Remote throws older than this on arrival are fast-forwarded only this far. */
    maxCatchUp: 0.25,
    /** Pool capacity; the oldest live ball is recycled when full. */
    poolSize: 64,
} as const;

/** Player hit volume: a vertical capsule from the feet to just under the eye. */
export const PLAYER_CAPSULE = {
    radius: 0.42,
    /** Below the eye, where the capsule's top sphere centre sits. */
    topBelowEye: 0.15,
} as const;

/** Position at `t` seconds into the throw, written into `out`. */
export function arcPosition(o: Readonly<Vec3>, d: Readonly<Vec3>, t: number, out: Vec3): Vec3 {
    out[0] = o[0] + d[0] * t;
    out[1] = o[1] + d[1] * t + 0.5 * SNOWBALL.gravity * t * t;
    out[2] = o[2] + d[2] * t;
    return out;
}

/** Velocity at `t` seconds into the throw, written into `out`. */
export function arcVelocity(d: Readonly<Vec3>, t: number, out: Vec3): Vec3 {
    out[0] = d[0];
    out[1] = d[1] + SNOWBALL.gravity * t;
    out[2] = d[2];
    return out;
}

/**
 * Charge 0..1 from seconds held. Eased out: half the hold already gives three
 * quarters of the charge, so a quick wind-up covers normal range and the last
 * stretch is a choice, not a wait.
 */
export function chargeFromHold(heldSeconds: number): number {
    if (!(heldSeconds > 0)) return 0;
    const left = 1 - Math.min(1, heldSeconds / SNOWBALL.chargeTime);
    return 1 - left * left;
}

/**
 * Launch velocity from an aim direction (any length) and a charge. Speeds are
 * rounded to millimetres per second so the JSON is short and identical everywhere.
 */
export function launchVelocity(aim: Readonly<Vec3>, charge: number, out: Vec3): Vec3 {
    const len = Math.hypot(aim[0], aim[1], aim[2]) || 1;
    const c = Math.max(0, Math.min(1, charge || 0));
    const speed = SNOWBALL.minSpeed + (SNOWBALL.maxSpeed - SNOWBALL.minSpeed) * c;
    const loft = SNOWBALL.loftMin + (SNOWBALL.loftMax - SNOWBALL.loftMin) * c;
    out[0] = round3((aim[0] / len) * speed);
    out[1] = round3((aim[1] / len) * speed + speed * loft);
    out[2] = round3((aim[2] / len) * speed);
    return out;
}

export function round3(v: number): number {
    return Math.round(v * 1000) / 1000;
}

/** Squared distance between segments p1-q1 and p2-q2 (Ericson, RTCD 5.1.9). */
export function segmentSegmentDistSq(
    p1: Readonly<Vec3>,
    q1: Readonly<Vec3>,
    p2: Readonly<Vec3>,
    q2: Readonly<Vec3>
): number {
    const d1x = q1[0] - p1[0],
        d1y = q1[1] - p1[1],
        d1z = q1[2] - p1[2];
    const d2x = q2[0] - p2[0],
        d2y = q2[1] - p2[1],
        d2z = q2[2] - p2[2];
    const rx = p1[0] - p2[0],
        ry = p1[1] - p2[1],
        rz = p1[2] - p2[2];
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;
    const EPS = 1e-9;
    let s: number, t: number;
    if (a <= EPS && e <= EPS) {
        s = t = 0;
    } else if (a <= EPS) {
        s = 0;
        t = clamp01(f / e);
    } else {
        const c = d1x * rx + d1y * ry + d1z * rz;
        if (e <= EPS) {
            t = 0;
            s = clamp01(-c / a);
        } else {
            const b = d1x * d2x + d1y * d2y + d1z * d2z;
            const denom = a * e - b * b;
            s = denom > EPS ? clamp01((b * f - c * e) / denom) : 0;
            t = (b * s + f) / e;
            if (t < 0) {
                t = 0;
                s = clamp01(-c / a);
            } else if (t > 1) {
                t = 1;
                s = clamp01((b - c) / a);
            }
        }
    }
    const dx = p1[0] + d1x * s - (p2[0] + d2x * t);
    const dy = p1[1] + d1y * s - (p2[1] + d2y * t);
    const dz = p1[2] + d1z * s - (p2[2] + d2z * t);
    return dx * dx + dy * dy + dz * dz;
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

const _capA: Vec3 = [0, 0, 0];
const _capB: Vec3 = [0, 0, 0];

/**
 * Did a ball moving from `from` to `to` this frame touch the capsule of a
 * player whose eye is at `eye` (feet at `eye.y - eyeHeight`)? Swept, so a
 * fast ball cannot tunnel through between frames.
 */
export function sweptHitsPlayer(
    from: Readonly<Vec3>,
    to: Readonly<Vec3>,
    eye: Readonly<Vec3>,
    eyeHeight: number
): boolean {
    const r = PLAYER_CAPSULE.radius;
    _capA[0] = _capB[0] = eye[0];
    _capA[2] = _capB[2] = eye[2];
    _capB[1] = eye[1] - PLAYER_CAPSULE.topBelowEye;
    _capA[1] = Math.min(_capB[1], eye[1] - eyeHeight + r);
    const reach = r + SNOWBALL.radius;
    return segmentSegmentDistSq(from, to, _capA, _capB) <= reach * reach;
}
