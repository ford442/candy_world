# AGENTS.md

## Project Overview

**Candy World** (also known as "Siphon Part I") is a 3D nature exploration experience featuring a pastel candy-colored landscape with smooth, glossy graphics. It is a WebGPU-based interactive world with procedurally generated terrain, animated foliage (trees, mushrooms, flowers, clouds), dynamic weather systems, day/night cycles, music reactivity, and first-person physics-based movement.

### Key Features

- **WebGPU Rendering**: Modern GPU API for high-performance 3D graphics using Three.js
- **Hybrid WASM Architecture**: Dual WebAssembly modules for physics and compute
- **Procedural Generation**: Dynamic terrain, foliage placement, and environmental effects
- **Audio Reactivity**: MOD/XM/IT/S3M music playback with visual reactivity
- **Dynamic Weather**: Rain, storms, and atmospheric effects with seasonal cycles
- **Interactive Gameplay**: First-person exploration with pointer-lock mouse look, WASD movement, abilities (dash, jitter mine, phase shift), and a tracker-pattern music HUD

---

## Technology Stack

| Component          | Technology                                        | Purpose                                                             |
| ------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| Rendering          | Three.js ^0.186.1 + WebGPU                        | 3D graphics with `MeshPhysicalMaterial` for candy gloss             |
| Build System       | Vite ^5.0.0                                       | Module bundling, dev server, and production builds                  |
| Language           | TypeScript ^5.9.3 (ES2020 target, ES2022 modules) | Application source code                                             |
| Physics (Required) | AssemblyScript ^0.27.37 → WASM                    | Stateful physics, collision detection, spatial grid                 |
| Compute (Optional) | C++17 + Emscripten → WASM                         | SIMD-optimized math, animations, particle physics, mesh deformation |
| Audio              | libopenmpt.js                                     | Module music playback (.mod, .xm, .it, .s3m)                        |
| Styling            | CSS3                                              | UI themes, animations, responsive design                            |
| Testing            | Playwright + custom Node.js test runners          | Smoke tests, WASM bounds tests, visual regression                   |
| Package Manager    | pnpm (primary) / npm                              | Dependency management (`pnpm-lock.yaml` present)                    |

---

## Directory Structure

```
/root/candy_world/
├── src/                          # Main TypeScript source
│   ├── audio/                    # Audio system, beat sync
│   ├── compute/                  # GPU compute shaders (TSL), mesh deformation, particles, noise
│   ├── core/                     # Config, input handling, scene init, game loop, HUD, deferred init
│   │   └── input/                # Input handling, audio controls, playlist manager
│   ├── foliage/                  # Trees, mushrooms, flowers, clouds, sky, terrain, water, wind
│   │   └── batcher/              # Foliage batching sub-systems
│   ├── gameplay/                 # Rainbow blaster, jitter mines, harpoon line, chord strike
│   ├── particles/                # GPU and CPU particle systems, compute shaders
│   │   └── shaders/              # Particle shader code
│   ├── rendering/                # Materials, culling system, shader warmup, WebGPU limits
│   │   └── culling/              # Culling types, components, and system
│   ├── systems/                  # Physics, weather, music reactivity, unlocks, analytics
│   │   ├── adapters/             # Legacy adapter types
│   │   ├── analytics/            # Analytics core, types, performance tracking
│   │   ├── asset-streaming/      # Asset streaming infrastructure and types
│   │   ├── interfaces/           # Shared interfaces (e.g., IParticleSystem)
│   │   ├── performance-budget/   # Performance budget core, overlay, types
│   │   ├── physics/              # Physics states, types, abilities
│   │   ├── save-system/          # Save types, database, system implementation
│   │   └── weather/              # Weather atmosphere, effects, ecosystem
│   ├── types/                    # Global TypeScript type definitions
│   ├── ui/                       # Loading screen, accessibility menu, toasts, announcer, save menu
│   │   └── save-menu/            # Save menu styles, slots, settings
│   ├── utils/                    # WASM loader barrel, profiler, geometry dedup, startup profiler
│   ├── wasm/                     # WASM bindings, type definitions, compiled candy_physics.wasm
│   ├── world/                    # World generation, state management
│   ├── accessibility-index.ts    # Accessibility system entry point
│   └── main.ts                   # Application entry point (re-exports from core)
├── assembly/                     # AssemblyScript source (physics module)
│   ├── index.ts                  # The wasm ABI: every export by name (check:native-exports)
│   ├── physics.ts                # Collision detection, spatial grid
│   ├── animation.ts              # Arpeggio step state machine
│   ├── animation_batch.ts        # Batch animation operations
│   ├── batch.ts                  # Batch operations
│   ├── constants.ts              # Memory layout constants
│   ├── discovery.ts              # Discovery system logic
│   ├── foliage.ts                # Foliage-specific helpers
│   ├── material_batch.ts         # Material batching
│   ├── math.ts                   # Ground height, frequency → hue
│   └── particles.ts              # Particle physics
├── emscripten/                   # C++ source (compute/animations)
│   ├── animation.cpp             # Arpeggio step state machine
│   ├── animation_batch.cpp       # Foliage batch animations (shiver/spring/float/cloud bob)
│   ├── batch.cpp                 # Batch distance culling
│   ├── fluid.cpp                 # Fluid simulation
│   ├── lod_batch.cpp             # LOD factors + matrix composition
│   ├── math.cpp                  # Ground height (scalar + SIMD batch), OpenMP team cap
│   ├── particle_physics.cpp      # CPU particle fallback
│   ├── physics.cpp               # Physics computations
│   ├── build.sh                  # Build script; ANIMATION_FUNCTIONS is the whole C++ ABI
│   ├── exports.txt               # Committed export manifest (CI is source of truth)
│   ├── vendor/libomp.a           # Vendored OpenMP static archive (kept tracked)
│   └── omp.h                     # OpenMP headers
├── tools/                        # Build and optimization tools
│   ├── build-optimizer/          # Bundle analysis, tree-shaking audit, compression benchmark, budgets.json
│   ├── map-generator/            # Procedural map generation CLI (TypeScript)
│   └── visual-regression/        # Playwright-based visual regression tests
├── test/                         # Manual TS compilation / integration tests
├── tests/                        # Smoke tests, WASM tests, accessibility tests
├── docs/                         # Architecture and feature documentation
├── public/                       # Static assets, compiled WASM
├── dist/                         # Vite production build output
├── style.css                     # Global styles imported by core/main.ts
├── dev.sh                        # Dev script: sources emsdk, builds Emscripten, runs Vite
├── index.html                    # Main HTML with UI, import maps, loading screen
├── vite.config.js                # Vite configuration with manual chunking
├── tsconfig.json                 # TypeScript configuration
├── package.json                  # npm scripts and dependencies
├── pnpm-lock.yaml                # pnpm lockfile (primary package manager)
└── deploy.py                     # SFTP deployment script
```

