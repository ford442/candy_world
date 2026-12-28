/**
 * What each quality-governor level does: one small adapter per lever, each the
 * only writer of its setting while the governor runs. Level 0 is what the game
 * does without a governor, and no level recompiles a material.
 *
 * The things acted on are passed in (`quality-governor-runtime.ts` passes the
 * real ones), so the tables are tested in Node. Order matches `Lever`.
 */

export const SCENE_SCALES: readonly number[] = [1, 0.9, 0.8, 0.7, 0.6];
/** Coarser than the scene pass: a pixel-ratio change resizes the canvas. */
export const PIXEL_RATIO_SCALES: readonly number[] = [1, 0.85, 0.7];
/** Far shadow cascades (or the single map) redraw every Nth frame. */
export const SHADOW_INTERVALS: readonly number[] = [1, 2, 3, 4];
export const LOD_DISTANCE_SCALES: readonly number[] = [1, 0.75, 0.55];
export const PARTICLE_DENSITIES: readonly number[] = [1, 0.66, 0.4];
/** Share of the background processor's own per-callback budget. */
export const STREAMING_SHARES: readonly number[] = [1, 0.6, 0.4];

export interface LeverTargets {
    /** Scene-pass scale where the post graph has dynamic resolution, else null. */
    setSceneScale: ((scale: number) => void) | null;
    setPixelRatioScale(scale: number): void;
    /** False when nothing casts shadows. */
    shadows: boolean;
    setShadowInterval(frames: number): void;
    setLodDistanceScale(scale: number): void;
    setParticleDensity(density: number): void;
    streamingBudgetMs: number;
    setStreamingBudgetMs(ms: number): void;
    streamingQueued(): number;
}

export interface QualityLever {
    /** Highest level; 0 when this device cannot use the lever. */
    readonly maxLevel: number;
    apply(level: number): void;
    /** True while a step down would change nothing. */
    blocked?(): boolean;
}

function tableLever(table: readonly number[], set: (value: number) => void): QualityLever {
    return { maxLevel: table.length - 1, apply: (level) => set(table[level]) };
}

export function createQualityLevers(targets: LeverTargets): QualityLever[] {
    const sceneScale = targets.setSceneScale;
    const resolution = sceneScale
        ? tableLever(SCENE_SCALES, sceneScale)
        : tableLever(PIXEL_RATIO_SCALES, (scale) => targets.setPixelRatioScale(scale));

    const shadows: QualityLever = targets.shadows
        ? tableLever(SHADOW_INTERVALS, (frames) => targets.setShadowInterval(frames))
        : { maxLevel: 0, apply: () => {} };

    const lod = tableLever(LOD_DISTANCE_SCALES, (scale) => targets.setLodDistanceScale(scale));
    const particles = tableLever(PARTICLE_DENSITIES, (density) =>
        targets.setParticleDensity(density)
    );
    const streaming: QualityLever = {
        ...tableLever(STREAMING_SHARES, (share) =>
            targets.setStreamingBudgetMs(targets.streamingBudgetMs * share)
        ),
        blocked: () => targets.streamingQueued() === 0,
    };

    return [resolution, shadows, lod, particles, streaming];
}
