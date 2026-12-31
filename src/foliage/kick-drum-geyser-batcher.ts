import * as THREE from 'three';
import { color, float, vec3, vec4, sin, cos, positionLocal, normalLocal, add } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { InstancedBatcher } from '../core/batcher/instanced-batcher.ts';
import type { FrameContext } from '../core/scheduler/types.ts';
import type { ActiveWave } from '../systems/music-reactivity/music-wave.ts';
import type { AudioData } from './types.ts';
import { uCircadianPoseOffset } from '../systems/biome-uniforms.ts';
import { foliageGroup } from '../world/state.ts';
import { registerReactiveMaterial } from './foliage-reactivity.ts';
import {
    CandyPresets,
    uTime,
    applyStandardDeformation,
    createJuicyRimLight,
    instanceMatrixNode,
    $sn,
} from './material-core.ts';

const MAX_GEYSERS = 500;
/** How fast an eruption falls back (1/s): down to a tenth in under half a second. */
const PLUME_RELEASE = 5;

export class KickDrumGeyserBatcher extends InstancedBatcher<THREE.Object3D> {
    coreMesh!: THREE.InstancedMesh;
    plumeMesh!: THREE.InstancedMesh;

    private _scratchVec3 = new THREE.Vector3();
    private _scratchPos = new THREE.Vector3();

    // Data arrays for animation
    private _offsets: Float32Array;
    private _maxHeights: Float32Array;
    /** Eruption level 0..1 per slot: jumps up with the music, eases down. */
    private _levels: Float32Array;
    private _burst = false;

    group = new THREE.Group();

    constructor() {
        super('kick-drum-geyser', 'animate', MAX_GEYSERS);
        this._offsets = new Float32Array(MAX_GEYSERS);
        this._maxHeights = new Float32Array(MAX_GEYSERS);
        this._levels = new Float32Array(MAX_GEYSERS);
        // Add dummy meshes so register works correctly before mesh is assigned
        // The base class will call createMesh on first add, but we want it up front
        this.ensureMesh();
    }

    protected createMesh(capacity: number): THREE.InstancedMesh {
        // Base Clay Mesh
        const baseGeo = new THREE.RingGeometry(0.1, 0.4, 8, 1);
        baseGeo.rotateX(-Math.PI / 2);
        const baseMat = CandyPresets.Clay(0x1a0a00, {
            roughness: 0.9,
            emissive: 0xff4500,
            emissiveIntensity: 0.1,
        });
        const baseMesh = new THREE.InstancedMesh(baseGeo, baseMat, capacity);
        baseMesh.count = 0;
        baseMesh.frustumCulled = false;
        foliageGroup.add(baseMesh);

        // Core Gummy Mesh
        const coreGeo = new THREE.CylinderGeometry(0.08, 0.12, 0.1, 8);
        coreGeo.translate(0, -0.05, 0);
        const coreMat = CandyPresets.Gummy(0xff4500, {
            roughness: 0.3,
            emissive: 0xff4500,
            emissiveIntensity: 0.8,
        });
        // 🎨 PALETTE: Add juicy rim light to geyser core
        coreMat.emissiveNode = add(
            $sn(coreMat.emissiveNode ?? color(0x000000)),
            createJuicyRimLight(color(0xff4500), float(1.5), float(3.0), normalLocal)
        );
        registerReactiveMaterial(coreMat);
        this.coreMesh = this.linkMesh(new THREE.InstancedMesh(coreGeo, coreMat, capacity));
        this.coreMesh.frustumCulled = false;
        foliageGroup.add(this.coreMesh);

        // Plume Mesh (Semi-transparent animated column)
        const plumeGeo = new THREE.CylinderGeometry(0.15, 0.15, 1, 8, 4);
        plumeGeo.translate(0, 0.5, 0); // Origin at bottom

        const plumeMat = new MeshStandardNodeMaterial({
            transparent: true,
            opacity: 0.8,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        });

        // ⚡ OPTIMIZATION: TSL Node for Plume Animation (Wave-based scale handled in CPU update logic, but we can add jitter here)
        const jitterX = sin(uTime.mul(10.0).add(positionLocal.y.mul(10.0))).mul(0.1);
        const jitterZ = cos(uTime.mul(12.0).add(positionLocal.y.mul(10.0))).mul(0.1);

        const plumePos = vec3(
            positionLocal.x.add(jitterX),
            positionLocal.y,
            positionLocal.z.add(jitterZ)
        );

        // `positionLocal` already carries the instance matrix, so its y is altitude:
        // droop and wind bend measure height from the geyser's own base.
        const baseY = instanceMatrixNode().mul(vec4(0.0, 0.0, 0.0, 1.0)).y;
        const plumeHeight = positionLocal.y.sub(baseY);

        // 🎨 PALETTE: Add wind sway and player interaction to the geyser plumes
        const circadianDroop = vec3(0, float(-0.5).mul(uCircadianPoseOffset).mul(plumeHeight), 0);
        plumeMat.positionNode = applyStandardDeformation(plumePos.add(circadianDroop), {
            height: plumeHeight,
        });
        plumeMat.colorNode = vec4(color(0xff4500), float(0.8));

        this.plumeMesh = this.linkMesh(new THREE.InstancedMesh(plumeGeo, plumeMat, capacity));
        this.plumeMesh.frustumCulled = false;
        foliageGroup.add(this.plumeMesh);

        return baseMesh;
    }

    public get baseMesh(): THREE.InstancedMesh {
        return this.mesh!;
    }