---

## Build Commands

### Development

```bash
# Standard development (runs dev.sh; attempts Emscripten build, then Vite)
npm run dev

# Instant Play — auto-enters spawn chunk after scene ready (low graphics)
npm run dev:fast

# If you do not have Emscripten installed, the Emscripten step skips gracefully
```

## Quick dev boot

- Default: `npm run dev` → click Enter (Play path)
- Instant: `npm run dev:fast` → auto-enters spawn chunk
- Full world QA: `?boot=explore` or `BOOT_PATH=explore npm run test:world`

### Production Build

```bash
# Full production build (AssemblyScript WASM + Emscripten C++ WASM + Vite)
npm run build

# Full production build plus the tools/build-optimizer analysis pass
# (no extra wasm-opt pass: asc --optimize and emcc -O2 already run Binaryen)
npm run build:optimized
```

### Specific Build Steps

```bash
# Build AssemblyScript physics module only (prod: .wasm, no .wat, no map, no sourceMappingURL)
# Output: src/wasm/candy_physics.wasm
npm run build:wasm

# Same flags plus src/wasm/candy_physics.wat and a source map (npm run dev uses this)
npm run build:wasm:debug

# Build C++ native module only (requires Emscripten in PATH)
# Outputs both multi-threaded (public/candy_native.*) and single-threaded (public/candy_native_st.*)
npm run build:emcc

# Bundle/asset analysis and optimization tools (tools/build-optimizer)
npm run optimize
npm run optimize:assets
npm run optimize:split

# Analyze bundle size, tree-shaking, and compression
npm run analyze
npm run analyze:bundle
npm run analyze:treeshake
npm run analyze:compress

# Check performance budgets
npm run budget
npm run budget:check
```

### Map Generation

```bash
# Run the procedural map generator CLI
npx tsx tools/map-generator/cli.ts
# or
npm run generate:map
```

### Testing

```bash
# Smoke test: starts Vite preview, launches Chromium with WebGPU flags,
# waits for window.__sceneReady, and verifies no console errors
npm run test

# WASM particle bounds test: loads candy_physics.wasm in Node.js and
# verifies particle physics stay within world bounds for 100+ frames
npm run test:wasm

# Integration: builds WASM then runs both test suites above
npm run test:integration

# WebGL2 fallback smoke: hides navigator.gpu so boot falls back to WebGL2, then asserts it
RENDERER=webgl npm run test

# Verify Emscripten exports after a build (needs candy_native.wasm)
npm run verify:emcc

# Lexical export-manifest lint (no em++ required; CI Tier 1)
npm run verify:emcc:manifest
```

### Emscripten export CI (source of truth)

- **Tier 1** (`.github/workflows/emscripten-ci.yml`): path-filtered PRs/pushes run `pnpm run verify:emcc:manifest` — asserts `build.sh` selection ⊆/`==` committed `emscripten/exports.txt`. No emsdk.
- **Tier 2** (`.github/workflows/emscripten-verify.yml`): pull requests that touch the native ABI or its bridges (path-filtered), release tags, nightly `main`, and `workflow_dispatch` install the pinned emsdk, run `CANDY_DEBUG=0 pnpm run build:emcc`, then `check:native-artifacts` (MT, ST and DSP artifacts exist, validate and expose every `exports.txt` name; fail-closed, because `build.sh` exits 0 without em++), `verify:emcc --strict`, and the C++ parity tests with `CANDY_PARITY_REQUIRE_CPP=1`. Not a required check (emsdk can flake, and a path-filtered check that never starts would block unrelated PRs). The contract is in `docs/CI_CONTRACT.md` ("Native tier on pull requests").
- After changing `emscripten/build.sh` or `*.cpp` exports, refresh with `pnpm run verify:emcc:manifest -- --write` (or a local `build:emcc`) and commit `exports.txt`. The manifest lint also fails if an `EMSCRIPTEN_KEEPALIVE` function is missing from `ANIMATION_FUNCTIONS` (EXPORT_KEEPALIVE=1 exports it anyway) or a declared name has no definition.
- **Dead exports / stale lookups** (`pnpm run check:native-exports`, in `test:fast`): every AS export (`assembly/index.ts`, names only, no `export *`) and every C++ export (exports.txt + KEEPALIVE) must have a caller in `src/` or `tests/`, and every `getNativeFunc('x')` / `exports.x` must name a real export. Baseline `scripts/native-exports-baseline.json` is 0/0 and can only shrink. To add an export, call it from TS (or a test) in the same PR; to drop one, remove it from `assembly/index.ts` or from `build.sh` together with its `EMSCRIPTEN_KEEPALIVE`.

