/**
 * Per-instance LOD updates for major foliage batchers.
 * Zero-allocation hot path: module-scope scratch buffers only.
 */
import * as THREE from 'three';
import { attribute, float, varyingProperty } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { CONFIG } from '../core/config.ts';
import { uAerialFogColor } from '../foliage/aerial-perspective.ts';
import { INSTANCE_LOD_ATTR, ensureInstanceLodAttribute } from '../foliage/batcher-lod-utils.ts';
import { syncFoliageLodUniforms, uLodDebugHighlight } from '../foliage/lod-nodes.ts';
import { seasonFrostCpu, seasonRoleCpu } from '../foliage/material-core/season-nodes.ts';
import { safeRemoveAndDispose } from '../utils/dispose-utils.ts';
import { batchUpdateLodFactors_c } from '../utils/wasm-batch.ts';
import { isEmscriptenReady } from '../utils/wasm-loader.ts';
import { foliageGroup } from '../world/state.ts';
import {
    SEASON_ROLE_INDEX,
    SEASON_ROLE_STRIDE,
    tintRgbInPlace,
    type SeasonRole,
} from './environment/season-core.ts';

// Impostors are flat billboards, so frost uses one representative up-facing
// value: roughly how much of a canopy's visible surface faces the sky.
const IMPOSTOR_NORMAL_Y = 0.5;
const _scratchStatsArray = new Int32Array(6);
const _impostorTint = new Float32Array(3);

export interface FoliageLodConfig {
    enabled: boolean;
    heroMax: number;
    midMax: number;
    blendWidth: number;
    blendSeconds: number;
    farCull: number;
    useImpostors: boolean;
    impostorMinFactor: number;
    impostorMaxFactor: number;
    impostorScaleMul: number;
    impostorAspect: number;
}

export interface FoliageLodStats {
    hero: number;
    mid: number;
    far: number;
    culled: number;
    impostors: number;
    /** Instances in hero↔mid or mid↔far cross-fade bands. */
    blendBand: number;
    total: number;
}

export interface BatcherLodTarget {
    id: string;
    getMeshes: () => THREE.InstancedMesh[];
}

const IMPOSTOR_ALPHA_ATTR = 'instanceImpostorAlpha';

const _cameraPos = new THREE.Vector3();
const _scratchMatrix = new THREE.Matrix4();
const _scratchScale = new THREE.Vector3();

const _stats: FoliageLodStats = {
    hero: 0,
    mid: 0,
    far: 0,
    culled: 0,
    impostors: 0,
    blendBand: 0,
    total: 0
};

const _targets: BatcherLodTarget[] = [];
const _meshTracks = new Map<THREE.InstancedMesh, Float32Array>();
const _meshMaxScales = new Map<THREE.InstancedMesh, Float32Array>(); // ⚡ OPTIMIZATION: Cache impostor scales to avoid Math.sqrt in hot loops

let _impostorMesh: THREE.InstancedMesh | null = null;
const _impostorCapacity = 4096;
let _debugHighlight = false;

/** Set once the native LOD batch throws; the JS path takes over for the session. */
let _nativeLodFailed = false;

let _distanceScale = 1;
let _distanceScaleChanged = false;

/** Pull every LOD distance in (0–1]; the quality governor's lever. Instances cross-fade. */
export function setFoliageLodDistanceScale(scale: number): void {
    const next = scale > 0 && scale < 1 ? scale : 1;
    if (next === _distanceScale) return;
    _distanceScale = next;
    _distanceScaleChanged = true;
}

