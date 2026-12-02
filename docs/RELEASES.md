# Stable builds

Loading and scene-population regressions are common, so we keep known-good builds you can point people to. Each one is recorded as a git tag, a GitHub Release with the built `dist/` zipped, and a hosted copy on storage.noahcohn.com.

## Where the good builds are

| What                          | Where                                                         |
| ----------------------------- | ------------------------------------------------------------- |
| Latest good build (fixed URL) | https://test.1ink.us/candy-world/stable/                      |
| Every good build              | `…/candy-world/releases/<tag>/`, and the GitHub Releases page |
| Source                        | `git checkout stable-YYYY-MM-DD[-label]`                      |

Uploads go through the deploy API on `storage.noahcohn.com`, but the files are served from `test.1ink.us` (`storage.noahcohn.com/candy-world/...` is a 404).

Tags are named `stable-YYYY-MM-DD[-label]` (release candidates: `rc-YYYY-MM-DD[-label]`). To list them, run `git tag -l 'stable-*' 'rc-*' --sort=-creatordate`.

## When to promote

Promote after a feature stack lands on `main`, once you have walked around the full world in a browser and seen terrain, foliage, batchers and fauna populate. Tests can't judge how the world looks, so that manual walk-around stays a person's job.

```bash
git checkout main && git pull
npm run release:stable -- seasons        # → stable-2026-10-07-seasons
npm run release:stable -- --dry-run      # print what would happen
npm run release:stable -- --rc           # → rc-2026-12-02, releases/<rc-tag>/ only
npm run release:stable -- v1 --notes-file notes.md   # hand-written highlights on top
```

The script does the following:

1. Refuses to run unless the working tree is clean and you are on `main`.
2. Runs `build:wasm`, `test:wasm`, `build`, and the smoke test. The smoke test fails when the world under-populates (for example `__worldHealth.succeeded < 1000` or fewer than 100 batcher instances).
3. Zips `dist/` and writes `BUILD_INFO.json` into it.
4. Creates and pushes an annotated tag.
5. Runs `gh release create` with release notes that list the commits since the last stable tag.
6. Runs `deploy.py --prefix releases/<tag>` and `deploy.py --prefix stable --no-size-skip`, and after each one `scripts/verify-deploy.mjs`, which fetches every file and compares it by SHA-256 with `dist/`, checks that `BUILD_INFO.json` names the commit, and checks the headers (exactly one COOP and COEP; `no-cache` on `index.html`; `immutable` on hashed chunks).

With `--rc` it tags `rc-…`, makes a GitHub **prerelease**, and uploads to `releases/<tag>/` only. Walk around and run the remote smoke there before promoting the same commit to `stable-…`.

Flags:

- `--skip-smoke` covers machines where Chromium won't launch. The release notes then say the smoke test was **skipped**, so do the browser walk-around first.
- `--no-upload` skips the storage server.
- `--rc` and `--notes-file <md>`: see above.

The deploy path skips files whose remote size is unchanged (`deploy.py` and the server both do), and `index.html` keeps its size when only chunk hashes change. Over an existing folder that can leave the old `index.html` live while the upload reports success. That is why `stable/` is sent with `--no-size-skip` and always hash-checked with `npm run verify:deploy`. The deploy server does not publish source maps (`*.map`), so `verify:deploy` skips them. Headers: each `releases/<tag>/` and `stable/` folder inherits the root `candy-world/.htaccess`, and the host adds COEP itself, so `public/.htaccess` unsets the inherited COOP/COEP before setting them with `always`.

If a `stable-*` tag is pushed without the script, `.github/workflows/release-stable.yml` rebuilds it and attaches the zip. That CI path runs no smoke test.

## Staging builds (one per commit)

```bash
npm run build                 # full build: deploy:staging refuses a build:ci dist
npm run deploy:staging        # → https://test.1ink.us/candy-world/staging/<short-sha>/
npm run deploy:staging -- --dry-run
```

`scripts/deploy-staging.mjs` writes `dist/BUILD_INFO.json` (commit, date, Node, emsdk, `CANDY_STRICT_EMSDK`, which native wasm is present) and runs `deploy.py --prefix staging/<short-sha>`. It refuses a dirty tree unless you pass `--allow-dirty`.

