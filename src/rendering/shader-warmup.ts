/**
 * Shader warm-up: compile what the next frame draws before it is drawn.
 *
 * TSL materials build their node graph, WGSL/GLSL module and render pipeline
 * on first draw (10–50 ms each), which hitches when something new enters view.
 *
 * This rehearses the frame: it runs the frame's own render path, a few objects
 * at a time, but creates the pipelines asynchronously and draws nothing until
 * one last whole frame.
 *
 * It does not use `renderer.compileAsync()`. Three keys every render object and
 * shader on the render context, which includes how deeply `render()` calls are
 * nested. `compileAsync()` always takes depth 0, but the post graph draws the
 * world from inside its full-screen quads, at depth 1 to 3. So everything
 * compiled for depth 0 was built a second time by the first frame (#2242). `compileAsync()` also skips shadow passes, compiles a
 * transparent double-sided material for the wrong side (it reads `side` after
 * `renderObject()` has put it back) and loses the MRT. A rehearsal gets all of
 * that right because the frame's code decides it.
 *
 * Objects are selected through a spare camera layer ({@link WARMUP_LAYER}).
 * The scene stays the root, so fog, environment and the full light list are
 * the frame's. A rehearsal is one synchronous call: layers, visibility and
 * culling flags are back before anything else runs. The event loop gets a turn
 * between rehearsals, whose size adapts to {@link RehearsalOptions.sliceMs}.
 */

import * as THREE from 'three';

/** Camera layer used only during a rehearsal. Nothing else in src/ uses it. */
export const WARMUP_LAYER = 31;

/** Most objects in one rehearsal, however fast they build. */
export const MAX_CHUNK_SIZE = 48;

/** Times to look for objects that appeared while the slices ran. */
const MAX_ROUNDS = 4;

/** The frame being rehearsed (`PostFxPipeline` in `foliage/post-processing.ts`). */
export interface RehearsedPipeline {
    /** The whole frame, as the game loop calls it. */
    render(): void;
    /**
     * Draw only the world, into the target the post graph samples, never the
     * canvas. Absent when there is no post graph.
     */
    renderScene?: () => void;
    /**
     * A whole frame by the other path `render()` can switch to in play (FSR 1
     * below full resolution), compiled with the first rehearsal so the switch
     * does not hitch. Absent when there is only one path.
     */
    renderAlternate?: () => void;
    /** True while the game loop must not call `render()`. */
    paused?: boolean;
}

export interface RehearsalOptions {
    /** Also compile objects that are hidden now (they are revealed later). */
    includeHidden?: boolean;
    /** Only objects inside the camera's frustum. */
    inViewOnly?: boolean;
    /** Finish with one unmasked frame, for anything only a whole frame draws. */
    wholeFrame?: boolean;
    /** Aim for rehearsals no longer than this (one object can still take longer). */
    sliceMs?: number;
    /** Longest wait for pipelines, in all; Three does not draw what is not ready. */
    settleMs?: number;
    onProgress?: (compiled: number, total: number) => void;
    /** Checked between rehearsals; return true to stop early. A lost device also stops it. */
    shouldAbort?: () => boolean;
}

export interface RehearsalStats {
    objects: number;
    /** Objects skipped because this renderer already compiled them. */
    alreadyCompiled: number;
    chunks: number;
    failedChunks: number;
    /** Longest rehearsal: the longest the page was blocked. */
    maxChunkMs: number;
    totalMs: number;
    aborted: boolean;
}

/** What the rehearsal needs from Three's (private) render object. */
interface RenderObjectLike {
    scene: unknown;
    object: { isQuadMesh?: boolean };
}

/** The slice of `WebGPURenderer` this module uses; the `_` members are private to Three. */
export interface RehearsingRenderer {
    backend?: object & { gl?: unknown; device?: unknown };
    _isDeviceLost?: boolean;
    _callDepth?: number;
    _nodes?: { nodeFrame?: { update(): void } };
    _pipelines?: {
        getForRender(renderObject: RenderObjectLike, promises: Promise<unknown>[] | null): unknown;
        updateForRender?(renderObject: RenderObjectLike): void;
        isReady?(renderObject: RenderObjectLike): boolean;
    };
}

type Renderable = THREE.Object3D & { material?: unknown };

/** Set by Three (and gpu-context.ts) once the device or GL context is lost. */
function isRendererLost(renderer: RehearsingRenderer): boolean {
    return renderer._isDeviceLost === true;
}

