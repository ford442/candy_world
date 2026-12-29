# Candy World Test Suite

This directory contains the test infrastructure for Candy World.

## Quick Start

```bash
# Run WASM particle bounds test (fast, ~2 seconds)
npm run test:wasm

# Run smoke test (requires built dist/ folder, ~2-3 minutes)
npm run test

# Run full test suite (WASM + smoke)
npm run test:integration
```

## Test Descriptions

### `npm run test:wasm` — WASM Particle Physics

**File**: `tests/wasm.mjs`  
**Runtime**: Node.js (ESM)  
**Duration**: ~2 seconds  
**Purpose**: Verify AssemblyScript particle physics stays within documented world bounds

This test:

1. Loads `src/wasm/candy_physics.wasm` (built by `npm run build:wasm`)
2. Spawns test particles with various velocities and initial conditions
3. Steps the physics simulation 50-100 frames at a time
4. Asserts all particles remain within documented world AABB:
    - X bounds: `[-128, 128]`
    - Y bounds: `[-100, 500]` (allows fall below ground, reach into sky)
    - Z bounds: `[-128, 128]`

**Exit code**: `0` on pass, `1` on fail

**Note**: This test requires `candy_physics.wasm` to be built. Run `npm run build:wasm` first if it doesn't exist.

### `npm run test:entity-snapshot` — Entity Snapshot Round-Trip

**File**: `tests/entity-snapshot.test.mjs`
**Runtime**: Node.js (ESM) + `tsx`, with the asset stubs in `tests/support/`
**Duration**: ~2 seconds
**Purpose**: Verify the typed `EntitySnapshot` primitive round-trips losslessly

This test:

1. Restores authored `CandyMapEntity` records through the real
   `processMapEntity` registration path — no `WebGPURenderer`, no browser
2. Re-snapshots each restored object and asserts the canonicalized record
   (rounded floats, stable key order) is unchanged, for three fixtures:
   a static prop, an instanced-batcher instance, and a music-reactive entity
3. Reads instance transforms from the batcher's **CPU mirror** `Object3D` only —
   never `instanceMatrix.array` after a GPU upload, never `mapAsync`
4. Exercises `migrateSnapshot`: a v1 record migrates to the current shape, a
   current record is a fixed point, and a future version is rejected
5. Checks the sidecar merge order (`map.json` base → overrides)

Asset imports Vite normally handles (`.css`, `.wasm?init`) are stubbed by
`tests/support/register-hooks.mjs`, which the npm script passes via
`node --import`.

### `npm run test` — Smoke Test (WebGPU + Boot Sequence)

**File**: `tests/smoke-runner.mjs`  
**Runtime**: Node.js (ESM) + Playwright + Chromium  
**Duration**: ~2-3 minutes (includes server startup, page load, scene init)  
**Purpose**: Verify the game boots without errors and initializes WebGPU renderer

This test:

1. Builds dist folder (if not present) via `npm run build`
2. Starts Vite preview server on `http://localhost:4173`
3. Launches Chromium with WebGPU flags enabled
4. Navigates to the game and waits for `window.__sceneReady` flag
5. Asserts:
    - No console errors occurred during boot
    - WebGPU is available (`navigator.gpu !== undefined`)
    - Canvas element exists and is sized (`width > 0`, `height > 0`)

**Pointer-lock note**: current smoke coverage validates boot readiness (`window.__sceneReady`) but does not synthesize browser pointer-lock interactions in CI. For first-person flow checks, run manual verification in dev (`npm run dev`), click the world once to lock look, then press `Esc` and click canvas to relock.

**Required browser flags**: `--enable-unsafe-webgpu`, `--enable-features=Vulkan,WebGPU`

**Exit code**: `0` on pass, `1` on fail

**Note**: Warnings are OK and don't cause failure. Only errors fail the test.

#### WebGL2 fallback smoke (`RENDERER=webgl`)

`RENDERER=webgl npm run test` hides `navigator.gpu` before the page loads, so boot takes the same
path as a browser without WebGPU: the probe fails at `navigator` and `createRenderer()` falls back
to WebGL2. The run asserts `window.usingWebGL`, `canvas[data-renderer="webgl"]`, a
`rendererFallbackReason` of `webgpu-unavailable: navigator: …`, the `WEBGL2 FALLBACK` badge, and
`__gpuContext.backend === 'webgl'`. Combine with `BOOT_PATH=explore` to enter the Full world on
WebGL2. The default run (no `RENDERER`) still fails if the world lands on WebGL2. See
[docs/webgl-fallback.md](../docs/webgl-fallback.md).

#### Explore-path smoke (`BOOT_PATH=explore`)

Default `npm run test` is the **Play** path: wait for `__sceneReady` + jukebox, do **not** click Enter.

To exercise world population (Explore):

```bash
BOOT_PATH=explore npm run test
# or
npm run test:world

# Deprecated aliases (same Explore URL, no wait-for-full):
FULL_BOOT=1 npm run test
FULL_BOOT=fast npm run test
```

