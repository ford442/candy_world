/**
 * @file interp.ts
 * @brief Remote snowman poses, rendered ~100 ms behind (#2211). Pure, no three.js.
 *
 * Same idea as `net/remote-avatars.ts` (a short snapshot buffer sampled at
 * `now - delay`), kept separate so snowball mode never loads the `net` chunk.
 */

export interface PoseSnapshot {
    /** Local receive time (ms, `performance.now()`). */
    t: number;
    x: number;
    y: number;
    z: number;
    yaw: number;
}

export const INTERP_DELAY_MS = 100;
const MAX_SNAPSHOTS = 10;
/** Past the newest snapshot, extrapolate at most this far before holding still. */
const MAX_EXTRAPOLATE_MS = 120;

export class PoseBuffer {
    readonly snaps: PoseSnapshot[] = [];

    push(t: number, x: number, y: number, z: number, yaw: number): void {
        const s =
            this.snaps.length >= MAX_SNAPSHOTS
                ? this.snaps.shift()!
                : { t: 0, x: 0, y: 0, z: 0, yaw: 0 };
        s.t = t;
        s.x = x;
        s.y = y;
        s.z = z;
        s.yaw = yaw;
        this.snaps.push(s);
    }

    get newestT(): number {
        return this.snaps.length ? this.snaps[this.snaps.length - 1].t : -Infinity;
    }

    clear(): void {
        this.snaps.length = 0;
    }

    /** Pose at `now - delay` into `out`. Returns false with no snapshots. */
    sample(now: number, out: PoseSnapshot, delay = INTERP_DELAY_MS): boolean {
        const n = this.snaps.length;
        if (n === 0) return false;
        const rt = now - delay;
        const first = this.snaps[0];
        if (n === 1 || rt <= first.t) {
            copy(n === 1 ? first : first, out);
            out.t = rt;
            return true;
        }
        for (let i = 0; i < n - 1; i++) {
            const a = this.snaps[i];
            const b = this.snaps[i + 1];
            if (rt <= b.t) {
                lerpPose(a, b, (rt - a.t) / Math.max(1, b.t - a.t), out);
                out.t = rt;
                return true;
            }
        }
        // Newer than every snapshot: extrapolate briefly from the last two.
        const a = this.snaps[n - 2];
        const b = this.snaps[n - 1];
        const ahead = Math.min(rt - b.t, MAX_EXTRAPOLATE_MS);
        lerpPose(a, b, 1 + ahead / Math.max(1, b.t - a.t), out);
        out.yaw = b.yaw;
        out.t = rt;
        return true;
    }
}

function copy(s: PoseSnapshot, out: PoseSnapshot): void {
    out.x = s.x;
    out.y = s.y;
    out.z = s.z;
    out.yaw = s.yaw;
}

function lerpPose(a: PoseSnapshot, b: PoseSnapshot, k: number, out: PoseSnapshot): void {
    out.x = a.x + (b.x - a.x) * k;
    out.y = a.y + (b.y - a.y) * k;
    out.z = a.z + (b.z - a.z) * k;
    out.yaw = lerpAngle(a.yaw, b.yaw, Math.min(1, k));
}

/** Shortest-way angle interpolation. */
export function lerpAngle(a: number, b: number, k: number): number {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    else if (d < -Math.PI) d += Math.PI * 2;
    return a + d * k;
}
