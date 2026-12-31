/**
 * The running quality governor: gathers one sample per frame, steps the
 * controller (`quality-governor.ts`) and applies levels to the real levers
 * (`quality-levers.ts`). Loaded lazily by `quality-governor-lazy.ts`.
 */

import { postProcessingRef, rendererRef, sunLightRef } from '../core/game-loop-core.ts';
import { isPlayLocked } from '../core/input/input/touch-session.ts';
import type { PostFxPipeline } from '../foliage/post-processing.ts';
import { setFoliageLodDistanceScale } from '../systems/batcher-lod.ts';
import { isBuildModeActive } from '../systems/build-mode-state.ts';
import { setParticleDensity } from '../systems/performance-budget/systems-budget.ts';
import { isPhotoModeActive } from '../systems/photo-mode/lazy.ts';
import { getLoadingScreen } from '../ui/loading-screen-progress.ts';
import { globalBackgroundProcessor } from '../utils/background-processor.ts';
import { log } from '../utils/log.ts';
import {
    createGovernorState,
    defaultGovernorConfig,
    governorTargetMs,
    Lever,
    LEVER_COUNT,
    LEVER_NAMES,
    step,
    type GovernorSample,
    type LeverName,
} from './quality-governor.ts';
import { createQualityLevers } from './quality-levers.ts';
import { setShadowRefreshInterval } from './shadow-refresh.ts';
import { setPixelRatioScale } from './viewport.ts';

/** A GPU time older than this no longer describes the frame. */
const GPU_STALE_MS = 2000;

export interface GovernorRuntime {
    beginFrame(now: number): void;
    endFrame(now: number): void;
    gpuFrame(ms: number): void;
    setEnabled(enabled: boolean): void;
    /** Two lines for the `?debug=1` overlay. */
    describe(): string;
    /** Pin a lever for testing; `release()` hands control back. */
    force(lever: LeverName, level: number): void;
    release(): void;
    readonly enabled: boolean;
    /** Shader programs the renderer holds: no level change may add to it. */
    readonly programs: number;
    readonly state: ReturnType<typeof createGovernorState>;
}

declare global {
    interface Window {
        __qualityGovernor?: GovernorRuntime;
    }
}

