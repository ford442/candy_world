# App Chunk Split (#1361 / #1450 / #1495)

## Problem

Production builds emitted a single `chunks/app-*.js` that bundled core, foliage,
systems, world, and UI into one Rollup chunk to avoid circular _chunk_ graphs.
First paint downloaded the full game brain even when optional features (presence,
photo mode, generative audio, debug overlays) were off.

Vite warns when any chunk exceeds 500 KB raw. The `app` chunk can sit near that
soft limit because foliage batchers + music-reactivity + physics stay co-located.

## State (2026-12-31)

`app` is **795.8 KB** raw on `build:ci` (it was 832.0 KB on `b441a65`, 838.7 KB on `b4c7147`).

- **Runtime import cycles are at zero** from `src/main.ts` and gated by
  `npm run test:cycles` and ESLint `import/no-cycle`. Every `is not a function`
  TDZ failure recorded below came from evaluating a module inside a cycle, so a
  peel can no longer TDZ at boot for that reason.
- **`core/main.ts` no longer awaits `runBootstrap()` at top level** (it runs
  `void runBootstrap()`), so `app` finishes evaluating before bootstrap loads
  any chunk. Do not bring the await back: `weather` and every lazy chunk import
  `app`, and one awaited inside bootstrap would wait for itself.
- **Remaining warning:** `Circular chunk: weather -> app -> weather`. Breaking it
  does not pay for now: `weather` is already its own chunk, so `app` would not
  shrink, and the shader warmup needs its particles and compute before the first
  frame, so boot would download the same bytes one request later.

### What the last peel moved

Most of it was code that only lazy chunks use. The catch-all rule at the end of
`manualChunks` puts every unmatched module in `app`, including one that only a
lazy chunk imports.

| Moved out of `app`                                                       | KB   | To                          | Loads                                                     |
| ------------------------------------------------------------------------ | ---- | --------------------------- | --------------------------------------------------------- |
| Jukebox (`playlist-manager.ts`, `-ui.ts`, `-events.ts`)                  | 13.2 | `playlist` (new)            | Opening the jukebox, or picking or dropping a music file  |
| Entity records (`entity-snapshot/`, `map-entity-record.ts`)              | 7.6  | `save-ui`                   | As before: every importer already loaded that chunk or is a debug or export tool |
| Joints (`joints.ts`, `joint-fallback.ts`, `joint-types.ts`)              | 7.3  | `debug`                     | The physics sandbox, their only user                      |
| Key, button and action names (`binding-labels.ts`)                       | 2.9  | `accessibility-ui`          | The accessibility menu                                    |
| Gamepad palette ring (`radial-palette.ts`, `radial.ts`)                  | 2.8  | `authoring`                 | First **B**                                               |
| Hero clip player (`clip-player.ts`)                                      | 1.9  | `debug`                     | `?heroAnim=1`; the loop keeps `hero-rig-registry.ts`      |
| Touch joystick and buttons (`touch-controls.ts` and its CSS)             | 1.8  | `touch-controls` (new)      | The first touch                                           |

`autostart.ts` moved the other way (0.4 KB, from `generative-music`). Boot
imports it, so its place in that chunk made every page load download the
generative engine and the DSP host (`garden-audio`), 25 KB that was meant to
wait for the first gesture. `npm run check:net-chunk` now fails when a lazy
chunk becomes a static import of the boot graph.

| Chunk (raw KB)     | Before | After | At page load |
| ------------------ | ------ | ----- | ------------ |
| `app`              | 832.0  | 795.8 | yes          |
| `generative-music` | 19.5   | 19.1  | was yes, now no |
| `garden-audio`     | 5.7    | 5.7   | was yes, now no |
| `save-ui`          | 129.6  | 137.3 | no           |
| `debug`            | 55.0   | 64.1  | no           |
| `authoring`        | 48.3   | 51.0  | no           |
| `accessibility-ui` | 38.6   | 41.4  | no           |
| `playlist`         | —      | 13.4  | no           |
| `touch-controls`   | —      | 1.9   | no           |

Every other chunk changed by 0.2 KB or less.

Already out of `app` before this, with only a stub left: the quality governor
(1.0 KB stub), device recovery (none), the FSR and post-FX graphs (1.2 KB entry),
the journal (0.3 KB stub).

## Targets

| Metric                  | Value                                      | Notes                                                                     |
| ----------------------- | ------------------------------------------ | ------------------------------------------------------------------------- |
| `app` cap (`build:ci`)  | **820 KB**                                 | The measured size plus about 3%. Lower it when `app` shrinks; never raise it |
| `app` target            | 765 KB                                     | Needs world generation or tracker playback out of the boot graph          |
| Vite warning            | 500 KB                                     | Informational                                                             |
| Critical-path flags off | presence / photo / generative not in `app` | `npm run check:net-chunk`                                                 |

