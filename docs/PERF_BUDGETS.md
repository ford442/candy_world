# Systems budget

Batcher budgets (below) only cover foliage instancing. Every system that landed
with Feature Completeness carries its own numbers here, a profiler mark, an
overlay line under `?debug=1`, and a cap that is **enforced** — over-budget work
is rejected, not queued behind a log line.

Table of record: [`src/systems/performance-budget/systems-budget.ts`](../src/systems/performance-budget/systems-budget.ts)
(`SYSTEM_BUDGETS`). The numbers below and that table must move together;
`npm run test:budgets` fails if the table loses a system, a cap, or its headroom.

| System           | Frame ms | VRAM MB | Caps (enforced)                       | Profiler mark                | Skip on low / CI                               |
| ---------------- | -------- | ------- | ------------------------------------- | ---------------------------- | ---------------------------------------------- |
| Shadows (CSM)    | 3.0      | 48      | `cascades` 4, `localShadowLights` 2   | `shadows.csmUpdate`          | Yes — WebGL / `low` / CI use the plain sun map |
| Clustered lights | 1.5      | 8       | `lights` 128, `lightsPerCluster` 32   | `clusteredLights.bin`        | Yes — `?no_clustered`, WebGL, `low`            |
| Irradiance GI    | 1.0      | 12      | `probes` 4096, `probesPerFrame` 32    | `gi.probeBake`               | Yes — probes off on `low` / CI                 |
| Post-FX stack    | 2.5      | 64      | `passes` 10                           | `postfx.render`              | Yes — DoF + GTAO are `high`-only               |
| Particles        | 2.0      | 32      | `totalParticles` 65536, `emitters` 32 | `particles.update`           | No — density scales instead                    |
| Rigid bodies     | 1.0      | 0       | `bodies` 64 (`MAX_DYNAMIC_BODIES`)    | `rigidBodies.step`           | No — costs nothing while the pool is empty     |
| Fauna            | 1.5      | 6       | `instances` 96, `perSpecies` 40       | `fauna.update`               | No — instance count scales instead             |
| Authoring        | 1.0      | 1       | `perChunk` 48, `total` 600            | `system.authoring.buildMode` | No — off until build mode opens                |

These are **starter ceilings to design against, not measurements.** A feature PR
that profiles its system replaces its row here and in `SYSTEM_BUDGETS` in the
same change. The eight frame budgets sum to 13.5 ms, leaving ~3 ms of a
16.67 ms frame for scene draw and the game loop.

## Enforcement, not logging

Each cap is applied at the point work is admitted, and the rejection is what
keeps the budget:

- `spawnRigidBody()` refuses past `MAX_DYNAMIC_BODIES` — body-body collision is
  an O(n²) sweep, so this cap is load-bearing.
- `createEmitter()` grants a smaller pool when the particle budget is tight and
  returns `null` when there is no headroom left; `burstAt()` drops the burst.
- Fauna spawning clamps to `maxInstances` and now honours `maxPerSpecies`, so
  one species cannot eat the whole population.
- Build mode refuses a placement past `perChunk` authored entities in its 32 m
  chunk, or past `total` in the world, with a "this grove is full" toast
  (`systems/authoring/chunk-budget.ts`, [`AUTHORING.md`](./AUTHORING.md)).
- Clustered lighting drops lights past `maxLights`; the local shadow-slot pool
  denies extra shadow maps. Both report the rejection through
  `recordCapRejection()` so a silent drop still shows up in the overlay.

`enforceCap()` returns the number of units the caller may actually use and warns
once per cap per session. Callers must honour the return value — a cap that is
logged but not applied is not a budget.

## Runtime overlay

`?debug=1` adds a **Systems Budget** section next to Batcher Stats, listing every
system with its live counts against their caps, self-reported ms against its
frame budget, estimated VRAM, and a `Rejected by cap` list of anything that hit
a limit. A system that is switched off still gets a line saying why (`off — WebGL
/ low / CI`); a missing row means the module never loaded.

Telemetry providers live in
[`src/systems/performance-budget/systems-telemetry.ts`](../src/systems/performance-budget/systems-telemetry.ts)
and are registered only on the `?debug=1` path, so a production boot pays
nothing for the overlay.

## CI policy

Headless CI runs on SwiftShader and **cannot** hit 60 fps. Frame-time and VRAM
budgets are authoritative on real GPUs only.