export function getFoliageLodConfig(): FoliageLodConfig {
    const lod = CONFIG.foliage?.lod ?? {};
    return {
        enabled: lod.enabled !== false,
        heroMax: (lod.heroMax ?? 120) * _distanceScale,
        midMax: (lod.midMax ?? 365) * _distanceScale,
        blendWidth: (lod.blendWidth ?? 30) * _distanceScale,
        blendSeconds: lod.blendSeconds ?? 0.5,
        farCull: (lod.farCull ?? 480) * _distanceScale,
        useImpostors: lod.useImpostors !== false,
        impostorMinFactor: lod.impostorMinFactor ?? 1.55,
        impostorMaxFactor: lod.impostorMaxFactor ?? 2.05,
        impostorScaleMul: lod.impostorScaleMul ?? 2.15,
        impostorAspect: lod.impostorAspect ?? 1.12,
    };
}

/** Pure distance → target LOD factor (0 hero, 1 mid, 2 far, 3 culled). Exported for tests. */
export function computeTargetLodFactor(
    distance: number,
    cfg: Pick<FoliageLodConfig, 'heroMax' | 'midMax' | 'blendWidth' | 'farCull'> = getFoliageLodConfig()
): number {
    if (distance >= cfg.farCull) return 3;

    const bw = Math.max(1, cfg.blendWidth);
    const heroEdge = cfg.heroMax;
    const midEdge = cfg.midMax;

    if (distance <= heroEdge - bw) return 0;
    if (distance <= heroEdge + bw) {
        const t = (distance - (heroEdge - bw)) / (2 * bw);
        return smoothstep01(t);
    }
    if (distance <= midEdge - bw) return 1;
    if (distance <= midEdge + bw) {
        const t = (distance - (midEdge - bw)) / (2 * bw);
        return 1 + smoothstep01(t);
    }
    return 2;
}

/**
 * ⚡ OPTIMIZATION: Pure squared distance → target LOD factor.
 * Defers Math.sqrt() until we are exactly within a blend range.
 */
export function computeTargetLodFactorSq(
    distSq: number,
    cfg: Pick<FoliageLodConfig, 'heroMax' | 'midMax' | 'blendWidth' | 'farCull'> = getFoliageLodConfig()
): number {
    if (distSq >= cfg.farCull * cfg.farCull) return 3;

    const bw = Math.max(1, cfg.blendWidth);
    const heroEdge = cfg.heroMax;
    const midEdge = cfg.midMax;

    const heroMin = heroEdge - bw;
    if (heroMin >= 0 && distSq <= heroMin * heroMin) return 0;

    const heroMax = heroEdge + bw;
    if (distSq <= heroMax * heroMax) {
        const distance = Math.sqrt(distSq);
        const t = (distance - heroMin) / (2 * bw);
        return smoothstep01(t);
    }

    const midMin = midEdge - bw;
    if (midMin >= 0 && distSq <= midMin * midMin) return 1;

    const midMax = midEdge + bw;
    if (distSq <= midMax * midMax) {
        const distance = Math.sqrt(distSq);
        const t = (distance - midMin) / (2 * bw);
        return 1 + smoothstep01(t);
    }
    return 2;
}

function smoothstep01(t: number): number {
    const x = Math.max(0, Math.min(1, t));
    return x * x * (3 - 2 * x);
}

/** True when instance is in a tier cross-fade band (for stats / debug). */
export function isInLodBlendBand(factor: number, cfg: FoliageLodConfig = getFoliageLodConfig()): boolean {
    if (factor >= 3) return false;
    if (factor > 0.75 && factor < 1.15) return true;
    if (factor > 1.45 && factor < 2.15) return true;
    if (factor >= cfg.impostorMinFactor && factor <= cfg.impostorMaxFactor) return true;
    return false;
}

function impostorAlphaFromFactor(factor: number, cfg: FoliageLodConfig): number {
    if (factor < cfg.impostorMinFactor) return 0;
    if (factor >= cfg.impostorMaxFactor) return 1;
    const t = (factor - cfg.impostorMinFactor) / (cfg.impostorMaxFactor - cfg.impostorMinFactor);
    return smoothstep01(t);
}

export function setFoliageLodDebugHighlight(enabled: boolean): void {
    _debugHighlight = enabled;
    uLodDebugHighlight.value = enabled ? 1.0 : 0.0;
}