### Preview & Deploy

```bash
# Preview production build locally
npm run preview

# Deploy to server via SFTP (requires Python + paramiko)
python3 deploy.py
```

---

## WASM Architecture

### Module 1: AssemblyScript (`candy_physics.wasm`)

- **Purpose**: Stateful physics engine and collision detection
- **Language**: AssemblyScript (TypeScript-like, compiles to WASM)
- **Location**: `assembly/*.ts`
- **Output**: `src/wasm/candy_physics.wasm` (dev), `public/candy_physics.wasm` (prod)
- **Required**: **Yes** — physics will not work without this module

Key capabilities:

- Spatial grid collision system (16×16 cells, 16-unit cells, origin at -128, -128)
- Player physics state management
- Position/animation data batching
- Ground height queries using FBM noise
- Discovery and foliage helper logic
- Particle physics updates and spawn bursts

### Module 2: Emscripten/C++ (`candy_native.wasm`)

- **Purpose**: Stateless compute functions, SIMD-optimized math
- **Language**: C++17 with OpenMP pragmas and SIMD (`-msimd128`; no `-mrelaxed-simd`)
- **Location**: `emscripten/*.cpp`
- **Output**:
    - `public/candy_native.js` + `public/candy_native.wasm` (multi-threaded, with pthread)
    - `public/candy_native_st.js` + `public/candy_native_st.wasm` (single-threaded fallback)
- **Required**: **No** — has JavaScript fallbacks for all functions

Key capabilities:

- Unified ground height (platforms, cache) and the SIMD batch ground height
- Player physics assist (`updatePhysicsCPP`, tested by `test:character-native`)
- Foliage batch animations for the ECS bridge, arpeggio step, foliage interaction batches
- LOD factors, instanced pose → matrix/color, distance culling
- CPU particle fallback, fluid simulation step, boids, discovery grid, ECS slabs

Every export has a caller (`npm run check:native-exports`). #2026 slice 1 deleted the 93 that
had none (the scalar animation calculators, mesh deformation, the bootstrap pthread, the
noise/fast-math twins, the percussion/melodic/effects batches).

### Module 3: Garden DSP (`candy_dsp.wasm`)

- **Purpose**: the polyphonic synth engine behind the garden AudioWorklet: wavetable / 2-op FM /
  kick / noise voices (64), a per-voice SVF and envelope, a shared Freeverb and a sidechain beat duck
- **Language**: C++17, SIMD over the 128-frame render quantum (`-msimd128`)
- **Location**: `emscripten/dsp/*.cpp`, built by `emscripten/dsp/build.sh` (`npm run build:dsp`;
  `npm run build:emcc` builds it after `candy_native`)
- **Output**: `public/candy_dsp.wasm` only: a standalone reactor with no JS glue and no imports
- **Loaded by**: `src/audio/worklet/garden-engine.ts` fetches the bytes and posts them to
  `src/audio/worklet/garden-processor.ts`, which instantiates them inside `AudioWorkletGlobalScope`
  (no fetch, no threads there)
- **Required**: **No** — without it the generative soundtrack plays through `SynthVoice`
- **ABI**: every `EMSCRIPTEN_KEEPALIVE` function in `emscripten/dsp/*.cpp`, all named `dsp_*` (no
  export list). `scripts/check-dsp-wasm.mjs` checks the linked binary; `check:native-exports` and
  `gen:native-types` (`DspExports`) cover it like the other two modules. See `docs/MUSIC_GARDEN.md`

### Build Behavior

The build system gracefully handles missing Emscripten:

- If `em++` is not found, the build skips C++ compilation and removes stale artifacts
- JavaScript fallbacks are used for all native functions
- The application runs in "JavaScript fallback mode"
- If `em++` is found but the MT or ST compile fails, `build:emcc` removes both tiers' artifacts and
  exits 1 (it used to exit 0, so `npm run build` could ship a missing or stale `candy_native*`)

---

## Critical Technical Directives

### Emscripten Build Safety

