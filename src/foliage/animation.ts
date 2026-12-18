// src/foliage/animation.ts

import * as THREE from 'three';
import { isGpuFoliageDefaultPath } from '../compute/gpu-foliage-flag.ts';
import { CONFIG } from '../core/config.ts';
import { asAllocF32, type NativeF32 } from '../utils/native-memory.ts';
import {
    freqToHue,
    isWasmReady,
    wasmSmoothWobble,
    wasmBatchGrowth,
    wasmBatchBloom,
    wasmBatchScaleAnimation,
} from '../utils/wasm-loader.ts';
import { foliageBatcher } from './batcher/index.ts';
import { reactiveMaterials, _foliageReactiveColor } from './foliage-reactivity.ts';
import { spawnImpact } from './impacts.ts';
import { median } from './material-core.ts';
import { FoliageObject, AudioData, FoliageMaterial, ChannelData } from './types.ts';

const foliageNeedsFadeBack = new WeakSet<FoliageMaterial>();
let _dayResetMatCount = 0;

// One scratch block in AS memory for the batch helpers below, malloc'd on first
// use, split into regions. Each region keeps one view, rebuilt only when the
// memory's buffer changes: AS memory can grow (and detach the old buffer)
// during any native call, so callers re-fetch the view after one.
interface ScratchRegion {
    readonly offset: number;
    readonly length: number;
    view: Float32Array | null;
}
const SCRATCH_GROWTH: ScratchRegion = { offset: 0, length: 1024, view: null };
const SCRATCH_BLOOM: ScratchRegion = { offset: 1024, length: 1024, view: null };
const SCRATCH_SCALE: ScratchRegion = { offset: 2048, length: 1024, view: null };
const SCRATCH_WOBBLE: ScratchRegion = { offset: 3072, length: 256, view: null };
const SCRATCH_FLOATS = 3328;
let wasmScratch: NativeF32 | null = null;
let wasmScratchFailed = false;

function scratchBlock(): NativeF32 | null {
    if (!wasmScratch && !wasmScratchFailed && isWasmReady()) {
        wasmScratch = asAllocF32(SCRATCH_FLOATS);
        wasmScratchFailed = !wasmScratch;
    }
    return wasmScratch;
}

/** The region's view on the current memory; the same object until the memory grows. */
function scratchView(region: ScratchRegion): Float32Array | null {
    const block = scratchBlock();
    if (!block) return null;
    const whole = block.view;
    let view = region.view;
    if (view === null || view.buffer !== whole.buffer) {
        view = whole.subarray(region.offset, region.offset + region.length);
        region.view = view;
    }
    return view;
}

function scratchPtr(region: ScratchRegion): number {
    return scratchBlock()!.ptr + region.offset * 4;
}

/** Shared stand-ins for absent optional data; never written. */
const NO_NOTES: readonly number[] = Object.freeze([]);
const NO_MUSHROOM_CFG: Readonly<Record<string, number | undefined>> = Object.freeze({});

/**
 * Growth limits per plant, read every frame a plant grows or shrinks. They
 * are also written to userData (initialScale/maxScale/minScale) as before,
 * but reading a number back from userData boxes a fresh heap number each
 * time (userData objects come in many hidden classes); this class has one
 * shape. Keyed weakly by the userData object, so a plant whose userData is
 * replaced is set up again exactly as the userData flag would have it, and a
 * despawned plant takes its entry with it. Only this module writes the
 * limits after setup.
 */
class GrowthLimits {
    /** `maxScale ?? 1.5`, as the clamp reads it. */
    max = 1.5;
    /** `minScale`, or NaN when unset (a comparison with it is then false, as with undefined). */
    min = NaN;
}
const _growthLimits = new WeakMap<object, GrowthLimits>();

export * from './types.ts';

// ⚡ OPTIMIZATION: Shared scratch variables to prevent GC in hot loops
const _scratchOne = new THREE.Vector3(1, 1, 1);
const _scratchWhite = new THREE.Color(0xffffff);
const _scratchDarkColor = new THREE.Color(); // For applyWetEffect

