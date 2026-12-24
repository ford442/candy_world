/**
 * @file splats.ts
 * @brief Candy snow bursts where a ball lands (#2214): soft glossy blobs, part
 * snow and part the thrower's colour, with a few pastel sprinkles on a scored
 * hit. Moved on the CPU in one small instanced mesh, so it looks the same on
 * WebGPU and on the WebGL2 fallback (`foliage/impacts.ts` needs compute).
 */

import * as THREE from 'three';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { SNOW_WHITE } from './core.ts';
import { createCandySnowMaterial } from './snow-material.ts';

export const MAX_BITS = 256;
const BIT_RADIUS = 0.065;
const GRAVITY = -9;
const DRAG = 2.2;
const SPRINKLES = [0xff9ecf, 0x9fdcff, 0xfff0a0, 0xb8f5c4, 0xd3b8ff];

const _c = new THREE.Color();
const _white = new THREE.Color(SNOW_WHITE);

export interface SplatBurst {
    x: number;
    y: number;
    z: number;
    /** Unit direction the snow bursts out. */
    nx: number;
    ny: number;
    nz: number;
    color: number;
    /** How many bits (the oldest are recycled past `MAX_BITS`). */
    count: number;
    /** Launch speed, m/s. */
    speed: number;
    /** Size of the bits, 1 = normal. */
    size: number;
    /** 0..1 share of the bits in mixed pastel. */
    sprinkle: number;
}

export class SnowSplats {
    readonly mesh: THREE.InstancedMesh;
    // Per bit: position, velocity, age, lifetime, size.
    private readonly _pos = new Float32Array(MAX_BITS * 3);
    private readonly _vel = new Float32Array(MAX_BITS * 3);
    private readonly _age = new Float32Array(MAX_BITS);
    private readonly _life = new Float32Array(MAX_BITS);
    private readonly _size = new Float32Array(MAX_BITS);
    private readonly _color = new Float32Array(MAX_BITS * 3);
    private _next = 0;
    private _live = 0;

    constructor(private readonly _parent: THREE.Object3D) {
        this.mesh = new THREE.InstancedMesh(
            new THREE.IcosahedronGeometry(BIT_RADIUS, 1),
            createCandySnowMaterial(false),
            MAX_BITS
        );
        this.mesh.name = 'snowball-splats';
        this.mesh.frustumCulled = false;
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(MAX_BITS * 3).fill(1),
            3
        );
        this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        const m = this.mesh.instanceMatrix.array;
        m.fill(0);
        for (let i = 0; i < MAX_BITS; i++) m[i * 16 + 15] = 1;
        // Always one zero-size instance: compiles the shader on joining the room.
        this.mesh.count = 1;
        _parent.add(this.mesh);
    }

    /** Bits in the air. */
    get live(): number {
        return this._live;
    }

    burst(b: Readonly<SplatBurst>): void {
        for (let k = 0; k < b.count; k++) {
            const i = this._next;
            this._next = (this._next + 1) % MAX_BITS;
            // Uniform on the sphere, leaned toward the surface normal.
            const y = Math.random() * 2 - 1;
            const r = Math.sqrt(1 - y * y);
            const a = Math.random() * Math.PI * 2;
            const v = b.speed * (0.35 + 0.65 * Math.random());
            this._vel[i * 3] = (Math.cos(a) * r * 0.75 + b.nx * 0.6) * v;
            this._vel[i * 3 + 1] = (y * 0.75 + b.ny * 0.6 + 0.25) * v;
            this._vel[i * 3 + 2] = (Math.sin(a) * r * 0.75 + b.nz * 0.6) * v;
            this._pos[i * 3] = b.x + b.nx * 0.06;
            this._pos[i * 3 + 1] = b.y + b.ny * 0.06;
            this._pos[i * 3 + 2] = b.z + b.nz * 0.06;
            this._age[i] = 0;
            this._life[i] = 0.4 + Math.random() * 0.4;
            this._size[i] = b.size * (0.5 + Math.random() * 0.9);
            if (Math.random() < b.sprinkle)
                _c.setHex(SPRINKLES[(Math.random() * SPRINKLES.length) | 0]);
            else _c.setHex(b.color).lerp(_white, Math.random() < 0.6 ? 0.85 : 0.25);
            _c.toArray(this._color, i * 3);
        }
        if (b.count > 0) this._live = Math.max(this._live, 1);
    }

    update(dt: number): void {
        if (this._live === 0) return;
        const m = this.mesh.instanceMatrix.array;
        const col = this.mesh.instanceColor!.array;
        const drag = Math.exp(-DRAG * dt);
        let n = 0;
        for (let i = 0; i < MAX_BITS; i++) {
            if (this._age[i] >= this._life[i]) continue;
            this._age[i] += dt;
            const t = this._age[i] / this._life[i];
            if (t >= 1) continue;
            const j = i * 3;
            this._vel[j] *= drag;
            this._vel[j + 1] = this._vel[j + 1] * drag + GRAVITY * dt;
            this._vel[j + 2] *= drag;
            this._pos[j] += this._vel[j] * dt;
            this._pos[j + 1] += this._vel[j + 1] * dt;
            this._pos[j + 2] += this._vel[j + 2] * dt;
            const s = this._size[i] * (1 - t * t);
            const o = n * 16;
            m[o] = m[o + 5] = m[o + 10] = s;
            m[o + 12] = this._pos[j];
            m[o + 13] = this._pos[j + 1];
            m[o + 14] = this._pos[j + 2];
            col[n * 3] = this._color[j];
            col[n * 3 + 1] = this._color[j + 1];
            col[n * 3 + 2] = this._color[j + 2];
            n++;
        }
        this._live = n;
        if (n === 0) m[0] = m[5] = m[10] = 0;
        this.mesh.count = Math.max(1, n);
        this.mesh.instanceMatrix.needsUpdate = true;
        this.mesh.instanceColor!.needsUpdate = true;
    }

    dispose(): void {
        safeRemoveAndDispose(this._parent, this.mesh);
    }
}