In Explore mode the smoke runner:

1. Opens `?boot=explore`
2. Clicks **Enter Dream**
3. Waits up to **60 seconds** for deferred background population to finish
4. Asserts (hard failures):
    - `window.__worldHealth.healthy === true`
    - `window.__spawnReport.failed === 0`
    - `window.__worldHealth.succeeded >= 1000`
    - `window.__worldHealth.sceneObjects.animatedFoliage >= 50`
    - `window.__worldHealth.batchers.totalInstances >= 100`
    - `window.game.animatedFoliage.length >= 50`

A failed assertion exits 1, as on the Play path. Keep default Play as the PR gate; use `test:world` for integration / nightly runs.

#### Frame sanity (`npm run test:frame-sanity`)

**File**: `tests/frame-sanity.mjs` (needs `npm run build:ci` first)
**Duration**: one to two minutes per combination in software; all four one after another by default
**Purpose**: Fail when the game draws a white, black, blank or flashing picture

```bash
npm run test:frame-sanity                   # WebGL2 and WebGPU, day and night
npm run test:frame-sanity -- webgl night    # one combination, as each CI job does
```

It boots `?boot=core&graphics=low&season=spring&seed=1&renderInAutomation=1`, pins the camera, weather and time of day, copies `#glCanvas` at 256×144 inside `requestAnimationFrame`, and checks statistics of those pixels. There are no stored images, so retuned colours and moved props pass. Frames, a JSON file with the numbers and the page console are written to `smoke-artifacts/frame-sanity/`. The checks are pure functions in `tests/support/frame-stats.mjs`; `npm run test:frame-stats` (no browser, in `test:fast`) proves that each one goes red. What it catches and what it cannot: [docs/CI_CONTRACT.md](../docs/CI_CONTRACT.md).

#### Boot timing (`npm run test:boot:timing`)

Playwright preview, two Enters: a cold one (`?boot=instant&graphics=low`) and one after the start screen has prepared the world (`?boot=play`), which must spawn no ring entities on Enter. Records phase durations and asserts spawn count ≤ 96. `BOOT_TIMING_LOOP=1` keeps the render loop running. Default budgets in `tests/boot-budgets.json` are generous for headless CI; `STRICT_BOOT_TIMING=1` uses the 8s product target. **Not** a required PR check.

#### World preparation (`npm run test:world-preparation`)

Node test on the real map and factories: preparing the spawn ring on the start screen, adopting it on Enter (finished or not), cancelling it, path changes, identical rings under a seed, and the render throttle behind the loading screen. In `test:fast`.

#### Startup capabilities (`npm run test:capabilities`)

Pure Node test of `resolveStartupCapabilities()` (graphics × fallback × URL). No browser.

### Garden audio — `test:dsp-render`, `test:garden-events`, `test:generative-scheduler`

- `npm run test:dsp-render` renders the garden DSP module (`public/candy_dsp.wasm`, from
  `npm run build:dsp`) offline through the worklet's own host: golden RMS and spectral centroid
  per voice type (`tests/fixtures/dsp-golden.json`), wavetable harmonics against their Fourier
  series, NaN/clip/denormal safety, sample-accurate timing, the beat duck, voice stealing, the
  64-voice budget (< 1 ms per quantum, `CANDY_DSP_BUDGET_MS` overrides), and the generative
  engine end to end. Skips without the binary unless `CANDY_DSP_REQUIRE=1`. After an intended
  change to the sound: `npm run test:dsp-render -- --update`.
- `npm run test:garden-events` tests the SharedArrayBuffer event ring (with a producer thread,
  `tests/support/event-ring-producer.ts`) and the posted-batch fallback.
- `npm run test:generative-scheduler` tests the generative engine's audio-clock scheduling with
  a fake `AudioContext`.

See `docs/MUSIC_GARDEN.md`.

### `npm run test:warmup-live` — First Frame Compiles No Shaders

**File**: `tests/shader-warmup-live.mjs`

Boots the built app on WebGL2 at `graphics=low` as a player's browser would (the shader warmup skips
automation) and reads `window.__shaderCompiles`: the first frame may compile at most 2 programs. It
does the same with `?postfx=off`. As controls, it blocks the warmup chunk (the first frame must then
compile programs) and checks that an ordinary automated page still skips the warmup.
It asserts counts, not times. Needs `npm run build` and Chromium, so it is not in `test:fast` or any
workflow. See "Shader warmup" in `docs/WEBGPU_CONTEXT.md`.

### `npm run test:integration` — Full Test Chain

Runs the complete verification pipeline:

1. `npm run build:wasm` — Compile AssemblyScript physics module
2. `npm run test:wasm` — Verify particle bounds
3. `npm run test` — Verify boot sequence (implied via smoke test)

**Exit code**: `0` if all pass, `1` if any fail

