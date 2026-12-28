# Quality governor

Steps quality down when real frame times miss the budget, and back up when there
is room, on every backend and without a reload. Dynamic resolution alone needs
WebGPU with `timestamp-query` and only sees GPU time; this covers the WebGL2
fallback, devices without timestamps and CPU-bound machines.

| File (`src/rendering/`)       | Role                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `quality-governor.ts`         | The controller: `step(state, sample, config)`. No imports, no allocations, its own clock |
| `quality-levers.ts`           | What each level of each lever sets                                                       |
| `quality-governor-runtime.ts` | One sample per frame, levels applied to the real targets                                 |
| `quality-governor-lazy.ts`    | In `app`: the player's switch, `?governor=`, the refresh probe, the lazy load            |
| `shadow-refresh.ts`           | How often shadow maps redraw                                                             |

The first three are the lazy `quality-governor` chunk.

## What it reads

Every frame: the interval since the last one, the main-thread time of the frame
(plus background-processor task time, which runs between frames), and the GPU
time when timestamps are granted. All judgements use the p75 of about the last
second.

Frames are ignored while the player is not in the game (no pointer lock or touch
lock, hidden tab, loading screen), in photo and build mode, for the first 5 s of
play, for 2 s after any of those ends, and when a single interval is over 1 s.
Photo mode also shows full quality for as long as it is open, so a capture is not
taken with reduced detail.

## Deciding

The target is 16.7 ms, or the display's refresh interval if that is slower.

- **Over budget:** p75 interval above 1.2× target, or p75 GPU time above 0.9×
  target. After 1 s of it, one lever goes down one level.
- **Limit:** `cpu` when main-thread time is at least 0.75× target and is the
  larger share; `none` when the GPU is under 0.6× target and the CPU is not busy
  (waiting on something no lever touches); otherwise `gpu`. Without timestamps a
  GPU limit is inferred from a quiet CPU.
- **Headroom:** interval within 1.08× target, with CPU and GPU room on whichever
  side the newest step loads. After 8 s of it, that step is undone.
- **Failed step up:** a step down within 30 s of a step up doubles the wait
  before the next one, up to 16× (about two minutes).
- **Nothing to gain:** if six steps (or all there are) change nothing, all are
  undone and that frame time becomes the budget until frames get faster. This is
  how a browser frame cap ends up at full quality. Less time on the CPU or GPU
  counts as a gain only for the side the first step was meant to relieve, and
  only if it cost at least 0.75× target: under a cap both can fall. A 30 Hz
  display is recognised earlier, from the refresh interval probed at boot.
- **Stalled:** over budget for 8 s with neither side busy (limit `none`) while
  steps are in effect undoes them the same way.

## Levers

Level 0 is the player's graphics level: the governor only ever goes below it. No
level recompiles a material.

| Lever      | Helps   | Levels below full                                                                    | Sets                                    |
| ---------- | ------- | ------------------------------------------------------------------------------------ | --------------------------------------- |
| resolution | GPU     | 0.9, 0.8, 0.7, 0.6 scene scale with dynamic resolution; else 0.85, 0.7 × pixel ratio | `PassNode` scale / `setPixelRatioScale` |
| shadows    | GPU+CPU | redraw every 2nd, 3rd, 4th frame (near cascade stays every frame)                    | `shadow.autoUpdate` / `needsUpdate`     |
| lod        | GPU     | 0.75, 0.55 × LOD distances                                                           | `setFoliageLodDistanceScale`            |
| particles  | GPU+CPU | 0.66, 0.4 of each pool                                                               | `setParticleDensity`                    |
| streaming  | CPU     | 0.6, 0.4 × the per-callback budget                                                   | `BackgroundProcessor.setFrameBudgetMs`  |

Steps go in the order of `GPU_LADDER` / `CPU_LADDER`. A lever the device cannot
use is skipped (no shadows on the low tier), as is streaming with an empty queue.

Particle density never thins a pool whose slot indices gameplay holds
(`keepAllSlots`, the falling berries), and clears the life of the slots it
retires, so an old burst does not come back with them.

Background-processor time is measured up to a task's first `await`. Work an
async task does after that (the decorator section loader) is not in the CPU
figure.

**One owner per setting.** When the governor loads it takes the scene-pass scale
from the post-FX pipeline (`takeResolutionControl`), which stops the built-in
dynamic-resolution controller.

## Controls

- **Adaptive Quality** (accessibility settings → Visual), on by default, stored
  as `candy.adaptiveQuality`. Off holds everything at the chosen graphics level,
  dynamic resolution included.
- `?governor=0`: the governor is never loaded, so dynamic resolution behaves as
  it does without it.
- `?governor=1`: run it under automation, where it is otherwise off so captures
  and smoke tests are deterministic.

## Debugging

`?debug=1` shows the limit, p75 times, levels and last change. From the console:

```js
__qualityGovernor.describe();
__qualityGovernor.force('resolution', 4); // pin a lever
__qualityGovernor.release(); // hand it back
__qualityGovernor.programs; // must not rise across a level change
```

`npm run test:quality-governor` runs the controller on synthetic traces, the
levers against recorded targets, the shadow flags against Three's shadow nodes
and the particle density on the CPU particle system. It says nothing about real
frame times: measure those on real hardware.

## Adding a lever

Give it a name and index in `Lever`, say which side it helps (`HELPS_GPU` /
`HELPS_CPU`), place it in the ladders, and add its table and adapter to
`quality-levers.ts`. Its level 0 must be today's behaviour, applying a level
must not rebuild materials, and nothing else may write the same setting.
