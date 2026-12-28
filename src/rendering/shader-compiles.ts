/**
 * How many shader programs the GPU compiled, and when.
 *
 * `window.__shaderCompiles` counts WebGL2 program links, or WebGPU
 * `createRenderPipeline()` / `createRenderPipelineAsync()` calls, by when they
 * happened: before the first frame (`warmup`), inside it (`firstFrame`), or
 * later (`play`). The warmup (`rendering/shader-warmup.ts`) exists to keep the
 * last two low. Counts, unlike times, do not depend on how fast the GPU is, so
 * tests can assert them (docs/PERF_BUDGETS.md, "CI policy").
 *
 * Leaf module (no imports): it ships in the `render-runtime` chunk.
 */

export interface ShaderCompileCounts {
    warmup: number;
    firstFrame: number;
    play: number;
}

export type ShaderCompilePhase = keyof ShaderCompileCounts;

const counts: ShaderCompileCounts = { warmup: 0, firstFrame: 0, play: 0 };
let phase: ShaderCompilePhase = 'warmup';
const counted = new WeakSet<object>();

const COMPILE_CALLS = ['linkProgram', 'createRenderPipeline', 'createRenderPipelineAsync'];

/** Everything compiled from now on counts towards `next`. */
export function setShaderCompilePhase(next: ShaderCompilePhase): void {
    phase = next;
}

export function getShaderCompileCounts(): Readonly<ShaderCompileCounts> {
    return counts;
}

/**
 * Count the compiles of a renderer's backend: its GL context or `GPUDevice`.
 * Call again after device recovery; a context already counted is left alone.
 */
export function countShaderCompiles(
    backend: { gl?: object | null; device?: object | null } | null | undefined
): void {
    if (typeof window !== 'undefined') {
        (window as Window & { __shaderCompiles?: ShaderCompileCounts }).__shaderCompiles = counts;
    }
    const target = (backend?.gl ?? backend?.device) as Record<string, unknown> | null | undefined;
    if (!target || counted.has(target)) return;
    counted.add(target);
    for (const name of COMPILE_CALLS) {
        const compile = target[name];
        if (typeof compile !== 'function') continue;
        target[name] = function (this: unknown, ...args: unknown[]): unknown {
            counts[phase]++;
            return (compile as (...a: unknown[]) => unknown).apply(this, args);
        };
    }
}

/** @internal tests */
export function __resetShaderCompilesForTests(): void {
    counts.warmup = counts.firstFrame = counts.play = 0;
    phase = 'warmup';
}
