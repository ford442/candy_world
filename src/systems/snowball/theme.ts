/**
 * @file theme.ts
 * @brief The snowball arena look (#2211, #2214): winter palette, night sky and
 * falling snow around the player, applied while in a room and undone on leave.
 *
 * Winter comes from the season controller's override (frost palette, frozen
 * lake), night from the same time-of-day shift as the N key. Neither is saved.
 */

import * as THREE from 'three';
import { color, float } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { getUrlFlag } from '../../core/config.ts';
import { getGameTime, timeOffsetRef } from '../../core/game-loop-core.ts';
import { getIsNight, toggleDayNight } from '../../core/hud.ts';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { seasonController } from '../environment/season-controller.ts';

const FLAKES = 900;
const BOX = 36; // metres around the camera, x and z
const HEIGHT = 16;

/** Falling snow in a box that follows the camera. CPU-moved: three floats per flake. */
class Snowfall {
    readonly mesh: THREE.InstancedMesh;
    private readonly _seeds = new Float32Array(FLAKES * 4);
    private _t = 0;

    constructor(private readonly _parent: THREE.Object3D) {
        const geo = new THREE.IcosahedronGeometry(0.04, 0);
        const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
        mat.colorNode = color(0xffffff);
        mat.opacityNode = float(0.85);
        this.mesh = new THREE.InstancedMesh(geo, mat, FLAKES);
        this.mesh.name = 'snowball-snowfall';
        this.mesh.frustumCulled = false;
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        const m = new THREE.Matrix4();
        for (let i = 0; i < FLAKES; i++) {
            const s = 0.6 + Math.random() * 0.9;
            m.makeScale(s, s, s).toArray(this.mesh.instanceMatrix.array, i * 16);
            this._seeds[i * 4] = Math.random() * BOX;
            this._seeds[i * 4 + 1] = Math.random() * HEIGHT;
            this._seeds[i * 4 + 2] = Math.random() * BOX;
            this._seeds[i * 4 + 3] = Math.random();
        }
        _parent.add(this.mesh);
    }

    update(dt: number, cam: THREE.Vector3): void {
        this._t += dt;
        const t = this._t;
        const a = this.mesh.instanceMatrix.array as Float32Array;
        const half = BOX / 2;
        for (let i = 0; i < FLAKES; i++) {
            const k = i * 4;
            const r = this._seeds[k + 3];
            const fall = t * (0.9 + r * 0.9);
            const sx = this._seeds[k] + Math.sin(t * 0.7 + r * 6.283) * 0.6;
            const sz = this._seeds[k + 2] + Math.cos(t * 0.5 + r * 9.42) * 0.6;
            const sy = this._seeds[k + 1] - fall;
            a[i * 16 + 12] = cam.x + wrap(sx - cam.x, BOX) - half;
            a[i * 16 + 13] = cam.y + wrap(sy - cam.y, HEIGHT) - HEIGHT * 0.35;
            a[i * 16 + 14] = cam.z + wrap(sz - cam.z, BOX) - half;
        }
        this.mesh.instanceMatrix.needsUpdate = true;
    }

    dispose(): void {
        safeRemoveAndDispose(this._parent, this.mesh);
    }
}

function wrap(v: number, size: number): number {
    const m = v % size;
    return m < 0 ? m + size : m;
}

export class WinterNightTheme {
    private _snow: Snowfall | null = null;
    private _savedOffset: number | null = null;

    apply(scene: THREE.Object3D): void {
        if (this._snow) return;
        seasonController.setOverride('winter');
        if (!getIsNight()) {
            this._savedOffset = timeOffsetRef.value;
            toggleDayNight(timeOffsetRef, getGameTime());
        }
        this._snow = new Snowfall(scene);
    }

    update(dt: number, camPos: THREE.Vector3): void {
        this._snow?.update(dt, camPos);
    }

    restore(): void {
        if (!this._snow) return;
        this._snow.dispose();
        this._snow = null;
        // Back to the calendar, or to a season pinned in the URL.
        seasonController.setOverride(getUrlFlag('season'));
        if (this._savedOffset !== null) timeOffsetRef.value = this._savedOffset;
        this._savedOffset = null;
    }
}