export function triggerGrowth(plants: FoliageObject[], intensity: number): void {
    let growthDataView = scratchView(SCRATCH_GROWTH);

    // Use WASM batch processing if available and we have enough plants
    if (isWasmReady() && wasmBatchGrowth && growthDataView && plants.length >= 4) {
        const batchSize = Math.min(plants.length, 36); // Max 36 plants per batch (36 * 7 floats = 1008 bytes)
        let dataIdx = 0;

        // Prepare batch data
        for (let i = 0; i < batchSize; i++) {
            const plant = plants[i];

            // Initialize baseline scales if not present
            if (plant.userData.initialScale === undefined) {
                plant.userData.initialScale = plant.scale.x;
            }
            if (!plant.userData.maxScale) {
                const growthFactor = plant.userData.type === 'mushroom' ? 2.5 : 1.5;
                plant.userData.maxScale = plant.userData.initialScale * growthFactor;
            }
            if (!plant.userData.minScale) {
                plant.userData.minScale = plant.userData.initialScale * 0.5;
            }

            // Pack data: [currentScale, initialScale, maxScale, minScale, growthRate, outputScale, changed]
            growthDataView![dataIdx++] = plant.scale.x;
            growthDataView![dataIdx++] = plant.userData.initialScale;
            growthDataView![dataIdx++] = plant.userData.maxScale;
            growthDataView![dataIdx++] = plant.userData.minScale;
            growthDataView![dataIdx++] = intensity * 0.01;
            growthDataView![dataIdx++] = 0; // output placeholder
            growthDataView![dataIdx++] = 0; // changed flag placeholder
        }

        // Call WASM batch function
        wasmBatchGrowth(scratchPtr(SCRATCH_GROWTH), batchSize);
        growthDataView = scratchView(SCRATCH_GROWTH);

        // Apply results
        dataIdx = 0;
        for (let i = 0; i < batchSize; i++) {
            const plant = plants[i];
            const newScale = growthDataView![dataIdx + 5];
            const changed = growthDataView![dataIdx + 6];
            dataIdx += 7;

            if (changed > 0.5) {
                plant.scale.setScalar(newScale);
            }
        }

        // Process remaining plants with JS fallback
        for (let i = batchSize, len = plants.length; i < len; i++) {
            processGrowthJS(plants[i], intensity);
        }
    } else {
        // JS Fallback: Use cached for-loop to avoid closure allocation
        for (let i = 0, len = plants.length; i < len; i++) {
            processGrowthJS(plants[i], intensity);
        }
    }
}

function growthLimitsOf(plant: FoliageObject): GrowthLimits {
    const ud = plant.userData;
    let limits = _growthLimits.get(ud);
    if (limits !== undefined) return limits;

    if (ud._growthLimitsInit === undefined) {
        if (ud.initialScale === undefined) {
            ud.initialScale = plant.scale.x;
        }

        const growthFactor = ud.type === 'mushroom' ? 2.5 : 1.5;
        ud.maxScale = ud.initialScale * growthFactor;
        ud.minScale = ud.initialScale * 0.5;
        ud._growthLimitsInit = true;
    }

    limits = new GrowthLimits();
    limits.max = ud.maxScale ?? 1.5;
    const min = ud.minScale as number | undefined;
    limits.min = min === undefined ? NaN : min;
    _growthLimits.set(ud, limits);
    return limits;
}

/** JS fallback for single plant growth */
function processGrowthJS(plant: FoliageObject, intensity: number): void {
    const limits = growthLimitsOf(plant);

    const currentScale = plant.scale.x;
    const growthRate = intensity * 0.01;
    let nextScale = currentScale + growthRate;

    // Apply Limits
    if (growthRate > 0) {
        if (nextScale > limits.max) nextScale = limits.max;
    } else {
        if (nextScale < limits.min) nextScale = limits.min;
    }

    // Apply scale if changed
    if (Math.abs(nextScale - currentScale) > 0.0001) {
        plant.scale.setScalar(nextScale);
    }
}

export function triggerBloom(flowers: FoliageObject[], intensity: number): void {
    let bloomDataView = scratchView(SCRATCH_BLOOM);

    // Filter flowers first
    const flowerList: FoliageObject[] = [];
    for (let i = 0, len = flowers.length; i < len; i++) {
        const f = flowers[i];
        if (f.userData.type === 'flower' && (f.userData.isFlower || f.userData.type === 'flower')) {
            flowerList.push(f);
        }
    }

    // Use WASM batch processing if available and we have enough flowers
    if (isWasmReady() && wasmBatchBloom && bloomDataView && flowerList.length >= 4) {
        const batchSize = Math.min(flowerList.length, 42); // Max 42 flowers per batch (42 * 6 floats = 1008 bytes)
        let dataIdx = 0;

        // Prepare batch data
        for (let i = 0; i < batchSize; i++) {
            const flower = flowerList[i];

            if (!flower.userData.maxBloom) {
                flower.userData.maxBloom = flower.scale.x * 1.3;
            }

            // Pack data: [currentScale, maxBloom, bloomRate, outputScale, changed, padding]
            bloomDataView![dataIdx++] = flower.scale.x;
            bloomDataView![dataIdx++] = flower.userData.maxBloom;
            bloomDataView![dataIdx++] = intensity * 0.02;
            bloomDataView![dataIdx++] = 0; // output placeholder
            bloomDataView![dataIdx++] = 0; // changed flag placeholder
            bloomDataView![dataIdx++] = 0; // padding
        }

        // Call WASM batch function
        wasmBatchBloom(scratchPtr(SCRATCH_BLOOM), batchSize);
        bloomDataView = scratchView(SCRATCH_BLOOM);

        // Apply results
        dataIdx = 0;
        for (let i = 0; i < batchSize; i++) {
            const flower = flowerList[i];
            const newScale = bloomDataView![dataIdx + 3];
            const changed = bloomDataView![dataIdx + 4];
            dataIdx += 6;

            if (changed > 0.5) {
                flower.scale.setScalar(newScale);
            }
        }

        // Process remaining flowers with JS fallback
        for (let i = batchSize, len = flowerList.length; i < len; i++) {
            processBloomJS(flowerList[i], intensity);
        }
    } else {
        // JS Fallback
        for (let i = 0, len = flowerList.length; i < len; i++) {
            processBloomJS(flowerList[i], intensity);
        }
    }
}

