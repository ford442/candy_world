// vite.config.js
import { defineConfig } from 'vite';

// REQUIRED for SharedArrayBuffer (Pthreads): without cross-origin isolation the
// MT native build cannot load and the loader drops to single-threaded. Served
// by dev AND preview so `vite preview` and the smoke test run what production
// should run; the deploy host must send the same pair (docs/NATIVE_LAYER.md).
const crossOriginIsolationHeaders = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
};

// Set modern build target so top-level await in dependencies (e.g. three/examples WebGPU helper)
// doesn't get transformed to an unsupported lower target during bundle/transpile.
export default defineConfig({
    base: './',
    build: {
        // 'hidden': maps are still emitted for symbolication but no
        // sourceMappingURL comment points browsers (or deploy.py zips) at them.
        sourcemap: 'hidden',
        minify: true,
        target: 'es2022',
        // Ensures assets don't get lost in complex folder structures
        assetsDir: './',
        // Restrict rollup input to only the app's root index.html so Vite doesn't try to
        // analyze unrelated HTML files (like those under emsdk/tests) which can import
        // non-app modules such as loader.mjs.
        rollupOptions: {
            input: {
                main: './index.html',
            },
            output: {
                manualChunks(id) {
                    // GLTFLoader (three/examples) is only reached through the
                    // hero rig loader's dynamic import, so it must be matched
                    // *before* the node_modules → vendor rule below: otherwise
                    // the default boot downloads a loader it will never use.
                    if (id.includes('three/examples/jsm/loaders/GLTFLoader')) {
                        return 'gltf-loader';
                    }
                    // The command layer lives in systems/authoring/ next to build mode,
                    // but save slots replay it too, so it rides `save-ui` (see the
                    // save-ui rule below), not the lazy `authoring` chunk. Must come
                    // before the `authoring` rule, whose directory match would claim it.
                    if (
                        id.endsWith('/src/systems/authoring/edit-history.ts') ||
                        id.endsWith('/src/systems/authoring/world-commands.ts')
                    ) {
                        return 'save-ui';
                    }
                    // Player authoring (#1974): build mode + its gizmo load on the
                    // first `B` press. The thin build-mode-lazy.ts stub stays in `app`.
                    if (
                        id.includes('three/examples/jsm/controls/TransformControls') ||
                        id.includes('/src/systems/authoring/') ||
                        // The gamepad's palette ring: only build mode opens it.
                        id.includes('/src/ui/radial-palette.') ||
                        id.endsWith('/src/core/input/actions/radial.ts')
                    ) {
                        return 'authoring';
                    }
                    // WorldDocument validation is only reached from the document
                    // code below, so it rides that chunk instead of `vendor`.
                    if (id.includes('/node_modules/valibot/')) {
                        return 'save-ui';
                    }
                    // Shared worlds + presence (#1975): supabase-js is only reached
                    // through the lazy `net` chunk, so single-player boot never
                    // downloads it. Must come before the node_modules → vendor rule.
                    if (id.includes('/node_modules/@supabase/')) {
                        return 'net';
                    }
                    // Vendor chunk - all third-party dependencies
                    if (id.includes('node_modules')) {
                        return 'vendor';
                    }
                    // NOTE: audio + boot UI modules stay in `app` (separate chunks caused
                    // Circular chunk: * ↔ app). The one remaining warning is weather ↔ app:
                    // the game loop and foliage import particles and compute statically. It is
                    // safe because core/main.ts does not await runBootstrap() at top level;
                    // with a top-level await there, boot deadlocks. See docs/APP_CHUNK_SPLIT.md.
                    // Run mode / platform capabilities (#1972): a leaf that `weather`
                    // calls during its own evaluation, i.e. before `app` has run. In
                    // `app` its module state would still be in TDZ at that point.
                    if (id.includes('/src/core/platform/')) {
                        return 'platform';
                    }
                    // --- Lazy chunks (#1361): only reached via dynamic import() ---
                    // Thin *lazy.ts stubs stay in `app` (statically imported); the heavy
                    // modules below are loaded via import() from those stubs.
                    // Melody quest chains + journal (#2028 slice B): loaded after
                    // __sceneReady by the objectives-lazy.ts stub, which stays in `app`.
                    // Must come before the `gameplay` rule below, which would claim it.
                    // Its leaf (systems/melody-progress.ts) has no imports and stays in `app`.
                    if (id.includes('/src/gameplay/objectives/')) {
                        return 'objectives';
                    }
                    // Grove composer (#1976 slice C): the music stone pattern editor and its
                    // proximity playback, loaded by the systems/composer-lazy.ts stub (in `app`)
                    // once a music stone exists. Must come before the `/src/systems/` → app rule.
                    if (id.includes('/src/systems/composer/')) {
                        return 'composer';
                    }
                    // Garden sequencer (Music Garden slice B): plays planted chime tulips and
                    // drum puffballs; loaded by the audio/garden-lazy.ts stub (in `app`) once
                    // one exists. The trailing slash keeps the stub and garden-hooks.ts in
                    // `app`. Must come before the generic `/src/audio/` → app rule.
                    if (id.includes('/src/audio/garden/')) {
                        return 'garden';
                    }
                    // Gameplay abilities (blaster, mines, chord, harpoon, glitch grenade)
                    if (
                        (id.includes('/src/gameplay/') &&
                            !id.endsWith('/gameplay/lazy.ts') &&
                            !id.endsWith('/gameplay/objectives-lazy.ts')) ||
                        id.includes('/src/systems/glitch-grenade.ts')
                    ) {
                        return 'gameplay';
                    }
                    // Save menu UI + save-system core (exclude thin lazy stubs), and the
                    // WorldDocument it saves: schema, store, session and the edit
                    // command log (edit-history.ts / world-commands.ts, pinned above).
                    // One chunk, because save slots embed documents and the document
                    // store sits on the save database.
                    if (
                        (id.includes('/src/ui/save-menu/') && !id.endsWith('/save-menu/lazy.ts')) ||
                        id.includes('/src/systems/save-system/') ||
                        // The per-entity record. Every importer is lazy (this chunk, build
                        // mode, the garden, the composer, map export, debug placement).
                        id.includes('/src/systems/entity-snapshot/') ||
                        id.endsWith('/src/world/map-entity-record.ts') ||
                        (id.includes('/src/world/document/') && !id.endsWith('/document/lazy.ts'))
                    ) {
                        return 'save-ui';
                    }
                    // Accessibility settings DOM (lazy-loaded menu)
                    // input-controls-section.ts is the menu's "Controls" section; only
                    // accessibility-menu-rendering.ts imports it. binding-labels.ts is
                    // the key and button names it shows.
                    if (
                        (id.includes('/src/ui/accessibility-menu') &&
                            !id.endsWith('/accessibility-menu-lazy.ts')) ||
                        id.endsWith('/src/ui/input-controls-section.ts') ||
                        id.endsWith('/src/core/input/actions/binding-labels.ts')
                    ) {
                        return 'accessibility-ui';
                    }
                    // Jukebox: loaded by playlist-lazy.ts when the player opens it or adds
                    // a music file. That stub and playlist-state.ts stay in `app`.
                    if (
                        id.endsWith('/src/core/input/playlist-manager.ts') ||
                        id.endsWith('/src/core/input/playlist-ui.ts') ||
                        id.endsWith('/src/core/input/playlist-events.ts')
                    ) {
                        return 'playlist';
                    }
                    // Joystick and touch buttons (and their CSS): loaded on the first touch.
                    if (id.includes('/src/ui/touch-controls.')) {
                        return 'touch-controls';
                    }
                    // Dev cloud placement tool (lazy stub stays in app)
                    if (id.includes('/src/world/cloud-placer.ts')) {
                        return 'cloud-placer';
                    }
                    // Save integration hooks (lazy stub stays in app)
                    if (id.includes('/src/systems/save-integration.ts')) {
                        return 'save-ui';
                    }
                    // Analytics debug overlay (?debug=1 / /stats) — not the *-lazy stub
                    if (
                        id.includes('/src/ui/analytics-debug.ts') ||
                        id.includes('/src/ui/analytics-debug-ui.ts') ||
                        id.includes('/src/ui/analytics-debug-handlers.ts')
                    ) {
                        return 'analytics-debug';
                    }
                    // World content decorators: generation-decorators.ts and every
                    // generation-decorators-*.ts populator it re-exports. The populators
                    // are only reachable through it, so they load with this chunk; the
                    // catch-all below used to pin them in `app` (#1827). Heavy stones
                    // are only placed by the Sugar Caves populator, so they ride along.
                    if (
                        id.includes('/src/world/generation-decorators') ||
                        id.includes('/src/world/decorator-streamer.ts') ||
                        id.endsWith('/src/foliage/heavy-stone.ts')
                    ) {
                        return 'world-content';
                    }
                    // Experimental soft-body solver: only the (lazy) demo imports
                    // it, so it rides the debug chunk rather than adding dead
                    // weight to `app`. Move it out if a real system adopts it.
                    // Same for the joints (physics sandbox only), the systems telemetry
                    // table (debug panel only) and the hero clip player with its rig
                    // loader (hero animation demo only).
                    if (
                        id.includes('/src/systems/physics/soft-body.ts') ||
                        id.includes('/src/systems/physics/joint') ||
                        id.includes('/src/systems/animation/clip-player.ts') ||
                        id.includes('/src/systems/performance-budget/systems-telemetry.ts') ||
                        id.includes('/src/systems/animation/hero-rig-loader.ts')
                    ) {
                        return 'debug';
                    }
                    // Debug tools (panel, gizmos, ground/placement/circadian/fauna overlays)
                    if (
                        id.includes('/src/debug/') &&
                        !id.endsWith('/debug/stages.ts') &&
                        !id.endsWith('/debug/index.ts') &&
                        !id.endsWith('/debug/lazy.ts') &&
                        !id.endsWith('/debug/tools-stub.ts') &&
                        // Awaited during runBootstrap(); the debug chunk loads after it.
                        !id.endsWith('/debug/boot-registry.ts') &&
                        !id.endsWith('/debug/progressive-bootstrap.ts')
                    ) {
                        return 'debug';
                    }
                    // Snowball fight mode (#2209): the relay transport and the mode
                    // itself, loaded by the snowball/lazy.ts stub (in `app`) from the
                    // menu entry. Its own chunk, not `net`, so joining a snowball room
                    // never downloads supabase-js. Must come before the `net` rule.
                    if (
                        id.endsWith('/src/systems/net/snowball-protocol.ts') ||
                        id.endsWith('/src/systems/net/room-transport.ts') ||
                        id.endsWith('/src/systems/net/ws-transport.ts') ||
                        (id.includes('/src/systems/snowball/') && !id.endsWith('/snowball/lazy.ts'))
                    ) {
                        return 'snowball';
                    }
                    // Networking (#1975): presence, shared worlds, co-editing, the
                    // presence and Worlds start-screen panels. The stubs `app` calls
                    // (lazy.ts, shared-worlds-lazy.ts, the env-only supabase-config.ts,
                    // biome-at-position.ts) stay in app.
                    if (
                        (id.includes('/src/systems/net/') &&
                            !id.endsWith('/net/lazy.ts') &&
                            !id.endsWith('/net/shared-worlds-lazy.ts') &&
                            !id.endsWith('/net/supabase-config.ts') &&
                            !id.endsWith('/net/biome-at-position.ts')) ||
                        id.includes('/src/ui/presence-panel.ts') ||
                        id.includes('/src/ui/worlds-panel.ts')
                    ) {
                        return 'net';
                    }
                    // Photo mode (except thin lazy stub)
                    if (
                        id.includes('/src/systems/photo-mode/') &&
                        !id.endsWith('/photo-mode/lazy.ts')
                    ) {
                        return 'photo-mode';
                    }
                    if (id.includes('/src/rendering/webgl-debug.ts')) {
                        return 'webgl-debug';
                    }
                    // map-loader.ts plus the map-loader-*.ts helpers only it (and the
                    // lazy debug export) imports.
                    if (id.includes('/src/world/map-loader')) {
                        return 'map-loader';
                    }
                    // log.ts is an import-free leaf used by app and profiler alike; in
                    // `app` it made profiler -> app -> profiler a circular chunk.
                    if (id.endsWith('/src/utils/log.ts')) {
                        return 'log';
                    }
                    if (id.includes('/src/utils/startup-profiler')) {
                        return 'profiler';
                    }
                    // Analytics core only used by debug overlay + awakened persistence
                    if (id.includes('/src/systems/analytics')) {
                        return 'analytics-debug';
                    }
                    // Accessibility engine — menu is already lazy; keep off boot path
                    if (id.endsWith('/systems/accessibility.ts')) {
                        return 'accessibility-ui';
                    }
                    // camera-modes, hud-ui, interaction, playlist-ui stay in `app`
                    // (separate chunks created Rollup circular-chunk graphs; app imports
                    // them statically and they import app back).
                    if (id.includes('/src/systems/loading-manager.ts')) {
                        return 'loading-ui';
                    }
                    if (id.includes('/src/world/world-health.ts')) {
                        return 'world-health';
                    }
                    if (id.includes('/src/ui/mode-badge.ts')) {
                        return 'mode-badge';
                    }
                    // Failure-only "no WebGPU / WebGL2" screen (webgpu-fatal-lazy.ts stays in app)
                    if (id.endsWith('/src/ui/webgpu-fatal.ts')) {
                        return 'webgpu-fatal';
                    }
                    // window.exportCurrentWorldToMap body (map-exporter-lazy.ts stays in app)
                    if (id.endsWith('/src/world/map-exporter.ts')) {
                        return 'map-export';
                    }
                    // Discovery Log overlay (opened from the HUD / key; discovery-optimized.ts
                    // imports it with import())
                    if (id.endsWith('/src/systems/discovery/discovery-log.ts')) {
                        return 'discovery-log';
                    }
                    if (id.includes('/src/foliage/batcher-telemetry.ts')) {
                        return 'telemetry';
                    }
                    // Import-free rendering leaves (hitch and compile counters, dynamic resolution,
                    // backend checks, viewport sizing): own chunk, so `app` does not grow.
                    if (
                        id.includes('/src/rendering/frame-hitches.ts') ||
                        id.includes('/src/rendering/light-order.ts') ||
                        id.includes('/src/rendering/shader-compiles.ts') ||
                        id.includes('/src/rendering/dynamic-resolution.ts') ||
                        id.includes('/src/rendering/renderer-mode.ts') ||
                        id.includes('/src/rendering/viewport.ts') ||
                        id.includes('/src/rendering/shadow-refresh.ts')
                    ) {
                        return 'render-runtime';
                    }
                    // Quality governor: controller, levers and runtime, fetched once
                    // the loop runs. `quality-governor-lazy.ts` stays in `app`.
                    if (
                        id.includes('/src/rendering/quality-governor.ts') ||
                        id.includes('/src/rendering/quality-levers.ts') ||
                        id.includes('/src/rendering/quality-governor-runtime.ts')
                    ) {
                        return 'quality-governor';
                    }
                    // Device-loss recovery: gpu-context imports it on the first loss only.
                    if (id.includes('/src/rendering/device-recovery.ts')) {
                        return 'device-recovery';
                    }
                    // Pure TSL nodes shared between app and postfx chunks
                    if (
                        id.includes('/src/foliage/chromatic-nodes.ts') ||
                        id.includes('/src/foliage/strobe-nodes.ts')
                    ) {
                        return 'postfx-shared';
                    }
                    // Graphs only. The stub stays in `app` and must not live in this
                    // chunk: postfx → app TLA + app awaiting postfx deadlocks boot.
                    if (id.includes('/src/foliage/post-processing-webgpu.ts')) {
                        return 'postfx-webgpu';
                    }
                    // Shader warmup (loading-screen phase — not first-paint brain)
                    if (id.includes('/src/rendering/shader-warmup.ts')) {
                        return 'shader-warmup';
                    }
                    // Season calendar + weather enums: pure leaves (no imports) read at
                    // module top level by both `app` and `weather`. Left in `app`, the
                    // weather chunk evaluates first across the weather ↔ app cycle and
                    // hits a TDZ (`SPRING`, `WeatherState.CLEAR`) that stops boot.
                    if (
                        id.includes('/src/systems/environment/season-core.ts') ||
                        id.includes('/src/systems/weather/weather-types.ts')
                    ) {
                        return 'weather-shared';
                    }
                    // CPU cluster bin (no app imports — peeling avoids a clustered ↔ app cycle)
                    if (id.includes('/src/rendering/clustered-bin.ts')) {
                        return 'clustered-lights';
                    }
                    // Awakened flora persistence (feature-flagged ?awakened)
                    if (id.includes('/src/systems/awakened/awakened-persistence.ts')) {
                        return 'awakened';
                    }
                    // Garden DSP host (#music-garden): the main-thread side of the DSP
                    // AudioWorklet (engine, event ring, ABI numbers). Only the lazy
                    // generative engine reaches it, so it must not fall into `app`
                    // below. The processor itself is a separate `?worker&url` bundle.
                    if (id.includes('/src/audio/worklet/')) {
                        return 'garden-audio';
                    }
                    // Generative soundtrack engine, not the two modules boot imports: the
                    // music-mode.ts resolver and autostart.ts, which waits for the first
                    // gesture. Either one in here makes the whole engine a boot download.
                    if (
                        id.includes('/src/audio/generative/') &&
                        !id.endsWith('/generative/music-mode.ts') &&
                        !id.endsWith('/generative/autostart.ts')
                    ) {
                        return 'generative-music';
                    }

                    // Weather + particles + compute — separate from `app` (size), statically
                    // imported by it (see the top-level-await note above).
                    if (
                        id.includes('/src/systems/weather/') ||
                        id.includes('/src/particles/') ||
                        id.includes('/src/compute/') ||
                        id.includes('/src/foliage/berries.ts')
                    ) {
                        return 'weather';
                    }

                    // Remaining app code with intertwined imports stays in one chunk to
                    // avoid circular *chunk* dependencies (foliage ↔ systems core, etc.).
                    if (
                        id.includes('/src/core/') ||
                        id.includes('/src/audio/') ||
                        id.includes('/src/foliage/') ||
                        id.includes('/src/rendering/') ||
                        id.includes('/src/systems/') ||
                        id.includes('/src/ui/') ||
                        id.includes('/src/utils/') ||
                        id.includes('/src/world/')
                    ) {
                        return 'app';
                    }
                    // Remaining modules stay in main
                },
                chunkFileNames: (chunkInfo) => {
                    const prefix = chunkInfo.name === 'vendor' ? 'chunks/vendor' : 'chunks/[name]';
                    return `${prefix}-[hash].js`;
                },
                assetFileNames: (assetInfo) => {
                    const info = assetInfo;
                    if (info.name?.endsWith('.wasm')) {
                        return 'wasm/[name]-[hash][extname]';
                    }
                    if (/\.(png|jpg|svg|gif|webp)$/.test(info.name || '')) {
                        return 'images/[name]-[hash][extname]';
                    }
                    return 'assets/[name]-[hash][extname]';
                },
            },
        },
        // Optimize chunk size warnings
        chunkSizeWarningLimit: 500,
    },
    esbuild: {
        // ensure esbuild treats code as modern so top-level await is preserved
        target: 'es2022',
        legalComments: 'none',
    },
    // Ensure optimizeDeps only scans the app root entry (index.html) and targets
    // es2022 (like build and esbuild above) so top-level await in dependencies is preserved.
    optimizeDeps: {
        // Force dependency scanning to the app's root index -- don't scan test HTML files
        // inside emsdk or other bundles which can include non-app modules such as loader.mjs.
        entries: ['./index.html'],
        esbuildOptions: {
            target: 'es2022',
        },
    },
    server: {
        headers: crossOriginIsolationHeaders,
        // Keep Vite from serving files outside the repository root by default.
        fs: {
            strict: true,
        },
        // Ignore the emsdk test folder (these are unrelated test HTML files that can
        // confuse Vite's dependency scanner and cause unresolved import errors).
        watch: {
            ignored: ['**/emsdk/**'],
        },
    },
    preview: {
        headers: crossOriginIsolationHeaders,
    },
    // Ensure the worker file is treated correctly if using Vite's worker import (optional but safe)
    worker: {
        format: 'es',
    },
});