- `npm run test:budgets` (`tests/systems-budget.test.ts`) asserts that caps
  reject over-budget work, that marks are recorded, and that every system has a
  telemetry row. It asserts nothing about elapsed time.
- The smoke test keeps ignoring GPU frame time. Do not add an FPS assertion to
  it; a red smoke run on a software rasteriser tells you nothing about the
  budget.
- Shader compiles are asserted by count, which is the same on every GPU:
  `npm run test:warmup-live` reads `window.__shaderCompiles`
  ([`WEBGPU_CONTEXT.md`](./WEBGPU_CONTEXT.md), "Shader warmup"). It is not in
  any workflow yet.

---

# Per-frame allocation

Garbage made every frame comes back as GC pauses, and visuals here are locked
to the music, so a hitch is visible. `npm run test:alloc` measures how many
bytes the frame loop allocates on the main thread and fails when that rises.
It is a ratchet like `test:cycles`, but on a measured number, so it has a
tolerance. It is **not** in `test:fast` or in any workflow yet (see
[`CI_CONTRACT.md`](./CI_CONTRACT.md)).

```bash
npm run build:ci        # or npm run build; test:alloc measures whatever dist/ holds
npm run test:alloc      # measure, then compare with scripts/alloc-baseline.json
```

## Method

`tests/alloc-loop.mjs`:

1. Starts its own `vite preview` on port 4181 (`ALLOC_PORT`) with
   `--strictPort` and fails if anything already listens there, so it never
   measures a stale `dist/` behind someone else's server. It prints the build:
   `dist/BUILD_INFO.json`'s commit when present, otherwise the build time, the
   entry chunk and the checkout's HEAD.
2. Launches Chromium with the loop-smoke flags (`tests/support/chromium-launch.mjs`,
   shared with `tests/smoke-runner.mjs`), opens `?boot=explore&graphics=low`,
   waits for `__sceneReady`, clicks `#startButton`, waits for `__worldHealth`.
   The camera does not move.
3. Warms up **1800 frames**. Bytes per frame fall for roughly the first 1500
   frames after entering the world (76 KB → 52 KB in one run), while hot
   functions tier up and optimised code stops allocating temporaries. With a
   300-frame warm-up the three windows drifted down by 24%.
4. Measures **3 windows of 600 rAF frames** (a frame count, not wall-clock
   time; headless has no vsync and runs at 25–55 fps here). For each window,
   the CDP `HeapProfiler.startSampling` runs with `samplingInterval: 4096`,
   `includeObjectsCollectedByMinorGC: true` and
   `includeObjectsCollectedByMajorGC: true`. Without the two include flags
   the profile keeps only what is still alive when it stops: a 3 s window
   showed 83 KB without them and 10.5 MB with them.
5. Adds **typed-array and `ArrayBuffer` backing stores**. These live outside
   the V8 JS heap (V8 keeps a typed array's elements on-heap only up to
   64 bytes), so the heap profiler sees a `new Float64Array(1024)` as about
   130 bytes of wrapper and misses the 8 KB. An init script wraps every
   typed-array constructor and `ArrayBuffer` in a `Proxy`, counts fresh
   backing stores (not views on an existing buffer such as wasm memory or
   `subarray`), and samples one call stack per 16 KB allocated. The wrapper
   also replaces each prototype's `constructor`, because three.js compares
   `array.constructor === Int16Array`. Its own bookkeeping is left out of
   every total.
6. Sums `selfSize` per function over the profile tree and maps bundle
   positions to source through the hidden source maps (`sourcemap: 'hidden'`;
   `source-map` is a devDependency). A builtin (`Set.prototype.add`,
   `subarray`) has no script, so its bytes are charged to the calling
   function and shown as `caller → add`. **A heap row's line is the line the
   allocating function starts on**, not the allocating statement: the
   sampling profile attributes bytes to functions. A backing-store row's line
   is the `new X(...)` call itself.
7. Reports each window (bytes per frame, heap and backing-store split, fps,
   sample count, and whether chunk streaming changed during the window), the
   median, the spread, totals for `src/`, `node_modules` and other, and the
   top 20 allocators. It writes `node_modules/.cache/candy-alloc/latest.json`.

`scripts/alloc-ratchet.mjs` then compares the median with
`scripts/alloc-baseline.json`. Only `bytesPerFrame` is compared; every other
field is informational:

- above `bytesPerFrame × (1 + tolerancePct/100)`: fail, listing the top
  allocators that are new or grew;
- more than the tolerance below: pass, and print the `-- --update` command;
- a different renderer than the baseline's: print, **not compared**, exit 0;
- different `--windows`, `--frames` or `--warmup`: fail as not comparable;
- a scheduler system that threw or was disabled during the run: fail, since
  the run measured a smaller loop.

`npm run test:alloc -- --update` rewrites the baseline and refuses to raise
it unless `--allow-increase` is also given. Nothing updates it automatically,
and `test:baselines` refuses a raised `bytesPerFrame` in a PR.

## First measurement (2026-12-02)

`npm run build:ci` build (no emsdk in the container, so the native tier was
AssemblyScript/JS, not C++), Chromium 158.0.8127.36 headless, renderer
**webgpu** on a **SwiftShader fallback adapter** (`google / swiftshader`),
three 0.186.1.

**56,117 B/frame**: 47,582 in `src/`, 8,582 in `node_modules` (three.js),
114 other. Backing stores were 0–3 B/frame, so the clean loop makes
essentially no typed arrays per frame. Chunk streaming did not change during
any window.

| B/frame | function                              | source                                                        |
| ------: | ------------------------------------- | ------------------------------------------------------------- |
|   6,883 | `updateEcosystem`                     | `src/systems/weather/weather-ecosystem.ts:45`                 |
|   6,461 | `triggerGrowth`                       | `src/foliage/animation.ts:64`                                 |
|   5,717 | `animateFoliage`                      | `src/foliage/animation.ts:357`                                |
|   4,920 | `computeVertexNormals`                | `three/build/three.core.js:19366`                             |
|   3,637 | `FaunaSystem.update`                  | `src/systems/fauna/fauna-system.ts:147`                       |
|   2,607 | `updateEcosystem → Set.prototype.add` | `src/systems/weather/weather-ecosystem.ts:45`                 |
|   1,821 | `updateFoliageAnimationLoop`          | `src/systems/music-reactivity/music-reactivity-foliage.ts:17` |
|   1,522 | `ArpeggioBatcher.update`              | `src/foliage/arpeggio-batcher.ts:414`                         |
|   1,318 | `updateFoliageBatcherLOD`             | `src/systems/batcher-lod.ts:302`                              |
|   1,119 | `queueExtended`                       | `src/foliage/batcher/foliage-batcher-core.ts:399`             |
|   1,011 | `runFrame`                            | `src/core/scheduler/scheduler.ts:201`                         |
|     837 | `sample`                              | `src/core/input/actions/action-layer.ts:340`                  |
|     608 | `updateFoliageMaterials`              | `src/foliage/animation.ts:273`                                |
|     607 | `updateVisualsPhase`                  | `src/core/game-loop-visuals.ts:89`                            |
|     507 | `processPhysicsBatch → Float32Array`  | `src/foliage/batcher/foliage-batcher-core.ts:631`             |
|     461 | `flush`                               | `src/core/batcher/instanced-batcher.ts:301`                   |
|     439 | `_resolveQueries`                     | `three/build/three.webgpu.js:86605`                           |
|     433 | `queue`                               | `src/foliage/batcher/foliage-batcher-core.ts:302`             |
|     424 | `raycast`                             | `src/utils/interaction-utils.ts:19`                           |
|     410 | `processSimpleBatch`                  | `src/foliage/batcher/foliage-batcher-core.ts:536`             |

The `processPhysicsBatch → Float32Array` row is the heap wrapper of a
`Float32Array` view (on a native buffer, so no backing store), not a fresh
array.

## Second measurement (2026-12-18): the top five rows removed

Same configuration (`build:ci`, native tier **as/js**: AssemblyScript loaded,
no C++ build; Chromium 158.0.8127.88, webgpu on SwiftShader, three 0.186.1,
still camera). Three consecutive runs gave **31,773, 30,458 and 31,209
B/frame** (`src/` 29,039 / 27,701 / 28,159), against 56,287 for `main` on the
same machine that day. The baseline is the median run, 31,209.

### What the bytes were

Almost every byte in the old top rows was a **16-byte object**, which in this
Chromium is a boxed double (a `HeapNumber`). The sample sizes show this:
`HeapProfiler` samples carry a size, and those rows held nothing else. The
`→ add` row was the exception: hash tables of about 2 KB. Three mechanisms
produced the boxes:

1. **Numbers in `userData`.** userData objects come in many hidden classes, so
   V8 reads and writes their fields through the megamorphic path. Loading a
   double field that way allocates a fresh heap number, and storing one does
   too. Replayed on the live world, a store into `mushroom.userData.wobbleCurrent`
   cost 15.8 B and a read of `userData.minScale` about 12 B. A store into
   `Object3D.position.x`, `rotation._z` or `quaternion._x` cost under 1 B, so
   three's math objects are not the problem.
2. **Doubles passed to a call that is not inlined** are boxed for the call
   (fauna's `sampleBakedGroundNormalInto(x, z, out)`, which is too big to
   inline; three's `setXYZ` inside `computeVertexNormals`).
3. **A `Set` cleared every frame.** `clear()` drops the table, and the next
   adds regrow it from the smallest size.

The scratch-view `subarray` calls were not a measurable source. Nor was the
`|| []`: the profile showed no array-sized samples in those rows.

### What changed

| Before (B/frame) | Row                            | Change                                                                                                                                                    |
| ---------------: | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   6,883 + 2,607 | `updateEcosystem` (+ `→ add`)  | Claims are a per-frame integer stamp, and wetness a field, on one fixed-shape object per mushroom held in a `WeakMap`. Gone from the table.                |
|           6,461 | `triggerGrowth`                | Growth limits cached per userData object (`WeakMap`, fixed shape), still written to userData. Gone.                                                       |
|           5,717 | `animateFoliage`               | `animationOffset` read only on the fallback path; shared frozen empty `noteBuffer`/config; the wobble view made only when the buffer has notes. Now ~3,750. |
|           4,920 | `computeVertexNormals` (three) | The ribbon computes its normals in place, with the same arithmetic in the same order (bit-identical, `tests/ribbon-normals.test.ts`). Gone.               |
|           3,637 | `FaunaSystem.update`           | `sampleBakedGroundNormalAt(buffer, xIndex, zIndex, out)`: indices instead of floats. Now ~1,250.                                                          |

`scratchView` (`animation.ts`) now keeps one view per region and rebuilds it
when the AS memory's buffer changes, instead of making a `subarray` per call.
`wasmBatchGrowth`, `wasmBatchBloom` and `wasmBatchScaleAnimation` are
`const … = null` in `wasm-loader-core.ts`, so those WASM branches never run:
growth, bloom and the scale animation always take the JS path.

### Top 20 now (run 3)

| B/frame | function                             | source                                                        |
| ------: | ------------------------------------ | ------------------------------------------------------------- |
|   3,751 | `animateFoliage`                     | `src/foliage/animation.ts:400`                                |
|   1,894 | `updateFoliageAnimationLoop`         | `src/systems/music-reactivity/music-reactivity-foliage.ts:17` |
|   1,787 | `updateFoliageMaterials`             | `src/foliage/animation.ts:316`                                |
|   1,424 | `ArpeggioBatcher.update`             | `src/foliage/arpeggio-batcher.ts:414`                         |
|   1,302 | `updateFoliageBatcherLOD`            | `src/systems/batcher-lod.ts:302`                              |
|   1,215 | `FaunaSystem.update`                 | `src/systems/fauna/fauna-system.ts:147`                       |
|   1,153 | `queueExtended`                      | `src/foliage/batcher/foliage-batcher-core.ts:399`             |
|     963 | `runFrame`                           | `src/core/scheduler/scheduler.ts:201`                         |
|     800 | `sample`                             | `src/core/input/actions/action-layer.ts:342`                  |
|     593 | `updateVisualsPhase`                 | `src/core/game-loop-visuals.ts:97`                            |
|     525 | `flush`                              | `src/core/batcher/instanced-batcher.ts:301`                   |
|     496 | `_resolveQueries`                    | `three/build/three.webgpu.js:86605`                           |
|     449 | `processPhysicsBatch`                | `src/foliage/batcher/foliage-batcher-core.ts:631`             |
|     449 | `queue`                              | `src/foliage/batcher/foliage-batcher-core.ts:302`             |
|     436 | `processPhysicsBatch → Float32Array` | `src/foliage/batcher/foliage-batcher-core.ts:631`             |
|     386 | `flushSimpleBatches`                 | `src/foliage/batcher/foliage-batcher-core.ts:954`             |
|     342 | `processPhysicsBatch → subarray`     | `src/foliage/batcher/foliage-batcher-core.ts:631`             |
|     342 | `processSimpleBatch`                 | `src/foliage/batcher/foliage-batcher-core.ts:536`             |
|     332 | `processExtendedBatch → Float32Array` | `src/foliage/batcher/foliage-batcher-core.ts:774`             |
|     329 | `_update`                            | `three/build/three.webgpu.js:33882`                           |

`updateFoliageMaterials` moves between runs with the weather (the wet-surface
lerp runs only in rain); it was 686 in another run.

Most of what remains is the same first mechanism: number reads and writes on
`userData` in the batchers and in `animateFoliage`, such as `wobbleCurrent`,
`animationOffset` in `queue` and `originalY`. Moving the hot per-entity fields
out of `userData` into typed storage is the follow-up, not more local patches.

### How to find a row's statement

The profile names functions, not statements. What worked here:

- Rerun with inlining off (`--js-flags=--no-turbo-inlining
  --max-maglev-inlined-bytecode-size=0`), so callees get their own rows.
  Doubles returned from or passed to the now-separate calls then box too, so
  use this only to split a row.
- Read the sample sizes in the raw profile (`profile.samples[].size`), not
  only the totals: a 16-byte object is a heap number here.
- Copy the suspect loop into the page and run it on the live objects (found
  with `Runtime.queryObjects`) under `HeapProfiler.startSampling`, one
  statement at a time.
- `--js-flags=--trace-turbo-inlining` (browser stdout, `DEBUG=pw:browser`) says
  which calls stayed out of line.

## Tolerance: 8%

Repeatability on one build, one machine: nine runs before backing stores were
counted gave medians of 51,426–57,056 B/frame (the highest 6.8% over the
middle). Six runs after gave 54,605–57,617 (5.5% end to end). A 5% tolerance
would have failed clean runs, so it is 8%. The planted
`new Float64Array(1024)` adds about 8.2 KB/frame, +13.5% in its run, and fails
with that call at the top of the table
(`src/systems/fauna/fauna-system.ts:150`). A smaller regression, under about
4.5 KB/frame, can pass; use the top-20 table to see it.

## Limits

- **Sampled.** The heap side is a statistical sample (one per 4 KB on
  average); small or rare allocations can be missed, and a pool refilled every
  N frames is averaged over the window.
- **Function, not statement.** Heap rows name the allocating function's first
  line.
- **Main thread only.** Workers, the AudioWorklet and wasm linear memory are
  not measured; each needs its own CDP target and could be a later ratchet.
  Backing stores made by natives (`TextEncoder.encode`, `structuredClone`,
  `Response.arrayBuffer`) are not counted either.
- **Per frame, not per second.** Headless has no vsync and the frame rate
  varies by machine and from window to window. Work driven by timers or the
  audio clock rather than by frames shows up as more bytes per frame when
  the frame rate drops.
- **Machine class.** A software WebGPU adapter (SwiftShader, as here)
  allocates differently from hardware. The baseline is valid for the machine
  class that produced it, and the ratchet warns when the adapter differs.
- **Renderer.** One committed baseline, for webgpu. `RENDERER=webgl2 npm run
test:alloc` measures the WebGL2 fallback and reports it without comparing.
- **Native tier.** The baseline came from a build without the C++ tier. A
  `npm run build` with emsdk runs different per-frame code; the ratchet warns
  on the mismatch. Re-baseline from the build the gate will run on.
- **Re-baseline on every three.js bump** (r187 reportedly reduces renderer
  allocation), and when Chromium changes major version.

---

# Batcher Performance Budgets

Candy World now tracks foliage batcher pressure with both build-time budgets and runtime telemetry.

## Build-time budget report

Use:

```bash
npm run budget:batchers
```

This reads `assets/map.json`, maps entity types to batchers, and reports:

- map instance count per batcher
- budgeted max instances
- utilization status (pass/warn/error)
- estimated VRAM footprint

Config lives in:

- `tools/build-optimizer/batcher-budgets.json`
- Script: `tools/build-optimizer/src/batcher-budget.ts`

## Runtime telemetry

When running with `?debug=1`, the debug panel now shows a live **Batcher Stats** section:

- total active instances / capacity
- draw-call estimate
- estimated VRAM
- top 5 most-populated batchers

Telemetry source: `src/foliage/batcher-telemetry.ts`

## Cross-batcher consolidation landed

Glowing flower placement now routes through `SimpleFlowerBatcher` instead of a separate glowing-only registration path, reducing active batcher/shader variant pressure in dense flower maps while preserving the glowing beam behavior (`forceBeam` path).

## Map-driven preallocation

`metadata.expectedInstanceCounts` can now be authored in map JSON and is exposed via `LoadedCandyMap.getExpectedInstanceCounts()`.

Generation currently uses this hint to pre-size `TreeBatcher` capacity before initialization, preventing dynamic growth spikes during startup streaming.

---

# Dynamic Rigid Bodies

The dynamic rigid-body layer (`assembly/rigidbody.ts` +
`src/systems/physics/rigid-bodies.ts`) simulates a _small_ number of bumpable
interactive props. It is deliberately not a general-purpose physics world.

## Budget

| Knob                 | Value                             | Where                                                                          |
| -------------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| `MAX_DYNAMIC_BODIES` | **64**                            | `assembly/constants.ts`, mirrored in `src/systems/physics/rigid-body-types.ts` |
| Bytes per body       | 64 (16 × f32)                     | `RIGID_BODY_STRIDE`                                                            |
| Total pool           | 4 KB                              | managed `StaticArray`, allocated once                                          |
| Substep              | 1/120 s, max 8 per frame          | `MAX_SUBSTEP` / `MAX_SUBSTEPS`                                                 |
| Frame delta clamp    | 0.1 s                             | `MAX_FRAME_DT` — a tab-restore hitch cannot tunnel a body                      |
| Speed clamp          | 80 u/s                            | `MAX_SPEED`                                                                    |
| Sleep threshold      | 0.28 u/s for 0.6 s while grounded | `SLEEP_LINEAR_SPEED` / `SLEEP_TIME`                                            |

64 is the cap because body-body collision is an O(n²) sweep over the high-water
mark: at 64 bodies that is ~2016 f32 pairs per substep, cheaper than maintaining
a second broadphase for this few objects. Raising the cap means adding a
broadphase first — the quadratic term is what the budget is protecting.

**Cost when unused is zero.** The pool is only allocated on the first
`initRigidBodies()`, and `updateRigidBodies()` early-outs while the body count
is 0. Nothing in the default boot path spawns a body today, so production frames
pay nothing.

**Cost when idle is near-zero.** Settled bodies sleep, and the transform sync
skips both sleeping bodies and the whole pass when `awakeCount === 0`.

## What it does

- Semi-implicit Euler with substepping, linear damping, and a speed clamp
- Sphere / vertical-capsule / AABB colliders (no rotation, no angular state)
- Terrain contacts via the unified ground height (`assembly/ground.ts`)
- Static contacts by walking the **existing** collision spatial grid — mushroom
  caps, cloud platforms, trampolines (bouncy), dynamic ferns, gate cylinders
- Body-body contacts with mass-weighted positional correction + restitution
- A **one-way** player capsule proxy: the player shoves props, props never shove
  the player. The character controller keeps sole authority over jump/dash/
  grounding, so this layer cannot regress movement.

## Non-goals

Vehicles, ragdolls, stacking towers, soft bodies, and replacing the player
controller with a generic rigid body. Joints (below), fauna physical reactions,
and debris build on top of this layer; the character controller stays on the
player capsule.

## Bounds

Bodies are hard-clamped to the same world box the particle system is asserted
against in `tests/wasm.mjs`: X ∈ [-128, 128], Y ∈ [-100, 500], Z ∈ [-128, 128]
(`RB_*` in `assembly/constants.ts`). Walls and the ceiling bounce with the
body's restitution; a non-finite position is recycled rather than allowed to
poison later contacts.

## Fallback

`src/systems/physics/rigid-body-fallback.ts` is a pure-JS mirror on the
identical flat layout, used when WASM is unavailable. It keeps integration,
terrain rest, body-body, player bumps, bounds and sleeping. It does **not** walk
the static collision grid (that lives in WASM linear memory), so props rest on
terrain but do not land on mushroom caps or cloud platforms on that path.

## Trying it

```
http://localhost:5173/?debugPhysics=1
```

Spawns 6 candy props near the player spawn, plus the joint staging area (see
below), and draws wireframe collider gizmos (pink = awake, blue = asleep). `G`
respawns everything, `B` fires a radial blast from the player — the same entry
point (`applyRigidBodyRadialImpulse`) that ability hits should use.

## Tests

```bash
npm run test:rigidbody   # tests/rigid-body.mjs — also part of test:integration
```

# Joints

The joint layer (`assembly/joints.ts` + `src/systems/physics/joints.ts`) adds
**fixed**, **hinge** and **spring** constraints on top of the rigid bodies —
enough for a candy swing, a hanging gumdrop, a trap lid or a bouncing-pad
linkage. Like the layer beneath it, it is deliberately not a general constraint
world.

## Budget

| Knob              | Value            | Where                                                                     |
| ----------------- | ---------------- | ------------------------------------------------------------------------- |
| `MAX_JOINTS`      | **64**           | `assembly/constants.ts`, mirrored in `src/systems/physics/joint-types.ts` |
| Bytes per joint   | 64 (16 × f32)    | `JOINT_STRIDE`                                                            |
| Total pool        | 4 KB             | managed `StaticArray`, allocated once                                     |
| Projection passes | 4 per substep    | `JOINT_ITERATIONS`                                                        |
| Correction clamp  | 2 units per pass | `MAX_CORRECTION`                                                          |
| Joint speed clamp | 60 u/s           | `MAX_JOINT_SPEED` — under the body layer's 80                             |

The solve is O(joints × iterations) with no islands and no graph colouring: at
64 joints × 4 passes that is 256 constraint projections per substep, which is
cheaper than the body layer's own O(n²) contact sweep sitting next to it.

**Cost when unused is zero.** The pool is allocated alongside the body pool and
`solveJoints()` early-outs while the joint count is 0. Nothing in the default
boot path creates a joint.

## What a joint _is_ here

The body layer carries no angular state, so a constraint relates two **points**,
not two frames:

- **fixed** — B keeps its bind-time offset from A (a weld)
- **hinge** — B swings on a fixed-length arm around a pivot, confined to the
  plane through that pivot whose normal is the hinge axis. That is exactly one
  rotational degree of freedom: a swing, a lid, a pendulum. A zero-length arm
  degenerates to a pin.
- **spring** — a damped distance constraint between the two body origins

Either end may be `null` (the immovable world) or a kinematic body, which also
lets gameplay move the mounting point. A joint between two immovable ends is
rejected — there would be nothing to solve.

## Solver

Position-based (PBD). Each substep runs `JOINT_ITERATIONS` projection passes and
then converts the accumulated correction back into velocity as `v += dp / h`.
That is exactly consistent with the caller's semi-implicit Euler integrator:
after integration `p = p0 + v*h`, so `(p_final - p0) / h == v + dp/h`.

Joints are solved **after** integration and environment contacts and **before**
body-body contacts, so a constraint wins over gravity for the substep while a
contact still gets the last word on penetration.

## Spring range

| Knob          | Documented range | Behaviour outside it                                                          |
| ------------- | ---------------- | ----------------------------------------------------------------------------- |
| stiffness `k` | 10 .. 4000       | clamped at 4000; below ~10 the body just sags a long way (gravity is 22 u/s²) |
| damping       | 0 .. 400         | clamped at 400; 0 oscillates forever, which is stable, not divergent          |

Springs are an explicit damped force applied at the velocity level, and both
coefficients are additionally capped per substep at the explicit-integration
stability limit (`k·h²·Σm⁻¹ ≤ 1`, `c·h·Σm⁻¹ ≤ 1`). An out-of-range `k`
therefore soft-limits rather than diverging — `tests/joints.mjs` sweeps the
range plus `k = 1e9` to hold that.

## Disabled when the body layer is off

A joint cannot outlive what it constrains:

- `rbDespawn()` calls `jointsOnBodyRemoved()`, `rbClear()` calls `jointsClear()`
  (and the fallback bridge mirrors both), so a joint never pulls on a recycled
  body slot
- the solver re-validates both endpoints and drops a joint whose body has gone
- create fails (`null`) when the body layer is unavailable, the pool is at
  `MAX_JOINTS`, a body ref is dead, or both ends are immovable

## Fallback

`src/systems/physics/joint-fallback.ts` is a pure-JS mirror on the identical
flat layout, used when WASM is unavailable. Unlike the rigid-body fallback it
has **no** behavioural gap: `tests/joint-fallback.test.mjs` reproduces the WASM
test's hinge, spring and weld results to the same printed precision.

## Trying it

`?debugPhysics=1` also stages one toy per joint type near the player spawn — a
candy swing (hinge) with a charm welded to the seat (fixed), and a gumdrop on a
spring. Constraint gizmos draw the anchor-to-anchor link in yellow and the hinge
axis in cyan. Walk into them; `G` respawns.

`window.__physicsSandbox.joints()` and `.jointErrors()` report the live count
and per-joint constraint violation from the console.

## Tests

```bash
npm run test:joints          # tests/joints.mjs — WASM solver, incl. a golden hinge step
npm run test:joint-fallback  # tests/joint-fallback.test.mjs — JS mirror parity
```

Both are part of `test:integration`.

Covers pool lifecycle and the capacity cap, settling + sleep, 20 s of 4000-unit
impulses staying in bounds and finite, radial-impulse wake, the one-way player
proxy, determinism over a 30 s run, and degenerate deltas (zero, negative, and a
5 s hitch).

---

# Soft Bodies (experimental)

`src/systems/physics/soft-body.ts` is a **prototype**, not a system: one
position-based cloth grid, opt-in behind a URL flag, used by exactly one demo
object (`src/debug/soft-body-demo.ts`). It does not feed foliage, it does not
replace the TSL wind deform in `src/foliage/material-core/deformation.ts`, and
nothing in the default boot path loads it.

## Trying it

```
http://localhost:5173/?softBody=1
```

A candy banner hangs on a rod near the player spawn. Walk through it; `H`
resets it to the bind pose. `window.__softBody` exposes `particles()`,
`constraints()`, `resets()` and `finite()` for console inspection.

## Gating

| Condition                    | Behaviour                                         |
| ---------------------------- | ------------------------------------------------- |
| No flag                      | Module is never imported — zero bundle, zero cost |
| `?softBody=1`, `low` tier    | **Refused.** WebGL and CI/headless clamp to `low` |
| `?softBody=1`, medium / high | Runs                                              |
| `?softBody=force`            | Runs on any tier — local A/B only                 |

The smoke test therefore never simulates cloth, even if the flag leaks into a
run configuration.

## Budget

| Knob                 | Value                            |
| -------------------- | -------------------------------- |
| Grid                 | 14 × 10 = **140 particles**      |
| Constraints          | ~700 (structural + shear + bend) |
| Substep              | 1/120 s, max 4 per frame         |
| Frame delta clamp    | 0.1 s                            |
| Relaxation passes    | 6 per substep                    |
| Speed clamp          | 24 u/s                           |
| Allocation per frame | none (flat typed arrays)         |

Measured cost: **~0.6 ms/frame** for a 12 × 9 sheet under continuous player
contact (Node + tsx, single-threaded; the browser JIT does better). That is
~4% of a 60 fps frame for a single decorative object — which is exactly why it
is flag-gated and capped at one instance. Scaling this to many props means
moving the solve to a compute shader first; the JS solver is the prototype, not
the plan.

The whole cost is the constraint loop: substeps × iterations × links
(4 × 6 × 700 ≈ 17k projections/frame). Lowering `iterations` is the first knob
if the sheet needs to get cheaper; lowering it too far makes the cloth rubbery.

## Why it stays candy

- **Overdamped.** Velocity retention is 0.86/s, so motion reads as slow jelly
  wobble rather than a snapping flag.
- **Stretch is hard-clamped** at 1.12× rest per link, above and beyond the
  stiffness solve. The sheet physically cannot draw out into thin strings, no
  matter how hard it is shoved — no uncanny taffy stretch.
- **Contacts only repel.** Terrain height field and the player capsule push
  particles out; nothing pins, grabs or tears. The player capsule is one-way,
  exactly like the rigid-body layer's — cloth can never affect movement.
- **Wind is a slow sine**, per-row phase-shifted into a travelling ripple,
  rather than turbulence noise.

## Stability

Every step ends with a finite check. A non-finite particle resets the whole
sheet to its bind pose and increments `resetCount`; the demo logs a
`console.error` when that happens, so a divergence is impossible to miss.
`tests/soft-body.test.mjs` asserts `resetCount === 0` after 10 s of continuous
player bumps through the sheet.

## Non-goals

Production cloth for foliage, tearing, self-collision, cloth-vs-rigid-body
contacts, and replacing the TSL wind deform. If this graduates, it graduates as
a compute shader.

## Tests

```bash
npm run test:softbody   # tests/soft-body.test.mjs — also part of test:integration
```
