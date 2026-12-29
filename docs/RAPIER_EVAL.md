# Rapier evaluation (issue #2026, slice 3)

**Verdict: no-go.** Keep the hand-written physics. Do not add Rapier now, not for the whole layer and
not for a part of it. Reopen the question when a gameplay feature needs many rotating rigid bodies or
soft bodies, and then load Rapier lazily for that feature only.

Measured on `main` a857c9e with Rapier 0.21.0, Node 24.24.0, one x64 VM with 4 vCPUs.

## Why

1. **The game does not use what Rapier does best.** Rigid bodies, joints and the cloth are only
   reachable from debug flags. No gameplay code spawns one.
2. **What the player does use, Rapier covers in part.** The movement feel lives in TypeScript
   (acceleration, coyote time, states, abilities) and in special landings. That code stays. Rapier's
   character controller has the same step and slope limits as ours. It does add snap-to-ground, which
   ours lacks and could gain without a new engine.
3. **It is large.** About 4.2 MB raw and 1.6 MB gzip of download, against 44 KB (17.6 KB gzip) of
   AssemblyScript today. Left to the current chunk rules it puts `vendor` at 356% of budget. The smaller
   non-compat packages do not build with this repository's plugin-less Vite config.
4. **It does not buy speed where the game spends time.** The character step costs 3.5 to 4 times as
   much in Rapier. Every scenario is near or under 1 ms per step in both engines, against a 16.7 ms frame.
5. **Slice 4 does not wait on it.** The work in moving the simulation to a worker is separating the
   TypeScript physics from the things it does to the main thread. That work is the same with either
   engine.

| Subsystem                                          | Verdict                        | Deciding fact                                                                       |
| -------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------- |
| Character controller                               | No                             | Same limits as ours; the feel is game code; 3.7x the step cost                      |
| Terrain, platforms, lake ice                       | No                             | Needs geometry built from a function the rest of the game still calls               |
| Static collision (caps, clouds, trampolines)       | No                             | Same step time or worse; 10 KB of garbage per step; the bounce rules stay game code |
| Rigid bodies                                       | No (reopen on a gameplay need) | Better physics (rotation, shapes), no gameplay user                                 |
| Joints                                             | No (reopen on a gameplay need) | 4 to 6 times slower on springs and welds, level on hinges; no gameplay user         |
| Soft body                                          | No (not measured)              | One opt-in demo                                                                     |
| Proximity queries, player states, abilities, music | Not applicable                 | Rapier has no concept of them                                                       |

## How to reproduce

Commands are in [`tools/rapier-eval/README.md`](../tools/rapier-eval/README.md). In short, after the
root `pnpm install` and `npm run build:wasm`:

```bash
cd tools/rapier-eval && pnpm --ignore-workspace install --frozen-lockfile
```

```bash
node run.mjs
```

Each table under "Measurements" and "Worker fitness" is the file `tools/rapier-eval/results/<suite>.md`
as `node run.mjs <suite>` wrote it. The `.json` file beside it holds every raw field, including the
behaviour results quoted here.

## Rapier today

Six 3D packages, all 0.21.0: plain, SIMD and deterministic, each also as `-compat` (wasm inlined as
base64 in one ES module). Unpacked sizes from
`npm view @dimforge/<name> version dist.unpackedSize`:

| Package                         | Unpacked bytes |
| ------------------------------- | -------------- |
| `rapier3d`                      | 4,999,923      |
| `rapier3d-compat`               | 15,038,573     |
| `rapier3d-simd`                 | 5,210,053      |
| `rapier3d-simd-compat`          | 15,809,039     |
| `rapier3d-deterministic`        | 5,023,727      |
| `rapier3d-deterministic-compat` | 15,125,817     |

- **Character controller:** `world.createCharacterController(offset)`, then
  `computeColliderMovement(collider, desiredTranslation)` and `computedMovement()`. It has autostep,
  snap-to-ground, climb and slide angles, and pushes dynamic bodies. It applies no gravity and keeps
  no velocity.
- **Determinism:** the package README says the default build is only locally deterministic and the
  `-deterministic` builds are deterministic across platforms. The rapier.rs documentation describes
  the JavaScript version as cross-platform deterministic. This report follows the package README.
- **Soft bodies** are new in 0.21.0. Older releases are smaller but not small:
  `npm pack @dimforge/rapier3d-simd-compat@0.19.3` holds a 1,622,169-byte wasm
  (`tar -tzvf` on the tarball).

