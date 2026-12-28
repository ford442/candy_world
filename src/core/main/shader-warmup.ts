import { printBootSummary, runBootStage } from '../../debug/index.ts';
import { BerryBatcher } from '../../foliage/berries.ts';
import { preloadGameplay } from '../../gameplay/lazy.ts';
import { preloadObjectives } from '../../gameplay/objectives-lazy.ts';
import type { PostFxPipeline } from '../../foliage/post-processing.ts';
import { prepareFoliageImpostors } from '../../systems/batcher-lod.ts';
import { CONFIG } from '../config.ts';
import { initDeferredVisuals } from '../deferred-init.ts';
import { animate } from '../game-loop.ts';
import { isAutomation, isLoopFreezeRequested } from '../platform/run-mode.ts';
import type { MainContext } from './context.ts';
import { renderer } from './exports.ts';

/** Longest the loading screen waits for the lazy gameplay meshes before warming without them. */
const GAMEPLAY_WAIT_MS = 3000;
/** Longest the spawn-view warmup may start new work; the deferred pass does the rest. */
const SPAWN_WARMUP_MS = 20_000;
/** Then the wait for its pipelines. Play may start without the last ones: they pop in, nothing blocks. */
const SPAWN_SETTLE_MS = 5000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The boot warmup in flight or done (it never rejects); null where it was skipped. */
let bootWarmup: Promise<void> | null = null;

async function warmFirstFrame(ctx: MainContext, pipeline: PostFxPipeline): Promise<void> {
    const { loadingScreen } = ctx;
    // Everything the first frames show has to exist now: what is added after
    // the warmup collects its set compiles inside a frame.
    prepareFoliageImpostors();
    BerryBatcher.getInstance();
    await Promise.race([initDeferredVisuals(), wait(GAMEPLAY_WAIT_MS)]);

    const { rehearseFrame } = await import('../../rendering/shader-warmup.ts');
    const { scene, camera } = ctx.sceneInitResult!;
    // World generation has not run yet; warmSpawnView() and
    // runDeferredWarmup() cover the generated world once it exists.
    const stats = await rehearseFrame(renderer, scene, camera, pipeline, {
        includeHidden: true,
        wholeFrame: true,
        onProgress: (done, total) => {
            const pct = 5 + Math.round((done / Math.max(1, total)) * 85);
            loadingScreen.updateProgress(pct, `Warming shaders (${done}/${total})...`);
        },
    });
    console.log(
        `[Startup] Shaders pre-compiled: ${stats.objects} objects in ${stats.chunks} chunk(s), ` +
            `max ${stats.maxChunkMs.toFixed(0)} ms/chunk, ${stats.totalMs.toFixed(0)} ms`
    );
}

/** The pipeline {@link warmSpawnView} is to warm; null where the boot warmup was skipped. */
function spawnWarmupPipeline(ctx: MainContext): PostFxPipeline | null {
    return bootWarmup && window.__bootInstant !== true ? (ctx.postProcessing ?? null) : null;
}

/**
 * Stop drawing (the loop keeps simulating) while the world generates behind the
 * loading screen, so that {@link warmSpawnView} compiles what it adds in slices
 * instead of the frames in between compiling it in blocks. Returns the release.
 */
export function holdView(ctx: MainContext): () => void {
    const pipeline = spawnWarmupPipeline(ctx);
    if (!pipeline) return () => {};
    pipeline.paused = true;
    return () => {
        pipeline.paused = false;
    };
}

/**
 * Compile what the player sees at the spawn, while the loading screen still
 * covers the generated world. Call it with the view held.
 */
export async function warmSpawnView(ctx: MainContext): Promise<void> {
    const pipeline = spawnWarmupPipeline(ctx);
    if (!pipeline) return;

    const { loadingScreen } = ctx;
    const { scene, camera } = ctx.sceneInitResult!;
    try {
        // Two frames of systems settle LOD, culling and batcher uploads.
        await wait(50);
        const { rehearseFrame } = await import('../../rendering/shader-warmup.ts');
        const deadline = performance.now() + SPAWN_WARMUP_MS;
        const stats = await rehearseFrame(renderer, scene, camera, pipeline, {
            inViewOnly: true,
            wholeFrame: true,
            settleMs: SPAWN_SETTLE_MS,
            shouldAbort: () => performance.now() > deadline,
            onProgress: (done, total) =>
                loadingScreen.updateProgress(99, `Warming shaders (${done}/${total})...`),
        });
        console.log(
            `[Startup] Spawn view pre-compiled: ${stats.objects} objects in ${stats.chunks} chunk(s), ` +
                `max ${stats.maxChunkMs.toFixed(0)} ms/chunk, ${stats.totalMs.toFixed(0)} ms` +
                (stats.aborted ? ' (out of time; the rest compiles in play)' : '')
        );
    } catch (err) {
        console.warn('[Warmup] Spawn view compilation error (non-fatal):', err);
    }
}

export function runShaderWarmup(ctx: MainContext): void {
    void (async function warmupAndStartLoop() {
        const { loadingScreen, worldGenerationActive } = ctx;

        await runBootStage('shaderWarmup', async () => {
            if (CONFIG.safeMode || isAutomation()) {
                console.warn('[Startup] safeMode / automation — skipping shader warmup');
                return;
            }
            loadingScreen.startPhase('shader-warmup');
            loadingScreen.updateProgress(5, 'Pre-compiling shaders...');

            if (ctx.postProcessing) {
                const pipeline = ctx.postProcessing;
                // No frame needs repainting between slices: the loop is not running yet.
                pipeline.paused = true;
                bootWarmup = warmFirstFrame(ctx, pipeline)
                    .catch((err: unknown) => {
                        console.warn('[Warmup] Shader compilation error (non-fatal):', err);
                    })
                    .finally(() => {
                        pipeline.paused = false;
                    });
                await bootWarmup;
            }

            loadingScreen.updateProgress(90, 'Finalizing scene...');
            loadingScreen.updateProgress(100, 'Scene ready!');
            loadingScreen.completePhase('shader-warmup');
        });
        // Last stage on the critical boot path; a no-op unless ?halt/?debug/?boot is set.
        printBootSummary();

        try {
            (window as any).__sceneReady = true;
            console.warn('[Startup] __sceneReady set, starting loop');
        } catch (e) {
            console.warn('[Startup] Error setting __sceneReady', e);
        }
        // The only setAnimationLoop call in src/. Players always get it; a harness
        // that needs a still frame asks with ?freezeLoop=1 (#1972: a UA check here
        // left every Mac without frames).
        if (isLoopFreezeRequested()) {
            console.warn('[Startup] ?freezeLoop=1 — not starting the animation loop');
        } else {
            try {
                renderer.setAnimationLoop(animate);
            } catch (e) {
                console.warn('[Startup] setAnimationLoop threw', e);
            }
        }
        void preloadGameplay();
        // After __sceneReady, and never awaited (see objectives-lazy.ts).
        void preloadObjectives();

        if (!worldGenerationActive) {
            loadingScreen.hide();
        }
    })();
}