## System Requirements

- **Node.js**: 18+ (for ESM module support, top-level await)
- **Vite**: ^5.0.0 (for preview server)
- **Playwright**: ^1.57.0 (for browser automation)
- **Chromium**: Installed by Playwright (run `npx playwright install chromium` if needed)
- **Browser flags**: Requires Chrome/Edge 113+ with WebGPU enabled
- **WebGPU**: Requires hardware support (discrete GPU strongly recommended)

## Debugging

### WASM Test Failures

If `npm run test:wasm` fails:

1. Verify `src/wasm/candy_physics.wasm` exists:

    ```bash
    ls -lh src/wasm/candy_physics.wasm
    ```

2. Rebuild WASM if needed:

    ```bash
    npm run build:wasm
    ```

3. Run test with more verbose output (edit `tests/wasm.mjs` to add `console.log` statements)

4. Check particle bounds are correct in `tests/wasm.mjs` (compare to `assembly/constants.ts`)

### Smoke Test Failures

If `npm run test` fails:

1. Verify dist folder is built:

    ```bash
    ls -la dist/index.html
    ```

2. Rebuild dist if needed:

    ```bash
    npm run build
    ```

3. Try running the preview server manually to debug:

    ```bash
    npm run preview
    # In another terminal:
    open http://localhost:4173
    ```

4. Check browser console for errors (the smoke test will report them)

5. Verify Chromium is installed:
    ```bash
    npx playwright install chromium
    ```

### WebGPU Not Available

If the smoke test reports "WebGPU not available":

1. Ensure you're using Chrome/Edge 113+ or a browser with WebGPU enabled
2. Check `chrome://flags` (in Chrome) for WebGPU settings
3. Note: WebGPU requires a discrete GPU on most systems; integrated graphics may not work

## CI Integration

For CI pipelines, run:

```bash
# Full chain with error reporting
npm run test:integration

# Or run individually:
npm run build:wasm     # Compile WASM
npm run test:wasm      # Verify bounds
npm run test           # Verify boot (auto-builds dist if needed)

# Explore-path population smoke (requires GPU; see headless WebGPU note above)
npm run test:world        # BOOT_PATH=explore
npm run test:smoke:full   # deprecated alias of Explore
npm run test:capabilities # startup graphics resolver (no browser)
```

All commands exit with:

- `0` on success
- `1` on failure

## Files

- `tests/wasm.mjs` — WASM particle physics test (Node.js)
- `tests/smoke-runner.mjs` — Boot sequence smoke test (Playwright)
- `tests/frame-sanity.mjs`, `tests/support/frame-stats.mjs` — Frame check (Playwright) and its measurements
- `tests/README.md` — This file

## Visual regression (spatial coherence)

The smoke test verifies boot and console health only, and the frame check above only that the picture is sane. Neither catches floating props, scale mismatches, fog discontinuities, or LOD pops.

```bash
# From repo root (requires dist/ + preview server, or run dev in another terminal)
pnpm run build:ci
pnpm exec vite preview --port 5173 &

cd tools/visual-regression
pnpm run test:visual -- \
  --config ci.config.json \
  --viewpoints slope_foot,lake_edge,horizon_lod,gem_corridor_scale
```

Local only: no workflow runs it and no baseline is committed. `ci.config.json` uses the WebGL2 path (`?renderer=webgl&webglLite=1`), `medium` quality, threshold **5%**. Spatial viewpoints: `slope_foot`, `horizon_lod`, `lake_edge`, `gem_corridor_scale`.

See [`tools/visual-regression/README.md`](../tools/visual-regression/README.md) → _Spatial coherence regression_ for the full checklist and `viewpoints.json` camera poses.

## Known Issues

### CloudBatcher capacity warnings

`[CloudBatcher] Max capacity reached` is not expected during boot. Each pool is shared over the clouds the world plans to spawn; if the warning appears, spawn counts have outgrown `PLANNED_SKY_CLOUDS` / `PLANNED_WALKABLE_CLOUDS` in `src/foliage/cloud-batcher.ts` (`tests/cloud-capacity.test.ts` checks them).

### Audio worklet warnings

The smoke test may show warnings about audio processor script loading. These are expected and don't cause test failure (the audio system has fallbacks).

### Slow startup on first run

On the first run after `npm run build`, the smoke test may take 3+ minutes. This includes:

- Shader compilation and warmup (~30-60s)
- World generation (~20-30s)
- Initial WASM initialization (~5-10s)

Subsequent runs are faster once caches are warm.

### FULL BOOT in headless / CI environments

`FULL_BOOT=1` creates a large number of instanced meshes and WebGPU buffers. In headless Chromium (SwiftShader) or containers without a real GPU, the browser tab may crash with `WebGPU Device Lost` or `Target crashed`. This is an **environment limitation**, not a code bug. For reliable FULL mode smoke tests, run on a machine with a discrete GPU and stable WebGPU drivers.
