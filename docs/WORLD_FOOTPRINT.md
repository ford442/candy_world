# Play / Explore world footprint

Play no longer full-loads the ~400×400 visual world. The default path boots a compact mesh and streams the rest.

## Sizes

| Path               | Visual terrain    | Heightmap | Why                                                                                                                  |
| ------------------ | ----------------- | --------- | -------------------------------------------------------------------------------------------------------------------- |
| **Play** (default) | **180×180 (±90)** | 128       | 150×150 (±75) clips Melody Lake’s east shore (~x=80) and the mycelium grove (~78,78). 180 stays in the 120–180 band. |
| **Explore**        | 400×400 (±200)    | 256       | Existing full-world mesh.                                                                                            |
| **CORE**           | 120×120           | 64        | Sandbox (`?boot=core` / `?map=small`).                                                                               |

Map JSON still spans ~±250. Distant entities are **not** deleted — they stream in.

## Streaming (extends #1548 `ChunkStreamer`)

- **Before control:** spawn tile + 1-ring (32 m chunks) is spawned synchronously (~84 entities on the current map; budget 96).
- **Prefetch:** load radius **80 m** (~50 m HIGH cell + one chunk) so the next section is ready before the player walks in.
- **Evict:** 150 m normally; **80 m** when JS heap usage ≥ 70%.
- **Setpieces** (gem canopy, sky islands, …) load when the player is within 100 m of their center. Sugar Caves + procedural extras in the Play envelope start right after the spawn ring (background, not blocking Enter).
- **Terrain expand:** when the player is within 40 m of the Play mesh edge, the Explore-sized ground generates in the background. Position is soft-clamped to the loaded mesh until that finishes.

## Preparing on the start screen

While the start screen is up, `prepareWorld(path)` (`src/world/world-preparation.ts`) builds what Enter will need, in idle-time slices (`idle-pacer.ts`):

| Selected path                                      | Prepared                                   |
| -------------------------------------------------- | ------------------------------------------ |
| Play                                               | Parsed map, chunk index and the spawn ring |
| Play, after the page booted as Lobby               | Parsed map only                            |
| Explore                                            | Parsed map only                            |
| Lobby, CORE, `?boot=instant`, low or critical RAM  | Nothing                                    |

- **Enter adopts it**, finished or not: `generateMap()` calls `adoptWorldPreparation()`, which stops waiting for idle time and finishes at once. Without a matching preparation, or if it failed, Enter generates as before.
- **Until then the ring is held.** It is drawn, but nothing streams, enters the discovery grid, can be interacted with or gives stamps (`isSpawnRingHeld()`). A new per-frame system that rewards being near an entity must check that too. `ChunkStreamer.startStreaming()` releases it.
- **Changing path cancels it** and despawns the ring through `setActiveChunkStreamer(null)`.
- **Randomness:** under `?seed=` each map entity draws from its own stream (`withSeededStream(entity.id)`), so the ring is placed the same whether it was prepared, generated on Enter, or cancelled and redone, and the shared sequence does not move.
- `?no_prepare` turns it off. The startup profiler reports `World Prepare` and `World Adopt`.

While the loading screen covers the canvas after Enter, the `render` system draws about 2 frames per second, or fewer where a frame is so slow that it would take more than a fifth of the time (`src/core/render-gate.ts`). The other systems run every frame. One full frame is drawn before the loading screen hides.

## Telemetry

- `window.__worldPreparation` — path, scope and status of the last preparation
- `window.__enterSpawnCount` — ring entities spawned after Enter (0 when prepared)
- `window.__playSpawnCount` — entities in the ready spawn ring
- `window.__streamingTelemetry` — spawned count, hitch/pop counters, load/evict rings
- `window.__startupCapabilities.world` — size / resolution / fog cap
- `pnpm run test:boot:timing` — cold and prepared Play TTI + spawn counts + a synthetic walk

## Tests

```bash
pnpm run test:world-extent
pnpm run test:world-preparation   # prepare / adopt / cancel on the real map, render gate
pnpm run test:capabilities
pnpm run test:boot:timing   # needs dist/ (`pnpm run build:ci`)
```