/** What a backend has compiled, and how deep its frame draws the scene. */
interface BackendRecord {
    /** Each compiled object with the {@link compileKey} it was compiled with. */
    compiled: WeakMap<THREE.Object3D, string>;
    /** The {@link lightsKey} they were compiled for: lights are part of every lit shader. */
    lights: string;
    /** `render()` nesting depth of the scene pass; null until a frame was rehearsed. */
    sceneDepth: number | null;
}

/**
 * Per backend, not per renderer: device-loss recovery rebuilds the renderer in
 * place on a new backend (`device-recovery.ts`), which has compiled nothing.
 */
const records = new WeakMap<object, BackendRecord>();

function recordFor(renderer: RehearsingRenderer): BackendRecord {
    const backend = renderer.backend ?? renderer;
    let record = records.get(backend);
    if (!record) {
        record = { compiled: new WeakMap(), lights: '', sceneDepth: null };
        records.set(backend, record);
    }
    return record;
}

/**
 * What an object was compiled with: its material(s) and their versions, so a
 * swapped material, or one changed and flagged `needsUpdate`, compiles again.
 */
function compileKey(o: Renderable): string {
    const material = o.material as THREE.Material | THREE.Material[] | undefined;
    const materials = Array.isArray(material) ? material : [material];
    return materials.map((m) => (m ? `${m.uuid}:${m.version}` : '-')).join('|');
}

/** The light set as Three keys shaders on it, less what a warmup cannot change. */
function lightsKey(lights: readonly THREE.Object3D[]): string {
    return lights
        .map((l) => (l.castShadow ? `${l.id}s` : `${l.id}`))
        .sort()
        .join();
}

function isRenderable(obj: THREE.Object3D): obj is Renderable {
    const o = obj as { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean };
    return Boolean(o.isMesh || o.isLine || o.isPoints || o.isSprite);
}

function isInView(object: THREE.Object3D, frustum: THREE.Frustum): boolean {
    if (!object.frustumCulled) return true;
    return (object as THREE.Sprite).isSprite
        ? frustum.intersectsSprite(object as THREE.Sprite)
        : frustum.intersectsObject(object);
}

/**
 * Objects and lights a frame through `camera` would project: visible (with
 * visible ancestors) and on one of the camera's layers. `includeHidden` adds
 * hidden objects, never hidden lights: those would change every shader.
 */
export function collectCompileSet(
    scene: THREE.Object3D,
    camera: THREE.Camera,
    options: Pick<RehearsalOptions, 'includeHidden' | 'inViewOnly'> = {}
): { objects: Renderable[]; lights: THREE.Object3D[] } {
    const objects: Renderable[] = [];
    const lights: THREE.Object3D[] = [];
    let frustum: THREE.Frustum | null = null;
    if (options.inViewOnly) {
        scene.updateMatrixWorld();
        camera.updateMatrixWorld();
        frustum = new THREE.Frustum().setFromProjectionMatrix(
            new THREE.Matrix4().multiplyMatrices(
                camera.projectionMatrix,
                camera.matrixWorldInverse
            ),
            camera.coordinateSystem
        );
    }
    const visit = (obj: THREE.Object3D, ancestorsVisible: boolean): void => {
        const visible = ancestorsVisible && obj.visible;
        if (!visible && !options.includeHidden) return;
        if (obj.layers.test(camera.layers)) {
            if ((obj as { isLight?: boolean }).isLight) {
                if (visible) lights.push(obj);
            } else if (isRenderable(obj) && (!frustum || isInView(obj, frustum))) {
                objects.push(obj);
            }
        }
        for (const child of obj.children) visit(child, visible);
    };
    visit(scene, true);
    return { objects, lights };
}

/** Show `objects` alone (with `lights`) to `camera` while `draw` runs. */
function withOnly(
    camera: THREE.Camera,
    objects: readonly Renderable[],
    lights: readonly THREE.Object3D[],
    draw: () => void
): void {
    const cameraMask = camera.layers.mask;
    const objectMasks = objects.map((o) => o.layers.mask);
    const objectCulled = objects.map((o) => o.frustumCulled);
    const lightMasks = lights.map((l) => l.layers.mask);
    const revealed: THREE.Object3D[] = [];
    try {
        for (const o of objects) {
            o.layers.enable(WARMUP_LAYER);
            o.frustumCulled = false;
            for (let p: THREE.Object3D | null = o; p; p = p.parent) {
                if (p.visible) continue;
                p.visible = true;
                revealed.push(p);
            }
        }
        for (const l of lights) l.layers.enable(WARMUP_LAYER);
        camera.layers.set(WARMUP_LAYER);
        draw();
    } finally {
        camera.layers.mask = cameraMask;
        for (let i = 0; i < objects.length; i++) {
            objects[i].layers.mask = objectMasks[i];
            objects[i].frustumCulled = objectCulled[i];
        }
        for (let i = 0; i < lights.length; i++) lights[i].layers.mask = lightMasks[i];
        for (const o of revealed) o.visible = false;
    }
}

