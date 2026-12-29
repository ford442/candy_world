# CI contract — which suite gates what

_Written 2026-09-23. Update this file in the same commit as any change to
`.github/workflows/**` or the `test:*` aggregate scripts in `package.json`._

The rule this repository kept violating: **a check that cannot fail is not a
check.** Every entry below states what it would catch, and how someone proved
it can go red.

---

## `npm run test:fast` — the PR gate

Wired into `.github/workflows/node-protocol-tests.yml`, which runs on every
pull request against `main` and on every push to `main`.

Contents: `build:wasm`, then all 32 node-only suites (WASM particle bounds,
rigid-body/joint/soft-body physics, TS↔AS cross-tier parity, GPU chore
scheduling, WebGPU capability probing, the measurements of the frame check
(`test:frame-stats`), spawn tracking, entity snapshot
round-trip and migration, player spawn, character controller and its
native-assist ABI (skips without `build:emcc` output), world health,
fauna behaviour, presence protocol, Sugar Caves and Sky Islands traversal,
startup capabilities, progressive boot stages, world extent, local/clustered lights, irradiance probes,
post-FX, ground system and unified-ground parity, foliage interaction, shadow
cascades, atmosphere reactivity, cookbook presets, frame-loop output parity
for the allocation rework (`test:frame-alloc-parity`)) plus five repo-integrity
guards (`test:docs-symbols`, `test:plan-integrity`, `test:foliage-barrel`,
`test:cycles`, `test:baselines`) and the self-tests of the two CI guards
(`test:baseline-direction`, `test:stale-squash`). `check:root-files` also runs
first: every tracked top-level file or directory must be on
`scripts/root-files-allowlist.json`, so a one-shot script or scratch note cannot
land at the repo root unnoticed (its self-test is `test:root-files`).

**What it catches:** any regression in the pure-logic layer — physics and WASM
parity, world/entity data contracts, rendering _configuration_ — plus docs that
cite config knobs which do not exist, find-and-replace vandalism of
`weekly_plan.md`, any new runtime import cycle reachable from `src/main.ts`,
and a PR that raises a committed ratchet baseline (see below).

**What it does NOT catch:** anything that requires actually rendering a frame.
No browser is launched. A shader that fails to compile, a black screen, a
texture that never binds — none of that is visible here.

Runtime: **~20 s** locally after `pnpm install` (Node 24, cold WASM build
included). It is deliberately cheap enough that nobody is tempted to skip it.

Requires **no browser and no `vite build`**. That is the whole point of the
split: the CI job installs pnpm dependencies and nothing else.

## `Frame sanity` — does the game draw a correct picture? (`frame-sanity.yml`)

Added 2026-12-29. Before it, no job looked at a frame: `isAutomation()` skipped
drawing in every harness, so the night white-out fixed by #2245 passed the gate.

Runs on pull requests to `main` that touch `src/**`, `assembly/**`,
`index.html`, `vite.config.js`, `pnpm-lock.yaml` or the check itself. Four
parallel jobs, WebGL2 and WebGPU × day and night, each with its own build and an
8-minute hard timeout (the script stops a stuck page after 4 minutes). Not in
`test:fast`: it needs a build and Chromium.

`tests/frame-sanity.mjs` enters the Core world with `?renderInAutomation=1`,
pins the random seed, camera, season, weather and time of day, copies
`#glCanvas` at 256×144 inside `requestAnimationFrame` and measures the pixels.
There are no stored images to go stale. The numbers are in the job summary; a
failed job uploads its frames, the numbers as JSON and the page console.