## Inventory: what the hand-written physics provides

"Rapier" column:

- **Native**: a Rapier API does it with configuration.
- **Glue**: Rapier supplies a part; game code still writes the behaviour.
- **Stays**: Rapier has no concept of it. The code is the same with or without Rapier.

### Character controller

| Behaviour                                              | Where                                                                                     | Rapier                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Ground / air acceleration smoothing                    | `src/systems/physics/character-controller.ts:88` `resolveCharacterMovement`               | Stays (the controller takes a desired translation, not a velocity) |
| Gravity and spawn protection                           | `character-controller.ts:123`                                                             | Glue (the Rapier controller applies no gravity)                    |
| Ground contact: lowest of 1 + 4 footprint samples      | `character-controller.ts:149`; `src/systems/ground-system.ts:599` `sampleGroundFootprint` | Native, but different: capsule shape-cast                          |
| Step up to 0.35 m                                      | `character-controller.ts:161`                                                             | Native (`enableAutostep`)                                          |
| A ledge taller than the step rejects the whole XZ move | `character-controller.ts:161`                                                             | Native, but different: Rapier slides along the face                |
| Slide on slopes over 45°                               | `character-controller.ts:193`                                                             | Native (`setMaxSlopeClimbAngle`, `setMinSlopeSlideAngle`)          |
| Coyote time 100 ms, jump buffer 100 ms                 | `character-controller.ts:218-219`                                                         | Stays                                                              |
| Eye-height snap and camera follow                      | `ground-system.ts:180` `reconcileGroundedEyeY`; `player-interpolation.ts`                 | Glue (capsule centre to eye)                                       |

The rows above describe the controller. The production path then undoes the step and slope limits;
see "What the shipped game actually does".

### Ground, platforms, ice

| Behaviour                                                                          | Where                                                                                                       | Rapier                                                                                                                 |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Terrain height as a function of (x, z), with lake and island modifiers and a cache | `assembly/math.ts` `getGroundHeight`; `assembly/ground.ts` `getUnifiedGroundHeight`; `ground-system.ts:123` | Glue: Rapier needs geometry (heightfield or trimesh). Placement, fauna and other non-physics callers keep the function |
| Walkable platforms, cloud and island tops                                          | `ground-system.ts:77` `registerPlatform`, `:211`, `:251`                                                    | Native cuboids; one-way landing is glue                                                                                |
| Lake ice with a hole along the descent ramp                                        | `src/systems/physics/lake-ice-core.ts:70`, `:100`                                                           | Glue (enable and disable colliders)                                                                                    |
| Water level and lake basin                                                         | `physics-math.ts` `calculateWaterLevel`                                                                     | Stays                                                                                                                  |

### Static collision grid (`assembly/physics.ts`)