/**
 * Run `frame` with its pipelines created asynchronously into `pending`. With
 * `dry`, nothing is drawn either: drivers finish a program on its first draw,
 * and most of what a slice builds is not in view yet.
 *
 * Both apply only to the scene's objects (shadow passes included) and the post
 * graph's quads. A render that happens once and is kept, such as Three's PMREM
 * environment, must really draw, so it keeps the blocking path.
 */
function rehearse(
    renderer: RehearsingRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    pending: Promise<unknown>[],
    dry: boolean,
    frame: () => void
): void {
    const record = recordFor(renderer);
    const pipelines = renderer._pipelines;
    // Pass, bloom and shadow nodes run once per frame id.
    renderer._nodes?.nodeFrame?.update();
    if (pipelines) {
        const ofFrame = (ro: RenderObjectLike) =>
            ro.scene === scene || ro.object.isQuadMesh === true;
        const isReady = pipelines.isReady;
        // These shadow the prototype's methods; `delete` below brings those back.
        pipelines.updateForRender = (ro) => {
            pipelines.getForRender(ro, ofFrame(ro) ? pending : null);
        };
        if (dry && isReady) {
            // Three skips the draw of an object whose pipeline is not ready.
            pipelines.isReady = (ro) => !ofFrame(ro) && isReady.call(pipelines, ro);
        }
    }
    // Three calls this once per render() of the scene, at that call's depth.
    const onBeforeRender = Object.getOwnPropertyDescriptor(scene, 'onBeforeRender');
    const original = scene.onBeforeRender;
    scene.onBeforeRender = function (this: THREE.Scene, ...args) {
        if ((args[2] as unknown) === camera) record.sceneDepth = renderer._callDepth ?? 0;
        return original.apply(this, args);
    };
    try {
        frame();
    } finally {
        if (onBeforeRender) Object.defineProperty(scene, 'onBeforeRender', onBeforeRender);
        else delete (scene as Partial<THREE.Scene>).onBeforeRender;
        if (pipelines) {
            delete pipelines.updateForRender;
            delete pipelines.isReady;
        }
    }
}

/** Draw only the scene pass, nested as deeply as the frame nests it. */
function drawScenePass(renderer: RehearsingRenderer, renderScene: () => void, depth: number): void {
    const idle = renderer._callDepth;
    // `render()` increments before it reads.
    renderer._callDepth = depth - 1;
    try {
        renderScene();
    } finally {
        renderer._callDepth = idle;
    }
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Resolve when `work` does, or after `timeoutMs`; never rejects. */
function settle(work: Promise<unknown>, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        const done = () => {
            clearTimeout(timer);
            resolve();
        };
        work.then(done, done);
    });
}

/**
 * Longest wait for the GPU to run the last rehearsal. Ample for a real GPU; a
 * software one takes seconds, which it can spend while the page is usable.
 */
const GPU_IDLE_MS = 1000;

/**
 * Resolves when the GPU has run what was submitted so far, or stops looking
 * after `timeoutMs`. Drivers finish a program on its first draw, and that work
 * would otherwise delay the next frame.
 */