    protected writeRecord(record: THREE.Object3D, slot: number, array: Float32Array): void {
        record.matrixWorld.compose(record.position, record.quaternion, record.scale);
        if (record.parent) {
            record.matrixWorld.multiplyMatrices(record.parent.matrixWorld, record.matrixWorld);
        }
        const matrixArray = record.matrixWorld.elements;

        for (let j = 0; j < 16; j++) {
            array[slot * 16 + j] = matrixArray[j];
            this.coreMesh.instanceMatrix.array[slot * 16 + j] = matrixArray[j];
            this.plumeMesh.instanceMatrix.array[slot * 16 + j] = matrixArray[j];
        }

        this.coreMesh.instanceMatrix.needsUpdate = true;
        this.plumeMesh.instanceMatrix.needsUpdate = true;
    }

    protected onSwap(fromSlot: number, toSlot: number): void {
        this._offsets[toSlot] = this._offsets[fromSlot];
        this._maxHeights[toSlot] = this._maxHeights[fromSlot];
        this._levels[toSlot] = this._levels[fromSlot];
    }

    /**
     * Registers a new Geyser instance.
     */
    register(proxy: THREE.Object3D, options: { maxHeight?: number } = {}) {
        const handle = this.add(proxy);
        if (handle === null) return;
        const slot = this.handleToSlot.get(handle)!;

        this._offsets[slot] = Math.random() * 10.0;
        this._maxHeights[slot] = options.maxHeight ?? 5.0;
        this._levels[slot] = 0;
        // The proxy is still at the origin here; safeAddFoliage calls this once it is placed.
        proxy.userData.onPlacement = () => this.syncPlacement(handle);
        proxy.userData.batchHandle = handle;
        proxy.userData.isBatched = true;
        proxy.userData.type = 'kick_drum_geyser';
    }

    private syncPlacement(handle: number): void {
        const slot = this.slotOf(handle);
        if (slot === undefined) return;
        const array = this.baseMesh.instanceMatrix.array as Float32Array;
        this.writeRecord(this.recordAt(slot)!, slot, array);
        this.markSlotDirty(slot);
    }

    /** Erupt every geyser on the next update, whatever the music is doing. */
    triggerErupt(): void {
        this._burst = true;
    }

    removeInstance(logicObject: THREE.Object3D): void {
        if (!logicObject) return;
        const handle = logicObject.userData?.batchHandle;
        if (typeof handle !== 'number') {
            return;
        }

        this.remove(handle);
        delete logicObject.userData.batchHandle;
    }

    protected step(_ctx: FrameContext): void {
        // Animated by music-reactivity-foliage.ts (legacyUpdate, with the
        // reactivity pass's active wave and visibility gating); the frame
        // system only uploads.
    }

    /** Animate the plumes from the kick, or from the sky wave while one is travelling. */
    legacyUpdate(
        _time: number,
        deltaTime: number,
        audioState: AudioData | null | undefined,
        activeWave: ActiveWave | null
    ) {
        // Consumed even with no geysers, so a cue cannot fire on one placed later.
        const burst = this._burst ? 1 : 0;
        this._burst = false;
        if (this.count === 0) return;

        const globalKick = audioState?.kickTrigger || 0;
        const release = Math.exp(-PLUME_RELEASE * deltaTime);

        const baseArray = this.baseMesh.instanceMatrix.array;
        const plumeArray = this.plumeMesh.instanceMatrix.array;

        let plumeDirty = false;

        // ⚡ OPTIMIZATION: Hoisted wave radius + deferred sqrt; skip plume writes when scaleY is unchanged.
        let elapsedSec = 0;
        let speed = 25;
        let waveRadiusSq = 0;
        let ox = 0,
            oy = 0,
            oz = 0;

        if (activeWave) {
            elapsedSec = (performance.now() - activeWave.timestamp) / 1000;
            if (elapsedSec > 0) {
                speed = activeWave.speed || 25;
                const r = elapsedSec * speed;
                waveRadiusSq = r * r;
                if (activeWave.origin) {
                    ox = activeWave.origin.x;
                    oy = activeWave.origin.y;
                    oz = activeWave.origin.z;
                }
            }
        }

        // O(N) zero-allocation hot path
        for (let i = 0; i < this.count; i++) {
            const baseIndex = i * 16;
            let localKick = globalKick;

            if (activeWave) {
                if (elapsedSec <= 0) {
                    localKick = 0;
                } else {
                    const dx = baseArray[baseIndex + 12] - ox;
                    const dy = baseArray[baseIndex + 13] - oy;
                    const dz = baseArray[baseIndex + 14] - oz;
                    const distSq = dx * dx + dy * dy + dz * dz;

                    if (waveRadiusSq <= 0 || distSq > waveRadiusSq) {
                        localKick = 0;
                    } else {
                        const waveTime = elapsedSec - Math.sqrt(distSq) / speed;
                        if (waveTime < 0) {
                            localKick = 0;
                        } else if (waveTime < 0.2) {
                            localKick = 1.0;
                        } else {
                            localKick = Math.max(0, Math.exp(-10.0 * (waveTime - 0.2)));
                        }
                    }
                }
            }

            // Rise at once, fall gently: a new wave or a decayed trigger does not snap it shut.
            const level = Math.max(localKick, burst, this._levels[i] * release);
            this._levels[i] = level;
            const targetScaleY = level * this._maxHeights[i] + 0.1;

            const plumeM00 = plumeArray[baseIndex + 0];
            const plumeM11 = plumeArray[baseIndex + 5];

            // Only write if scale changed significantly
            if (Math.abs(plumeM11 - targetScaleY) > 0.01) {
                plumeArray[baseIndex + 5] = targetScaleY;
                plumeDirty = true;
            }
        }

        if (plumeDirty) {
            this.plumeMesh.instanceMatrix.needsUpdate = true;
        }
    }
}

export const kickDrumGeyserBatcher = new KickDrumGeyserBatcher();