```bash
# Optimization level in emscripten/build.sh is -O2 — compile AND link, MT AND ST.
# Change build.sh and this line together, and only after a measured -O3 pass
# keeps exports.txt + `pnpm run verify:emcc:manifest` green. The manifest lint
# fails if the two disagree.

# Artifacts: candy_native.{js,wasm} (MT: -pthread, SHARED_MEMORY, INITIAL_MEMORY=64MB,
# MAXIMUM_MEMORY=512MB) and candy_native_st.{js,wasm} (ST: 64MB -> 256MB).
# Both: -flto -fno-exceptions -msimd128, STACK_SIZE=1MB, no -lembind, and
# EXPORTED_RUNTIME_METHODS includes HEAP8/HEAPU8/HEAP32/HEAPF32 (the JS bridges
# read Module.HEAPF32; without it they fall back to views over wasmMemory).
# No -mrelaxed-simd (no source uses a relaxed intrinsic; ST is the Safari
# fallback) and no WASM_BIGINT=0 (no export passes i64). STACK_SIZE is also the
# default pthread stack, and every big C++ buffer is static or heap.
# Release builds define NDEBUG (CANDY_DEBUG=1 does not): without it libc++ links
# vfprintf for its abort messages, +10KB on the ST module.
# MT: PTHREAD_POOL_SIZE=4, and math.cpp caps the OpenMP team at the same size.
# emsdk is pinned in .emsdk-version (7.0.5); build.sh warns on any other
# version and continues. CANDY_STRICT_EMSDK=1 (CI/release) makes it fatal.
# `verify:emcc:manifest` fails if -mrelaxed-simd or WASM_BIGINT=0 come back, if
# MT/ST STACK_SIZE disagree with this file, or if an env knob has no default.

# Do NOT pass -s MINIFY_WASM_IMPORTS_AND_EXPORTS=0 (or MINIFY_WASM_EXPORT_NAMES).
# Both are *internal* Emscripten settings; emcc 7.0.5 rejects them on the
# command line. At -O2 + ASSERTIONS=0 emcc minifies wasm import/export names and
# the generated glue maps them back, so Module._<name> is stable. Our loaders only
# go through the glue. The manifest lint fails if either flag reappears.

# Assertions are DISABLED by default (ASSERTIONS=0) and ERROR_ON_UNDEFINED_SYMBOLS
# is relaxed so missing exports fall back to JS. Set CANDY_DEBUG=1 to enable
# assertions for debugging (this also disables name minification).

# Garden DSP (emscripten/dsp/build.sh) loads in AudioWorkletGlobalScope, so:
# candy_dsp.wasm: -O2 -flto -msimd128, --no-entry, STANDALONE_WASM=1, FILESYSTEM=0, INITIAL_MEMORY=2MB, STACK_SIZE=64KB, ALLOW_MEMORY_GROWTH=0, ERROR_ON_UNDEFINED_SYMBOLS=1, SUPPORT_LONGJMP=0 (else setThrew is exported)
# Same -O level as candy_native. No -pthread / -fopenmp / -matomics /
# SHARED_MEMORY / WASM_WORKERS / AUDIO_WORKLET (the worklet cannot start
# threads, and the module must load without cross-origin isolation), no
# -ffast-math (NaN guards), no -mrelaxed-simd, no memory growth (the worklet's
# output views over memory.buffer would detach). An import is a link error.
# Every export is dsp_* and only emscripten/dsp/ exports dsp_*.
# `verify:emcc:manifest` enforces all of it; scripts/check-dsp-wasm.mjs checks
# the linked binary (no imports, exports == KEEPALIVE set, memory fixed).
```

### AssemblyScript Build (`build:wasm`)

- Physics WASM (`src/wasm/candy_physics.wasm`) is **linear-memory MVP** + bulk-memory:
  `--enable bulk-memory --memoryBase 589824 --initialMemory 16 --maximumMemory 256`
  is the contract (the `build:wasm:debug` `.wat` shows `(memory $0 16 256)`). No `--exportRuntime`
  and no `--enable reference-types`. No `--enable simd`: `assembly/` has no `v128` code, so the
  flag changed nothing (the binary is byte-identical without it). Add it back with the first
  `v128` loop; `verify:emcc:manifest` fails on the flag without SIMD code.
- Prod `build:wasm` passes no `--textFile` and no `--sourceMap`, so the shipped module has no
  `sourceMappingURL` (it pointed at a map that was never deployed). `build:wasm:debug` is
  `npm run build:wasm -- --textFile … --sourceMap`; `npm run check:dist-wasm` (Bundle Budget CI)
  fails if `dist/` has a `.wat`, a `.wasm.map` or a module with a `sourceMappingURL`.
- Fixed linear-memory regions live in **one table**, `scripts/memory-layout.mjs`, which generates
  `assembly/memory_layout.ts` and `src/utils/native-memory-layout.ts`. `--memoryBase` must equal
  its `HEAP_BASE_FLOOR` so the AS runtime heap (StaticArrays, `malloc`) starts above every
  region. `npm run check:memory-layout` fails on overlaps, stale generated files, a mismatched
  `--memoryBase`, or a raw offset declared outside the table.
- JS-owned buffers in AS memory come from the exported `malloc`/`free` (`assembly/allocator.ts`,
  via `src/utils/native-memory.ts`). Never use `__new` as malloc, and never hold a TypedArray
  over native memory across a native call (memory growth detaches it): use `NativeF32.view`.
  See `docs/NATIVE_LAYER.md`.
- There is **no `asconfig.json`**, so there is no `--target`. Do not re-add `--target wasm-gc`
  (it named a non-existent asconfig target and was a no-op).
- `--enable gc` (Wasm GC proposal, WIP in asc) is **not** used. Opt in only if a feature
  actually needs managed Wasm GC; dropping it produced a byte-identical `.wasm`.