async function gpuIdle(renderer: RehearsingRenderer, timeoutMs: number): Promise<void> {
    const gl = renderer.backend?.gl as WebGL2RenderingContext | undefined;
    if (!gl) {
        const device = renderer.backend?.device as GPUDevice | undefined;
        await device?.queue.onSubmittedWorkDone();
        return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return;
    gl.flush();
    const deadline = performance.now() + timeoutMs;
    // 0 ms waits: a blocking wait would freeze the page it is there to spare.
    while (
        performance.now() < deadline &&
        !gl.isContextLost() &&
        gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED
    ) {
        await new Promise((resolve) => setTimeout(resolve, 4));
    }
    gl.deleteSync(sync);
}

/**
 * Compile the frame `pipeline` draws of `scene` through `camera`, in slices.
 * Failures are logged and skipped: an object that fails here fails (or
 * compiles) on first draw exactly as before.
 *
 * The first call on a backend rehearses the whole frame once, which compiles
 * the post graph and shows how deep the scene pass is nested. That touches the
 * canvas, so make it while something covers it.
 */
export async function rehearseFrame(
    renderer: RehearsingRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    pipeline: RehearsedPipeline,
    options: RehearsalOptions = {}
): Promise<RehearsalStats> {
    const { sliceMs = 32, settleMs = 20_000 } = options;
    const start = performance.now();
    const record = recordFor(renderer);
    const pending: Promise<unknown>[] = [];
    const stats: RehearsalStats = {
        objects: 0,
        alreadyCompiled: 0,
        chunks: 0,
        failedChunks: 0,
        maxChunkMs: 0,
        totalMs: 0,
        aborted: false,
    };
    /** What is left to compile now, with the lights to compile it under. */
    const collect = () => {
        const found = collectCompileSet(scene, camera, options);
        const key = lightsKey(found.lights);
        if (record.lights !== key) {
            record.lights = key;
            record.compiled = new WeakMap();
        }
        const objects = found.objects.filter((o) => record.compiled.get(o) !== compileKey(o));
        return { objects, lights: found.lights, compiled: found.objects.length - objects.length };
    };
    const stopped = (): boolean => {
        // A lost device makes every later render a no-op (Three returns early).
        stats.aborted ||= isRendererLost(renderer) || options.shouldAbort?.() === true;
        return stats.aborted;
    };

    /** One slice; returns how long it blocked the page. */
    const run = async (
        frame: () => void,
        chunk: readonly Renderable[] = [],
        dry = true
    ): Promise<number> => {
        const t0 = performance.now();
        try {
            rehearse(renderer, scene, camera, pending, dry, frame);
            for (const o of chunk) record.compiled.set(o, compileKey(o));
        } catch (err) {
            stats.failedChunks++;
            console.warn('[ShaderWarmup] rehearsal failed for a chunk (non-fatal):', err);
        }
        const ms = performance.now() - t0;
        stats.chunks++;
        stats.maxChunkMs = Math.max(stats.maxChunkMs, ms);
        await yieldToEventLoop();
        return ms;
    };

    let next = collect();
    stats.alreadyCompiled = next.compiled;

    const firstRehearsal = record.sceneDepth === null;
    const { renderAlternate } = pipeline;
    if (firstRehearsal && !stopped()) {
        const { lights } = next;
        // Before render(), which leaves its own nesting depth in `record`.
        if (renderAlternate) await run(() => withOnly(camera, [], lights, renderAlternate));
        await run(() => withOnly(camera, [], lights, () => pipeline.render()));
    }

    let size = 1;
    // The world keeps streaming in between slices, so look again before the
    // whole frame. An object that failed stays uncompiled: hence the limit.
    for (let round = 0; round < MAX_ROUNDS && next.objects.length > 0 && !stopped(); round++) {
        const { objects, lights } = next;
        const before = stats.objects;
        stats.objects += objects.length;
        for (let i = 0; i < objects.length && !stopped();) {
            const chunk = objects.slice(i, i + size);
            const draw = () => {
                const { renderScene } = pipeline;
                withOnly(camera, chunk, lights, () => {
                    if (renderScene) drawScenePass(renderer, renderScene, record.sceneDepth ?? 0);
                    else pipeline.render();
                });
                // Without a post graph that drew the chunk alone on the canvas.
                if (!renderScene && !pipeline.paused) pipeline.render();
            };
            const ms = await run(draw, chunk);
            i += chunk.length;
            options.onProgress?.(before + i, stats.objects);
            if (ms > sliceMs) size = Math.max(1, size >> 1);
            else if (ms < sliceMs / 2) size = Math.min(MAX_CHUNK_SIZE, size * 2);
        }
        if (!stopped()) next = collect();
    }

    const settleBy = performance.now() + settleMs;
    const pipelinesReady = () =>
        settle(Promise.allSettled(pending), Math.max(0, settleBy - performance.now()));
    await pipelinesReady();
    if (options.wholeFrame && !stopped()) {
        // Really drawn, now that its pipelines exist. The frame's own path is last:
        // it is what stays on the canvas.
        if (firstRehearsal && renderAlternate) await run(() => renderAlternate(), [], false);
        await run(() => pipeline.render(), [], false);
        await pipelinesReady();
        await settle(gpuIdle(renderer, GPU_IDLE_MS), GPU_IDLE_MS);
    }

    stats.totalMs = performance.now() - start;
    return stats;
}