| check (`tests/support/frame-stats.mjs`)                   | catches                                                     |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| near-white share, ahead and in the two other directions   | white-out (the #2245 bug, geometry with broken positions)   |
| near-black share, by day                                  | black terrain, materials that fail to compile to a colour   |
| ground brightness, by day                                 | a ground that lost its light or its colour but is not black |
| sky band and ground band differ                           | a blank canvas, one object over the whole view              |
| night / day brightness                                    | a day cycle that no longer reaches the lights or the sky    |
| brightness step between consecutive frames                | flashing                                                    |
| the requested backend is active, frames were really drawn | a silent WebGL2 fallback, a loop that no longer draws       |

Proven red:

- **Commit `4e60530`** (before #2245), WebGL2 night, with the render mode ported
  onto it: exit 1 in 4 of 4 runs. Near-white share 1.000 (limit 0.08), night /
  day brightness 1.30 (limit 0.7). The bug was WebGL2-only.
- **Terrain colour set to black**, day, on both backends: exit 1, near-black
  share 0.350 (limit 0.05), ground brightness 0.000 (limit 0.56).
- `main` at the same time: 7 of 7 runs green over the four combinations, near-white
  at most 0.005, night / day 0.37, ground brightness 0.651 in every day run.
- Every check on its own, on synthetic frames: `npm run test:frame-stats`
  (`tests/frame-stats.test.mjs`, no browser, in `test:fast`).

What it cannot see: anything automation still leaves out (sun and local shadows,
GI probes, AO, the environment map, GPU compute passes), frame rate, a driver bug
(both backends run on SwiftShader), and anything outside the Core world at
`graphics=low`.

**Not a required check yet.** A red run is a real red run (no
`continue-on-error`), it just does not block the merge. Make the four jobs
required once 20 runs in a row had no false failure; since a path-filtered
workflow that does not start would block other PRs, move the filter from `on:`
into a first job at the same time. If a limit turns out wrong, change it in
`LIMITS` with the measured numbers in the PR; do not add a retry.

## `npm run test:integration` — local and nightly only

`test:fast` + `vite build` + `npm run test` + `npm run test:smoke:fast`.

The last two both run `tests/smoke-runner.mjs`, which launches Playwright
Chromium with WebGPU. A failure on either path exits 1: until 2026-12-29 the
Explore run turned every failure into exit 0, which hid a bug in the runner
itself (it asked Playwright to serialise the whole scene, and the page died with
"Execution context was destroyed"). **Do not wire this into a CI job** without
also adding `npx playwright install --with-deps chromium` and the
`--enable-unsafe-webgpu` flag, and without proving the job goes green once
before merging. That omission is exactly what turned `Node protocol tests` red
on 2026-09-22 (commit `90bd6c1`).

## `npm run typecheck` / `npm run lint` / `npm run test:cycles` — ratchets

Separate workflows (`typecheck.yml`, `lint.yml`; `test:cycles` runs in both
`lint.yml` and `test:fast`). Each compares against a committed baseline in
`scripts/` and fails on any increase. None of them writes its baseline as a side
effect: lower counts are locked in with `-- --update`. Current baselines
(2026-09-30, #1827): **0** type errors, **0** runtime import cycles, **4988**
ESLint warnings / 0 errors.

- `typecheck` counts every `error TSnnnn` line, including tsconfig and global
  errors, and fails when tsc exits non-zero without a parseable error. Before
  #1827 it counted only `src/…` lines, so a broken tsconfig read as 0 errors.
- `test:cycles` (`scripts/cycles-ratchet.mjs`) builds the madge graph from
  `src/main.ts` (type-only imports skipped) and gates on the number of modules
  and imports inside strongly connected components. It does not gate on madge's
  own `circular()` count, which depends on traversal order: the same graph gives
  26 or 64 depending on `baseDir`, and adding a real cycle can make it go down.
  The baseline must match exactly, so a PR that removes a cycle must also run
  `npm run test:cycles -- --update`. Proven red by adding
  `import '../foliage/index.ts'` to `src/utils/log.ts`: exit 1, naming that
  import as the one that closes the loop.
- `lint` now runs `recommendedTypeChecked` on `src/**/*.ts` (type-aware rules at
  `warn`), `import/no-cycle` at `error`, and module-boundary
  `no-restricted-imports` (no `src/debug/` from world/systems/foliage, no foliage
  barrel from inside `src/foliage/`). The baseline went from 1888 to 4988 because
  of the type-aware rules alone: the pre-#1827 rule set dropped to 1800.
  Type-aware linting takes about 2 minutes, and `lint.yml` runs ESLint twice
  (gate plus human-readable report).

## `npm run check:any` — the `any` ratchet

Added 2026-11-17 (#2166), inside `test:fast`. `scripts/any-ratchet.mjs` counts
the `any` type keyword per directory of `src/` with the TypeScript parser (so
`any[]`, `<any>`, `Record<string, any>` count; comments and strings do not) and
compares with `scripts/any-baseline.json`. Exact, like `test:cycles`: a
directory above its count fails, one below fails with
`npm run check:any -- --update`. `--update` refuses to raise the total and
accepts one directory rising while another falls (a file move). The ESLint
baseline counted `any` together with every other problem, so an `any` could
hide behind an unrelated lint fix. 703 on `main` when it landed.

## `npm run test:alloc` — per-frame allocation (local only)

Added 2026-12-02. `tests/alloc-loop.mjs` boots the built app (`dist/`) in
headless Chromium on its own `vite preview` (port 4181, never a server that is
already running), enters the world, warms up 1800 frames, then measures three
windows of 600 frames with the V8 sampling heap profiler, keeping objects that
minor and major GC already collected, plus typed-array and `ArrayBuffer`
backing stores, which are outside the JS heap and counted by the harness.
`scripts/alloc-ratchet.mjs` fails when the median bytes per frame is more
than `tolerancePct` (8%, from the observed run-to-run spread) over
`scripts/alloc-baseline.json`. A lower result passes and prints the
`-- --update` command; `--update` refuses to raise the baseline without
`--allow-increase`, and `test:baselines` refuses a raised `bytesPerFrame` in a
PR whatever the flags. Method, first numbers and limits: `docs/PERF_BUDGETS.md`
("Per-frame allocation").

**Not in any workflow and not in `test:fast`.** It needs a full build and
Chromium with WebGPU, which only `frame-sanity.yml` has today. Run it before and after touching a frame system. Wiring it into CI is a
follow-up, and the baseline then has to come from the runner class that gates,
since a software WebGPU adapter allocates differently from hardware.

Proven red: `new Float64Array(1024)` added to `FaunaSystem.update` measured
+13.5% (limit +8%), exit 1, with
`update → new Float64Array (backing store) @ src/systems/fauna/fauna-system.ts:150`
at the top of the table. Before backing stores were counted, the same change
added about 220 B/frame to `update`'s row (0.4% of the total): the heap
profiler sees only the array's wrapper, not its 8 KB.

## `npm run test:batchers`

Inside `test:fast`. The `InstancedBatcher` base tests and one parity row per
ported batcher (`tests/batcher-parity.test.ts`, see docs/ARCHITECTURE.md
"Instanced batchers"), plus the gem-fruit and waterfall tests. The parity
rows fail on `main` before #2166 at "draw count": the base never set
`mesh.count` on add.

`check:native-exports` also fails when `src/utils/native-exports.generated.ts`
is stale (docs/NATIVE_LAYER.md, Decision 1c).

## `npm run test:frame-alloc-parity`

Inside `test:fast` (added 2026-12-18). Four node suites that pin the output
of frame-loop code that was reworked to stop allocating, each against a golden
taken from the code before the rework, frame by frame:

- `tests/weather-ecosystem-claims.test.ts`: cloud → mushroom claims in
  `updateEcosystem` (no mushroom taken from the cloud holding it, a falling
  cloud frees its target on the next frame, a giant swap retargets the cloud
  and leaves the new giant unclaimed for the rest of that frame), plus every
  cloud's path.
- `tests/foliage-animation-alloc.test.ts`: `triggerGrowth` scales (a batch of
  four or more equals one plant per call; copied and replaced userData),
  `animateFoliage`'s mushroom wobble with and without a `noteBuffer`, the WASM
  wobble path before and after AS memory grows, and fallback animations that
  read `animationOffset`.
- `tests/fauna-matrices.test.ts`: a digest of every fauna instance matrix after
  each of 40 `FaunaSystem.update` frames.
- `tests/ribbon-normals.test.ts`: the melody ribbon's in-place normals against
  three's `computeVertexNormals`, as raw float bits, over 260 frames.

The goldens and the rules passed against the code before the rework and after
it. Proven red, one break at a time, each failing at least one test: no
immediate claim, claims kept for two frames, existing locks not registered,
wetness rate 1.4 instead of 1.5, growth limits cached per plant instead of per
userData, a wrong `minScale`, a scratch view not rebuilt after memory growth,
`animationOffset` read as 0, a `noteBuffer` always present, fauna reading `y`
for `z`, a shifted sampler `z`, and in the ribbon a flipped face normal, no
zeroing, no normalizing, no `|| 1` guard and a wrong corner index.

## `npm run test:quality-governor`

Inside `test:fast`. The quality governor on synthetic frame traces (steady
60 fps, GPU and CPU overload, one hitch, load at the threshold, a 30 Hz display,
a frame cap, a restored tab), its level tables, the shadow refresh flags
against Three's shadow nodes, and the particle density on the CPU particle
system. It does not measure real frame times.

## Garden DSP: `test:dsp-render`, `test:garden-events`, `test:generative-scheduler`

All three are inside `test:fast`. `test:garden-events` (the worklet's SPSC
event ring, including a two-thread run, and the posted-batch fallback) and
`test:generative-scheduler` (notes on the audio-clock grid through frame
jitter and stalls) need nothing but Node. `test:dsp-render` renders
`public/candy_dsp.wasm` offline (docs/MUSIC_GARDEN.md, "Tests"), so in the PR
gate, which has no emsdk, it prints a skip and exits 0. Like `test:parity`'s
C++ tier, it runs fail-closed (`CANDY_DSP_REQUIRE=1`) where the toolchain
exists:

- **`Garden DSP`** (`.github/workflows/garden-dsp.yml`): PRs touching
  `emscripten/dsp/`, `src/audio/worklet/`, `src/audio/generative/`, the test,
  its golden fixture or the DSP checks. It installs the pinned emsdk, runs
  `verify:emcc:manifest`, `build:dsp` and `test:dsp-render`. It is not a
  required check, because emsdk installs can flake (as for
  `emscripten-verify.yml`).
- **`Emscripten Verify`** and **`release stable`** run `check:dsp-wasm` and
  `test:dsp-render` after `build:emcc` / `build`. The release also requires
  `dist/candy_dsp.wasm`.

Proven red: setting `SCHEDULE_AHEAD_SEC` to 0 (the old frame-rate scheduling)
fails `test:generative-scheduler` with "a note was queued 5.8 ms late".
Removing the `queueMicrotask` wrapper in `EventBatch` (the Chromium-only
"Illegal invocation" the browser check found) fails `test:garden-events`. Each
DSP flag rule in `verify:emcc:manifest` was flipped once (`-O3`, `-pthread`,
`ALLOW_MEMORY_GROWTH=1`, a `STACK_SIZE` that disagrees with `AGENTS.md`) and
failed with its own message.

## Snowball relay: `snowball-relay/` (`snowball-relay.yml`)

The relay behind `wss://storage.noahcohn.com/snow` (#2209) is a separate Node
service outside the pnpm workspace, so no other workflow installs its `ws`
dependency. **`Snowball relay`** (`.github/workflows/snowball-relay.yml`) runs
`npm ci` and `npm test` inside `snowball-relay/` on Node 22, the version on the
box, for PRs touching `snowball-relay/` or the workflow. Its second job,
`client-e2e`, installs both the root and the relay dependencies and runs
`npm run test:snowball-e2e` (`tests/snowball-relay-e2e.test.ts`): the relay on
loopback with 8 clients built from the real `WsRoomTransport` and `SnowballCore`,
checking pose fan-out, throw delivery, identical scoreboards, ignored duplicate
hits, and reconnecting after the relay is killed. It also runs for PRs touching
the client's snowball files. Path-filtered, so neither job is a required check.
Without the relay's `ws` installed the e2e test skips with exit 0.

Proven red: run against the relay as first committed in #2216 (the first commit
of #2217), the tests added with this workflow failed with "a new round starts
with zeroed scores".

Proven red for `client-e2e`: before the fix that shipped with it, a client that
rejoined under an index a remote player had held listed itself twice, and the
test failed at "room rebuilt" after the relay restart.

## Baselines only go down

Added 2026-10-14. `scripts/check-baseline-direction.mjs` (`npm run
test:baselines`, inside `test:fast`, so inside the `protocol` check) compares
each committed baseline in a PR with `origin/main`'s copy:

| file                                   | keys                                          | a raise is accepted when                                                                                |
| -------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `scripts/eslint-baseline.json`         | `maxProblems`                                 | the PR has the `ratchet-reset` label **and** changes `eslint.config.js` or `scripts/eslint-ratchet.mjs` |
| `scripts/tsc-baseline.json`            | `errors`                                      | never                                                                                                   |
| `scripts/cycles-baseline.json`         | `cyclicModules`, `cyclicEdges`, `madgeCycles` | never                                                                                                   |
| `scripts/any-baseline.json`            | `total`                                       | never                                                                                                   |
| `scripts/native-exports-baseline.json` | `deadExports`, `staleLookups`                 | never                                                                                                   |
| `scripts/alloc-baseline.json`          | `bytesPerFrame`                               | never                                                                                                   |

Lower or equal passes. Higher fails and prints the file, the key and both
numbers. A deleted baseline file or key also fails, because `eslint-ratchet`
reads a missing `maxProblems` as no limit. If `origin/<base>` cannot be read,
the check exits 1 with git's reason; it never falls back to the working tree.
Outside `pull_request` (local runs, push) it prints both numbers and exits 0.

Why: the ratchets' `--update` already refused to raise, but nothing stopped a
PR from committing a higher number. Between 2026-10-09 and 10-10, four bot PRs
moved `maxProblems` 4784 → 4786 → 4823 → 4786.

**The ESLint reset.** A rule-set change can legitimately raise the count, as
#1858's type-aware re-base did (1752 → 4787). The signal is a PR **label**,
`ratchet-reset`, set by a person. It is not body text, because bots and
footers rewrite PR bodies. The script reads the label from the event payload
(`GITHUB_EVENT_PATH`), and `node-protocol-tests.yml` lists `labeled` and
`unlabeled` in its `types:`, so adding the label re-runs the check. The label
alone is not enough: the same PR must change the rule set. tsc and cycles are
exact at 0 and have no reset path.

**`--set-baseline` is a `main`-only operation.** It writes any number, so use
it only in a `ratchet-reset` PR. Otherwise, lower a baseline with `--update`.

Proven red by `tests/baseline-direction.test.mjs` (`npm run
test:baseline-direction`). It builds a throwaway repo with a fake
`origin/main` and covers: higher fails; equal and lower pass; label + config
change passes; label alone fails; config change alone fails; tsc and each
cycles key fail even with label + config change; a deleted key fails; and a
missing `origin/main` exits 1.

## What happens when a stale squash lands

The stale-squash guard (`scripts/check-stale-squash.mjs`) has two modes.

- **`pull_request`** (`protocol` job): it flags files the PR deletes lines
  from that `main` changed after the branch forked, and fails the job. This is
  the check #1917 merged through while red on 2026-10-10.
- **`push` to `main`** (`stale-squash-landed` job): it runs the same
  file-granular check on the squash that just landed. It flags files the
  squash (`HEAD^ → HEAD`) deletes lines from that `main` changed after the
  branch forked.
    - A squash commit's only parent is the previous `main`, so the guard reads
      the trailing `(#N)` from the subject and fetches `refs/pull/N/head`
      (GitHub keeps it after merge). The trailing `(#N)` is the PR; an earlier
      one is an issue the title cited (#1917's subject is `… (#1826) (#1917)`).
      A subject with no trailing `(#N)` (a direct push or a rebase merge) is
      logged and skipped.
    - **The fork point is not `git merge-base HEAD^ <pr head>`.** #1917's branch
      merged `main` in twice in the minute before it was squashed, so its
      merge-base was `main`'s tip, and a merge-base check finds nothing. The
      guard instead uses the parent of the oldest commit on the PR head's
      first-parent chain that is not on `main`, i.e. where the branch's own work
      started. For a branch that never merged `main`, that equals the merge-base.
    - Replayed on the real #1917 squash (`df6f7182`), it names `package.json`,
      `scripts/eslint-baseline.json`, `src/rendering/gpu-context.ts` and
      `tests/webgpu-probe.test.mjs`. That is four of the five files `protocol`
      named; the squash deleted no lines from `src/foliage/animation.ts`. With
      the merge-base it named nothing.

Push mode cannot un-merge, so **a detection never fails the run**. It writes
the result to `$GITHUB_OUTPUT`, and an `actions/github-script` step
(`scripts/stale-squash-issue.cjs`) opens **one** issue titled `Stale squash
landed on main: <short sha> (#N)` with label `stale-squash-landed`. A re-run
for the same sha comments on that open issue instead of opening a second one.
If the guard **cannot compute** its inputs (the PR ref or the merge-base is
missing), it exits 1, as in PR mode: a guard that cannot run must not read as
a pass.

The job is separate from `protocol` for two reasons:

- It needs `issues: write`, and `protocol` runs PR code with the checkout
  token in `.git/config`.
- It has no concurrency group, so a second quick merge cannot replace it
  while it is pending.

**Who reads it:** the weekly planner, which reads the open GitHub issues when
it writes `weekly_plan.md`. A `stale-squash-landed` issue is the signal that
was missing after #1917: the red runs on `main` reached nobody.

**What to do:** for each named file, run `git diff <sha>^ <sha> -- <file>`
and port what `main` had that the squash dropped, in a new PR. **Never
re-merge the branch**, and never revert-and-reapply it; that repeats the stale
squash. Close the issue when the port merges.

Not done (open questions from the issue):

- No commit comment on the squash. One issue is the single signal; a commit
  comment can be added to `stale-squash-issue.cjs` if people miss the issue.
- PR mode has the same blind spot: once a stale branch merges `main`, its
  merge-base is `main`'s tip and the PR guard passes. Not fixed here; the
  push-mode issue is the backstop.

Proven red by `tests/stale-squash.test.mjs` (`npm run test:stale-squash`),
including the #1917 shape (stale branch merges `main`, then squashes). That
case fails against a merge-base version of the guard.

## Action runtimes

The Node 20 JavaScript-action runtime was removed on 2026-09-23. Every action
in the five PR-gate workflows (`typecheck`, `lint`, `npm-install-build`,
`budget-check`, `node-protocol-tests`) is on a major whose `action.yml`
declares `node24`: `actions/checkout@v7`, `actions/setup-node@v7`,
`actions/upload-artifact@v7`, `actions/github-script@v9`, `pnpm/action-setup@v6`.
`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` is no longer needed and was removed.
`budget-check.yml` installing with both `pnpm install` and `npm ci` is
intentional: `tools/build-optimizer` is not in `pnpm-workspace.yaml` and has
its own `package-lock.json`. Not yet bumped: `release-stable.yml` and
`emscripten-ci.yml`. `garden-dsp.yml`, `emscripten-verify.yml` and
`frame-sanity.yml` use the PR-gate majors.

## `Visual Regression Tests` — deleted 2026-12-29

Disabled on 2026-09-23 and never repaired: its baselines were gitignored, so the
PR job reported success with zero comparisons. The workflow is gone, and
`frame-sanity.yml` (above) took its place. The tool it called,
`tools/visual-regression/`, stays for local screenshot comparisons.

---

## Dropped on 2026-09-23: `test:integration:deferred`

The script

```
test:integration:deferred = test:docs-symbols && test:plan-integrity
                         && test:save-entity-snapshot && test:character-native
```

advertised four suites. Verified on disk at commit `90bd6c1`:

| leg                         | status then                                                                                                                                                  | status now                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test:docs-symbols`         | npm script undefined, `scripts/check-docs-symbols.mjs` absent                                                                                                | **written and wired into `test:fast`**                                                                                                                 |
| `test:plan-integrity`       | npm script undefined, `scripts/check-plan-integrity.mjs` absent                                                                                              | **written and wired into `test:fast`**                                                                                                                 |
| `test:save-entity-snapshot` | script defined, but `tests/save-entity-snapshot-roundtrip.test.mjs` does not exist — `npm run test:save-entity-snapshot` exits 1 with `ERR_MODULE_NOT_FOUND` | **npm script deleted**                                                                                                                                 |
| `test:character-native`     | npm script undefined; `tests/character-controller-native.test.mjs` does not exist either. It arrived with PR #1771, and the stale #1779 squash deleted it    | **restored in #1822 as a Node-only test and wired into `test:fast` (skips without `build:emcc` output). It gates for real in `emscripten-verify.yml`** |

The chain itself is deleted. Two of the four legs now exist and gate PRs. The
other two had no test file to point at, and writing a save-system round-trip
test was out of scope (`src/systems/save-system/**` is owned by a parallel
slice). **If a native character-controller test or a save-entity-snapshot
round-trip is wanted, write the test file first and add it to `test:fast` —
do not re-create a script that names a file which is not there.**

## Native tier on pull requests (`emscripten-verify.yml`)

Added 2026-11-17. The PR gate has no emsdk, so before this a change to
`emscripten/**`, the AssemblyScript sources or a WASM bridge could merge without
the C++ ever being compiled or run: `test:parity`, `test:native-batch-parity`
and `test:character-native` skip their C++ tier (exit 0) when
`public/candy_native*` is absent. `emscripten-ci.yml` on PRs is lexical only
(`verify:emcc:manifest`, no emsdk).

`Emscripten Verify` now also runs on **pull requests** whose changed paths
include any of: `emscripten/**`, `assembly/**`, `src/utils/wasm-*.ts`,
`src/utils/native-*.ts`, `src/systems/ecs/**`,
`src/systems/fauna/boids-bridge.ts`, `src/audio/worklet/**`, `verification/**`,
the native check scripts (`check-emcc-manifest`, `check-native-exports`,
`check-native-artifacts`, `check-dsp-wasm`, `check-memory-layout`,
`gen-native-types`, `memory-layout`, `native-structs.json`,
`native-exports-baseline.json`), the native tests, `package.json`,
`.emsdk-version` and the workflow itself. It uses `pull_request`, never
`pull_request_target`, with `contents: read` and no secrets, so a fork PR runs
the same job safely. The emsdk comes from `.emsdk-version` through
`setup-emsdk` (`actions-cache-folder: emsdk-cache` caches the SDK). The last
full runs took about 90 seconds, so the full job runs on PRs instead of a
cut-down copy that could drift from it. Not a required check: a path-filtered
workflow that does not start would block PRs that touch none of these paths.

| step                                                                                              | what it fails on                                                                                                                                                                                                                                                                                       | PR  | nightly / tags / dispatch |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | ------------------------- |
| `verify:emcc:manifest`                                                                            | `exports.txt` or the flag contract drifted from `build.sh` / `*.cpp` (runs before the compile)                                                                                                                                                                                                         | yes | yes                       |
| `build:emcc`                                                                                      | any compile or link error in the threaded or single-threaded build, or the garden DSP module                                                                                                                                                                                                           | yes | yes                       |
| `check:native-artifacts`                                                                          | any of `candy_native.{js,wasm}`, `candy_native_st.{js,wasm}`, `candy_dsp.wasm` missing, truncated, not valid WebAssembly, a glue file without `Module._<name>` for every `exports.txt` name, a DSP module breaking its contract, or the ST module not instantiating in Node with every export callable | yes | yes                       |
| `verify:emcc --strict`                                                                            | an `exports.txt` name missing from `candy_native.wasm`                                                                                                                                                                                                                                                 | yes | yes                       |
| `test:native-exports`                                                                             | the parsed C++/AS ABI differs from the built glue / `candy_physics.wasm` (skips in the PR gate)                                                                                                                                                                                                        | yes | yes                       |
| `check:dsp-wasm`, `test:dsp-render` (`CANDY_DSP_REQUIRE=1`)                                       | the DSP module's ABI, golden render, timing                                                                                                                                                                                                                                                            | yes | yes                       |
| `test:parity`, `test:native-batch-parity`, `test:character-native` (`CANDY_PARITY_REQUIRE_CPP=1`) | a C++ skip, or any TS / AS / C++ disagreement                                                                                                                                                                                                                                                          | yes | yes                       |
| `exports.txt` drift (`git diff`)                                                                  | `build:emcc` regenerated a different manifest than the committed one                                                                                                                                                                                                                                   | yes | yes                       |

Why `check:native-artifacts` exists: `emscripten/build.sh` and
`emscripten/dsp/build.sh` print a warning, delete the stale artifacts and exit 0
when `em++` is not on PATH (right for a contributor without emsdk), and
`build.sh` ignores a failing post-build verify. In CI that would read as a
green build with nothing built. The script is the fail-closed backstop. It reads
the glue (`Module["_name"]`) instead of the raw wasm export table because
`-O2` minifies wasm export names and the glue maps them back.
`tests/native-artifacts.test.mjs` (`test:native-artifacts`, in `test:fast`)
proves it can go red on synthetic artifacts: every artifact missing, each one
missing on its own, truncated, bad magic, valid header with a corrupt body, a
glue file missing one export, a DSP module that lost a `dsp_*` export, and a DSP
memory that can grow. The CLI exits 1 for those and 0 for a complete set.

PR and nightly/release runs are the same job, so the table has no PR-only or
nightly-only steps. Two native tests honour `CANDY_PARITY_REQUIRE_CPP=1` but are
in no workflow yet: `test:native-omp-regions` (the multi-threaded module in
headless Chromium; needs `playwright install chromium`) and
`test:native-boids-parity`. Wire them in once each has been seen to pass on a
runner. Compiler flags are unchanged; a flag change needs its own measured
benchmark and parity evidence.

## `test:parity` reads as a pass but skips its C++ tier

`tests/parity.mjs` compares TS → AssemblyScript → Emscripten/C++. The C++ tier
has never run in this environment: `public/candy_native*.js` and
`public/candy_native*.wasm` are not built (no emsdk here). As of 2026-09-23 the
harness prints an explicit, unmissable block naming every missing artifact and
ends with "green for the comparisons that ran. 3 group(s) SKIPPED" rather than
a bare "Parity harness green." It still exits 0 — a missing optional toolchain
should not block a PR — but it no longer reads as full coverage.

C++ and AssemblyScript skips are counted separately (`cppSkips` vs `skips`).
The shared counter also increments for a missing AssemblyScript foliage export,
so gating the C++ diagnostic on it made a single AS export gap report "the C++
tier did NOT run" with an inflated count. AS gaps now get their own block
naming `npm run build:wasm`. **If you add a new skip site to
`tests/parity.mjs`, increment the counter for the tier it belongs to** —
otherwise the summary goes back to blaming the wrong toolchain.

**Fail-closed where the toolchain exists (#1822).** `emscripten-verify.yml`
(on native-touching PRs, nightly and tags; see above) runs `test:parity` with
`CANDY_PARITY_REQUIRE_CPP=1` right after `build:emcc`.
With that flag set, any C++ skip exits 1. A native module that built but
failed to load, or that lost an export, cannot pass as green there. Without
the flag (the `test:fast` PR job) behaviour is unchanged: the run exits 0 and
prints the skip block. The C++ tier covers only exports that `src/` calls:
matrix compose, instance-pose write, and the `getGroundHeight` NaN guard. The
never-called C++ twins of the colour write and the arpeggio accumulate were
removed from `exports.txt`.

## PR description guard

`scripts/check-pr-description.mjs` (PR job step, `test:pr-description`) fails a
PR whose body names file paths or backticked identifiers that overlap nothing in
the diff. It catches stale-base PRs (#1946, #1960) that merged on their
description while the diff was unrelated. A body naming nothing checkable passes.
To make it and the `protocol` job block merges, mark `protocol` as a required
status check in branch protection (a repo setting, not code).