### WebGPU Requirements

- **WebGPU is preferred, WebGL2 is the fallback.** When the boot probe fails (no `navigator.gpu`,
  `requestAdapter()` → null, …) the world boots on `WebGPURenderer({ forceWebGL: true })`. Only if
  WebGL2 fails too does boot stop at the diagnostics screen (`src/ui/webgpu-fatal.ts`). See
  `docs/WEBGPU_CONTEXT.md` and `docs/webgl-fallback.md`.
- Chrome 113+, Edge 113+, or WebGPU-enabled browser for the full experience
- SharedArrayBuffer requires COOP/COEP headers (configured in Vite dev server)
- Uses Three.js WebGPU renderer with TSL (Three.js Shading Language)
- Top-level await in dependencies is preserved by targeting `es2022` / `esnext`
- One `GPUDevice` per page, requested only by `probeWebGPU()` in `src/rendering/gpu-context.ts`.
  Requested limits are adapter-clamped (`min(adapter.limits[k], desired[k])`); read granted vs
  requested from `window.webgpuProbe`.

### WebGL2 fallback

Automatic when WebGPU cannot start; forced with `?renderer=webgl`, `?webgl`, `?webglLite=1`,
`localStorage candy.renderer=webgl` or `window.setRenderer('webgl')`. On WebGL2 the graphics tier
is clamped to `low` (no shadows / post-FX), `__computeDisabled` is set and `renderer.compute()` is
a no-op, so every compute system runs its CPU/WASM tier. The renderer badge reads
`WEBGL2 FALLBACK`; the reason is on `window.rendererFallbackReason` and the WebGPU stage that
failed stays on `window.webgpuProbe`. `RENDERER=webgl npm run test` smokes it. See
`docs/webgl-fallback.md`.

### Memory Layout (AssemblyScript)

The physics module uses a fixed memory layout:

- `POSITION_OFFSET` (0): Object positions array
- `ANIMATION_OFFSET` (4096): Animation state
- `OUTPUT_OFFSET` (8192): Output buffer for batch operations
- `MATERIAL_DATA_OFFSET` (12288): Material data
- `PLAYER_STATE_OFFSET` (16384): Player physics state (8 floats)
- `COLLISION_OFFSET` (16416): Collision object data (up to 4096 objects)
- `GRID_HEADS_OFFSET`: Spatial grid heads (calculated from collision end)
- `GRID_NEXT_OFFSET`: Spatial grid next pointers
- `DYNAMIC_RADII_OFFSET`: Dynamic foliage radii (max 512 plants)

### Security / Runtime Headers

Vite is configured to emit the following headers (required for `SharedArrayBuffer` / pthreads):

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

---

## Code Style Guidelines

### TypeScript / JavaScript

- **TypeScript-first**: Almost all application code is in `.ts` files under `src/`
- Use ES2020+ features (top-level await, optional chaining, `const` / `let`)
- Module imports **must** use `.ts` extensions (Vite + `allowImportingTsExtensions` handles resolution)
- Three.js imports via importmap in `index.html` (e.g., `three`, `three/webgpu`, `three/tsl`)
- Target module system is `ES2022` with `bundler` resolution; compilation target is `ES2020`
- No ESLint, Prettier, or Biome configuration is present in the repo; follow existing conventions

### AssemblyScript

- Explicit type annotations required (`f32`, `i32`)
- Use `load<T>()` and `store<T>()` for memory access
- Export functions with proper type signatures
- Constants defined in `constants.ts`

### C++

- C++17 standard
- Use `EMSCRIPTEN_KEEPALIVE` for exported functions
- SIMD enabled with `-msimd128` (no relaxed SIMD)
- OpenMP pragmas for parallelization (`#pragma omp parallel for`)

### Visual / Aesthetic Conventions

- **Palette**: Pastel candy colors (e.g., `#FF69B4`, `#87CEFA`, `#98FB98`, `#FFD1DC`)
- **Materials**: Prefer `MeshPhysicalMaterial` with `clearcoat` for glossy surfaces; `MeshStandardMaterial` for matte/ground
- **Roughness**: Low (0.2–0.4) for shiny candy, high (~0.8) for clay-like matte
- **Comment tags for tunable aesthetics** (pick the tag that matches the file):
    - `// PALETTE:` or `// 🎨 PALETTE:` — **primary in `src/foliage/*`** for material/color tuning
    - `// Visual Impact:` — systems, config, and cross-cutting render knobs (`grep -rn "Visual Impact:" src/`)
    - `// Music Impact:` — channel / uniform strength in batchers and `music-reactivity.ts`
- **Geometry**: Anchor objects at their base by translating geometry after creation; call `computeVertexNormals()` after modification

### Music Reactivity & Biome / Channel-to-Shader Binding Conventions