| Behaviour                                                                            | Where                                                | Rapier                                                    |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------- |
| Land on mushroom caps (cylinder, top only)                                           | `assembly/physics.ts:165` `resolveGameCollisions`    | Native cylinder colliders                                 |
| Trampoline bounce `vy = 15 + 10·kick`, then `× (1 + 0.8·noteStrength)`               | `assembly/physics.ts:281`; `physics-core.ts:648-650` | Glue (read the controller's collisions, set the velocity) |
| Cloud tops (radius 2·scaleX)                                                         | `assembly/physics.ts:165`                            | Native                                                    |
| Cave gate push, 0.2 m per frame                                                      | `assembly/physics.ts:165`                            | Native as a solid wall; behaviour differs                 |
| Arpeggio fern platform whose radius follows the music                                | `assembly/physics.ts:165` (`DYNAMIC_RADII`)          | Glue (resize the collider each frame)                     |
| World-generation spacing query                                                       | `assembly/physics.ts:124` `checkPositionValidity`    | Glue (intersection query)                                 |
| Limits: 4096 objects; 16 × 16 cells of 16 m; objects outside ±128 m are not inserted | `assembly/physics.ts:92` `addCollisionObject`        | No equivalent limit                                       |

Two facts that change what "parity" means:

- **Mushroom stems do not block the player.** `emscripten/physics.cpp:42` has a stem-capable
  `addCollisionObject`, but no TypeScript looks it up (`src/utils/wasm-loader-cpp.ts:144-154` lists
  every C++ lookup). This is intentional: `physics-updates.ts:495` says AssemblyScript owns collision.
  The AssemblyScript resolver only lands on caps.
- **Nothing is solid from the side** except terrain rises over the step height, and the gate push.
  Adding walls with Rapier would be new behaviour, not parity.

### Gameplay proximity queries (not collision)

`physics-grids.ts:25` `PhysicsSpatialGrid` (30 m hash grid) feeds flora discovery
(`physics-updates.ts:131`), snare traps (`:338`), geysers (`:383`), panning pads (`:410`),
portamento pines (`:286`), vines (`:451`) and the sonic clap (`physics-abilities.ts:154`). Harmony
orbs (`:165`), retrigger mushrooms (`:201`) and vibrato violets (`:249`) are tracker-driven checks.
Rapier: **Stays** (intersection queries could replace the grid, with no behaviour to gain).

### Rigid bodies and joints

| Behaviour                                                                               | Where                                                           | Rapier                                 |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------- |
| Sphere, capsule, box bodies; no rotation; body pairs as bounding spheres; 64 cap; sleep | `assembly/rigidbody.ts:201` `rbSpawn`, `:461` `stepRigidBodies` | Native, with rotation and exact shapes |
| Radial impulse                                                                          | `assembly/rigidbody.ts:306`; `rigid-bodies.ts:375`              | Glue (loop over bodies)                |
| One-way player proxy                                                                    | `assembly/rigidbody.ts:370`; `rigid-bodies.ts:450`              | Native (kinematic body)                |
| Collide with terrain and the static grid                                                | `assembly/rigidbody.ts:627`, `:667`                             | Glue (same geometry as above)          |
| Fixed, hinge (point only) and spring joints; 64 cap                                     | `assembly/joints.ts:350`, `:364`, `:387`, `:508`                | Native (`fixed`, `revolute`, `spring`) |
| JavaScript fallbacks                                                                    | `rigid-body-fallback.ts`, `joint-fallback.ts`                   | Would be deleted                       |

**No gameplay code spawns a rigid body or a joint.** The only `spawnRigidBody` calls are in
`src/debug/physics-sandbox.ts` (`?debugPhysics=1`). `src/systems/fauna/fauna-system.ts:360` applies a
radial impulse, which has nothing to push unless that sandbox is open.

### Soft body

`soft-body.ts:96` `ClothSim`: one cloth sheet, 1/120 s substeps, stretch clamp 1.12, wind, repel-only
ground and player capsule. Opt-in demo (`?softBody=1`). Rapier 0.21.0 added soft bodies (**Glue**:
wind and one-way coupling stay game code).

### Player states, abilities, music

All **Stays**: swimming, climbing, vines, dancing (`physics-states.ts:151`, `:242`, `:280`, `:371`);
double jump, dash, dodge roll, phase shift (`physics-abilities.ts:19`); groove gravity
(`physics-states.ts:47-52`); BPM wind (`physics-core.ts:478-481`); kick surf and harpoon boost
(`physics-states.ts:162`, `:219`). Phase shift does not change collision today
(`physics-abilities.ts:224`).

### Stepping and determinism

Only player physics runs on the fixed 1/60 s phase. Rigid bodies and joints run on the variable
frame delta (`src/core/game-loop-physics.ts:104-110`, `rigid-bodies.ts:489-499`).

## What the shipped game actually does

The behaviour probes (`node run.mjs a`) found that the game does not behave like its character
controller reads. Rapier was compared with both. These are facts about the current code, whatever the
verdict.

- **Step and slope limits have no effect on the production path.** After `resolveCharacterMovement`,
  `physics-core.ts` calls `reconcileGroundedEyeY` (`ground-system.ts:180`), which lifts a player who is
  below the ground height to it. The controller alone blocks a 0.5 m step and a 46° ramp, as Rapier
  does. The game climbs steps of 0.5, 1 and 2 m and ramps of up to 60°.
- **Walking under a platform puts you on it.** Platforms override the height at (x, z) for every
  height below them (`assembly/ground.ts` `applyPlatformOverride`). Under a deck 6 m up, the player ends
  at 6.03 m. Rapier stays on the floor.
- **No snap to ground.** Walking downhill leaves the ground, and air control applies. On the same
  seeded walk the current engine is grounded 37% of steps and Rapier 48%.
- **Every mushroom cap collides as radius 2, height 3.** No line in `src/` assigns `capRadius` or
  `capHeight` (`git grep -nE "capRadius|capHeight" -- src`), so `wasm-physics.ts:267-268` always sends the
  defaults.

A migration that reproduces today's feel would have to reproduce the first two on purpose.

## Measurements

Step time is the middle of three processes by median, with the range of the three. JS bytes are heap
growth per step with no collection during the run; values under about 100 are noise, and a negative
value means zero.

### a. Character: 3000 steps of a seeded walk on real terrain

`current-controller` is `resolveCharacterMovement` with the ground reconcile. `current-full-step` is
`updatePhysics`. `rapier` is the controller only; `rapier-step` also steps the world.

| Run                           | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash         |
| ----------------------------- | ---------------------- | ------ | ------------- | --- | ------------------ | ------------------ |
| current-controller · 3000     | 0.015 (0.015–0.026)    | 0.025  | 1042          | 0   | yes                | `3eaf13d999a5ff9c` |
| current-full-step · 3000      | 0.017 (0.017–0.017)    | 0.028  | 1824          | 0   | yes                | `02a58a9f20360703` |
| rapier · compat · 3000        | 0.056 (0.056–0.070)    | 0.147  | 1585          | 0   | yes                | `a3acc6e30d432ce5` |
| rapier · simd · 3000          | 0.061 (0.061–0.061)    | 0.157  | 1585          | 0   | yes                | `a3acc6e30d432ce5` |
| rapier · deterministic · 3000 | 0.071 (0.070–0.072)    | 0.181  | 1585          | 0   | yes                | `a3acc6e30d432ce5` |
| rapier-step · 3000            | 0.062 (0.061–0.062)    | 0.155  | 4465          | 0   | yes                | `a3acc6e30d432ce5` |

On 3600 steps of the same inputs the two engines end apart: the first horizontal gap over 0.5 m comes
at step 11 and the largest is 8.2 m, from the missing snap-to-ground. A flat jump matches (apex 1.58 m,
48 and 47 airborne steps).

| Probe (`results/a.json`, `behaviour`)         | Game today       | Controller alone | Rapier             |
| --------------------------------------------- | ---------------- | ---------------- | ------------------ |
| Steps of 0.2 to 0.4 m                         | climbs           | climbs           | climbs             |
| Steps of 0.5, 1, 2 m                          | climbs           | blocked          | blocked            |
| Ramps of 20° to 44°                           | climbs           | climbs           | climbs             |
| Ramps of 46°, 50°, 60°                        | climbs           | blocked          | blocked            |
| Under a 6 m deck                              | ends on the deck |                  | stays on the floor |
| 3 m ledge at 22.5 m/s: left at, landed at (m) | 1.84, 11.47      |                  | 0.78, 11.94        |

### b. Static colliders with the game's query mix

One `updatePhysics` step asks for (counted over 3000 steps): 1 batch of 5 ground points, 5 single
ground heights, 8 cache settings, 1 static-collision resolve and 4 grid lookups. The `-mix` rows run
that mix; the `-collide` rows run the collision resolve only. `map` is the 415 colliders of
`assets/map.json`; `cap` is 4096.

| Run                         | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash         |
| --------------------------- | ---------------------- | ------ | ------------- | --- | ------------------ | ------------------ |
| as-collide · map · 3000     | 0.0002 (0.0002–0.0002) | 0.0003 | 1             | 0   | yes                | `b0e407fcab4077a5` |
| rapier-collide · map · 3000 | 0.0010 (0.0010–0.0010) | 0.0021 | 706           | 0   | yes                | `b0e407fcab4077a5` |
| as-mix · map · 3000         | 0.015 (0.015–0.015)    | 0.021  | 17            | 0   | yes                | `5704a56feb73d9e9` |
| rapier-mix · map · 3000     | 0.015 (0.015–0.015)    | 0.023  | 10492         | 0   | yes                | `81801aa84ac3524f` |
| as-collide · cap · 3000     | 0.0014 (0.0014–0.0014) | 0.0018 | 1             | 0   | yes                | `acfb1fd319823fb7` |
| rapier-collide · cap · 3000 | 0.0024 (0.0018–0.0024) | 0.0047 | 789           | 0   | yes                | `802081bb042275fb` |
| as-mix · cap · 3000         | 0.016 (0.016–0.016)    | 0.023  | 17            | 0   | yes                | `3e4a4c19dc39e78b` |
| rapier-mix · cap · 3000     | 0.022 (0.022–0.022)    | 0.037  | 10611         | 0   | yes                | `97f5166fa766dc30` |

Landing decisions agree on all but 1 of 20,000 positions (`map`) and 12 of 20,000 (`cap`). Building the
colliders takes 0.07 ms in AS against 2.2 ms in Rapier (`map`) and 0.21 ms against 15.7 ms (`cap`),
medians of 7 builds.

### c. Rigid-body pile

Flat floor, spheres, boxes and capsules dropped in a stack. `as` is the shipped module (64-body cap);
`as200` is a copy compiled with a 200 cap, for comparison only. `rapier-norot` locks rotation.
`rapier-bare` skips the JavaScript wrapper's per-step bookkeeping.

| Run                                       | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash         |
| ----------------------------------------- | ---------------------- | ------ | ------------- | --- | ------------------ | ------------------ |
| as · 64 bodies · 180                      | 0.125 (0.124–0.130)    | 0.202  | 60            | 0   | yes                | `7773ccbb1d2dfead` |
| rapier · compat · 64 bodies · 180         | 0.281 (0.268–0.388)    | 0.504  | 47849         | 0   | yes                | `ac88ef90f66829f7` |
| rapier · simd · 64 bodies · 180           | 0.167 (0.167–0.174)    | 0.251  | 46224         | 0   | yes                | `deb0ad7426eda079` |
| rapier · deterministic · 64 bodies · 180  | 0.452 (0.281–0.495)    | 0.584  | 47830         | 0   | yes                | `ac88ef90f66829f7` |
| rapier-norot · 64 bodies · 180            | 0.038 (0.028–0.049)    | 0.245  | 46551         | 0   | yes                | `2e4ed6fd273f512c` |
| as200 · 200 bodies · 180                  | 0.685 (0.683–0.687)    | 0.822  | 60            | 0   | yes                | `b1122dfa50c78337` |
| rapier · compat · 200 bodies · 180        | 0.750 (0.724–0.757)    | 1.499  | 122532        | 0   | yes                | `c690b048459aae0e` |
| rapier · simd · 200 bodies · 180          | 0.464 (0.453–0.779)    | 0.697  | 122733        | 0   | yes                | `c0b9535b93ad6ec0` |
| rapier · deterministic · 200 bodies · 180 | 0.771 (0.767–0.803)    | 1.015  | 122969        | 0   | yes                | `c690b048459aae0e` |
| rapier-norot · 200 bodies · 180           | 0.075 (0.071–0.082)    | 0.435  | 128923        | 0   | yes                | `e4c659aaaec55779` |
| rapier-bare · 200 bodies · 180            | 0.696 (0.668–0.697)    | 1.285  | -1629         | 0   | yes                | `c690b048459aae0e` |
| as · 64 bodies · 600                      | 0.087 (0.087–0.088)    | 0.183  | 22            | 0   | yes                | `55a1b85d3e16ea41` |
| rapier · compat · 64 bodies · 600         | 0.216 (0.211–0.216)    | 0.315  | 40042         | 0   | yes                | `8b9779d733770833` |
| rapier · simd · 64 bodies · 600           | 0.185 (0.133–0.190)    | 0.320  | 40042         | 0   | yes                | `1878c1c72106896a` |
| rapier · deterministic · 64 bodies · 600  | 0.226 (0.223–0.229)    | 0.334  | 40042         | 0   | yes                | `8b9779d733770833` |
| rapier-norot · 64 bodies · 600            | 0.015 (0.015–0.015)    | 0.132  | 47348         | 0   | yes                | `90236959e5e691f3` |
| as200 · 200 bodies · 600                  | 0.609 (0.597–0.815)    | 0.869  | 22            | 0   | yes                | `ee1d50fc42ec4556` |
| rapier · compat · 200 bodies · 600        | 0.610 (0.608–0.612)    | 0.797  | 122160        | 0   | yes                | `fa7bfb18dc4b2954` |
| rapier · simd · 200 bodies · 600          | 0.340 (0.337–0.340)    | 0.554  | 122123        | 0   | yes                | `27639c9aceefd896` |
| rapier · deterministic · 200 bodies · 600 | 0.651 (0.646–0.653)    | 0.870  | 122262        | 0   | yes                | `fa7bfb18dc4b2954` |
| rapier-norot · 200 bodies · 600           | 0.035 (0.034–0.037)    | 0.359  | 121707        | 0   | yes                | `d91e5b4686666cf5` |
| rapier-bare · 200 bodies · 600            | 0.557 (0.555–0.558)    | 0.722  | 770           | 0   | yes                | `fa7bfb18dc4b2954` |

At 200 bodies the plain Rapier build and AS cost about the same, and the SIMD build was 1.5 to 1.8
times faster than AS. The outcomes differ because the
AssemblyScript solver has no rotation: after 600 steps of 64 bodies the pile is 6.3 m wide in AS and
22 m in Rapier, where balls roll. Nothing sank through the floor in any run.

Rapier allocates 40 to 129 KB of JavaScript per step here (2.4 to 7.7 MB a second at 60 Hz).
`World.step()` in 0.21.0 walks every body and collider each step to look for new soft bodies. The bare
pipeline call allocates nothing, so this is wrapper code that could be fixed upstream.

### d. Joint chains

32 hinges, 32 springs (k = 200, c = 10) and 16 welds, 600 steps. `rapier` uses impulse joints,
`rapier-mb` multibody joints (no spring).

| Run                                   | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash         |
| ------------------------------------- | ---------------------- | ------ | ------------- | --- | ------------------ | ------------------ |
| as · hinge · 600                      | 0.076 (0.075–0.076)    | 0.104  | 22            | 0   | yes                | `f585e6ba6ad98398` |
| rapier · compat · hinge · 600         | 0.085 (0.085–0.086)    | 0.130  | 23864         | 0   | yes                | `99ff0e2329781685` |
| rapier · simd · hinge · 600           | 0.086 (0.084–0.128)    | 0.134  | 23732         | 0   | yes                | `4c7811b4374ccfc6` |
| rapier · deterministic · hinge · 600  | 0.094 (0.091–0.141)    | 0.150  | 23859         | 0   | yes                | `99ff0e2329781685` |
| rapier-mb · hinge · 600               | 1.041 (1.041–1.087)    | 1.807  | 23316         | 0   | yes                | `92fc99829011517d` |
| as · spring · 600                     | 0.014 (0.014–0.014)    | 0.018  | 22            | 0   | yes                | `f6c3612e5f999eb8` |
| rapier · compat · spring · 600        | 0.052 (0.051–0.080)    | 0.082  | 24138         | 0   | yes                | `7691ec8d225c4ae2` |
| rapier · simd · spring · 600          | 0.053 (0.052–0.057)    | 0.081  | 24028         | 0   | yes                | `7691ec8d225c4ae2` |
| rapier · deterministic · spring · 600 | 0.055 (0.055–0.087)    | 0.083  | 23940         | 0   | yes                | `7691ec8d225c4ae2` |
| as · fixed · 600                      | 0.0077 (0.0077–0.012)  | 0.011  | 22            | 0   | yes                | `c85fd69e87bf6b46` |
| rapier · compat · fixed · 600         | 0.050 (0.049–0.050)    | 0.074  | 14207         | 0   | yes                | `46e1c3f509a31e88` |
| rapier · simd · fixed · 600           | 0.048 (0.047–0.069)    | 0.082  | 14212         | 0   | yes                | `c46b586895e318d0` |
| rapier · deterministic · fixed · 600  | 0.052 (0.052–0.052)    | 0.077  | 14202         | 0   | yes                | `46e1c3f509a31e88` |
| rapier-mb · fixed · 600               | 0.013 (0.011–0.014)    | 0.038  | 14138         | 0   | yes                | `f4dbe13a7f95672c` |

| Largest joint gap after 600 steps (m)   | AS    | Rapier impulse | Rapier multibody |
| --------------------------------------- | ----- | -------------- | ---------------- |
| Hinge                                   | 0.38  | 0.24           | 0                |
| Spring (stretch under load is expected) | 3.87  | 6.45           |                  |
| Weld                                    | 0.009 | 1.54           | 0                |

Impulse welds sag (the tip drops 6 m). A Rapier port would need multibody joints for welds (1.7 times the
AS time). Multibody hinges cost 14 times the AS time, and matching AS does not need them.

### Determinism

Every row above ran twice in separate processes and gave identical bytes of state after every step, on
this machine. The SIMD build's trajectories differ from the plain build's in some scenarios. The
deterministic build's hash equals the plain build's here. Cross-platform determinism was not tested for
either engine.

### Size

| Package (0.21.0)              | wasm raw KB   | wasm gzip KB | JS raw KB | JS gzip KB |
| ----------------------------- | ------------- | ------------ | --------- | ---------- |
| rapier3d                      | 3009.9        | 1148.1       | 719.3     | 99.5       |
| rapier3d-simd                 | 3215.1        | 1124.2       | 719.3     | 99.5       |
| rapier3d-deterministic        | 3033.1        | 1151.9       | 719.3     | 99.5       |
| rapier3d-compat               | inlined in JS |              | 4238.6    | 1605.6     |
| rapier3d-simd-compat          | inlined in JS |              | 4512.2    | 1604.1     |
| rapier3d-deterministic-compat | inlined in JS |              | 4269.5    | 1612.2     |
| game AS module today          | 44.4          | 17.6         |           |            |

| Vite 5 production build, no plugins | Builds | JS raw KB | JS gzip KB |
| ----------------------------------- | ------ | --------- | ---------- |
| rapier3d                            | **no** |           |            |
| rapier3d-simd                       | **no** |           |            |
| rapier3d-deterministic              | **no** |           |            |
| rapier3d-compat                     | yes    | 4232.9    | 1604.7     |
| rapier3d-simd-compat                | yes    | 4506.5    | 1603.1     |
| rapier3d-deterministic-compat       | yes    | 4263.9    | 1611.2     |

| Init in Node (median of 7 processes) | ms   |
| ------------------------------------ | ---- |
| game AS module                       | 2.9  |
| rapier3d-compat                      | 71.6 |
| rapier3d-simd-compat                 | 71   |
| rapier3d-deterministic-compat        | 68.6 |

| Rapier added to today's build               | Budget bucket | Now KB  | With Rapier KB | Budget KB | %     |
| ------------------------------------------- | ------------- | ------- | -------------- | --------- | ----- |
| compat, left to the node_modules chunk rule | vendor        | 1100.5  | 5333.4         | 1500.0    | 355.6 |
| compat, in its own lazy chunk               | total         | 14967.9 | 19200.8        | 20480.0   | 93.8  |
| compat in app                               | app           | 838.7   | 5071.7         | 850.0     | 596.7 |
| plain package (.wasm file)                  | wasm          | 44.4    | 3054.3         | 600.0     | 509.1 |

`budget:check` sums raw file sizes. A dedicated lazy chunk would pass it (total at 93.8%, above its
80% warning line). That needs a new `manualChunks` rule, and the download is still 1.6 MB gzip for a
player who reaches the feature. Putting it in `app` (838.75 of 850 KB) is out of the question.

The plain packages import their `.wasm` as an ES module, which Vite 5 rejects without a plugin. This
repository has none by design.

## Worker fitness (slice 4)

`node run.mjs worker` steps the same simulation in-thread and in a worker that writes state into a
`SharedArrayBuffer`, in Node and in Chromium served with COOP/COEP.

| Where                              | Simulation                     | In-thread median ms | Worker round trip median ms | p95 ms | State bytes per step |
| ---------------------------------- | ------------------------------ | ------------------- | --------------------------- | ------ | -------------------- |
| Node worker_threads                | Rapier, 200 bodies + character | 0.077               | 0.212                       | 0.489  | 5612                 |
| Node worker_threads                | AS, 64 bodies                  | 0.053               | 0.075                       | 0.110  | 4096                 |
| Chromium 159.0.8154.112 Web Worker | Rapier, 200 bodies + character |                     | 0.235                       | 0.815  | 5612                 |
| Chromium 159.0.8154.112 Web Worker | AS, 64 bodies                  |                     | 0.085                       | 0.130  | 4096                 |

crossOriginIsolated in the browser: true. Page errors: 0.
Worker state identical to in-thread after 720 steps: Rapier true, AS true.

**Yes, either engine can step in a worker.** Both instantiate there, in Node the worker's state matches
the in-thread run bit for bit, and a step with its hand-off stays far under a frame. A game would not wait for the
reply; it would draw the last finished state, at most one fixed step old. Copying 200 bodies' transforms
is 5.6 KB per step. A whole-world snapshot (130 to 420 KB) is for saving or rollback, not for frames.

What this test does not show: the TypeScript player physics was not run in a worker.

**What keeps the main thread.** Input, the camera, THREE objects and uniforms, audio, DOM and effects.
The player physics files reach into these directly (counts from
`cat physics-core.ts physics-states.ts physics-updates.ts physics-abilities.ts | grep -oE <pattern> | wc -l`
in `src/systems/physics/`; text matches, comments included):

| Reference                              | Count |
| -------------------------------------- | ----- |
| `camera\b`                             | 55    |
| `AudioSystem\|audioSystem`             | 45    |
| `keyStates\.`                          | 40    |
| `u[A-Z]\w+\.value` (shader uniforms)   | 35    |
| `spawnImpact\(`                        | 24    |
| `foliage[A-Z]\w+` (THREE object lists) | 21    |
| `discoverySystem\.`                    | 19    |
| `showToast\(`                          | 7     |
| `addCameraShake\(`                     | 7     |
| `unlockSystem\.`                       | 5     |

Ground height is also a main-thread need outside physics: 37 files call it
(`git grep -lE "getGroundHeight|getUnifiedGroundHeightTyped|sampleGroundFootprint|getPlayerGroundHeight" -- src | wc -l`).

## Migration cost

Files that would be touched or re-checked, from `git grep -lE <pattern> -- src assembly tests ':!*native-exports.generated.ts'`:

| Area                                | Pattern                                                                                                                                                                          | `src` | `assembly` | `tests` |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------- | ------- |
| Rigid bodies, joints                | `rigid-bod(y\|ies)\|rigidbody\|/joints?(-types\|-fallback)?(\.ts)?['"]\|rbSpawn\|jointCreate`                                                                                    | 20    | 5          | 7       |
| Character, static collision, ground | `resolveCharacterMovement\|resolveGameCollisions\|addCollisionObject\|uploadCollisionObjects\|registerPlatform\|registerWalkable\|checkPositionValidity\|getUnifiedGroundHeight` | 22    | 4          | 7       |

The two rows overlap. Beyond the files: a `manualChunks` rule, a loader with a failure path, new tests
for every behaviour the current tests pin (`test:character`, `test:rigidbody`, `test:joints`,
`test:ground`, `test:sky-islands`, `test:lake-ice`), and retuning by hand, since no trajectory matches.

## Risks

Of adopting:

- **Feel changes.** Players can today walk up 2 m steps and 60° ramps, and get onto platforms from
  below. Level design may depend on it without anyone having chosen it.
- **Heightfield ray misses.** With 320 cells over 160 m, 26% of rays cast exactly on a grid line hit
  nothing (`results/b.json`, `heightfieldRayMisses`). With 256 cells, none did. Terrain would need
  power-of-two cell counts, and a test that keeps them.
- **Garbage.** 10 KB per static query mix against 17 bytes today, and up to 129 KB per rigid-body step
  against under 100 bytes, in a codebase with an allocation ratchet.
- **Two engines during and possibly after a migration.** Ground queries stay in AS for placement,
  fauna and world generation.
- **Young features.** Soft bodies are one release old.

Of not adopting:

- Rigid bodies never rotate and joints are translation-only. A feature that needs either would have to
  write it, or reopen this decision.
- The AS rigid bodies and joints, their JS fallbacks and their tests are maintained with no gameplay
  user. Deleting them is a separate choice this report does not make.

## Slice 4 under each verdict

**No-go (recommended).**

1. Split `updatePhysics` into a step that reads an input record and writes a state record, and a list of
   events (impact, toast, discovery, shake, sound) that the main thread applies. This can land and ship
   on the main thread first.
2. Move that step into a worker with its own instance of the AS module. Publish state through a
   `SharedArrayBuffer`; send events as messages; fall back to in-thread stepping without isolation.
3. The main thread keeps its own AS instance for ground queries. Platforms and colliders are sent to
   both when they change (world load, build mode, shared-world edits).

**Partial (if a feature later needs rigid bodies or soft bodies).** The above, plus a Rapier world in a
lazy chunk inside the same worker, holding only the dynamic bodies and a copy of the ground near them.
The character stays ours and is mirrored into Rapier as a kinematic body.

**Go.** Step 1 is still first. The worker then owns a Rapier world: chunked power-of-two heightfields,
platform colliders with one-way logic, sensors for the special landings, and the character controller
with the current velocity code in front of it. AS stays for ground queries, so the game ships both.

## Limits of this evaluation

- No adapter was built into the game, so `test:rigidbody` and `test:joints` were not run against Rapier
  and no game frame with Rapier was measured. Issue #2026 suggested such an adapter; the sizes and the
  unused subsystems made the decision without it.
- Soft bodies were not measured.
- The C++ module was not built (no emsdk). The player physics it would affect is in AS and TypeScript.
- One machine. Step times moved by up to 1.8 times between processes (see the ranges); read
  differences smaller than that as ties.
