# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Candy World** is a 3D interactive WebGPU experience featuring a pastel candy-colored landscape with smooth, glossy organic shapes. Built with Three.js, TypeScript, and WebAssembly for performance-critical systems.
The primary play experience is first-person: click to pointer-lock, use mouse-look + WASD, and trigger movement abilities from within the world.

### Key Technologies

- **Rendering**: Three.js with WebGPU renderer and TSL (Three.js Shading Language)
- **Build System**: Vite (no plugins: WASM loads through Vite's built-in `?init` import, and the `es2022` target keeps top-level await)
- **Language**: TypeScript (strict mode)
- **Performance**: AssemblyScript compiled to WASM for physics and particle simulation
- **Testing**: Playwright for smoke/boot tests, Node.js for WASM tests
- **Browser Support**: WebGPU (Chrome 113+, Edge 113+) is preferred; without it the world falls back to WebGL2 via `WebGPURenderer({ forceWebGL: true })` with reduced effects

## Development Commands

### Common Workflows

```bash
# Development (includes WASM build, serves on http://localhost:5173)
npm run dev

# Full production build (WASM + Emscripten + Vite)
npm run build

# Preview production build locally
npm run preview

# Tests (see Testing section below)
npm run test:wasm          # Fast WASM particle physics test (~2s)
npm run test:fast          # PR gate: every node-only suite plus the repo guards (no browser)
npm run test               # Smoke test - boot sequence (~2-3m)
npm run test:integration   # Full test pipeline

# Ratchets and guards (each is also part of the PR gate)
npm run typecheck          # tsc --noEmit against scripts/tsc-baseline.json (0 errors)
npm run lint               # ESLint problem count against scripts/eslint-baseline.json
npm run test:cycles        # runtime import cycles reachable from src/main.ts (0)
npm run check:root-files   # every tracked top-level file/dir is on scripts/root-files-allowlist.json
npm run check:any          # `any` per src/ directory against scripts/any-baseline.json (exact)
npm run test:batchers      # InstancedBatcher base + one parity row per ported batcher
npm run gen:native-types   # regenerate src/utils/native-exports.generated.ts after a native signature change

# WASM & build tools
npm run build:wasm         # Compile AssemblyScript
npm run build:emcc         # Emscripten build (candy_native, then the garden DSP module)
npm run build:dsp          # Garden DSP module only -> public/candy_dsp.wasm
npm run verify:emcc        # Verify Emscripten exports
```

### Optimization Tools

```bash
npm run optimize           # Run all optimizations
npm run optimize:assets    # Asset optimization only
npm run analyze            # Bundle analysis
npm run budget             # Check size budget
npm run generate:map       # Generate map data
```

## Architecture & Code Organization

### Core Entry Point: `src/core/main.ts`

The initialization pipeline:

1. **Phase 1**: Scene setup (camera, renderer, post-processing, lighting)
2. **Phase 2**: Audio & weather systems initialization
3. **Phase 3**: World generation (terrain, foliage, props)
4. **Phase 4**: Game loop start

Exports: `scene`, `camera`, `renderer`, `player`, `addCameraShake`

### Directory Structure

#### `/src/core` — Core Systems

- **`main.ts`**: Entry point, initialization pipeline, loading screen
- **`cycle-lighting.ts`**: the one source of the day cycle's sky, fog and light values: `getCycleState()` blends `PALETTE`, this adds sun and moon height; rain and storm tints go on top
- **`game-loop.ts`**: Animation loop, frame timing, delta calculations; runs the frame through the `SystemScheduler` (`scheduler/`), with systems declared in `game-loop-systems.ts`. Phases, the fixed step and how to register a system: `docs/ARCHITECTURE.md`
- **`hud.ts`**: Heads-up display, day/night toggle, theme updates
- **`config.ts`**: Global configuration (colors, physics bounds, grid settings)
- **`init.ts`**: Scene creation (camera, renderer, lights, fog)
- **`deferred-init.ts`**: Post-startup warmup and visual initialization
- **`input/`**: Input. Game code reads actions (`input.get()` / `input.onPress()` from `input/actions/`), never DOM key events; contexts (gameplay, build, gizmo, photo, menu) decide who gets a press. See `docs/INPUT.md`

#### `/src/systems` — Game Systems (Modular)

Related modules live in folders. A folder's `index.ts` is its public surface, but code inside the folder (and foliage code, which several of these folders import) imports the defining module directly, never the `index.ts`: going through the barrel can put the importer inside a runtime import cycle (for example foliage -> `music-reactivity/index.ts` -> `music-reactivity-foliage.ts` -> foliage), and `test:cycles` holds those at zero. A file's path decides its chunk (`vite.config.js` rules match paths), so moving one needs the rule moved with it; see `docs/APP_CHUNK_SPLIT.md`.

- **`physics/`**: Collision, movement, ground height queries (`physics-grids.ts` holds the spatial grids)
- **`region-manager/`**: Chunks/regions, LOD, visibility culling
- **`music-reactivity/`**: Audio-driven visual feedback: beat pulses, per-biome bindings, foliage/luminous/sky-wave reactivity, `music-wave.ts`
- **`environment/`**: Sky and air state: atmosphere fog and reactivity, the season calendar and controller (`season-core.ts`, `season-controller.ts`), the circadian (day/night) controller
- **`weather/`**: Weather effects (rain, wind, snow), plus `weather-types.ts` (the state enum) and `weather-utils.ts`
- **`awakened/`**: Awakened flora persistence. `awakened-persistence.ts` is its own lazy chunk; `awakened-persistence-api.ts` is the stub the rest of the app calls
- **`entity-snapshot/`**: Typed, versioned per-entity snapshots (renderer-free core, sidecar store, production wiring through `processMapEntity`)
- **`discovery/`**: Discovery system. `discovery-optimized.ts` holds the one registry (`discoverySystem`); `discovery-log.ts` is the log UI. `unlocks.ts` (in `systems/`) is the item/ability loop (`docs/PROGRESSION.md`)
- **`composer/`**: The grove composer (lazy `composer` chunk, loaded once a music stone exists): the music stone's pattern editor and proximity playback through the generative engine. Patterns are `params.pattern` on the stone (`world/document/grove-pattern.ts`), edited by `compose` commands. See `docs/GROVE_COMPOSER.md`
- **`authoring/`**: In-world build mode (lazy `authoring` chunk; `B` toggles via `build-mode-lazy.ts`). Edits are `world-commands.ts` commands through `edit-history.ts`; those two files sit here but ship in `save-ui`, because save slots replay them. See `docs/AUTHORING.md`
- **`net/`**: Presence and shared worlds (lazy `net` chunk, which also holds supabase-js): publish/open `?world=` links, live co-editing (`world-sync-protocol.ts`, last-writer-wins per entity), the `validate-world` write path. Schema, RLS and the edge function are in `supabase/`. See `docs/SHARED_WORLDS.md`
- **`dream-map/`**: The Dream Map (in progress): `map-projection.ts` so far. Explored ground is `world/document/reveal-grid.ts`, live as `WorldDocumentSession.mist`. See `docs/DREAM_MAP.md`
- **`performance-budget/`**: Performance monitoring and alerts
- **`interaction.ts`**: Clickable objects, inventory, UI responses
- **`accessibility.ts`**: The accessibility engine: remappable keys, colour-blind modes, UI scale, motion reduction, announcer integration. The settings menu is `src/ui/accessibility-menu*.ts`; both load in the lazy `accessibility-ui` chunk. See `docs/ACCESSIBILITY.md`
- **`material-batcher.ts`**: Material optimization and batching
- **`glitch-grenade.ts`**: Glitch grenade ability (bundled into the `gameplay` chunk)

#### `/src/rendering` — GPU Context, Lights & Frame Services

- **`gpu-context.ts`**: The single owner of adapter/device creation; everything else borrows the one `GPUDevice` (`docs/WEBGPU_CONTEXT.md`)
- Materials and TSL shader nodes (`materials.ts`, `material-types.ts`), local and clustered lights, irradiance probes, shadow softness
- Frame services: culling (`culling/`), dynamic resolution, viewport sizing, shader warmup, device-loss recovery, frame hitch counter
- **`quality-governor*.ts`**, **`quality-levers.ts`**: steps quality down or up from real frame times on every backend (lazy `quality-governor` chunk; off in automation). Each lever's setting has this one writer. See `docs/QUALITY_GOVERNOR.md`
- The post-processing pipeline is in `src/foliage/` (below), not here

#### `/src/foliage` — Content Creation

- **`index.ts`**: Validation and exports
- **`mushrooms.ts`**: Mushroom creation (caps, stems, faces)
- **`trees.ts`**: Tree/vegetation creation
- **`post-processing.ts`**: Post-FX entry (`PostFxPipeline`). The TSL graphs (bloom, depth of field, color grading, AA, AO) are in `post-processing-webgpu.ts`, loaded by `import()` into the `postfx-webgpu` chunk; uniforms are in `post-processing-uniforms.ts`. See `docs/POSTFX_STACK.md`
- **`*-batcher.ts`**: Optimized rendering for foliage. New and ported batchers extend `InstancedBatcher` (`src/core/batcher/instanced-batcher.ts`; slots, linked meshes, attributes, uploads and dispose live there, and one `instanced-batchers` frame system updates them all) and get a row in `tests/batcher-parity.test.ts`. See `docs/ARCHITECTURE.md` ("Instanced batchers")

#### `/src/audio` — Audio System

- **`audio-system.ts`**: Web Audio API wrapper, playback control
- **`beat-sync.ts`**: Beat detection and synchronization
- **`generative/`**: the default generative soundtrack (lazy `generative-music` chunk). `GenerativeEngine` queues steps 200 ms ahead on the audio clock and fires visuals when a step is heard; notes go to a `GenerativeVoiceSink`: the garden DSP worklet when it loads, `SynthVoice` (Web Audio nodes) otherwise or with `?no_dsp`
- **`worklet/`**: the garden DSP engine's main-thread side (lazy `garden-audio` chunk): `GardenAudioEngine` loads `public/candy_dsp.wasm` (C++ in `emscripten/dsp/`, `npm run build:dsp`) into the `candy-garden` AudioWorklet and sends note events through a SharedArrayBuffer ring (posted batches without isolation). Music Garden plan and engine reference: `docs/MUSIC_GARDEN.md`
- **`garden/`**: the garden sequencer (lazy `garden` chunk, loaded once a chime tulip or drum puffball exists): plays planted flora in time with the soundtrack, the tracker (`beat-sync.ts`) or on its own clock, through the garden patches in `PATCH_RANGE.free` or `SynthVoice`. Pure core (`sequencer.ts`, `clock.ts`), wiring in `conductor.ts` / `index.ts`. See `docs/MUSIC_GARDEN.md` (slice B)
- Music reactivity integration

#### `/src/world` — World Generation

- **`generation.ts`**: Terrain, chunk generation, heightmap
- **`state.ts`**: World state, foliage tracking, animation state
- **Entities**: live entities are owned by the `entities` registry; `state.ts` lists are read-only views. Kinds, hooks and the view rule: `docs/ARCHITECTURE.md` ("Entity kinds")
- **`document/`**: The versioned `WorldDocument` (valibot schema, migrations, IndexedDB store, `.candyworld` codec, legacy importer, command-log session; `remote-store.ts` / `shared-sync.ts` for shared worlds). See `docs/SAVE_SYSTEM.md`

#### `/src/gameplay` — Gameplay Mechanics

- **`rainbow-blaster.ts`**, **`chord-strike.ts`**, **`harpoon-line.ts`**, **`jitter-mines.ts`**: Weapon/ability systems
- **`objectives/`**: Melody quest chains and the journal (lazy `objectives` chunk)

#### `/src/particles` — Particle Systems

- GPU-accelerated particle systems
- Bounds validation (matches WASM physics bounds)

#### `/src/compute` — GPU Compute Shaders

- Compute shader implementations for performance-critical tasks

#### `/src/utils` — Utilities

- **`wasm-loader.ts`**: WASM initialization and ground height queries
- **`profiler.ts`**: Performance profiling
- **`startup-profiler.ts`**: Boot sequence instrumentation

#### `/src/ui` — User Interface

- **`loading-screen.ts`**: Progress tracking during boot
- UI components and overlays

#### `/assembly` — WebAssembly (AssemblyScript)

- **`physics.ts`**: Particle physics simulation (bounds: X±128, Y[-100,500], Z±128)
- **`constants.ts`**: Physics and memory constants
- **`particles.ts`**: Particle spawning and lifecycle
- **`animation.ts`**: Animation calculations
- **`foliage.ts`**: Foliage data structures

### Build & Bundling Strategy

`vite.config.js` splits the bundle with a first-match-wins `manualChunks` function: `vendor`, lazy feature chunks (`authoring`, `net`, `photo-mode`, `save-ui`, `debug`, `objectives`, `map-loader`, ...), a few boot-order leaves (`platform`, `weather-shared`, `log`), and everything else in `app`. Which module lands where, which cycles are accepted, and the size budget are documented in `docs/APP_CHUNK_SPLIT.md`; that file is the only description of the chunk layout, so keep this section pointing there. After moving or renaming a module, run `pnpm run build:ci` and compare `dist/chunks/` with a build from `main`.

## Development Patterns

### Physics & Collision

Ground height queries:

```typescript
// Fast WASM-backed query (cached, spatial grid)
import { getUnifiedGroundHeightTyped } from '../systems/physics/physics-math.ts';
const height = getUnifiedGroundHeightTyped(x, z);

// Alternative (direct WASM call)
import { getGroundHeight } from '../utils/wasm-loader.ts';
const height = await getGroundHeight(x, z);
```

Physics grid: Spatial indexing for collision checks. Update grid after moving objects:

```typescript
import { populatePhysicsGrids } from '../systems/physics/index.ts';
populatePhysicsGrids(); // Called in main initialization
```

### Material & Geometry Creation

Reuse geometries and materials for performance:

```typescript
// ❌ Avoid repeated geometry creation
for (let i = 0; i < 100; i++) {
    const geo = new THREE.BoxGeometry(1, 1, 1);
}

// ✓ Create once, reuse
const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
const meshes = Array.from({ length: 100 }, () => new THREE.Mesh(sharedGeo, mat));
```

Use `clearcoat` materials for the candy aesthetic:

```typescript
const material = new THREE.MeshPhysicalMaterial({
    color: 0xff69b4, // Pastel pink
    roughness: 0.3,
    metalness: 0.0,
    clearcoat: 0.8,
    clearcoatRoughness: 0.2,
});
```

### Animation Storage

Store animation metadata in `userData`:

```typescript
mesh.userData.animationType = 'bounce'; // or 'rotate', 'drift', etc.
mesh.userData.animationOffset = Math.random() * Math.PI * 2; // Desynchronize
mesh.userData.animationSpeed = 1.0;
```

The game loop reads these in `game-loop.ts` during animation updates.

### Async Initialization

Use deferred initialization for heavy work post-boot:

```typescript
import { initDeferredVisuals, initDeferredVisualsDependencies } from '../core/deferred-init.ts';
// Runs after scene is visible, doesn't block initial load
```

### Profiling & Performance

Enable startup profiler:

```typescript
import { enableStartupProfiler } from '../utils/startup-profiler.ts';
enableStartupProfiler({ enableConsole: true, saveToFile: true });

// Mark phases
import { startPhase, endPhase } from '../utils/startup-profiler.ts';
startPhase('my-phase');
// ... work ...
endPhase('my-phase');
```

Check performance budget:

```bash
npm run budget:check  # Verify chunk size constraints
```

## Testing

### Gate and repo guards

`npm run test:fast` is the PR gate (`.github/workflows/node-protocol-tests.yml`, contract in `docs/CI_CONTRACT.md`). Besides the node-only suites it runs the guards below; `typecheck` and `lint` have their own workflows (`typecheck.yml`, `lint.yml`). `typecheck`, `lint` and `test:cycles` compare against a committed baseline in `scripts/`; `test:baselines` fails a PR that raises one.

- `npm run typecheck`: `tsc --noEmit` error count (baseline 0)
- `npm run lint`: ESLint problem count (`scripts/eslint-baseline.json`)
- `npm run test:cycles`: runtime import cycles reachable from `src/main.ts` (0/0)
- `npm run check:root-files`: a tracked top-level file or directory not on `scripts/root-files-allowlist.json` fails; so does an entry that is no longer there. Put new scripts in `scripts/`, notes in `docs/`
- `npm run test:docs-symbols`, `test:plan-integrity`, `test:foliage-barrel`, `test:baselines`: docs cite real `CONFIG` knobs, `weekly_plan.md` is not vandalised, foliage modules do not import their barrel, no baseline goes up

### Native memory tests

- `npm run check:memory-layout`: static layout check (overlaps, `--memoryBase`, raw offsets, built binary)
- `npm run test:native-memory`: heap/boids/growth/instantiate-fallback tests against the real AS build
- `npm run test:native-batch-parity`: C++ ↔ AS ↔ JS batch ground heights through the production bridges (C++ tier needs `build:emcc`; `CANDY_PARITY_REQUIRE_CPP=1` makes it mandatory)
- `npm run check:native-exports`: every AS export (`assembly/index.ts`, listed by name) and C++ export (exports.txt + `EMSCRIPTEN_KEEPALIVE`) has a caller in `src/`/`tests/`, and no lookup names a missing export (0/0 ratchet, `scripts/native-exports-baseline.json`); also fails while `src/utils/native-exports.generated.ts` (the exact C++/AS signatures, from `npm run gen:native-types`) is stale. `getNativeFunc('name')` is typed by name from it

### Garden audio tests

- `npm run test:garden-events`: the worklet's SPSC event ring (two real threads) and the posted-batch fallback
- `npm run test:generative-scheduler`: notes on the audio-clock grid through frame jitter and stalls, visuals when heard, DSP/fallback sink selection
- `npm run test:dsp-render`: `candy_dsp.wasm` rendered offline (golden RMS/centroid in `tests/fixtures/dsp-golden.json`, harmonics, NaN/denormal safety, sample-accurate timing, duck, 64 voices < 1 ms per quantum, the generative engine end to end). Skips without `build:dsp`; `CANDY_DSP_REQUIRE=1` makes it mandatory. `-- --update` refreshes the golden file

- `npm run test:garden-flora`, `test:garden-sequencer`, `test:garden-placement` (Music Garden slice B, all in `test:fast`): chime tulip / drum puffball entities through the command log; the garden sequencer's clock, key, falloff, modes and `SynthVoice` fallback; build-mode placement end to end. `npm run test:garden-live` (after `npm run build`, needs Chromium) boots the built app with plants beside the spawn

### Shared worlds tests

- `npm run test:world-sync`: co-editing protocol (convergence under reordering, duplicates and loss)
- `npm run test:shared-worlds`: validator, `validate-world` handler, remote store, offline sync/merge
- `npm run test:supabase-rls`: migration + advisor-style lints + every RLS policy on a plain Postgres (`PGHOST`… ; skipped without one)
- `npm run check:net-chunk` (after `vite build`): single-player boot never reaches the `net` chunk or supabase-js

### Day cycle and post-FX tests

- `npm run test:cycle-lighting`: steps all 960 s of the day cycle, with rain and storm; every light and opacity inside `CYCLE_LIGHT_RANGES`, no jump between steps
- `npm run test:postfx-upscale`: FSR 1 runs after tone mapping, and only below full resolution

### Shader warmup test

- `npm run test:warmup-live` (after `npm run build`, needs Chromium; not in `test:fast`): boots like a player's browser and fails when the first frame compiles more than 2 programs (`window.__shaderCompiles`). See `docs/WEBGPU_CONTEXT.md` ("Shader warmup")

### Frame sanity (`npm run test:frame-sanity`)

- Draws the Core world in headless Chromium (WebGL2 and WebGPU, day and night) and checks frame statistics: not white, not black, sky and ground differ, night darker than day, no flashing. Runs on PRs that touch `src/**` (`frame-sanity.yml`), not in `test:fast`. Needs `npm run build:ci` first; `-- webgl night` runs one combination. Frames land in `smoke-artifacts/frame-sanity/`
- `npm run test:frame-stats` (in `test:fast`): each check goes red on a synthetic bad frame. Limits: `tests/support/frame-stats.mjs`. See `docs/CI_CONTRACT.md`

### WASM Physics Test (`npm run test:wasm`)

- Verifies particle physics stays within world bounds
- Bounds: X[±128], Y[-100, 500], Z[±128]
- File: `tests/wasm.mjs`
- Duration: ~2 seconds
- Run: `node tests/wasm.mjs` (requires built WASM)

### Smoke Test (`npm run test`)

- Boots the full application in Chromium with WebGPU enabled
- Checks for console errors during initialization
- Verifies `window.__sceneReady` flag
- File: `tests/smoke-runner.mjs`
- Duration: ~2–3 minutes (includes shader warmup, world gen)
- Run: Requires `dist/` folder; builds if missing

### Full Integration Test (`npm run test:integration`)

1. Builds WASM: `npm run build:wasm`
2. Runs WASM test: `npm run test:wasm`
3. Runs smoke test: `npm run test`

**CI Requirements**: Node 24+ (`engines`), Playwright installed, Chromium with WebGPU enabled (Chrome 113+)

## Configuration & Constants

### Global Config (`src/core/config.ts`)

- Color palette
- Physics grid dimensions and bounds
- Audio settings (script processor node vs audio worklet)
- Debug flags (profiler, accessibility)

### Physics Constants (`assembly/constants.ts`)

- Particle world bounds (sync with test expectations)
- Memory layout for WASM
- Grid dimensions

### Compile Flags (toolchain contract)

- **AssemblyScript** (`build:wasm`): linear-memory MVP + `--enable bulk-memory`, `--memoryBase 589824 --initialMemory 16 --maximumMemory 256`. No `--enable simd` (`assembly/` has no `v128` code), no `--textFile`/`--sourceMap` in prod (`build:wasm:debug` adds them; `npm run check:dist-wasm` guards `dist/`). No `--exportRuntime`, no `--enable reference-types`. No `asconfig.json`, so no `--target`; `--enable gc` (Wasm GC) is not used. `--memoryBase` must equal `HEAP_BASE_FLOOR` from the memory layout table (`scripts/memory-layout.mjs`); `npm run check:memory-layout` enforces it.
- **Emscripten** (`emscripten/build.sh`): `-O2 -flto -fno-exceptions` for compile and link, MT and ST; `-msimd128` (no `-mrelaxed-simd`); `-pthread`, `PTHREAD_POOL_SIZE=4` (MT); `STACK_SIZE=1MB`; no `WASM_BIGINT=0`; no `-lembind`; `EXPORTED_RUNTIME_METHODS` includes `HEAP8,HEAPU8,HEAP32,HEAPF32`. Do not pass `-s MINIFY_WASM_IMPORTS_AND_EXPORTS` (internal setting; emcc rejects it). `npm run verify:emcc:manifest` enforces the `-O` level and `STACK_SIZE` against `AGENTS.md`, the forbidden flags, and the prod AS flags. emsdk is pinned in `.emsdk-version`; a mismatch warns, `CANDY_STRICT_EMSDK=1` makes it fatal.
- **Garden DSP** (`emscripten/dsp/build.sh`): a standalone reactor for the AudioWorklet: same `-O2 -flto -msimd128`, `--no-entry`, `STANDALONE_WASM=1`, fixed 2MB memory, 64KB stack, no imports; no pthreads, shared memory, OpenMP, `-ffast-math` or memory growth. Every export is `dsp_*`. `verify:emcc:manifest` enforces the flags against `AGENTS.md`; `npm run check:dsp-wasm` checks the binary.
- **Native memory**: fixed AS regions come only from the generated layout; JS buffers in native memory use `malloc`/`free` through `src/utils/native-memory.ts`, whose views re-derive after `memory.grow`. A struct passed by pointer is declared in `scripts/native-structs.json` and written through `defineNativeStruct`. See `docs/NATIVE_LAYER.md`.
- **WebGPU** is preferred; a failed boot probe falls back to WebGL2 (badge shows `WEBGL2 FALLBACK`, no GPU compute). Device limits are adapter-clamped, and the canvas `colorSpace` matches `outputColorSpace` — see `docs/WEBGPU_CONTEXT.md` and `docs/webgl-fallback.md`.

### Map/World Constants (`src/world/generation.ts`)

- `DEFAULT_MAP_CHUNK_SIZE` — Chunk resolution (default: 8)
- Terrain size: 300×300 units
- Fog range: 20–100 units

## TypeScript & Linting

- **Target**: ES2022 (target and modules)
- **Mode**: Strict (`strict: true` in tsconfig.json)
- **Module resolution**: `bundler` (Vite-compatible)
- **No comments on config options**: Trust TypeScript's strict checking

**Type checking is part of the gate.** `npm run typecheck` (`scripts/tsc-ratchet.mjs`, workflow `.github/workflows/typecheck.yml`) fails on any `error TSnnnn` above the baseline in `scripts/tsc-baseline.json`, which is 0. Run it before pushing. ESLint is ratcheted the same way (`npm run lint`).

## Git & Branching

- **Main branch**: `main` (production-ready)
- **Commit messages**: Describe the _why_, not the _what_. Reference issues if applicable.
- **Pull requests**: Squashed or rebased; comprehensive test results required before merge.

## Stable Builds

Known-good builds are `stable-YYYY-MM-DD[-label]` tags + GitHub Releases + `https://test.1ink.us/candy-world/stable/` (uploaded through the storage.noahcohn.com deploy API). Release candidates are `rc-…` tags (`--rc`). Rollback triggers and commands are in `docs/RELEASES.md`. Promote with `npm run release:stable -- <label>` from a clean `main` after a browser walk-around. If the full world won't boot, `?preset=minimal` is safe mode. See `docs/RELEASES.md`.

## Common Issues & Troubleshooting

### WebGPU Not Available

- Requires Chrome/Edge 113+ (or newer with experimental features enabled)
- Integrated GPUs may not support WebGPU; use a discrete GPU for testing
- Check `chrome://gpu` for WebGPU status

### WASM Import Failures

- Ensure `npm run build:wasm` completes successfully
- Check `src/wasm/candy_physics.wasm` exists
- Top-level await requires the `es2022` build target (set in `vite.config.js` and `tsconfig.json`)

### Long Boot Times

- First run after `npm run build`: Shader compilation (~30–60s), world generation (~20–30s)
- Subsequent runs are faster (caches warm)
- Check profiler output for bottlenecks: `enableStartupProfiler({ saveToFile: true })`

### Physics Grid Misalignment

- After moving many objects, call `populatePhysicsGrids()`
- Grid dimensions defined in `CONFIG.physics.gridDimensions` (src/core/config.ts)

### Audio Worklet Issues

- Fallback to `ScriptProcessorNode` is automatic if worklet fails
- Enable debug logging: `CONFIG.audio.useScriptProcessorNode = true` (forces fallback)

## Performance & Optimization

### Key Metrics

- Target: 60 FPS on WebGPU-capable hardware
- Budget: `tools/build-optimizer/budgets.json` (`npm run budget:check`; `app` 820 KB, `vendor` 1.5 MB); Vite also warns above 500 KB per chunk
- Scene complexity: 30 trees, 20 mushrooms, 15 clouds (tunable via CONFIG)

### Optimization Techniques

- **Code splitting**: feature chunks load on demand; the layout and its constraints are in `docs/APP_CHUNK_SPLIT.md`
- **Material batching**: `src/systems/material-batcher.ts` combines materials
- **Region culling**: `src/systems/region-manager/region-manager.ts` hides distant regions
- **Particle bounds**: WASM enforces world bounds; particles beyond are recycled

### Profiling

```bash
npm run analyze           # Bundle composition
npm run analyze:bundle   # Size breakdown
npm run budget:check     # Verify size constraints
npm run optimize        # Apply all optimizations (experimental)
```

## Adding New Features

### New Foliage Element

1. Create factory in `src/foliage/` (e.g., `createCactus()`)
2. Define material (use `MeshPhysicalMaterial` with clearcoat for candy look)
3. Create geometry using Three.js primitives or custom shapes
4. Add animation metadata to `userData` if needed
5. Export and import in `src/world/generation.ts`
6. Tune color/size in `src/core/config.ts` (if global)

### New Game System

1. Create file in `src/systems/` (e.g., `my-system.ts`)
2. Export initialization function
3. Register it as a scheduler `System` (add it to `FRAME_SYSTEMS` in `src/core/game-loop-systems.ts`, or call `registerSystem()` at runtime), or hook it into deferred init. See `docs/ARCHITECTURE.md`
4. Add a chunk rule if it is heavy and lazy (edit `vite.config.js` `manualChunks`; read `docs/APP_CHUNK_SPLIT.md` first, since a lazy chunk that `app` awaits at boot deadlocks it). New files in an existing `systems/` folder inherit that folder's rule

### New Audio Track

1. Add `.mp3` or `.ogg` to `public/audio/`
2. Load via `AudioSystem.loadTrack(url)`
3. Sync to beat with `BeatSync` if reactive
4. Lazy-load audio module to not block boot

## Further Reading

- **Quick-start**: `docs/QUICKSTART.md` — 5-minute orientation; `docs/DEVELOPER_CONTEXT.md` — hotspots and gotchas; `docs/SETUP_GUIDE.md` — environment and Emscripten
- **Architecture**: `docs/ARCHITECTURE.md` — Frame phases, system registration, the fixed step, entity ownership
- **Chunks and budget**: `docs/APP_CHUNK_SPLIT.md` — the `manualChunks` layout, accepted cycles, size budget
- **CI**: `docs/CI_CONTRACT.md` — what each gate runs and catches
- **Quality governor**: `docs/QUALITY_GOVERNOR.md` — Frame-time driven quality steps, the levers, the settings switch and `?governor=`
- **Progression**: `docs/PROGRESSION.md` — Unlocks, their item sources and effects, adding one
- **Grove composer**: `docs/GROVE_COMPOSER.md` — Music stones, the pattern model, `compose` commands, voices and cues
- **Input**: `docs/INPUT.md` — Actions, contexts, adding a binding, rebinding
- **Authoring**: `docs/AUTHORING.md` — Build mode, world commands, the WorldDocument command log
- **Shared worlds**: `docs/SHARED_WORLDS.md` — Publishing, share links, the co-editing protocol and conflict model, RLS
- **Music Garden**: `docs/MUSIC_GARDEN.md` — The garden DSP engine (AudioWorklet + C++), patches, event transports, timing, and the planned flora slices
- **Dream Map**: `docs/DREAM_MAP.md` — Explored ground, how it is stored, the map projection, and what is not built yet
- **Rainbow**: `docs/RAINBOW_OPTICS.md` — The optical model (bow angles, dispersion, scattering table) behind the sky rainbow, and when it forms
- **Tests**: `tests/README.md` — Detailed test documentation
- **Copilot Instructions**: `.github/copilot-instructions.md` — Visual style, materials, TSL usage
- **Map Generation**: `tools/map-generator/` — Custom terrain generation tool
- **Visual Regression**: `tools/visual-regression/` — Visual testing infrastructure