- **Single source of truth for channel bindings**: `assets/music-bindings.json`. Defines per-biome channel lists (`biomes.arpeggio_grove.shimmer: [3,4]`, `hueShift`, `noteColor`; same for `crystalline_nebula`, `sky_moon`), `sky_moon.melody_channel`, `sky_wave` propagation timing, per-object `tracker_channel` (portamento_pine, wisteria_cluster, luminous_plants), and `weatherReactivity`. Pre-parse these into `readonly number[]` consts at module load (zero per-frame cost).
- **TSL uniforms (the binding surface)**: `src/systems/biome-uniforms.ts`. `BiomeUniforms.arpeggioGrove.{shimmer, hueShift, noteColor}`, `crystallineNebula.{shimmer, amplitudeScale, noteColor}`, `skyMoon.{moonNoteColor, moonIntensity}`, plus `SkyUniforms` and `LuminousPlantUniforms`. All created once with `uniform()`. **Never reassign the node** — only mutate `.value` in place (use `.lerp(target, 0.1)` for colors). 128-slot note→color LUT DataTextures (HalfFloat) + sampling nodes (`skyNoteColorNode`) live here too.
- **Binding & update logic**: Centralized in `MusicReactivitySystem.update()` (`src/systems/music-reactivity/music-reactivity.ts:301+`).
    - Accumulate volumes (or first active `.note`) from the pre-parsed channel lists.
    - Apply `nightGate = 0.2 + (1.0 - dayNightBias) * 0.8`.
    - Smooth/decay toward rest values when silent.
    - Also owns BeatSync-driven "Sky Wave" (capture moonNoteColor on beat → timed lerp into foliage noteColors over `propagation_ms`).
    - Calls batcher `.update(audioState, dayNightBias)` for pose/ADSR work.
- **Shader consumption pattern** (in foliage batchers at material graph construction time):
    ```ts
    import { BiomeUniforms, getBiomeUniforms, type BiomeId } from '../systems/biome-uniforms.ts';
    const biome: BiomeId = 'arpeggio_grove';
    const u = getBiomeUniforms(biome);
    // ...
    const dynamicFrond = mix(base, accent, u.hueShift);
    emissiveNode = rim.add(base.mul(audioEmissive)).add(u.shimmer.mul(shimmerColor).mul(3.0));
    // Often combined with uTwilight (from foliage/sky.ts) and CONFIG noteColorMap
    ```
    Mark tunable values with `// Music Impact:` (bindings), `// PALETTE:` (foliage aesthetics), or `// Visual Impact:` (systems-level). See **docs/CANDY_MATERIAL_COOKBOOK.md** → Comment tags.
    Prefer `getBiomeUniforms(biomeTag)` + `userData.biome` on objects over direct `BiomeUniforms.xxx` access when possible.
- **Batcher responsibilities**: `arpeggio-batcher.ts`, `mushroom-batcher.ts`, `tree-batcher.ts`, `portamento-batcher.ts` (and flower/wisteria/luminous variants) each own their TSL graphs + per-instance state machines (PlantPoseMachine). They consume the shared uniforms; MusicReactivitySystem owns the values.
- **Adding or extending a binding** (follow exactly):
    1. Extend `music-bindings.json` (new biome block or top-level config).
    2. Add pre-parsed channel consts + accumulators + uniform fields (biome-uniforms.ts + music-reactivity.ts binding block).
    3. Wire the new uniforms into 1+ batcher TSL graphs (small node expressions).
    4. Add representative objects (generation-decorators.ts or map.json).
    5. Extend `CONFIG.noteColorMap` if a new species palette is required.
    6. Test isolation with a tracker that exercises only the target channel(s).
- **Performance & style invariants** (hot path): Zero allocations in `update()` / TSL eval (module-scope scratch Colors, accumulators, `_scratch*` arrays only). Small fixed loops over binding lists. Night/twilight gating is the norm (`getDayNightBias`, `uTwilight`, `isNight`/`isDeepNight` from core/cycle and game-loop).
- **Note handling**: Notes arrive as strings ("C", "F#") or MIDI numbers. Use `CONFIG.noteColorMap.<species|global|sky|luminous_plants>` + helpers like `mapNoteToColor`. Chromatic index (0-11) → 0-127 LUT slot for index-driven uniforms.
- **Legacy vs. preferred**: `registerObject` + per-mesh `userData.flashColor` / `reactToNote` still exists for non-batched objects — prefer batcher + TSL for all new reactive content.
- **Debugging hooks**: `CONFIG.debugNoteReactivity`, live accumulators in music-reactivity.ts, profiler marks in game-loop.ts. Extend the performance-budget overlay or add a lightweight `debug/music-debug.ts` for channel→uniform visualizer (live bars + "simulate note" controls).
- **Documentation & change discipline**: When touching bindings, batchers, or wave behavior, update `weekly_plan.md` + create/append a focused doc (e.g. `MUSIC_WAVE_PROPAGATION.md` or `BIOME_BINDING.md`) and reference affected files in the summary. Follow the large-visual-change standard (technical summary + update IMPLEMENTATION_SUMMARY.md).

**Also update these existing sections (minor deltas applied in this edit):**

- Code Style / TypeScript: Note that `src/foliage/types.ts:ChannelData` must be kept in sync with the richer shape actually produced by `audio-system.ts` (or centralize the authoritative type).
- Adding New Features / New Game System: Music reactivity is the canonical example of "data-driven JSON bindings + TSL uniform groups + zero-alloc update + batcher TSL consumers".
- Documentation Standards: For music/biome/shader reactivity work, always reference `music-bindings.json` deltas + the specific batchers that consume the new uniforms.
- Existing Documentation Files list: Add `weekly_plan.md` (living planning artifact) and `docs/DEVELOPER_CONTEXT.md`.

---

