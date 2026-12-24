/**
 * @file projectiles.ts
 * @brief Draws `SnowballCore`'s ball pool as one instanced mesh (#2210, #2214):
 * balls in flight, the one being wound up in hand, and the brief squash left
 * where a ball lands. One draw call, one material.
 */

import * as THREE from 'three';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { SNOWBALL } from './ballistics.ts';
import { SNOW_WHITE, type Ball } from './core.ts';
import { createCandySnowMaterial } from './snow-material.ts';

const MAX_SQUASH = 16;
/** Seconds a landed ball takes to pancake and vanish. */
const SQUASH_TIME = 0.2;
/** Seconds a thrown ball takes to slide from the hand onto its arc. */
const HAND_BLEND = 0.16;
const CAPACITY = SNOWBALL.poolSize + MAX_SQUASH + 1;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const _white = new THREE.Color(SNOW_WHITE);
const _hide = new THREE.Matrix4().makeScale(0, 0, 0);

/** Size of a ball thrown at `charge`, relative to `SNOWBALL.radius`. */
const chargedSize = (charge: number) => 1 + 0.45 * charge;

interface Squash {
    age: number;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    color: number;
}

/** The snowball in the local player's hand, in world space. */
export interface HeldBall {
    visible: boolean;
    pos: THREE.Vector3;
    scale: number;
    color: number;
}

export class SnowballProjectiles {
    readonly mesh: THREE.InstancedMesh;
    readonly held: HeldBall = {
        visible: false,
        pos: new THREE.Vector3(),
        scale: 1,
        color: SNOW_WHITE,
    };
    private readonly _squashes: Squash[] = [];
    private _nextSquash = 0;
    private _n = 0;
    /** The local throw still sliding out of the hand. */
    private _mineId = -1;
    private _mineFrom = -1;
    private readonly _handOffset = new THREE.Vector3();
    private _handT = HAND_BLEND;

    constructor(private readonly _parent: THREE.Object3D) {
        const geo = new THREE.IcosahedronGeometry(SNOWBALL.radius, 3);
        this.mesh = new THREE.InstancedMesh(geo, createCandySnowMaterial(true), CAPACITY);
        this.mesh.name = 'snowball-projectiles';
        this.mesh.frustumCulled = false;
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(CAPACITY * 3).fill(1),
            3
        );
        this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < CAPACITY; i++) _hide.toArray(this.mesh.instanceMatrix.array, i * 16);
        // One zero-size instance is always drawn, so the shader compiles on
        // joining the room and not on the first throw.
        this.mesh.count = 1;
        for (let i = 0; i < MAX_SQUASH; i++) {
            this._squashes.push({
                age: SQUASH_TIME,
                pos: new THREE.Vector3(),
                quat: new THREE.Quaternion(),
                color: SNOW_WHITE,
            });
        }
        _parent.add(this.mesh);
    }

    /** The local throw `id` just left the hand at `hand`; its arc starts at `ball`. */
    release(from: number, id: number, hand: THREE.Vector3, ball: Readonly<Ball>): void {
        this._mineFrom = from;
        this._mineId = id;
        this._handT = 0;
        this._handOffset.set(hand.x - ball.pos[0], hand.y - ball.pos[1], hand.z - ball.pos[2]);
    }

    /** Pancake against a surface facing (nx, ny, nz) at (x, y, z). */
    squash(
        x: number,
        y: number,
        z: number,
        nx: number,
        ny: number,
        nz: number,
        color: number
    ): void {
        const q = this._squashes[this._nextSquash];
        this._nextSquash = (this._nextSquash + 1) % MAX_SQUASH;
        q.age = 0;
        q.pos.set(x, y, z);
        q.quat.setFromUnitVectors(_up, _v.set(nx, ny, nz));
        q.color = color;
    }

    sync(balls: readonly Ball[], dt: number): void {
        this._n = 0;
        this._handT = Math.min(HAND_BLEND, this._handT + dt);
        const toArc = 1 - this._handT / HAND_BLEND;
        for (const b of balls) {
            if (!b.alive) continue;
            _p.set(b.pos[0], b.pos[1], b.pos[2]);
            if (toArc > 0 && b.id === this._mineId && b.from === this._mineFrom)
                _p.addScaledVector(this._handOffset, toArc * toArc);
            _v.set(b.vel[0], b.vel[1], b.vel[2]);
            const speed = _v.length();
            const size = chargedSize(b.charge);
            // Stretch a little along the motion: reads as speed without a trail.
            const stretch = 1 + 0.35 * Math.min(1, speed / SNOWBALL.maxSpeed);
            if (speed > 1e-4) _q.setFromUnitVectors(_up, _v.multiplyScalar(1 / speed));
            else _q.identity();
            const thin = size / Math.sqrt(stretch);
            this._push(_p, _q, _s.set(thin, size * stretch, thin), b.color);
        }
        for (const s of this._squashes) {
            if (s.age >= SQUASH_TIME) continue;
            const t = s.age / SQUASH_TIME;
            // Spread fast, then melt away.
            const spread = 1 - (1 - t) ** 3;
            const melt = t < 0.6 ? 1 : (1 - t) / 0.4;
            const wide = (1 + 1.1 * spread) * melt;
            this._push(s.pos, s.quat, _s.set(wide, (0.8 - 0.6 * spread) * melt, wide), s.color);
            s.age += dt;
        }
        const h = this.held;
        if (h.visible) this._push(h.pos, _q.identity(), _s.setScalar(h.scale), h.color);
        if (this._n === 0) _hide.toArray(this.mesh.instanceMatrix.array, 0);
        this.mesh.count = Math.max(1, this._n);
        this.mesh.instanceMatrix.needsUpdate = true;
        this.mesh.instanceColor!.needsUpdate = true;
    }

    dispose(): void {
        safeRemoveAndDispose(this._parent, this.mesh);
    }

    private _push(pos: THREE.Vector3, quat: THREE.Quaternion, scale: THREE.Vector3, hex: number) {
        const n = this._n++;
        _m.compose(pos, quat, scale).toArray(this.mesh.instanceMatrix.array, n * 16);
        _c.setHex(hex).lerp(_white, 0.72);
        _c.toArray(this.mesh.instanceColor!.array, n * 3);
    }
}
