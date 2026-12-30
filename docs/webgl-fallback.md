# WebGL2 fallback

Candy World prefers **WebGPU**. When WebGPU cannot be brought up, the world boots on **WebGL2**
instead of stopping — through Three's GLSL node backend, `WebGPURenderer({ forceWebGL: true })`, so
TSL materials and fog keep working. (Legacy `THREE.WebGLRenderer` is not used: TSL node materials
need the node renderer.)

## When it engages

`createRenderer()` in `src/core/init.ts` runs the boot probe (`probeWebGPU()`, see
[`WEBGPU_CONTEXT.md`](./WEBGPU_CONTEXT.md#boot-probe--webgl2-fallback)). Any probe failure falls back:

| Probe stage                         | Typical cause                                                            |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `navigator`                         | `navigator.gpu` missing (Firefox, Safari, old Chromium, WebGPU disabled) |
| `adapter`                           | `requestAdapter()` resolved null (GPU blocklisted, old driver)           |
| `device`                            | `requestDevice()` rejected                                               |
| `canvas` / `configure` / `pipeline` | swap chain or compute could not start on this device                     |
| `present`                           | the first frame shown kills the device (software / headless Chromium)    |

If the probe got as far as `getContext('webgpu')`, `#glCanvas` is replaced by a fresh clone first
(a canvas holds one context type for life).

A WebGPU device that is lost later and cannot be recovered also ends here, through a reload with
`?renderer=webgl` (see [Device-lost policy](./WEBGPU_CONTEXT.md#device-lost-policy)).

It can also be forced (first match wins):

| Source       | Example                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------- |
| URL param    | `?renderer=webgl`, `?renderer=webgl2`, `?webgl`, `?webglLite=1`                          |
| URL param    | `?renderer=webgpu` — prefer WebGPU (still falls back)                                    |
| localStorage | `candy.renderer` = `webgl` \| `webgpu` (set by `window.setRenderer()` / the debug panel) |

`?lite` on its own does **not** select WebGL2: it only trims world density, and a WebGPU-capable
browser keeps its better renderer.

Boot stops at the diagnostics screen (`src/ui/webgpu-fatal.ts`) only when WebGL2 cannot start
either (stage `webgl`), or when the probe passed and the WebGPU renderer then failed (stage
`renderer`).

## It is never silent

A quiet GL render once hid the Chrome-vs-Edge adapter bug, so the fallback is always announced:

- **Renderer badge** (top-left): `WEBGL2 FALLBACK` (`role="status"`, with an aria-label saying
  WebGPU is unavailable). Forced WebGL2 reads `WEBGL2 DEBUG`; WebGPU reads `WEBGPU`.
- `window.rendererFallbackReason` — `webgpu-unavailable: <stage>: <reason>` or `explicit-webgl`.
- `window.webgpuProbe` — keeps the failing WebGPU stage, reason and browser brand.
- `window.__gpuContext.backend === 'webgl'`, `available: false`.
- `window.rendererType`, `usingWebGL`, `#glCanvas[data-renderer="webgl"]`.
- Console: `[Init] WebGPU unavailable (<stage>) — falling back to WebGL2`.

## Context loss

A lost GL context used to leave a silent black canvas, and then a banner that only a reload
cleared. `createWebGLRenderer()` calls `watchWebGLContextLoss(renderer, canvas)`
(`src/rendering/gpu-context.ts`):

- `webglcontextlost` (cancelled, so the browser may restore it) and Three's `renderer.onDeviceLost`
  both route into the same handler as a WebGPU device loss: `window.__gpuContext.lost` becomes
  `true`, `onGpuDeviceLost` listeners fire, `renderer._isDeviceLost` stops `render()`, and the frame
  loop pauses.
- `webglcontextrestored` hands the context back, and recovery rebuilds the renderer on it in place
  (a new `WebGLBackend`, `init()` again; see
  [`WEBGPU_CONTEXT.md`](./WEBGPU_CONTEXT.md#device-lost-policy)). Every GL program, buffer and
  texture is re-created from its CPU-side source on first use; the loop resumes and
  `window.__gpuContext.recoveries` counts it.
- The **Graphics stopped — Reload** banner appears only when that fails: no restore within 10 s, or
  two failed rebuilds.

To check by hand: `?renderer=webgl&debug_lose_device` loses the context with `WEBGL_lose_context`
5 s after the scene is up (`=<seconds>` to change the delay) and restores it a second later.

## What is reduced on WebGL2

| Area              | WebGL2 behaviour                                                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graphics tier     | Clamped to `low` by `resolveStartupCapabilities()` (`forceWebGL`)                                                                                                                                                                  |
| Shadows / post-FX | Off (low tier)                                                                                                                                                                                                                     |
| GPU compute       | Off: `getPlatformCapabilities().computeAvailable` is false, `__computeDisabled` is set and `renderer.compute()` / `computeAsync()` are no-ops. Three runs TSL compute through transform feedback, which cannot express our kernels |
| Compute consumers | `awaitGpuDevice()` resolves `null` immediately → CPU/WASM tiers (particles, culling, chores)                                                                                                                                       |
| Pixel ratio       | 1, whatever `?graphics=` says (`resolveMaxPixelRatio`)                                                                                                                                                                             |
| Fog               | TSL `scene.fogNode` still compiles to GLSL                                                                                                                                                                                         |
| Physics / spawn   | Unchanged — ground height is WASM/JS, independent of the renderer                                                                                                                                                                  |

Sky, terrain and foliage use the same TSL materials on both backends. A black world is therefore
usually lighting or time of day, not GLSL: check `uSkyDarkness` first, then that anything assigned
to `material.normalNode` is a **view-space** normal (a world-space one turns the lighting with the
camera; `perturbNormal()` already converts).

Full and Lite (`?lite`) both enter the world on WebGL2; the Play / Explore / Core paths are the same.

## Storage buffers in materials

The GLSL builder has no storage buffers in a vertex shader. A `storage(buffer).element(i)` read in a
material becomes a vertex attribute and **`i` is dropped**: the attribute advances per instance for a
`StorageInstancedBufferAttribute` and per vertex for a `StorageBufferAttribute`. So such a read is
only right at `instanceIndex` on an instanced buffer, or at `vertexIndex` on a plain one. Anything
else draws garbage: the fireflies read plain buffers at `instanceIndex` and filled the night sky with
field-sized additive triangles. With compute off, a buffer also holds only what the CPU uploaded.

For motion that is a function of time, use plain instanced attributes and `uTime`
(`foliage/fireflies.ts`, checked by `npm run test:fireflies`).

For bursts, do the same with the spawn data (position, velocity, birth time) in those attributes:
`SpawnRing` (`foliage/spawn-ring.ts`) hands out the slots and uploads only what changed. A compute
pass that just copies spawn data on the GPU buys nothing and hides the effect here
(`npm run test:webgl2-effects`).

| Module                        | Storage read in its material     | On WebGL2                                                                                                                  |
| ----------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `foliage/fireflies.ts`        | None (stateless)                 | **Safe**: the same vertex shader as WebGPU                                                                                 |
| `foliage/pollen.ts`           | Plain buffers at `vertexIndex`   | **Replaced** by the compute system's CPU particles. Without `navigator.gpu` it draws itself: indexed correctly, motionless |
| `foliage/aurora.ts`           | None (instance matrices)         | **Safe**: harmony orbs are simulated on the CPU, and added on every graphics tier (the aurora curtain is `high` only)      |
| `foliage/impacts.ts`          | None (stateless)                 | **Safe**: spawn data comes from the CPU through `foliage/spawn-ring.ts`                                                    |
| `foliage/dandelion-seeds.ts`  | None (stateless)                 | **Safe**: spawn data comes from the CPU through `foliage/spawn-ring.ts`                                                    |
| `foliage/sparkle-trail.ts`    | None (stateless)                 | **Safe**: spawn data comes from the CPU through `foliage/spawn-ring.ts`                                                    |
| `foliage/waterfalls.ts`       | Plain buffers at `instanceIndex` | **Replaced** by `waterfall-batcher.ts` (nothing imports this file). It would fail like the fireflies did                   |
| `systems/glitch-grenade.ts`   | None (reads plain attributes)    | **Safe**: CPU positions are uploaded every frame                                                                           |
| `gameplay/rainbow-blaster.ts` | None (reads plain attributes)    | **Safe**: CPU positions are uploaded every frame                                                                           |

## Debug helpers (WebGL2 only)

| Param / shortcut       | Effect                        |
| ---------------------- | ----------------------------- |
| `?wireframe=1` / **G** | Scene-wide wireframe overlay  |
| `?matDebug=1` / **M**  | `MeshNormalMaterial` override |

```js
window.candy_set_webgl_debug_mode('wireframe', true);
window.candy_get_webgl_debug_state();
```

## Testing

```bash
RENDERER=webgl npm run test                    # Play path on the real fallback (navigator.gpu hidden)
RENDERER=webgl BOOT_PATH=explore npm run test  # enter the Full world on WebGL2
npm run test                                   # WebGPU; fails if the world lands on WebGL2
```

The smoke harness boots with `?freezeLoop=1`, which skips `setAnimationLoop`, so it does not
exercise physics. Players always get the loop: run mode (`getRunMode()`, see
[`WEBGPU_CONTEXT.md`](./WEBGPU_CONTEXT.md#run-mode--platform-capabilities)) only reduces effects
for harnesses, and never by user agent. To check spawn/ground on WebGL2 in a real loop, open `?renderer=webgl&debugPlayer=1` and
watch `window.__groundMetrics` (`playerAboveEye` ≈ 0 when standing).

Older porting notes (parity table, WebGL → WebGPU checklist) are in
[`archive/webgl-fallback-restore-notes.md`](./archive/webgl-fallback-restore-notes.md).