## Testing Strategy

### Active Tests

1. **Smoke Test** (`npm run test` → `tests/smoke-runner.mjs`)
    - Starts Vite preview server on port 4173
    - Launches Chromium with WebGPU/Vulkan flags
    - Navigates to `http://localhost:4173`
    - Waits for `window.__sceneReady === true` (up to 25s)
    - Checks for console errors and canvas initialization
    - Ignores expected 404s for missing Emscripten fallbacks

2. **WASM Bounds Test** (`npm run test:wasm` → `tests/wasm.mjs`)
    - Loads `src/wasm/candy_physics.wasm` directly in Node.js
    - Tests particle update, spawn burst, and extreme velocity scenarios
    - Verifies particles stay within documented world bounds for 100+ frames
    - Validates AssemblyScript memory layout and export signatures

3. **Visual Regression** (`tools/visual-regression/`)
    - Playwright-based screenshot comparison
    - Run via `pnpm run test:visual` inside `tools/visual-regression/`
    - Local only: there is no workflow and no committed baseline. The picture check in CI is the frame check below
    - Supports viewpoints (`spawn`, `lake`, `forest`) and quality tiers (`medium`, `high`)

4. **Accessibility Tests** (`tests/accessibility-test.ts`)
    - TypeScript compilation and logic verification for the accessibility system
    - Tests color-blind modes, motion reduction, and announcer utilities

5. **Focus Trap Tests** (`tests/focus-trap.test.ts`)
    - Tests keyboard focus trapping for modal dialogs (playlist, accessibility settings)

6. **Ability HUD Accessibility** (`tests/ability-hud-accessibility.test.ts`)
    - Verifies ARIA attributes, keyboard shortcuts, and screen-reader labels on the ability HUD

7. **Plant Pose Machine** (`tests/plant-pose-machine.test.ts`, `npm run test:plant-pose`, in `test:fast`)
    - ADSR plant pose machine: attack/release ramps, day/night bias, per-instance isolation

8. **Frame sanity** (`tests/frame-sanity.mjs`, `npm run test:frame-sanity`; needs `npm run build:ci` first)
    - Draws the Core world in headless Chromium, WebGL2 and WebGPU, day and night, and checks frame statistics: not white, not black, sky and ground differ, night darker than day, no flashing
    - The checks themselves are in `tests/support/frame-stats.mjs`, proven red by `npm run test:frame-stats` (in `test:fast`)

### CI / GitHub Actions

- **Frame sanity** (`.github/workflows/frame-sanity.yml`): runs on PRs that touch `src/**`, `assembly/**`, `index.html`, `vite.config.js` or the lockfile. Uploads the frames on failure. See `docs/CI_CONTRACT.md`.
- pnpm is used in CI for dependency installation.

---

## Deployment Process

1. **Build**: `npm run build` creates optimized `dist/` folder
2. **Verify**: Run `npm run test` and `npm run test:wasm` before deploying
3. **Deploy**: `python3 deploy.py` uploads via SFTP

### Deployment Configuration (deploy.py)

- Target: `test.1ink.us/candy-world`
- Method: SFTP via paramiko
- Local source: `dist/`
- Uploads recursively preserving directory structure

---

## Environment Variables

| Variable      | Purpose                      | Default |
| ------------- | ---------------------------- | ------- |
| `CANDY_DEBUG` | Enable Emscripten assertions | `0`     |
| `SKIP_VERIFY` | Skip post-build verification | `0`     |

---

## Key Dependencies

### Runtime

- `three` (^0.186.1) — 3D rendering engine (WebGPU + TSL)
- `libopenmpt.js` — Module music player (loaded via script tag in `index.html`)

### Build