- `storage.noahcohn.com` is only the deploy API (`/api/deploy/...`). It uploads over SFTP to `test.1ink.us` (the default `target_site=test`), and that host serves the files. `storage.noahcohn.com/candy-world/...` returns 404.
- The upload needs `DEPLOY_TOKEN` (header `X-Deploy-Token`).
- Headers come from `public/.htaccess` (Apache): COOP `same-origin`, COEP `require-corp`, `application/wasm`, `DirectoryIndex index.html`. `.htaccess` also sets `Cache-Control`: `public, max-age=31536000, immutable` on hashed `chunks/`, `wasm/`, `assets/`, `images/` files and `no-cache` on everything else (`index.html`, `BUILD_INFO.json`, unhashed root WASM). Before that rule the host defaulted to `max-age=600` on HTML and `max-age=172800` on assets; if `curl -sI` still shows those, the nginx front is overriding Apache and needs the same rule.
- To smoke a deployed build, run `SMOKE_URL=<url> FULL_BOOT=1 node tests/smoke-runner.mjs`.

## Rolling back

### When

Roll `stable/` back as soon as any of these holds for the live build, and fix forward on `main` afterwards:

- The world does not boot, or boots and under-populates, on WebGPU or on the WebGL2 fallback, where the previous release did not. Safe mode (`?preset=minimal`) booting is not a reason to keep it.
- The remote smoke against `stable/` fails a check that passed for the previous release (console errors, failed requests, `crossOriginIsolated`, world health, batcher counts).
- `npm run verify:deploy` against `stable/` fails (a half-uploaded or mixed build).
- Data loss or corruption in save slots or shared worlds.

### How

`stable/` is re-pointed by uploading the previous release's zip over it. Every release has its zip on GitHub, and its own copy stays at `releases/<tag>/`. The target is the previous `stable-*` tag; for the first stable release, it is the RC it was promoted from.

```bash
PREV=stable-YYYY-MM-DD-label          # or the rc-… tag for the first release
D=$(mktemp -d)
gh release download "$PREV" --pattern '*.zip' --dir "$D"
mkdir "$D/dist" && unzip -q "$D"/*.zip -d "$D/dist"
# deploy.py uploads ./dist, so run it from $D with the repo's deploy.py
(cd "$D" && DEPLOY_TOKEN=… python3 /path/to/candy_world/deploy.py --prefix stable --no-size-skip)
npm run verify:deploy -- --url https://test.1ink.us/candy-world/stable/ --dist "$D/dist"
curl -s "https://test.1ink.us/candy-world/stable/BUILD_INFO.json?cb=$(date +%s)"   # commit + tag of $PREV
```

`verify:deploy` must pass: it is what shows the old `index.html` really replaced the new one. Then run the remote smoke against `stable/` and leave a comment on the release that was pulled.

Rehearse on a scratch prefix (for example `--prefix rollback-drill`): deploy the newer build there first, then roll it back with the commands above and the same prefix.

### Other ways back

- To give someone a working build: send them a `releases/<tag>/` URL.
- To work from it: `git checkout <tag>`, or `git switch -c fix/x <tag>`.
- To run a release zip locally: unzip it, then `npx vite preview --outDir <dir>`. The build uses `base: './'`, so any static server works. WebGPU is preferred; without it the app falls back to WebGL2.

## Safe mode and bisecting a broken boot

`?preset=minimal` (also the **Safe mode** link on the start screen) boots the core map with the heavy systems off. It expands to:

`?boot=core&safe&no_batchers&no_luminous&no_musical&no_fauna&no_gpu_compute`

If safe mode boots but the full world doesn't, turn systems back on one at a time to find the culprit. The full list of flags is in `src/core/config/url-flags.ts`. The useful ones are:

| Flag                        | Disables                              |
| --------------------------- | ------------------------------------- |
| `no_batchers`               | tree / mushroom / flower GPU batchers |
| `no_luminous`               | luminous plants                       |
| `no_musical`                | musical flora                         |
| `no_procedural`             | procedural filler                     |
| `no_fauna`                  | ambient fauna                         |
| `no_grass` / `no_fireflies` | grass instancing / fireflies          |
| `no_gpu_compute`            | GPU compute (falls back to WASM/JS)   |
| `safe`                      | shader warmup + compute               |