export function registerFoliageBatcherLod(target: BatcherLodTarget): void {
    if (_targets.some((t) => t.id === target.id)) return;
    _targets.push(target);
    for (const mesh of target.getMeshes()) {
        trackLodMesh(mesh);
    }
}

/** Stop tracking a batcher's meshes before they are disposed. */
export function unregisterFoliageBatcherLod(id: string): void {
    const index = _targets.findIndex((target) => target.id === id);
    if (index < 0) return;
    const [target] = _targets.splice(index, 1);
    for (const mesh of target.getMeshes()) {
        if (_targets.some((other) => other.getMeshes().includes(mesh))) continue;
        _meshTracks.delete(mesh);
        _meshMaxScales.delete(mesh);
        delete mesh.userData.foliageLodTracked;
    }
}

function trackLodMesh(mesh: THREE.InstancedMesh): void {
    if (_meshTracks.has(mesh)) return;
    ensureInstanceLodAttribute(mesh);

    const count = mesh.instanceMatrix.count;
    _meshTracks.set(mesh, new Float32Array(count));

    // ⚡ OPTIMIZATION: Cached impostor scales at registration to eliminate O(N) matrix basis extraction and Math.sqrt() overhead in the high-frequency LOD loop.
    const maxScales = new Float32Array(count);
    precomputeMaxScales(mesh, maxScales);
    _meshMaxScales.set(mesh, maxScales);

    mesh.userData.foliageLodTracked = true;
}

function precomputeMaxScales(mesh: THREE.InstancedMesh, maxScales: Float32Array): void {
    const matrixArray = mesh.instanceMatrix.array as Float32Array;
    const count = maxScales.length; // Use buffer capacity rather than active count to cover future additions
    for (let i = 0; i < count; i++) {
        const offset = i * 16;
        const m00 = matrixArray[offset + 0], m01 = matrixArray[offset + 1], m02 = matrixArray[offset + 2];
        const m10 = matrixArray[offset + 4], m11 = matrixArray[offset + 5], m12 = matrixArray[offset + 6];
        const m20 = matrixArray[offset + 8], m21 = matrixArray[offset + 9], m22 = matrixArray[offset + 10];

        const scaleXSq = m00 * m00 + m01 * m01 + m02 * m02;
        const scaleYSq = m10 * m10 + m11 * m11 + m12 * m12;
        const scaleZSq = m20 * m20 + m21 * m21 + m22 * m22;
        const maxScaleSq = Math.max(scaleXSq, scaleYSq, scaleZSq);

        maxScales[i] = Math.sqrt(maxScaleSq);
    }
}

function ensureImpostorMesh(): THREE.InstancedMesh {
    if (_impostorMesh) return _impostorMesh;

    const geo = new THREE.PlaneGeometry(1, 1);
    const aImpostorAlpha = attribute(IMPOSTOR_ALPHA_ATTR, 'float');
    const instanceColor = varyingProperty('vec3', 'vInstanceColor');
    const mat = new MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    mat.colorNode = instanceColor;
    mat.opacityNode = aImpostorAlpha.mul(float(0.92));

    _impostorMesh = new THREE.InstancedMesh(geo, mat, _impostorCapacity);
    _impostorMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(_impostorCapacity * 3), 3);
    geo.setAttribute(
        IMPOSTOR_ALPHA_ATTR,
        new THREE.InstancedBufferAttribute(new Float32Array(_impostorCapacity), 1)
    );
    _impostorMesh.frustumCulled = false;
    _impostorMesh.count = 0;
    _impostorMesh.name = 'FoliageFarImpostor';
    _impostorMesh.userData.isFoliageImpostor = true;
    foliageGroup.add(_impostorMesh);
    return _impostorMesh;
}

/**
 * Build the far-impostor mesh the first LOD update would, so the shader warmup
 * sees it. Call once foliage is registered.
 */