/** JS fallback for single flower bloom */
function processBloomJS(flower: FoliageObject, intensity: number): void {
    if (!flower.userData.maxBloom) {
        flower.userData.maxBloom = flower.scale.x * 1.3;
    }

    if (flower.scale.x < flower.userData.maxBloom) {
        const bloomRate = intensity * 0.02;
        flower.scale.addScalar(bloomRate);
    }
}

function applyWetEffect(material: FoliageMaterial, wetAmount: number): void {
    if (material.userData.dryRoughness === undefined) {
        material.userData.dryRoughness = material.roughness || 0.5;
        material.userData.dryMetalness = material.metalness || 0;
        if (material.color) {
            // ⚡ OPTIMIZATION: Avoid allocating a new color on the fly
            if (!material.userData.dryColor) {
                material.userData.dryColor = new THREE.Color();
            }
            material.userData.dryColor.copy(material.color);
        }
    }

    if (material.roughness !== undefined && material.userData.dryRoughness !== undefined) {
        const targetRoughness = THREE.MathUtils.lerp(
            material.userData.dryRoughness,
            0.2,
            wetAmount
        );
        material.roughness = targetRoughness;
    }

    if (material.metalness !== undefined && material.userData.dryMetalness !== undefined) {
        const targetMetalness = THREE.MathUtils.lerp(
            material.userData.dryMetalness,
            0.15,
            wetAmount
        );
        material.metalness = targetMetalness;
    }

    if (material.color && material.userData.dryColor) {
        // ⚡ OPTIMIZATION: Avoid clone() by using scratch variable
        _scratchDarkColor.copy(material.userData.dryColor).multiplyScalar(1 - wetAmount * 0.3);
        material.color.lerp(_scratchDarkColor, 0.1);
    }
}

export function updateFoliageMaterials(
    audioData: AudioData | null,
    isNight: boolean,
    weatherState: string | null = null,
    weatherIntensity: number = 0
): void {
    if (!audioData) return;

    // Calculate global wetAmount once per frame outside the loop
    let globalWetAmount = 0;
    if (weatherState && weatherIntensity > 0) {
        if (weatherState === 'rain') {
            globalWetAmount = weatherIntensity * 0.5;
        } else if (weatherState === 'storm') {
            globalWetAmount = weatherIntensity * 0.8;
        }
    }

    // ⚡ OPTIMIZATION: We cannot entirely early-out here because materials might need `_needsFadeBack` processed
    // to reset their emissiveness when day breaks. We handle fast-path skips per-material instead.

    const channels = audioData.channelData;
    const hasChannels = channels && channels.length > 0;
    const isGpuPath = isGpuFoliageDefaultPath();

    // ⚡ OPTIMIZATION: Single O(N) loop over reactiveMaterials combining audio and weather reactivity
    const mats = reactiveMaterials as unknown as FoliageMaterial[];
    if (!isNight && !hasChannels && globalWetAmount === 0 && _dayResetMatCount === 0) {
        return;
    }
    for (let i = 0; i < mats.length; i++) {
        const mat = mats[i] as any;
        if (!mat) continue;

        // ⚡ OPTIMIZATION: Skip CPU audio/color lerps for TSL materials
        if (isGpuPath && (mat.colorNode || mat.emissiveNode)) {
            continue;
        }

        // 1. Audio Reactivity (Night/Day)
        if (isNight && hasChannels) {
            if (!foliageNeedsFadeBack.has(mat as FoliageMaterial)) {
                foliageNeedsFadeBack.add(mat as FoliageMaterial);
                _dayResetMatCount++;
            }
            const chIndex = (i % 4) + 1;
            const ch = channels[Math.min(chIndex, channels.length - 1)];

            if (ch && ch.freq > 0) {
                const hue = freqToHue(ch.freq);
                _foliageReactiveColor.setHSL(hue, 1.0, 0.6);

                // Check material type using 'type' string or property presence
                if (mat.isMeshBasicMaterial && mat.color) {
                    mat.color.lerp(_foliageReactiveColor, 0.3);
                } else if (mat.emissive) {
                    mat.emissive.lerp(_foliageReactiveColor, 0.3);
                }
            }
            const intensity = 0.2 + (ch?.volume || 0) + (ch?.trigger || 0) * 2.0;

            if (!mat.isMeshBasicMaterial && mat.emissiveIntensity !== undefined) {
                mat.emissiveIntensity = intensity;
            }
        } else if (!isNight && foliageNeedsFadeBack.has(mat as FoliageMaterial)) {
            // Day mode - reset emissive
            if (mat.emissive) {
                mat.emissive.setHex(0x000000);
                mat.emissiveIntensity = 0;
            }
            if (foliageNeedsFadeBack.has(mat as FoliageMaterial)) {
                foliageNeedsFadeBack.delete(mat as FoliageMaterial);
                _dayResetMatCount--;
            }
        }

        // 2. Weather Reactivity (Wet Effect)
        if (globalWetAmount > 0 && mat.isMaterial) {
            applyWetEffect(mat, globalWetAmount);
        }
    }
}