export function createGovernorRuntime(options: {
    refreshMs: number;
    enabled: boolean;
}): GovernorRuntime {
    const pipeline = postProcessingRef as PostFxPipeline | null;
    const renderer = rendererRef as {
        shadowMap: { enabled: boolean };
        info: { memory: { programs: number } };
    } | null;
    const levers = createQualityLevers({
        // Taking it stops the pipeline's own controller.
        setSceneScale: pipeline?.takeResolutionControl?.() ?? null,
        setPixelRatioScale,
        shadows: renderer?.shadowMap.enabled === true && sunLightRef?.castShadow === true,
        setShadowInterval: setShadowRefreshInterval,
        setLodDistanceScale: setFoliageLodDistanceScale,
        setParticleDensity,
        streamingBudgetMs: globalBackgroundProcessor.frameBudgetMs,
        setStreamingBudgetMs: (ms) => globalBackgroundProcessor.setFrameBudgetMs(ms),
        streamingQueued: () => globalBackgroundProcessor.queueLength,
    });
    const maxLevels = levers.map((lever) => lever.maxLevel);
    const config = defaultGovernorConfig();

    const fresh = (refreshMs: number) => {
        const next = createGovernorState(maxLevels);
        next.refreshMs = refreshMs;
        return next;
    };
    let state = fresh(options.refreshMs);
    let enabled = options.enabled;

    const applied = new Int8Array(LEVER_COUNT);
    const fullQuality = new Int8Array(LEVER_COUNT);
    let forced: Int8Array | null = null;
    // Level 0 everywhere, whatever dynamic resolution had reached before this.
    for (let i = 0; i < LEVER_COUNT; i++) levers[i].apply(0);

    function applyLevels(): void {
        // Frame rate is beside the point for a still: photo mode shows the
        // player's chosen graphics level, and play gets the steps back.
        const wanted = forced ?? (isPhotoModeActive() ? fullQuality : state.levels);
        for (let i = 0; i < LEVER_COUNT; i++) {
            if (wanted[i] === applied[i]) continue;
            applied[i] = wanted[i];
            levers[i].apply(applied[i]);
        }
    }

    // Reused every frame.
    const sample: GovernorSample = {
        intervalMs: 0,
        cpuMs: 0,
        gpuMs: -1,
        suspended: false,
        blocked: 0,
    };
    let beganAt = 0;
    let frameCpuMs = 0;
    let gpuMs = -1;
    let gpuAt = 0;

    /** Frames that say nothing about play. */
    function suspended(): boolean {
        return (
            document.hidden ||
            !isPlayLocked() ||
            isPhotoModeActive() ||
            isBuildModeActive() ||
            getLoadingScreen()?.getVisible() === true
        );
    }

    const runtime: GovernorRuntime = {
        beginFrame(now) {
            const intervalMs = beganAt > 0 ? now - beganAt : 0;
            beganAt = now;
            const cpuMs = frameCpuMs + globalBackgroundProcessor.consumeBusyMs();
            if (enabled) {
                sample.intervalMs = intervalMs;
                sample.cpuMs = cpuMs;
                sample.gpuMs = now - gpuAt < GPU_STALE_MS ? gpuMs : -1;
                sample.suspended = suspended();
                sample.blocked = levers[Lever.streaming].blocked?.() ? 1 << Lever.streaming : 0;
                step(state, sample, config);
            }
            applyLevels();
        },
        endFrame(now) {
            frameCpuMs = now - beganAt;
        },
        gpuFrame(ms) {
            gpuMs = ms;
            gpuAt = performance.now();
        },
        setEnabled(on) {
            if (on === enabled) return;
            enabled = on;
            state = fresh(state.refreshMs);
            applyLevels();
        },
        describe() {
            const levels = LEVER_NAMES.map(
                (name, i) => `${name} ${applied[i]}/${maxLevels[i]}`
            ).join('  ');
            const ago = ((state.clockMs - state.lastChangeMs) / 1000).toFixed(0);
            const last =
                state.lastAction === 'none'
                    ? 'none'
                    : `${state.lastAction}${state.lastLever < 0 ? '' : ` ${LEVER_NAMES[state.lastLever]}`}, ${ago} s ago`;
            const mode = !enabled ? 'off' : forced ? 'forced' : 'on';
            return (
                `Quality governor: ${mode}  limit ${state.limit}  ` +
                `p75 ${state.intervalMs.toFixed(1)} ms (cpu ${state.cpuMs.toFixed(1)}, ` +
                `gpu ${state.gpuMs < 0 ? 'n/a' : state.gpuMs.toFixed(1)}) ` +
                `target ${governorTargetMs(state, config).toFixed(1)}\n` +
                `${levels}\nlast change: ${last}`
            );
        },
        force(lever, level) {
            const index = LEVER_NAMES.indexOf(lever);
            if (index < 0) return;
            forced ??= Int8Array.from(applied);
            forced[index] = Math.max(0, Math.min(maxLevels[index], Math.floor(level)));
            applyLevels();
        },
        release() {
            forced = null;
            applyLevels();
        },
        get enabled() {
            return enabled;
        },
        get programs() {
            return renderer?.info.memory.programs ?? 0;
        },
        get state() {
            return state;
        },
    };

    window.__qualityGovernor = runtime;
    log.info(
        'QualityGovernor',
        `${enabled ? 'on' : 'off (player setting)'}: ` +
            LEVER_NAMES.map((name, i) => `${name} 0–${maxLevels[i]}`).join(', ')
    );
    return runtime;
}
