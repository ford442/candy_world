/**
 * Fauna orchestration — ECS + WASM boids + instanced batcher sync.
 */

import * as THREE from 'three';
import { CONFIG, FEATURE_FLAGS } from '../../core/config.ts';
import { FaunaBatcher } from '../../foliage/fauna-batcher.ts';
import { debugHooks } from '../../utils/debug-hooks.ts';
import { profiler } from '../../utils/profiler.ts';
import { World } from '../ecs/world.ts';
import { getSeasonState } from '../environment/season-controller.ts';
import { sampleBakedGroundNormalAt, fillGroundHeightsBatch, _fdDelta } from '../ground-system.ts';
import { player } from '../physics/physics-types.ts';
import {
    FaunaBehaviorRunner,
    applyFaunaSeason,
    createFaunaSeasonModifiers,
    setFaunaScatterSink,
    type FaunaBehaviorStats,
} from './behavior.ts';
import {
    allocateBoidsBuffer,
    type BoidsBuffer,
    bindBoidsWasm,
    freeBoidsBuffer,
    updateBoidsBatch,
} from './boids-bridge.ts';
import { spawnFaunaPopulation } from './spawn.ts';
import { FAUNA_BOID_STRIDE, FaunaSpecies, FaunaState, type FaunaSpawnEntry } from './types.ts';

const _up = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _tiltQuat = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3(1, 1, 1);
const _fdTx = new THREE.Vector3();
const _fdTz = new THREE.Vector3();
// Parked critters collapse to nothing; batcher-lod skips zero-scale instances, so no billboard either.
const _parkedMatrix = new THREE.Matrix4().makeScale(0, 0, 0);

export class FaunaSystem {
    private static _instance: FaunaSystem | null = null;

    readonly world = new World();
    private _boids: BoidsBuffer | null = null;
    // Current view of the boid slab (slot 0 at index 0). Refreshed after every
    // native step because native memory growth detaches the previous view.
    private _heap: Float32Array | null = null;
    private _entries: FaunaSpawnEntry[] = [];
    private _count = 0;
    private _initialized = false;
    private _behavior: FaunaBehaviorRunner | null = null;
    private _stats: FaunaBehaviorStats | null = null;

    // Seasons park part of the population (see CONFIG.season.fauna).
    private readonly _season = createFaunaSeasonModifiers();
    private _roostCount = 0;
    private _roostTargets: Float32Array | null = null;
    private _active = 0;

    private _fallbackCount = 0;
    private _fallbackPositions: Float32Array | null = null;
    private _fallbackHeights: Float32Array | null = null;

    static getInstance(): FaunaSystem {
        if (!FaunaSystem._instance) {
            FaunaSystem._instance = new FaunaSystem();
        }
        return FaunaSystem._instance;
    }

    get count(): number {
        return this._count;
    }

    /** Last frame's state histogram — null while the state machine is off. */
    get behaviorStats(): FaunaBehaviorStats | null {
        return this._stats;
    }

    init(): void {
        if (this._initialized || !FEATURE_FLAGS.fauna || !CONFIG.fauna?.enabled) return;

        bindBoidsWasm();

        const maxCount = CONFIG.fauna?.maxInstances ?? 96;
        this._boids = allocateBoidsBuffer(maxCount);
        this._heap = this._boids.view;

        FaunaBatcher.getInstance().init();

        this._entries = spawnFaunaPopulation({
            world: this.world,
            buffer: this._heap,
            bufferByteOffset: 0,
            maxCount,
            seed: CONFIG.fauna?.seed ?? 42,
        });
        this._count = this._entries.length;

        const batcher = FaunaBatcher.getInstance();
        for (const { component } of this._entries) {
            const b = component.slot * FAUNA_BOID_STRIDE;
            batcher.addInstance(
                component.species,
                this._heap![b],
                this._heap![b + 1],
                this._heap![b + 2],
                component.biome,
                this._heap![b + 6],
                component.slot
            );
        }

        // Roost flocks are seated first, so they hold the lowest slots. Their
        // spawn points double as autumn migration targets.
        let roosts = 0;
        while (roosts < this._count && this._entries[roosts].component.biome === 'sky_islands')
            roosts++;
        this._roostCount = roosts;
        if (roosts > 0) {
            this._roostTargets = new Float32Array(roosts * 2);
            for (let i = 0; i < roosts; i++) {
                const b = this._entries[i].component.slot * FAUNA_BOID_STRIDE;
                this._roostTargets[i * 2] = this._heap[b];
                this._roostTargets[i * 2 + 1] = this._heap[b + 2];
            }
        }
        this._active = this._count;

        if (CONFIG.fauna?.behavior?.enabled !== false) {
            this._behavior = new FaunaBehaviorRunner(CONFIG.fauna?.behavior?.seed ?? 0xfa);
            this._behavior.resize(this._count);
            this._behavior.setSeasonModifiers(this._season);
            installScatterSink();
        }

        this._initialized = true;
        publishFaunaCount(this._count);
        console.log(`[Fauna] Spawned ${this._count} ambient critters (cap ${maxCount})`);
    }