- `assemblyscript` (^0.27.37) — AssemblyScript compiler
- `vite` (^5.0.0) — Build tool and dev server
- `typescript` (^5.9.3) — Type checking
- `vite-plugin-wasm` — WASM support in Vite
- `vite-plugin-top-level-await` — Top-level await support. Pin `@swc/core` / `@swc/wasm` to `1.15.47` (`package.json` overrides): 1.16+ breaks the plugin (`missing field type` in `printSync`; Menci/vite-plugin-top-level-await#79).

### Development / Testing

- `@playwright/test` — E2E and visual regression testing
- `playwright` — Browser automation
- `tsx` — TypeScript execution for CLI tools and tests

---

## Documentation Standards

When implementing large visual changes:

1. Create a technical summary (e.g., `SKY_ENHANCEMENTS.md`)
2. Update `IMPLEMENTATION_SUMMARY.md`
3. Comment code with "Visual Impact" notes where uniform values define aesthetics

### Existing Documentation Files

- `README.md` — Human-facing project overview and quick start
- `docs/CANDY_MATERIAL_COOKBOOK.md` — Material presets, TSL patterns, music-reactivity gotchas (deep-links to source)
- `docs/MUSIC_MAP_BINDING.md` — Map/entity music override precedence and atmosphere bindings
- `docs/SETUP_GUIDE.md` — Development environment setup and Emscripten installation
- `IMPLEMENTATION_SUMMARY.md` — Feature implementation history
- `PERFORMANCE_MIGRATION_STRATEGY.md` — WASM migration guidelines (includes the "15% Rule") — lives at `docs/archive/PERFORMANCE_MIGRATION_STRATEGY.md`
- `docs/archive/MIGRATION_STATUS.md` — Tier table (TS / AS / C++ / WebGPU coverage), last updated 2026-07; archived
- `docs/archive/MIGRATION_TRACKER.md` — Prioritized 15% slices + issue links as of 2026-07; archived
- `SKY_ENHANCEMENTS.md` — Sky/weather system details
- `WEATHER_INTEGRATION_SUMMARY.md` — Weather system architecture
- `weekly_plan.md` — Living task board and completed work log (highest signal for "what just landed")
- `docs/DEVELOPER_CONTEXT.md` — High-level architecture, hotspots, and gotchas (read on onboarding)
- `docs/webgl-fallback.md` — WebGL2 fallback: when it engages, what is reduced, how to test it
- `CLAUDE.md` — Additional developer context and conventions

For music/biome/shader reactivity changes, also create or append a focused note (e.g. `MUSIC_WAVE_PROPAGATION.md` or `BIOME_BINDING.md`) and reference `music-bindings.json` + affected batchers.

---

## Troubleshooting

### "em++ not found"

Install Emscripten or work in JavaScript fallback mode. See `docs/SETUP_GUIDE.md` for installation steps. The build will not fail; it simply skips the native module.

### WebGPU not available

The world falls back to WebGL2 (badge: `WEBGL2 FALLBACK`). For the full experience use
Chrome/Edge 113+ with WebGPU enabled; check `chrome://gpu` and `window.webgpuProbe` for the stage
that failed.

### SharedArrayBuffer errors

Ensure COOP/COEP headers are set (handled by Vite dev server in `vite.config.js`).

### WASM build failures

Clean and rebuild:

```bash
rm -rf public/*.wasm public/candy_native*.js
cd src/wasm && rm -f candy_physics.wasm candy_physics.wat candy_physics.wasm.map
cd ../..
npm run build
```

### TypeScript import errors

Imports must use `.ts` extensions (e.g., `import { foo } from './bar.ts'`). Vite's bundler resolution handles this; do not omit the extension.

### Smoke test fails with timeout

The smoke test waits up to 25 seconds for `window.__sceneReady`. If it times out, check the browser console for shader compilation errors or WASM initialization failures.

---

## Cursor Cloud specific instructions

These notes are for agents running in the Cursor Cloud VM. The startup update script already runs `pnpm install`, `pnpm run build:wasm`, and `npx playwright install chromium`, so dependencies, the required physics WASM, and the Playwright browser are already in place when a session starts.

### Package manager

- Use **pnpm** at the repo root (a `pnpm-lock.yaml` is present and the root is a pnpm workspace that also includes `tools/visual-regression`). The `npm run <script>` aliases still work because they just invoke the same `package.json` scripts.

### Required physics WASM is not committed

- `src/wasm/candy_physics.wasm` is **gitignored** and is NOT produced by `npm run dev` / `dev.sh`. It must be generated with `pnpm run build:wasm` (the update script does this on startup). If physics/ground-height behaves oddly, rebuild it with `pnpm run build:wasm`.

### Emscripten is intentionally absent

- `em++` is not installed, so `dev.sh` / `build:emcc` print a warning and skip the optional C++ native module — the app runs in JavaScript fallback mode. This is expected, not an error. `candy_native*` 404s in the browser console are also expected.
- Keep `emscripten/exports.txt` in sync without em++ via `pnpm run verify:emcc:manifest` (Tier-1 CI). Use `-- --write` after editing `build.sh` / `*.cpp` export lists. Full `build:emcc` verification runs in GitHub Actions (`emscripten-verify.yml`) on native-touching PRs, tags and nightly, not in this VM.

### Headless GPU limitation (important)

- This VM has **no real GPU**. The app's logic fully boots headless (`window.__sceneReady === true`), physics/WASM run, and all DOM/HUD UI (start screen, jukebox, accessibility) is interactive — but actual 3D geometry often does **not** rasterize: WebGPU via SwiftShader is unstable (frequent "WebGPU Device Lost: Device was destroyed" during draw).
- Do not expect pixel-perfect 3D screenshots from the cloud VM. Treat `npm run test` (the smoke runner) as the canonical end-to-end check — it boots the full app, verifies scene readiness, and asserts the jukebox UI, and it **passes headless**.

### Running the app and tests

- Dev server: `npm run dev` → http://localhost:5173 (Vite default; emits required COOP/COEP headers). Click **Enter Dream** (Play path: spawn chunk, horizon streams).
- Instant Play: `npm run dev:fast` → opens `?boot=instant&graphics=low` and auto-enters after `__sceneReady`.
- Full World QA: `http://localhost:5173/?boot=explore` (or toggle Full World on the start screen).
- CORE sandbox (dev only): `?boot=core` or `?map=small`.
- Smoke test: `npm run test` builds nothing itself but runs `vite preview` on port 4173, so it needs a `dist/` first — run `npm run build:ci` (WASM + Vite, no Emscripten) before the first smoke run. `dist/` is gitignored. Default smoke is Play (`__sceneReady` + jukebox); `BOOT_PATH=explore npm run test` (alias `test:world`) clicks Enter. `FULL_BOOT=1` is a deprecated alias of Explore.
- Fast checks that need no browser/GPU: `npm run test:wasm` (physics bounds, ~1s), `npm run test:capabilities` (startup graphics resolver).