export function prepareFoliageImpostors(): void {
    const cfg = getFoliageLodConfig();
    if (cfg.enabled && cfg.useImpostors && _meshTracks.size > 0) ensureImpostorMesh();
}

function _billboardMatrixFromCamera(
    camera: THREE.Camera,
    px: number,
    py: number,
    pz: number,
    width: number,
    height: number
): void {
    _scratchMatrix.makeRotationFromQuaternion(camera.quaternion);
    _scratchScale.set(width, height, 1);
    _scratchMatrix.scale(_scratchScale);
    _scratchMatrix.setPosition(px, py, pz);
    _billboardMatrix.copy(_scratchMatrix);
}

const _billboardMatrix = new THREE.Matrix4();

function accumulateStats(factor: number, cfg: FoliageLodConfig): void {
    if (isInLodBlendBand(factor, cfg)) _stats.blendBand++;
    if (factor >= 3) _stats.culled++;
    else if (factor >= 1.55) _stats.far++;
    else if (factor >= 0.85) _stats.mid++;
    else _stats.hero++;
    _stats.total++;
}

export function getFoliageLodStats(): Readonly<FoliageLodStats> {
    return _stats;
}

export function updateFoliageBatcherLOD(camera: THREE.Camera, delta: number): void {
    const cfg = getFoliageLodConfig();
    if (!cfg.enabled || _meshTracks.size === 0) return;

    syncFoliageLodUniforms();
    uLodDebugHighlight.value = _debugHighlight ? 1.0 : 0.0;

    _stats.hero = 0;
    _stats.mid = 0;
    _stats.far = 0;
    _stats.culled = 0;
    _stats.impostors = 0;
    _stats.blendBand = 0;
    _stats.total = 0;


    const impostor = cfg.useImpostors ? ensureImpostorMesh() : null;
    let alphaAttr: THREE.InstancedBufferAttribute | undefined, alphaArray: Float32Array | undefined, impostorCount = 0;
    const farCullSq = cfg.farCull * cfg.farCull;
    const fogR = uAerialFogColor.value.r;
    const fogG = uAerialFogColor.value.g;
    const fogB = uAerialFogColor.value.b;
    const aerialMix = 0.55;

    if (impostor) {
        alphaAttr = impostor.geometry.getAttribute(IMPOSTOR_ALPHA_ATTR) as THREE.InstancedBufferAttribute;
        alphaArray = alphaAttr.array as Float32Array;
    }

    camera.getWorldPosition(_cameraPos);
    // A step taken while the clock is frozen (photo mode) has no time to cross-fade over.
    // The flag outlives running frames: a freeze can cut a cross-fade short.
    const snap = cfg.blendSeconds <= 0 || (_distanceScaleChanged && delta <= 0);
    if (snap) _distanceScaleChanged = false;
    const blendT = snap ? 1 : Math.min(1, delta / cfg.blendSeconds);

    for (const [mesh, smoothed] of _meshTracks) {
        const count = mesh.count;
        if (count === 0) continue;

        if (smoothed.length < mesh.instanceMatrix.count) {
            const reqCount = mesh.instanceMatrix.count;
            const nextCapacity = Math.max(reqCount, smoothed.length * 2);

            const nextSmoothed = new Float32Array(nextCapacity);
            nextSmoothed.set(smoothed);
            _meshTracks.set(mesh, nextSmoothed);

            const oldScales = _meshMaxScales.get(mesh);
            const nextScales = new Float32Array(nextCapacity);
            if (oldScales) nextScales.set(oldScales);
            precomputeMaxScales(mesh, nextScales);
            _meshMaxScales.set(mesh, nextScales);
            continue;
        }

        const maxScales = _meshMaxScales.get(mesh);
        const attr = ensureInstanceLodAttribute(mesh);
        const attrArray = attr.array as Float32Array;
        const matrixArray = mesh.instanceMatrix.array as Float32Array;
        const colorArray = mesh.instanceColor?.array as Float32Array | undefined;
        // Same seasonal tint the mesh's material applies, so the far handoff doesn't pop.
        const seasonRole = mesh.userData.seasonRole as SeasonRole | undefined;
        const seasonRoleOff = seasonRole ? SEASON_ROLE_INDEX[seasonRole] * SEASON_ROLE_STRIDE : -1;

        let needsUpdate = false;

        // ⚡ OPTIMIZATION: Bypassed pure JS O(N) distance checks and smoothstep math with a single WASM batch call
        let useWasm = !_nativeLodFailed && isEmscriptenReady();
        if (useWasm) {
            const statsArray = _scratchStatsArray;
            try {
                batchUpdateLodFactors_c(
                    matrixArray,
                    smoothed,
                    count,
                    _cameraPos.x,
                    _cameraPos.y,
                    _cameraPos.z,
                    cfg.heroMax,
                    cfg.midMax,
                    cfg.blendWidth,
                    farCullSq,
                    blendT,
                    statsArray
                );
            } catch (err) {
                // One broken native export must not take down animate:foliage:
                // this call site uses the JS path for the rest of the session.
                _nativeLodFailed = true;
                useWasm = false;
                console.warn('[batcher-lod] native batchUpdateLodFactors_c threw; using the JS path', err);
            }
        }
        if (useWasm) {
            const statsArray = _scratchStatsArray;
            _stats.hero += statsArray[0];
            _stats.mid += statsArray[1];
            _stats.far += statsArray[2];
            _stats.culled += statsArray[3];
            _stats.blendBand += statsArray[4];
            _stats.total += statsArray[5];

            for (let i = 0; i < count; i++) {
                if (attrArray[i] !== smoothed[i]) {
                    attrArray[i] = smoothed[i];
                    needsUpdate = true;
                }
            }
        }

        for (let i = 0; i < count; i++) {
            const offset = i * 16;
            const px = matrixArray[offset + 12];
            const py = matrixArray[offset + 13];
            const pz = matrixArray[offset + 14];

            const dx = px - _cameraPos.x;
            const dy = py - _cameraPos.y;
            const dz = pz - _cameraPos.z;
            const distSq = dx * dx + dy * dy + dz * dz;

            if (!useWasm) {
                // ⚡ OPTIMIZATION: Bypassed redundant second loop and double distance calculations by updating impostors inline.
                const target = computeTargetLodFactorSq(distSq, cfg);
                const current = smoothed[i];
                const diff = Math.abs(target - current);

                if (diff > 1e-3) {
                    const next = current + (target - current) * blendT;
                    smoothed[i] = next;
                    attrArray[i] = next;
                    accumulateStats(next, cfg);
                    needsUpdate = true;
                } else if (current !== target) {
                    smoothed[i] = target;
                    attrArray[i] = target;
                    accumulateStats(target, cfg);
                    needsUpdate = true;
                } else {
                    accumulateStats(target, cfg);
                }
            }

            // Instances collapsed to zero scale (parked fauna, removed slots) get no billboard.
            if (impostor) {
                const c0 = matrixArray[offset];
                const c1 = matrixArray[offset + 1];
                const c2 = matrixArray[offset + 2];
                if (c0 * c0 + c1 * c1 + c2 * c2 > 1e-8) {
                    const factor = smoothed[i];
                    const alpha = impostorAlphaFromFactor(factor, cfg);
                    if (alpha > 0.001 && factor < 3 && impostorCount < _impostorCapacity && distSq < farCullSq) {
                        const scaleVal = maxScales ? maxScales[i] : 1;
                        const size = scaleVal * cfg.impostorScaleMul;

                        _billboardMatrixFromCamera(camera, px, py, pz, size, size * cfg.impostorAspect);
                        _billboardMatrix.toArray(impostor.instanceMatrix.array, impostorCount * 16);

                        if (impostor.instanceColor && colorArray) {
                            const dst = impostor.instanceColor.array as Float32Array;
                            const srcOff = i * 3;
                            const dstOff = impostorCount * 3;
                            let sr = colorArray[srcOff];
                            let sg = colorArray[srcOff + 1];
                            let sb = colorArray[srcOff + 2];
                            if (seasonRoleOff >= 0) {
                                _impostorTint[0] = sr;
                                _impostorTint[1] = sg;
                                _impostorTint[2] = sb;
                                tintRgbInPlace(
                                    _impostorTint,
                                    0,
                                    seasonRoleCpu,
                                    seasonRoleOff,
                                    seasonFrostCpu,
                                    IMPOSTOR_NORMAL_Y
                                );
                                sr = _impostorTint[0];
                                sg = _impostorTint[1];
                                sb = _impostorTint[2];
                            }
                            dst[dstOff] = sr * (1 - aerialMix) + fogR * aerialMix;
                            dst[dstOff + 1] = sg * (1 - aerialMix) + fogG * aerialMix;
                            dst[dstOff + 2] = sb * (1 - aerialMix) + fogB * aerialMix;
                        }

                        alphaArray![impostorCount] = alpha;
                        impostorCount++;
                    }
                }
            }
        }

        if (needsUpdate) {
            attr.needsUpdate = true;
        }
    }

    if (impostor) {
        impostor.count = impostorCount;
        impostor.instanceMatrix.needsUpdate = true;
        if (impostor.instanceColor) impostor.instanceColor.needsUpdate = true;
        alphaAttr!.needsUpdate = true;
    } else if (_impostorMesh) {
        _impostorMesh.count = 0;
    }
    _stats.impostors = impostorCount;
}

