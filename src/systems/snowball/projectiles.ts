/**
 * @file projectiles.ts
 * @brief Draws `SnowballCore`'s ball pool as one instanced mesh (#2210, #2214).
 *
 * Glossy candy snow: white clearcoat with a sheen tinted toward the thrower's
 * colour, a little bigger when charged, squashed along its flight direction.
 */

import * as THREE from 'three';
import { color, float } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { SNOWBALL } from './ballistics.ts';
import { SNOW_WHITE, type Ball } from './core.ts';

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const _white = new THREE.Color(SNOW_WHITE);
const _hide = new THREE.Matrix4().makeScale(0, 0, 0);

export class SnowballProjectiles {
    readonly mesh: THREE.InstancedMesh;

    constructor(private readonly _parent: THREE.Object3D) {
        const geo = new THREE.IcosahedronGeometry(SNOWBALL.radius, 2);
        const mat = new MeshPhysicalNodeMaterial({
            roughness: 0.35,
            metalness: 0,
            clearcoat: 1,
            clearcoatRoughness: 0.12,
            sheen: 1,
            sheenRoughness: 0.4,
        });
        // Multiplied by instanceColor (a pale tint of the thrower's colour).
        mat.colorNode = color(0xffffff);
        mat.emissiveNode = color(0xb8d8ff).mul(float(0.08));
        this.mesh = new THREE.InstancedMesh(geo, mat, SNOWBALL.poolSize);
        this.mesh.name = 'snowball-projectiles';
        this.mesh.frustumCulled = false;
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(SNOWBALL.poolSize * 3).fill(1),
            3
        );
        this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        for (let i = 0; i < SNOWBALL.poolSize; i++)
            _hide.toArray(this.mesh.instanceMatrix.array, i * 16);
        this.mesh.count = 0;
        _parent.add(this.mesh);
    }

    sync(balls: readonly Ball[]): void {
        const im = this.mesh.instanceMatrix.array as Float32Array;
        const ic = this.mesh.instanceColor!.array as Float32Array;
        let n = 0;
        for (const b of balls) {
            if (!b.alive) continue;
            _p.set(b.pos[0], b.pos[1], b.pos[2]);
            _v.set(b.pos[0] - b.prev[0], b.pos[1] - b.prev[1], b.pos[2] - b.prev[2]);
            const speed = _v.length();
            const size = 1 + 0.45 * b.charge;
            if (speed > 1e-4) {
                // Stretch a little along the motion: reads as speed without a trail.
                _q.setFromUnitVectors(_up, _v.multiplyScalar(1 / speed));
                const stretch = Math.min(1.35, 1 + speed * 0.6);
                _s.set(size / Math.sqrt(stretch), size * stretch, size / Math.sqrt(stretch));
            } else {
                _q.identity();
                _s.setScalar(size);
            }
            _m.compose(_p, _q, _s).toArray(im, n * 16);
            _c.setHex(b.color).lerp(_white, 0.72);
            ic[n * 3] = _c.r;
            ic[n * 3 + 1] = _c.g;
            ic[n * 3 + 2] = _c.b;
            n++;
        }
        this.mesh.count = n;
        this.mesh.instanceMatrix.needsUpdate = true;
        this.mesh.instanceColor!.needsUpdate = true;
    }

    dispose(): void {
        safeRemoveAndDispose(this._parent, this.mesh);
    }
}