// @perf-migrate {target: "asc", reason: "hot-loop-math", threshold: "3ms", note: "Iterates over thousands of reactive objects every frame"}
export function animateFoliage(
    foliageObject: FoliageObject,
    time: number,
    audioData: AudioData | null,
    isDay: boolean,
    isDeepNight: boolean = false
): void {
    const type = foliageObject.userData.animationType;

    // --- Per-note flash application (emissive/color) with automatic fade-back ---
    // This logic handles visual color flashes. It needs to run even if physics/motion is batched.
    const reactive = foliageObject.userData.reactiveMeshes;

    // Fast path: skip material updates if no reactive meshes
    if (reactive && reactive.length > 0) {
        for (let i = 0; i < reactive.length; i++) {
            const child = reactive[i];
            const fi = child.userData.flashIntensity || 0;
            const needsFadeBack = child.userData._needsFadeBack;

            // ⚡ OPTIMIZATION: Zero-work early continue for inactive objects to skip property lookups and material iteration
            if (fi <= 0 && !needsFadeBack) continue;

            const decay = child.userData.flashDecay ?? 0.05;

            // ⚡ OPTIMIZATION: Removed Array Allocation [child.material] and repeated isArray checks
            if (child.userData._matCount === undefined) {
                child.userData._isArray = Array.isArray(child.material);
                child.userData._matCount = child.userData._isArray
                    ? (child.material as FoliageMaterial[]).length
                    : child.material
                      ? 1
                      : 0;
            }
            const isArray = child.userData._isArray;
            const materialCount = child.userData._matCount;

            if (fi > 0) {
                const fc = child.userData.flashColor || _scratchWhite;
                for (let m = 0; m < materialCount; m++) {
                    const mat = isArray
                        ? (child.material as FoliageMaterial[])[m]
                        : (child.material as FoliageMaterial);
                    if (!mat) continue;

                    // ⚡ OPTIMIZATION: Cache property access to avoid dynamic lookups
                    const matIsMeshBasicMaterial = (mat as any).isMeshBasicMaterial;
                    let matUserData = mat.userData;
                    if (matUserData === undefined) {
                        matUserData = {};
                        mat.userData = matUserData;
                    }
                    if (matUserData.hasColorNode === undefined) {
                        matUserData.hasColorNode = !!(mat as any).colorNode;
                        matUserData.hasEmissiveNode = !!(mat as any).emissiveNode;
                    }

                    // stronger blend for higher intensity; immediate override when very strong
                    const t = Math.min(1, fi * 1.2) * 0.8;

                    if (matIsMeshBasicMaterial && mat.color) {
                        if (!matUserData.hasColorNode) {
                            if (fi > 0.7) mat.color.copy(fc);
                            else mat.color.lerp(fc, t);
                        }
                    } else if (mat.emissive) {
                        if (!matUserData.hasEmissiveNode) {
                            if (fi > 0.7) mat.emissive.copy(fc);
                            else mat.emissive.lerp(fc, t);
                            // ensure visible intensity (min floor) scaled by global flashScale
                            mat.emissiveIntensity = Math.max(
                                0.2,
                                fi * ((CONFIG as any).flashScale || 2.0)
                            );
                        }
                    }
                }

                // decay flash intensity
                child.userData.flashIntensity = Math.max(0, fi - decay);
                if (child.userData.flashIntensity === 0) {
                    // keep base colors in place and allow fade-back logic to run next frame
                    // ⚡ OPTIMIZATION: Do not use 'delete' on object properties as it de-optimizes the V8 hidden class and causes GC.
                    // Setting to undefined or 0 is preferable. In this case, flashIntensity = 0 effectively disables it.
                    child.userData.flashDecay = 0;
                    child.userData._needsFadeBack = true; // Mark this specific child for fade-back
                }
            } else if (child.userData._needsFadeBack) {
                // No active flash: smoothly fade materials back to their stored base colors/emissives
                const fadeT = (CONFIG as any).reactivity?.fadeSpeed ?? 0.06;
                const snapThreshold = (CONFIG as any).reactivity?.fadeSnapThreshold ?? 0.06;
                const snapThresholdSq = snapThreshold * snapThreshold; // Avoid sqrt in distance check
                let allFadedBack = true;

                for (let m = 0; m < materialCount; m++) {
                    const mat = isArray
                        ? (child.material as FoliageMaterial[])[m]
                        : (child.material as FoliageMaterial);
                    if (!mat) continue;

                    // ⚡ OPTIMIZATION: Cache property access to avoid dynamic lookups
                    const matIsMeshBasicMaterial = (mat as any).isMeshBasicMaterial;
                    let matUserData = mat.userData;
                    if (matUserData === undefined) {
                        matUserData = {};
                        mat.userData = matUserData;
                    }
                    if (matUserData.hasColorNode === undefined) {
                        matUserData.hasColorNode = !!(mat as any).colorNode;
                        matUserData.hasEmissiveNode = !!(mat as any).emissiveNode;
                    }

                    if (matIsMeshBasicMaterial) {
                        if (!matUserData.hasColorNode && matUserData.baseColor && mat.color) {
                            // ⚡ OPTIMIZATION: Inline color distance check to avoid method-call overhead
                            const c = mat.color;
                            const b = matUserData.baseColor;
                            const dr = c.r - b.r;
                            const dg = c.g - b.g;
                            const db = c.b - b.b;
                            const distSq = dr * dr + dg * dg + db * db;
                            if (distSq > snapThresholdSq) {
                                mat.color.lerp(matUserData.baseColor, fadeT);
                                allFadedBack = false;
                            } else {
                                mat.color.copy(matUserData.baseColor);
                            }
                        }
                    } else if (mat.emissive) {
                        if (!matUserData.hasEmissiveNode) {
                            if (matUserData.baseEmissive) {
                                mat.emissive.lerp(matUserData.baseEmissive, fadeT);
                            }
                            // lerp emissiveIntensity back toward 0
                            const current = mat.emissiveIntensity || 0;
                            if (current > snapThreshold) {
                                mat.emissiveIntensity = THREE.MathUtils.lerp(current, 0, fadeT);
                                allFadedBack = false;
                            } else {
                                // If intensity is very low, snap back to base to avoid residual tint
                                if (matUserData.baseEmissive) {
                                    mat.emissive.copy(matUserData.baseEmissive);
                                }
                                mat.emissiveIntensity = 0;
                            }
                        }
                    }
                }

                // Clear fade back flag when all materials have returned to base
                if (allFadedBack) {
                    child.userData._needsFadeBack = false;
                }
            }
        }
    }

    // --- Mushroom Night Glow Animation (Bioluminescence) ---
    // Animate the glow light intensity for mushrooms with bioluminescence
    if (foliageObject.userData.glowLight && foliageObject.userData.isBioluminescent) {
        const light = foliageObject.userData.glowLight;
        const baseIntensity = light.userData.baseIntensity || 0.8;

        // If there was a recent flash (from note trigger), decay back to base
        if (light.intensity > baseIntensity * 1.2) {
            light.intensity = THREE.MathUtils.lerp(light.intensity, baseIntensity, 0.08);
        } else {
            // Normal gentle pulsing when idle (at night)
            const pulseSpeed = 2.0 + (foliageObject.userData.animationOffset || 0) * 0.3;
            const pulse = Math.sin(time * pulseSpeed) * 0.2 + 1.0; // 0.8 to 1.2
            light.intensity = baseIntensity * pulse;
        }
    }

    // --- Mushroom Scale Animation (from note bounce) ---
    // Animate scale back to base after note trigger (replaces setTimeout)
    if (foliageObject.userData.scaleAnimStart) {
        const elapsed = Date.now() - foliageObject.userData.scaleAnimStart;
        const duration = foliageObject.userData.scaleAnimTime || 0.08;
        const t = Math.min(1.0, elapsed / (duration * 1000));

        let scaleAnimDataView = scratchView(SCRATCH_SCALE);

        if (isWasmReady() && wasmBatchScaleAnimation && scaleAnimDataView && t < 1.0) {
            // Use WASM for scale animation calculation
            const target = foliageObject.userData.scaleTarget || 1.0;
            const lerpFactor = t * 0.5;

            // Pack data: [curX, curY, curZ, target, lerpT, ...output]
            scaleAnimDataView[0] = foliageObject.scale.x;
            scaleAnimDataView[1] = foliageObject.scale.y;
            scaleAnimDataView[2] = foliageObject.scale.z;
            scaleAnimDataView[3] = target;
            scaleAnimDataView[4] = lerpFactor;

            // Call WASM function
            wasmBatchScaleAnimation(scratchPtr(SCRATCH_SCALE), 1);
            scaleAnimDataView = scratchView(SCRATCH_SCALE)!;

            // Apply results
            foliageObject.scale.x = scaleAnimDataView[5];
            foliageObject.scale.y = scaleAnimDataView[6];
            foliageObject.scale.z = scaleAnimDataView[7];

            // Check if completed
            if (scaleAnimDataView[8] > 0.5) {
                foliageObject.scale.setScalar(target);
                foliageObject.userData.scaleAnimStart = undefined;
                foliageObject.userData.scaleTarget = undefined;
                foliageObject.userData.scaleAnimTime = undefined;
            }
        } else if (t < 1.0) {
            const target = foliageObject.userData.scaleTarget || 1.0;
            // Lerp each axis independently to handle non-uniform squash/stretch smoothly
            // (e.g. restoring aspect ratio from flattened state)
            foliageObject.scale.x = THREE.MathUtils.lerp(foliageObject.scale.x, target, t * 0.5);
            foliageObject.scale.y = THREE.MathUtils.lerp(foliageObject.scale.y, target, t * 0.5);
            foliageObject.scale.z = THREE.MathUtils.lerp(foliageObject.scale.z, target, t * 0.5);
        } else {
            // Animation complete
            foliageObject.scale.setScalar(foliageObject.userData.scaleTarget || 1.0);
            foliageObject.userData.scaleAnimStart = undefined;
            foliageObject.userData.scaleTarget = undefined;
            foliageObject.userData.scaleAnimTime = undefined;
        }
    }

    // --- Mushroom wobble smoothing (median + lerp) ---
    if (foliageObject.userData.type === 'mushroom') {
        const buf: readonly number[] = foliageObject.userData.noteBuffer || NO_NOTES;

        // Use WASM if available and buffer has data
        const wobbleBufferView =
            buf.length > 0 && isWasmReady() && wasmSmoothWobble ? scratchView(SCRATCH_WOBBLE) : null;
        if (wobbleBufferView) {
            // Copy buffer to WASM memory (max 64 floats = 256 bytes)
            const bufferSize = Math.min(buf.length, 64);
            for (let i = 0; i < bufferSize; i++) {
                wobbleBufferView![i] = buf[i];
            }

            const cfg = (CONFIG as any).reactivity?.mushroom || NO_MUSHROOM_CFG;
            const currentWobble = foliageObject.userData.wobbleCurrent || 0;

            // Call WASM smoothWobble function
            const newWobble = wasmSmoothWobble!(
                scratchPtr(SCRATCH_WOBBLE), // wobbleBuffer location
                bufferSize,
                currentWobble,
                cfg.scale || 1.0,
                cfg.maxAmplitude ?? 1.0,
                cfg.minThreshold ?? 0.01,
                cfg.smoothingRate || 8
            );

            foliageObject.userData.wobbleCurrent = newWobble;
        } else {
            // JS Fallback
            const medianVel = median(buf as number[]);
            const cfg = (CONFIG as any).reactivity?.mushroom || NO_MUSHROOM_CFG;
            const scale = cfg.scale || 1.0;
            const target = Math.min(
                cfg.maxAmplitude ?? 1.0,
                Math.max(cfg.minThreshold ?? 0.01, medianVel * scale)
            );
            const cur = foliageObject.userData.wobbleCurrent || 0;
            const lerpT = Math.min(0.25, (cfg.smoothingRate || 8) * 0.02);
            foliageObject.userData.wobbleCurrent = THREE.MathUtils.lerp(cur, target, lerpT);
        }
    }

    let kick = 0,
        groove = 0,
        beatPhase = 0,
        leadVol = 0;
    if (audioData) {
        kick = audioData.kickTrigger || 0;
        groove = audioData.grooveAmount || 0;
        beatPhase = audioData.beatPhase || 0;
        leadVol = audioData.channelData?.[2]?.volume || 0;
    }

    const isActive = !isDay;
    const intensity = isActive ? 1.0 + groove * 5.0 : 0.2;
    const animTime = time + beatPhase;

    // --- WASM Batching Integration ---
    // ⚡ OPTIMIZATION: Try to queue deeply batched animation first
    // If queued, we skip the CPU transform logic below.
    // NOTE: Material Flash logic (above) still runs because TSL doesn't handle that yet for all types.
    if (
        foliageObject.userData.animationType &&
        foliageBatcher.queue(
            foliageObject,
            foliageObject.userData.animationType,
            intensity,
            animTime,
            kick
        )
    ) {
        return; // Handled by batcher
    }

    // --- Fallback JS Logic ---
    // Note: Types handled by FoliageBatcher (sway, bounce, wobble, fiberWhip, etc.)
    // are skipped if the batcher successfully queued them.
    // The logic below handles types NOT yet migrated or if the batcher is full.

    // Read only here: reading a number from userData boxes a heap number, and
    // objects the batcher took above never use it.
    const offset = foliageObject.userData.animationOffset || 0;

    if (isDeepNight) {
        const isNightFlower =
            foliageObject.userData.type === 'flower' &&
            foliageObject.userData.animationType === 'glowPulse';

        if (!isNightFlower) {
            const sleepSpeed = 0.5;
            const sleepAmount = 0.02;
            const shiver = Math.sin(time * sleepSpeed + offset) * sleepAmount;

            foliageObject.rotation.z = shiver;
            foliageObject.rotation.x = shiver * 0.5;
            return;
        }
    }

    // @perf-migrate {target: "cpp", reason: "hot-loop", threshold: "1-2ms"}
    // Migrated to C++: batchShiver_c() in emscripten/animation_batch.cpp
    if (type === 'shiver') {
        const shiver = Math.sin(animTime * 20 + offset) * 0.05 * intensity;
        foliageObject.rotation.z = shiver;
        foliageObject.rotation.x = shiver * 0.5;
    }
    // @perf-migrate {target: "cpp", reason: "hot-loop", threshold: "1-2ms"}
    // Migrated to C++: batchSpring_c() in emscripten/animation_batch.cpp
    else if (type === 'spring') {
        const springTime = animTime * 5 + offset;
        foliageObject.scale.y = 1.0 + Math.sin(springTime) * 0.1 * intensity;
        foliageObject.scale.x = 1.0 - Math.sin(springTime) * 0.05 * intensity;
        foliageObject.scale.z = 1.0 - Math.sin(springTime) * 0.05 * intensity;
    } else if (type === 'vineSway') {
        foliageObject.rotation.z = Math.sin(time * 1.5 + offset) * 0.2 * intensity;
        foliageObject.rotation.x = Math.cos(time * 1.2 + offset) * 0.1 * intensity;
    }
    // @perf-migrate {target: "cpp", reason: "hot-loop", threshold: "1-2ms"}
    // Migrated to C++: batchFloat_c() in emscripten/animation_batch.cpp
    else if (type === 'float') {
        const y = foliageObject.userData.originalY ?? foliageObject.position.y;
        foliageObject.userData.originalY = y;
        foliageObject.position.y = y + Math.sin(time * 2 + offset) * 0.5 * intensity;
    } else if (type === 'spin') {
        foliageObject.rotation.y += 0.01 * intensity;
    } else if (type === 'glowPulse') {
        const y = foliageObject.userData.originalY ?? foliageObject.position.y;
        foliageObject.userData.originalY = y;
        foliageObject.position.y = y + Math.sin(time * 2 + offset) * 0.1;
    } else if (type === 'rain') {
        let rainChild: THREE.Points | null = null;
        for (let i = 0; i < foliageObject.children.length; i++) {
            if (foliageObject.children[i].type === 'Points') {
                rainChild = foliageObject.children[i] as THREE.Points;
                break;
            }
        }
        if (rainChild && rainChild.geometry && rainChild.geometry.attributes.position) {
            const positions = rainChild.geometry.attributes.position.array as Float32Array;
            for (let i = 0; i < positions.length; i += 3) {
                positions[i + 1] -= 0.1;
                if (positions[i + 1] < -6) positions[i + 1] = 0;
            }
            rainChild.geometry.attributes.position.needsUpdate = true;
        }
        const y = foliageObject.userData.originalY ?? foliageObject.position.y;
        foliageObject.userData.originalY = y;
        foliageObject.position.y = y + Math.sin(time * 0.3 + offset) * 0.2;
    }
    // @perf-migrate {target: "cpp", reason: "hot-loop", threshold: "1-2ms"}
    // Migrated to C++: batchCloudBob_c() in emscripten/animation_batch.cpp
    else if (type === 'cloudBob') {
        const y = foliageObject.userData.originalY ?? foliageObject.position.y;
        foliageObject.userData.originalY = y;
        foliageObject.position.y = y + Math.sin(time * 0.5 + offset) * 0.3;
        foliageObject.rotation.y = Math.sin(time * 0.2 + offset * 0.5) * 0.05;
    } else if (type === 'geyserErupt') {
        const plume = foliageObject.userData.plume;
        const plumeLight = foliageObject.userData.plumeLight;
        const coreMat = foliageObject.userData.coreMaterial;
        const maxHeight = foliageObject.userData.maxHeight || 5.0;

        const kickThreshold = 0.3;
        let eruptionStrength = foliageObject.userData.eruptionStrength || 0;

        // Charge Logic (from Rainbow Blaster)
        const charge = foliageObject.userData.chargeLevel || 0;
        if (charge > 0) {
            foliageObject.userData.chargeLevel = Math.max(0, charge - 0.01);
        }
        const chargeBoost = 1.0 + charge; // Multiplier

        if (kick > kickThreshold) {
            eruptionStrength = Math.min(1.0, eruptionStrength + kick * 0.5 * chargeBoost);
        } else {
            eruptionStrength = Math.max(0, eruptionStrength - 0.03);
        }
        foliageObject.userData.eruptionStrength = eruptionStrength;

        if (plume) {
            if (plume) plume.visible = eruptionStrength > 0.05;

            // ⚡ OPTIMIZATION: Plume position logic replaced by TSL in environment.ts
            if (foliageObject.userData.uEruptionStrength) {
                foliageObject.userData.uEruptionStrength.value = eruptionStrength;
            }

            if ((plume.material as any).opacity !== undefined) {
                (plume.material as any).opacity = 0.5 + eruptionStrength * 0.5;
            }
        }

        if (plumeLight) {
            plumeLight.intensity = eruptionStrength * 2.0;
            plumeLight.position.y = 1 + eruptionStrength * maxHeight * 0.3;
        }

        if (coreMat) {
            coreMat.emissiveIntensity =
                0.3 + eruptionStrength * 1.5 + Math.sin(time * 20) * 0.2 * eruptionStrength;
        }
    } else if (type === 'retriggerPulse') {
        // Retrigger Mushroom Animation - creates stutter/glitch visual effects
        const cap = foliageObject.userData.cap;
        const capMat = foliageObject.userData.capMaterial;
        const rings = foliageObject.userData.rings;
        const particles = foliageObject.userData.particles;
        const light = foliageObject.userData.light;
        const stemHeight = foliageObject.userData.stemHeight || 0.4;
        const retriggerSpeed = foliageObject.userData.retriggerSpeed || 4;

        // Trigger retrigger effect on kick (bass hits)
        const kickThreshold = 0.25;
        let retriggerIntensity = foliageObject.userData.retriggerIntensity || 0;

        if (kick > kickThreshold) {
            retriggerIntensity = Math.min(1.0, retriggerIntensity + kick * 0.8);
            foliageObject.userData.retriggerActive = true;

            // Trigger callback if set (for audio system integration)
            if (foliageObject.userData.onRetrigger && retriggerIntensity > 0.5) {
                foliageObject.userData.onRetrigger(retriggerSpeed, retriggerIntensity);
            }
        } else {
            retriggerIntensity = Math.max(0, retriggerIntensity - 0.05);
            if (retriggerIntensity < 0.1) {
                foliageObject.userData.retriggerActive = false;
            }
        }
        foliageObject.userData.retriggerIntensity = retriggerIntensity;

        // Retrigger phase (creates the "stutter" timing)
        const phase = (time * retriggerSpeed * 10) % 1.0;
        foliageObject.userData.retriggerPhase = phase;

        // Cap animation - quick scale pulses during retrigger
        if (cap && retriggerIntensity > 0) {
            const stutterPulse = phase < 0.5 ? 1.0 : 0.8;
            const scaleMultiplier = 1.0 + (stutterPulse - 1.0) * retriggerIntensity * 0.3;
            cap.scale.setScalar(scaleMultiplier);
        } else if (cap) {
            cap.scale.setScalar(1.0);
        }

        // Ring animation - sequential flashes
        if (rings && rings.length > 0) {
            for (let i = 0; i < rings.length; i++) {
                const ring = rings[i];
                const ringPhase = (phase + i / rings.length) % 1.0;
                const ringActive = ringPhase < 0.3 && retriggerIntensity > 0.2;

                // Vertical jitter
                const baseY = ring.userData.baseY || stemHeight;
                ring.position.y = baseY + (ringActive ? 0.02 * retriggerIntensity : 0);

                // Material intensity
                if (ring.material && ring.material.emissiveIntensity !== undefined) {
                    ring.material.emissiveIntensity = ringActive ? 0.8 * retriggerIntensity : 0.1;
                }
            }
        }

        // Particles - visible and jittering during retrigger
        if (particles) {
            particles.visible = retriggerIntensity > 0.3;

            // ⚡ OPTIMIZATION: Early return/continue for hidden particles to avoid array modification overhead
            if (particles.visible) {
                if (particles.geometry.attributes.position) {
                    const positions = particles.geometry.attributes.position.array as Float32Array;
                    for (let i = 0; i < positions.length / 3; i++) {
                        // Random jitter based on retrigger phase
                        if (phase < 0.2) {
                            positions[i * 3] += (Math.random() - 0.5) * 0.02 * retriggerIntensity;
                            positions[i * 3 + 2] +=
                                (Math.random() - 0.5) * 0.02 * retriggerIntensity;
                        }
                    }
                    particles.geometry.attributes.position.needsUpdate = true;
                }

                if (particles.material && (particles.material as any).opacity !== undefined) {
                    (particles.material as any).opacity = 0.3 + retriggerIntensity * 0.5;
                }
            }
        }

        // Light - flashes with retrigger
        if (light) {
            const lightPulse = phase < 0.3 ? 1.0 : 0.2;
            light.intensity = lightPulse * retriggerIntensity * 1.5;
        }

        // Cap material glow
        if (capMat && capMat.emissiveIntensity !== undefined) {
            capMat.emissiveIntensity = 0.2 + retriggerIntensity * 0.8 * (phase < 0.3 ? 1.0 : 0.5);
        }

        // Subtle wobble
        foliageObject.rotation.z = Math.sin(time * 3 + offset) * 0.02 * (1 + retriggerIntensity);
    } else if (type === 'instrumentShrine') {
        // --- Instrument Shrine Logic ---
        const targetID = foliageObject.userData.instrumentID;
        const orb = foliageObject.userData.orb;
        const orbMat = foliageObject.userData.orbMat;
        const isSolved = foliageObject.userData.isSolved;

        let isActive = false;
        let matchedVolume = 0;

        // Check audio channels for matching instrument
        if (audioData && audioData.channelData) {
            // Bassline is typically on channel 1 in our 4-channel MODs (0=Drums, 1=Bass, 2=Melody, 3=Chords)
            // We check channel 1 specifically to match the "bassline instrument IDs" puzzle requirement.
            const bassChannel = audioData.channelData[1];
            if (
                bassChannel &&
                bassChannel.instrument === targetID &&
                (bassChannel.volume || 0) > 0.05
            ) {
                isActive = true;
                matchedVolume = bassChannel.volume || 0;
            }
        }

        // Update State
        foliageObject.userData.isActive = isActive;

        // Update Text
        if (!isSolved) {
            if (isActive) {
                foliageObject.userData.interactionText = 'Activate Shrine';
            } else {
                // Reset text if it was previously active but the bassline stopped
                foliageObject.userData.interactionText = `Tune Shrine (Current: ${targetID})`;
            }
        } else {
            foliageObject.userData.interactionText = 'Shrine Activated';
        }

        // Animation
        const baseY = foliageObject.userData.originalY ?? foliageObject.position.y;
        foliageObject.userData.originalY = baseY;

        if (isSolved) {
            // Solved: Steady, glorious float
            foliageObject.position.y = baseY + Math.sin(time * 1.0 + offset) * 0.2;
            foliageObject.rotation.y += 0.01; // Slow spin

            // Orb: Gold Pulse
            if (orb) {
                orb.position.y = 3.5 + Math.sin(time * 2.0) * 0.5;
                orb.scale.setScalar(0.8);
            }
            if (orbMat) {
                orbMat.emissiveIntensity = 2.0 + Math.sin(time * 3.0) * 0.5;
                // Color set to Gold in onInteract
            }
        } else if (isActive) {
            // Active: Excited, fast float/pulse
            foliageObject.position.y = baseY + Math.sin(time * 5.0) * 0.5; // Fast bob
            foliageObject.rotation.y += 0.05 + matchedVolume * 0.1; // Fast spin

            if (orb) {
                orb.scale.setScalar(0.5 + Math.sin(time * 10.0) * 0.2);
            }
            if (orbMat) {
                orbMat.emissiveIntensity = 1.0 + matchedVolume * 2.0; // Bright flash
                // Color white/default
                orbMat.emissive.setHex(0xffffff);
            }
        } else {
            // Dormant: Slow float
            foliageObject.position.y = baseY + Math.sin(time * 0.5 + offset) * 0.1;
            foliageObject.rotation.y = Math.sin(time * 0.2 + offset) * 0.1; // Gentle sway

            if (orb) {
                orb.scale.setScalar(0.5);
            }
            if (orbMat) {
                orbMat.emissiveIntensity = 0.2;
                orbMat.emissive.setHex(0x444444); // Dim
            }
        }
    }
}