    update(dt: number, time: number): void {
        if (!this._initialized || !this._boids || this._count === 0) return;
        const t0 = performance.now();

        applyFaunaSeason(
            getSeasonState(),
            CONFIG.season.fauna,
            this._count,
            this._roostCount,
            this._roostTargets,
            this._season
        );
        const active = this._season.activeCount;
        if (active < this._active) this._park(active, this._active);
        this._active = active;

        updateBoidsBatch(this._boids, active, dt, player.position.x, player.position.z, time);
        this._heap = this._boids.view;

        const base = 0;

        // State machine runs on this frame's positions; its velocity writes are
        // consumed by the next boids step.
        if (this._behavior) {
            this._stats = this._behavior.update(
                this._entries,
                this._heap,
                base,
                dt,
                player.position.x,
                player.position.y,
                player.position.z
            );
        }

        const batcher = FaunaBatcher.getInstance();

        // ⚡ OPTIMIZATION: Bypassed per-critter sampleGroundNormal WASM bridge crossing by batching FD queries
        this._fallbackCount = 0;

        // Ensure buffers exist
        if (!this._fallbackPositions || this._fallbackPositions.length < this._entries.length * 8) {
            this._fallbackPositions = new Float32Array(this._entries.length * 8);
            this._fallbackHeights = new Float32Array(this._entries.length * 4);
        }

        // Pass 1: Try baked normals, collect misses
        for (let e = 0; e < active; e++) {
            const component = this._entries[e].component;
            const b = base + component.slot * FAUNA_BOID_STRIDE;
            const x = this._heap[b];
            const z = this._heap[b + 2];

            // Indices, not x/z: the sampler is not inlined, and passing floats boxes them.
            if (!sampleBakedGroundNormalAt(this._heap, b, b + 2, _normal)) {
                const off = this._fallbackCount * 8;
                this._fallbackPositions[off] = x - _fdDelta;
                this._fallbackPositions[off + 1] = z;
                this._fallbackPositions[off + 2] = x + _fdDelta;
                this._fallbackPositions[off + 3] = z;
                this._fallbackPositions[off + 4] = x;
                this._fallbackPositions[off + 5] = z - _fdDelta;
                this._fallbackPositions[off + 6] = x;
                this._fallbackPositions[off + 7] = z + _fdDelta;
                component.fallbackIndex = this._fallbackCount;
                this._fallbackCount++;
            } else {
                component.fallbackIndex = -1;
                component.normalX = _normal.x;
                component.normalY = _normal.y;
                component.normalZ = _normal.z;
            }
        }

        // Pass 2: Batch process misses
        if (this._fallbackCount > 0) {
            fillGroundHeightsBatch(
                this._fallbackPositions,
                this._fallbackHeights!,
                this._fallbackCount * 4
            );
        }

        for (let e = 0; e < active; e++) {
            const component = this._entries[e].component;
            if (component.fallbackIndex !== undefined && component.fallbackIndex >= 0) {
                const off = component.fallbackIndex * 4;
                const hL = this._fallbackHeights![off];
                const hR = this._fallbackHeights![off + 1];
                const hD = this._fallbackHeights![off + 2];
                const hU = this._fallbackHeights![off + 3];

                _fdTx.set(_fdDelta * 2, hR - hL, 0).normalize();
                _fdTz.set(0, hU - hD, _fdDelta * 2).normalize();

                _normal.crossVectors(_fdTz, _fdTx).normalize();
                if (_normal.y < 0.2) {
                    _normal.y = 0.2;
                    _normal.normalize();
                }

                component.normalX = _normal.x;
                component.normalY = _normal.y;
                component.normalZ = _normal.z;
            }

            const b = base + component.slot * FAUNA_BOID_STRIDE;
            const x = this._heap[b];
            const y = this._heap[b + 1];
            const z = this._heap[b + 2];
            const vx = this._heap[b + 3];
            const vz = this._heap[b + 5];
            const phase = this._heap[b + 6];

            _pos.set(x, y, z);
            _fwd.set(vx, 0, vz);
            if (_fwd.lengthSq() < 0.0001) {
                _fwd.set(Math.sin(phase), 0, Math.cos(phase));
            }
            _fwd.normalize();
            _normal.set(component.normalX, component.normalY, component.normalZ);
            if (_normal.lengthSq() < 0.01) _normal.set(0, 1, 0);
            else _normal.normalize();

            _tiltQuat.setFromUnitVectors(_up, _normal);
            const yaw = Math.atan2(_fwd.x, _fwd.z);
            _yawQuat.setFromAxisAngle(_normal, yaw);
            _quat.copy(_tiltQuat).multiply(_yawQuat);

            const scaleMul =
                component.species === FaunaSpecies.JellybeanHopper
                    ? 1.1
                    : component.species === FaunaSpecies.SugarMoth
                      ? 0.9
                      : 1.0;
            _scale.set(scaleMul, scaleMul, scaleMul);

            _mat.compose(_pos, _quat, _scale);
            batcher.setInstanceMatrix(
                component.species,
                component.slot,
                _mat,
                component.biome,
                phase
            );
        }

        batcher.syncMatrices();
        profiler.mark('fauna.update', performance.now() - t0);

        if (debugHooks.isFaunaDebugEnabled()) {
            debugHooks.updateFaunaDebug(this._heap, 0, this._count, this._entries);
        }
    }

