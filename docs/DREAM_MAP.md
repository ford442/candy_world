# Dream Map

A map of the world that fills in as the player explores
([#2248](https://github.com/ford442/candy_world/issues/2248)).

| Step | What                                     | State       |
| ---- | ---------------------------------------- | ----------- |
| 1    | Reveal grid, its storage, the projection | done        |
| 2    | Map page: terrain, mist, markers         | not started |
| 3    | Compass strip, melody step targets       | not started |
| 4    | Shrine travel, pins, the music pulse     | not started |

Nothing is visible in the game yet, and nothing records where the player walks: step 2 adds the
page and the recorder. #2246 (the CI check on the rendered frame) should land before step 2.

## Explored ground

`src/world/document/reveal-grid.ts`. One bit per 4 m cell, 100 × 100 cells over the 400 m Explore
footprint: 1250 bytes per world, 1668 characters stored.

- `WorldDocumentSession.mist` is the live grid of the open world. Get it from
  `getActiveSession()?.mist` (`world/document/active.ts`). It stays the same object when another
  world opens, so a reference to it stays valid.
- `mist.revealAround(x, z)` clears the cells whose centre is within 25 m. It allocates nothing.
- `mist.revision` goes up when the grid changes: redraw the map when it differs from the last one
  drawn.
- The grid covers the Explore footprint on every boot path. Play, Core and Explore open the same
  document in the same coordinates. The lobby is a separate room laid over the same coordinates, so
  the recorder must not run there.

### Storage rules

It is `dreamMap: { version: 1, mist: <base64> }` in the WorldDocument
([`SAVE_SYSTEM.md`](./SAVE_SYSTEM.md)), and rides the document's normal autosave (every 30 s and on
`pagehide`).

| Case                                     | Result                                                         |
| ---------------------------------------- | -------------------------------------------------------------- |
| Nothing explored                         | No `dreamMap` key                                              |
| Document from before the map             | Loads; all mist                                                |
| Damaged or newer `dreamMap`              | Dropped with a console warning; the rest of the world opens    |
| Loading an older save slot of this world | Union: cleared ground stays clear                              |
| Opening another world                    | That world's own mist                                          |
| `.candyworld` export                     | Included (it is a backup, like the player's position)          |
| Publishing a shared world                | Removed by `validateSharedWorld`, on the client and the server |
| Opening a shared world                   | The visitor's own mist, never the publisher's                  |

The cell size and the extent are part of the format. To change either, raise `DREAM_MAP_VERSION` and
convert version 1 in `readDreamMapRecord`.

## Projection

`src/systems/dream-map/map-projection.ts`: a `MapView` (canvas size, centre, pixels per metre) and
`worldToMap`, `mapToWorld`, `centerViewOn`, `zoomViewAt`. The view never shows past the world's edge,
and zooms from the whole world to 8×.

**North is −Z and is up; east is +X.** This is the sun's frame: it rises at +X and stands towards +Z
at noon. A test steps the day cycle to hold that.

## Known before step 2

Measured in `assets/map.json` against the player's limit of ±198 m:

- 807 of the 2,225 objects are beyond ±200 m (out to ±250 m), where no player can go. Markers must
  skip them.
- 5 of the 10 `pois` are out of reach: Player Spawn, Riddle Grove, Enigma Clearing, Ancient Monolith
  and Crystal Formation.

## Tests

`npm run test:dream-map` (in `test:fast`).