export function refreshFoliageLodMesh(mesh: THREE.InstancedMesh, oldMesh?: THREE.InstancedMesh): void {
    ensureInstanceLodAttribute(mesh);
    const prev = oldMesh ? _meshTracks.get(oldMesh) : _meshTracks.get(mesh);
    const prevScales = oldMesh ? _meshMaxScales.get(oldMesh) : _meshMaxScales.get(mesh);
    const reqCount = mesh.instanceMatrix.count;

    // ⚡ OPTIMIZATION: Bypassed repeated Float32Array allocations by reusing buffers when capacity allows
    let next: Float32Array;
    if (prev && prev.length >= reqCount) {
        next = prev;
    } else {
        const nextCapacity = prev ? Math.max(reqCount, prev.length * 2) : reqCount;
        next = new Float32Array(nextCapacity);
        if (prev) {
            next.set(prev);
        }
    }

    _meshTracks.set(mesh, next);

    let nextScales: Float32Array;
    if (prevScales && prevScales.length >= reqCount) {
        nextScales = prevScales;
    } else {
        const nextCapacity = prevScales ? Math.max(reqCount, prevScales.length * 2) : reqCount;
        nextScales = new Float32Array(nextCapacity);
        if (prevScales) {
            nextScales.set(prevScales);
        }
    }
    precomputeMaxScales(mesh, nextScales);
    _meshMaxScales.set(mesh, nextScales);

    if (oldMesh && oldMesh !== mesh) {
        _meshTracks.delete(oldMesh);
        _meshMaxScales.delete(oldMesh);
    }
}

export function getFoliageLodImpostorMesh(): THREE.InstancedMesh | null {
    return _impostorMesh;
}

export function disposeFoliageBatcherLOD(): void {
    _targets.length = 0;
    _meshTracks.clear();
    _meshMaxScales.clear();
    if (_impostorMesh) {
        safeRemoveAndDispose(foliageGroup as unknown as THREE.Scene, _impostorMesh);
        _impostorMesh = null;
    }
}

// Dev hooks
if (typeof window !== 'undefined') {
    const w = window as unknown as {
        __foliageLodStats?: () => Readonly<FoliageLodStats>;
        __setFoliageLodDebugHighlight?: (enabled: boolean) => void;
    };
    w.__foliageLodStats = getFoliageLodStats;
    w.__setFoliageLodDebugHighlight = setFoliageLodDebugHighlight;
}