## Baseline (pre-#1495 peel, ~778–808 KB `app`)

| Chunk    | Raw         | Gzip    |
| -------- | ----------- | ------- |
| `app`    | ~778–808 KB | ~239 KB |
| `vendor` | ~1069 KB    | ~282 KB |

## Chunks (`build:ci`; sizes from #1495 unless updated)

| Chunk              | Raw (approx.) | Gzip    | Critical path when                                    |
| ------------------ | ------------- | ------- | ----------------------------------------------------- |
| `app`              | **796 KB**    | 271 KB  | Always (foliage + physics + music-reactivity + audio) |
| `vendor`           | ~955 KB       | ~260 KB | Always                                                |
| `weather`          | ~111 KB       | ~31 KB  | Boot (orchestrator + particles + compute + berries)   |
| `save-ui`          | ~137 KB       | ~39 KB  | After world load (WorldDocument + `valibot`), `openSaveMenu` |
| `accessibility-ui` | ~41 KB        | ~12 KB  | Accessibility menu                                    |
| `analytics-debug`  | ~36 KB        | ~9 KB   | `?debug=1` / `/stats`                                 |
| `debug`            | ~64 KB        | ~23 KB  | `?debug=*`                                            |
| `net`              | ~273 KB       | ~77 KB  | `FEATURE_FLAGS.presence`, a `?world=` link, the Worlds panel (supabase-js lives here, not in `vendor`; #1975) |
| `gameplay`         | ~16 KB        | ~5 KB   | After `__sceneReady` / first ability                  |
| `map-loader`       | ~16 KB        | ~5 KB   | Enter / map fetch                                     |
| `world-content`    | ~14 KB        | ~5 KB   | Procedural extras                                     |
| `profiler`         | ~14 KB        | ~5 KB   | Boot (circular with `app`)                            |
| `photo-mode`       | ~13 KB        | ~4 KB   | `FEATURE_FLAGS.photoMode`, **P** or the HUD button   |
| `generative-music` | ~19 KB        | ~7 KB   | first click/key (default) / `enableGenerativeMode()`  |
| `garden-audio`     | ~6 KB         | ~2 KB   | with `generative-music`, unless `?no_dsp` (the garden DSP host; `docs/MUSIC_GARDEN.md`) |
| `garden`           | ~11 KB        | ~5 KB   | The first chime tulip / drum puffball built (Music Garden slice B; `docs/MUSIC_GARDEN.md`) |
| `quality-governor` | ~9 KB         | ~4 KB   | First rendered frame, unless automation or `?governor=0` (`docs/QUALITY_GOVERNOR.md`) |
| `playlist`         | ~13 KB        | ~4 KB   | First jukebox open, or a music file picked or dropped |
| `touch-controls`   | ~2 KB         | ~1 KB   | First touch                                           |
| `awakened`         | ~9 KB         | ~3 KB   | After world load (on by default; `?no_awakened` off)  |
| `authoring`        | see build     | —       | First **B** (build mode + `TransformControls`)        |
| `snowball`         | ~51 KB        | ~18 KB  | **⛄ Snowball Fight** on the start screen, or a `?snow=` link (`docs/SNOWBALL.md`) |

**Accepted Rollup circular-chunk warnings:** `weather ↔ app` only (since #1827;
`playlist-ui` and `profiler` were fixed; `app ↔ generative-music` too). Do **not** reintroduce `Circular chunk: compute ↔ app`,
`loading-ui ↔ app` (loading-screen DOM peel), `save-ui ↔ app` (discovery-persistence),
or `world-gen ↔ app` — those TDZ at boot (`is not a function`).

**Do not** split foliage batchers that import `music-reactivity` / `foliage/index`
into async chunks (TSL live bindings).

## Cycle map

Rollup **chunk** cycles are limited to the accepted pairs above. TypeScript
**module** cycles still exist inside `app` (foliage ↔ systems).

```mermaid
flowchart LR
  subgraph app_chunk["app hot path"]
    core["core / game-loop"]
    foliage["foliage batchers"]
    systems["physics / music-reactivity"]
    utils["wasm-loader"]
  end
  subgraph async_chunks["Flag / stage dynamic import"]
    net["net"]
    photo["photo-mode"]
    gen["generative-music"]
    mapLoader["map-loader"]
    debug["debug"]
  end
  weather["weather"]
  vendor["vendor"]

  core --> foliage
  foliage --> systems
  systems --> foliage
  core -.->|dynamic import| async_chunks
  foliage <-->|static| weather
  app_chunk --> vendor
```

Representative madge module cycle (stays inside `app`):

```
foliage/index → animation → batcher → ecs/world → wasm-loader → loading-screen
  → luminous-plant-batcher → … → foliage/index
```

## Where the rules live

All chunk rules are in the `manualChunks` function in `vite.config.js`. They match
on the module id with `includes` / `endsWith`, and **the first match wins**, so
both the path and the order matter: moving a file changes its chunk unless its
rule moves with it. `src/systems/` is grouped into folders, and the folders map to
chunks like this:

| Path                                                       | Chunk                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `systems/authoring/*`                                      | `authoring` (first **B**), **except** `world-commands.ts` and `edit-history.ts` → `save-ui` |
| `systems/weather/*`                                        | `weather`, **except** `weather-types.ts` → `weather-shared`                                |
| `systems/environment/season-core.ts`                       | `weather-shared` (a leaf `app` and `weather` both read at module top level)                |
| `systems/awakened/awakened-persistence.ts`                 | `awakened`                                                                                 |
| `rendering/quality-governor{,-runtime}.ts`, `quality-levers.ts` | `quality-governor` (stub `quality-governor-lazy.ts` stays in `app`; `shadow-refresh.ts` → `render-runtime`) |
| `systems/composer/*`                                       | `composer` (stub `systems/composer-lazy.ts` and leaf `music-stone-hooks.ts` stay in `app`) |
| `systems/entity-snapshot/*`, `world/map-entity-record.ts`  | `save-ui` (every importer is lazy)                                                         |
| `systems/physics/joint*.ts`, `systems/animation/clip-player.ts` | `debug` (leaf `hero-rig-registry.ts` stays in `app`)                                  |
| `systems/net/*`, `photo-mode/*`, `save-system/*`           | `net`, `photo-mode`, `save-ui` (stubs stay in `app`, see below)                            |
| the rest of `systems/` (`environment/`, `awakened/`, `music-reactivity/`, `region-manager/`, `discovery/`, `physics/`, loose files) | `app`  |

The two `authoring/` exceptions are pinned *above* the `authoring` rule on
purpose: the directory rule would otherwise pull the command layer out of
`save-ui`, which replays it when a save slot loads.

**Checking a move.** A pure move should leave every chunk byte-for-byte the same.
Run `pnpm run build:ci` on `main` and on the branch, and compare
`dist/chunks/*.js` sizes (minus the content hash) and the Rollup warnings. The
systems-folder move (35 files) changed no chunk except `weather`, by 6 bytes.

## Contributors to `app`

Minified KB on 2026-12-31. Measure again with `node scripts/chunk-contributors.mjs`
after a build (it also lists modules; `npm run analyze` stops at file level).

| Area                                                       | KB    | Why it is in `app`                                     |
| ---------------------------------------------------------- | ----- | ------------------------------------------------------ |
| `src/foliage/*` (batchers, factories, TSL materials)       | 254.5 | TSL uniform live bindings; the first frame draws them  |
| `src/world/*`                                              | 60.9  | World generation starts before Enter                   |
| `src/core/input/*`                                         | 50.3  | Actions, devices, pause and start screen               |
| `src/utils/*`                                              | 43.7  | WASM loader and bridges, ground height                 |
| `src/systems/*` (loose files)                              | 43.2  | Called from the frame loop                             |
| `src/rendering/*`                                          | 41.8  | WebGPU device, lights, probes                          |
| `src/core/*` (loose files)                                 | 41.2  | Frame loop, camera, HUD                                |
| `src/ui/*`                                                 | 40.1  | Loading screen (26 KB), announcer                      |
| `src/systems/physics/*`                                    | 32.2  | Per-frame player                                       |
| `src/systems/music-reactivity/*`                           | 23.4  | Shared uniforms with batchers                          |
| `src/audio/*` except the generative engine                 | 20.9  | Boot audio, tracker playback, beat sync                |

| Largest modules                          | KB   |
| ---------------------------------------- | ---- |
| `rendering/gpu-context.ts`               | 15.1 |
| `ui/loading-screen-ui.ts`                | 13.4 |
| `world/generation-core.ts`               | 13.3 |
| `foliage/batcher/foliage-batcher-core.ts` | 12.4 |
| `audio/audio-system-playback.ts`         | 12.3 |
| `foliage/flower-batcher.ts`              | 10.6 |
| `foliage/animation.ts`                   | 10.2 |
| `foliage/simple-flower-batcher.ts`       | 9.9  |

| Area                                                       | Separate chunk                     |
| ---------------------------------------------------------- | ---------------------------------- |
| weather / particles / compute                              | `weather` (do not fold into `app`) |
| `src/systems/net/*` except the stubs (`lazy.ts`, `shared-worlds-lazy.ts`, `supabase-config.ts`, `biome-at-position`), `@supabase/*` | `net` |
| `src/systems/photo-mode/*` except `lazy.ts`                | `photo-mode`                       |
| `src/audio/garden/*` (garden sequencer)                    | `garden` (stub `audio/garden-lazy.ts` and leaf `audio/garden-hooks.ts` stay in `app`; it imports `generative-music`, `save-ui`'s `world/document/garden-flora.ts` and the app state, and nothing imports it statically) |
| `src/audio/worklet/*` (garden DSP host)                    | `garden-audio`; its only static import is `log`. The processor is a separate `?worker&url` asset (`garden-processor-[hash].js`, no imports) |
| `src/world/map-loader.ts`                                  | `map-loader`                       |

Presence reverse edges were cut: `spawnImpact` is injected from `net/lazy.ts`;
avatars parent to the scene instead of `foliageGroup`. Photo-mode receives
post-FX uniforms and explore-camera APIs via `PhotoModeInitOptions`.

## Safe extractions (implemented)

| Chunk              | Trigger                                                                          | Entry stub                                           |
| ------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `debug`            | `?debugHeights` / `?debugPlace` / `?debugCircadian` / `?debugFauna` / `?debug=1` | `src/debug/tools-stub.ts`, `src/debug/lazy.ts`       |
| `net`              | `FEATURE_FLAGS.presence`, `?world=`, the Worlds panel (`docs/SHARED_WORLDS.md`)  | `src/systems/net/lazy.ts`, `src/systems/net/shared-worlds-lazy.ts`, `src/ui/presence-lazy.ts`, `src/ui/worlds-panel-lazy.ts` |
| `photo-mode`       | `FEATURE_FLAGS.photoMode`, **P** or the HUD button                               | `src/systems/photo-mode/lazy.ts`                     |
| `composer`         | the first music stone built (`docs/GROVE_COMPOSER.md`)                          | `src/systems/composer-lazy.ts`                       |
| `generative-music` | first click/key (default) / `enableGenerativeMode()`                             | `audio-system-playback.ts`                           |
| `garden`           | the first chime tulip or drum puffball built (`docs/MUSIC_GARDEN.md`)            | `src/audio/garden-lazy.ts` (called by the `garden-sequencer` frame system) |
| `playlist`         | jukebox opened, or a music file picked or dropped                                | `src/core/input/playlist-lazy.ts` (state in `playlist-state.ts`) |
| `touch-controls`   | first touch                                                                      | `core/input/input/init-input.ts`                     |
| `awakened`         | `FEATURE_FLAGS.awakenedPersistence`                                              | `src/systems/awakened/awakened-persistence-api.ts`            |
| `gameplay`         | `preloadGameplay()` / abilities                                                  | `src/gameplay/lazy.ts`                               |
| `save-ui`          | `openSaveMenu`                                                                   | `src/ui/save-menu/lazy.ts`                           |
| `map-loader`       | map fetch                                                                        | dynamic `import()` from `generation-core.ts`         |
| `shader-warmup`    | Boot, spawn-view and deferred shader warmup                                      | `core/main/shader-warmup.ts`, `deferred-init.ts`     |
| `accessibility-ui` | First accessibility menu open                                                    | `accessibility-menu-lazy.ts`                         |

## Power-tier loading

`getLoadMemoryTier()` / `getLoadMemoryScale()` in `src/core/config/runtime.ts`
scale spawn counts and batcher caps. `shouldPreferLightWorldLoad()` is true for:

- RAM tier `critical` / `low`
- `?lite=1` / `?webglLite=1`
- GPU hints from `gpu-context` after arm: fallback adapter, integrated-looking
  vendor strings, or `maxStorageBufferBindingSize` at the spec 128 MiB floor

When that is true **and** the user has not set a boot path via URL/storage,
`resolveDefaultProfile()` uses graphics `low` and path `core`.

`GPU_POWER_PREFERENCE` remains `high-performance` on the single shared device.

## Budget

`pnpm run budget:check` enforces `tools/build-optimizer/budgets.json` → `app: 820kb`
(raw `app-*.js`, 1 KB = 1024 bytes). It warns above 80% of a cap, so `app` always warns.

## Non-goals

- Not splitting `vendor` / Three.js.
- No visual redesign.
- No deletion of WASM fallbacks.
- Foliage batchers with live music bindings stay in `app`.

## Follow-ups

- To 765 KB and below: load tracker playback (`audio-system-playback.ts`, 12 KB) with
  the first music file, or world generation behind the loading screen. The second adds
  a request before Enter, so measure boot time with it.
- Config hygiene in parallel.

## Refs

- `vite.config.js` `manualChunks` (`clustered-bin.ts` → `clustered-lights` chunk so Forward+ packing stays under the 630 KB `app` ceiling)
- Prior: #1361, #1450, #1495
- `FEATURE_FLAGS` in `src/core/config/url-flags.ts`
