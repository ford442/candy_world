# rapier-eval

Measurements for issue #2026 slice 3: should Rapier replace the hand-written physics? The verdict
and the numbers are in [`docs/RAPIER_EVAL.md`](../../docs/RAPIER_EVAL.md).

This folder is not part of the app. It has its own `package.json` and lockfile and is not listed in
`pnpm-workspace.yaml`. It imports the production physics from `src/` and the built AssemblyScript
module, and edits neither.

## Run it

Node 24 or newer. From the repository root:

```bash
pnpm install --frozen-lockfile
```

```bash
npm run build:wasm
```

```bash
npm run build:ci && npm run budget:check
```

The last one is only needed for the budget table of `sizes`. The `worker` suite needs Playwright's
Chromium:

```bash
npx playwright install chromium
```

Then:

```bash
cd tools/rapier-eval && pnpm --ignore-workspace install --frozen-lockfile
```

```bash
node run.mjs
```

`node run.mjs a c` runs some suites only. pnpm may report that it skipped esbuild's build script;
nothing here needs it.

## Suites

| Name     | What it runs                                                                   | Code                        |
| -------- | ------------------------------------------------------------------------------ | --------------------------- |
| `a`      | Character: seeded walk on real terrain; slope, step, ledge and overhang probes | `scenarios/a-character.mjs` |
| `b`      | Static colliders (the real map; 4096) with the game's per-frame query mix      | `scenarios/b-static.mjs`    |
| `c`      | Rigid-body pile, 64 and 200 bodies                                             | `scenarios/c-pile.mjs`      |
| `d`      | Hinge, spring and welded joint chains                                          | `scenarios/d-joints.mjs`    |
| `sizes`  | wasm and JS, raw and gzip; Vite build probe; init time; budget buckets         | `sizes.mjs`                 |
| `worker` | Worker step with shared state, in Node and Chromium                            | `worker.mjs`                |

Each suite writes `results/<name>.json` and `results/<name>.md`. The committed files are the run the
report quotes; running a suite overwrites them.

## How the numbers are taken

- One child process per measurement (game physics state is module-level).
- Step time: two warm-up runs, then five timed runs, `process.hrtime` around each step. The table
  shows the middle of three processes by median, with the range of the three medians.
- Allocations: `heapUsed` growth over one run with a young generation too large to collect. The GC
  count must be 0. Per-step values under about 100 bytes are noise.
- Determinism: SHA-256 of every state float after every step, from two separate processes.
- `as200` compiles a copy of `assembly/` with the body cap raised to 200, into `.build/`. It is for
  comparison only.
- Timings depend on the machine. Sizes, state hashes on one machine and behaviour probes do not
  change between runs.