    /** Hide entries [from, to): parked critters keep their slab state and resume where they stopped. */
    private _park(from: number, to: number): void {
        const batcher = FaunaBatcher.getInstance();
        for (let e = from; e < to; e++) {
            const component = this._entries[e].component;
            component.state = FaunaState.Rest;
            batcher.setInstanceMatrix(
                component.species,
                component.slot,
                _parkedMatrix,
                component.biome,
                0
            );
        }
    }

    dispose(): void {
        if (this._boids) freeBoidsBuffer(this._boids);
        this._boids = null;
        this._heap = null;
        this._fallbackPositions = null;
        this._fallbackHeights = null;
        this._fallbackCount = 0;
        this._entries = [];
        this._count = 0;
        this._behavior = null;
        this._stats = null;
        setFaunaScatterSink(null);
        publishFaunaCount(0);
        this._initialized = false;
        FaunaSystem._instance = null;
    }
}

/**
 * Publish the live critter count for `window.__worldHealth` and smoke tests.
 * A window shim rather than an import so world-health keeps no fauna dependency.
 */
function publishFaunaCount(count: number): void {
    try {
        (window as any).__faunaCount = count;
    } catch {
        /* SSR / node */
    }
}

/**
 * Optional physical reaction: a scatter burst shoves nearby dynamic bodies.
 * The rigid-body module is imported lazily so fauna keeps booting when the RB
 * layer is absent or disabled.
 */
function installScatterSink(): void {
    const cfg = CONFIG.fauna?.behavior;
    if (!cfg?.rigidBodyBump) {
        setFaunaScatterSink(null);
        return;
    }
    void import('../physics/rigid-bodies.ts')
        .then(({ applyRigidBodyRadialImpulse }) => {
            setFaunaScatterSink((x, y, z) => {
                applyRigidBodyRadialImpulse(x, y, z, cfg.bumpRadius ?? 5, cfg.bumpStrength ?? 2.5);
            });
        })
        .catch(() => {
            /* RB layer unavailable — scatter stays purely visual */
        });
}

export function initFaunaSystem(): void {
    if (!CONFIG.fauna?.enabled) return;
    FaunaSystem.getInstance().init();
}

export function updateFaunaSystem(dt: number, time: number): void {
    if (!CONFIG.fauna?.enabled) return;
    FaunaSystem.getInstance().update(dt, time);
}

export function triggerFaunaImpulse(_strength = 5): void {
    // Shoves nearby dynamic bodies if scatter sink is installed.
    // The living-score fauna cue calls this; the rigid-body shove is not wired yet.
}
