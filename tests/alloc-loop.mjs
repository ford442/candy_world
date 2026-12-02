#!/usr/bin/env node
// tests/alloc-loop.mjs
// Per-frame JS heap allocation of the running frame loop (main thread only).
//
// Boots the built app (dist/) in headless Chromium through its own
// `vite preview` on ALLOC_PORT (default 4181; never reuses a running server,
// so it cannot measure a stale dist/), enters the world, warms up, then runs
// WINDOWS windows of FRAMES rAF frames each under the V8 sampling heap
// profiler with objects collected by minor and major GC kept in the profile.
// Without those two flags the profile holds only what is still alive at the
// end, which is exactly the per-frame garbage this is meant to catch.
//
// Typed-array and ArrayBuffer backing stores are outside the JS heap and
// invisible to that profiler, so an init script counts them (BACKING_COUNTER
// below); a window's bytes are JS heap + backing stores.
//
// For each window it prints bytes allocated per frame; then the median, the
// spread, and the top allocators (self bytes per frame, by function) with
// bundle positions mapped back through dist's hidden source maps to src/ or
// node_modules (three.js) lines. The line is the line the allocating
// function starts on: the sampling profile attributes bytes to functions,
// not to statements.
//
// The result goes to node_modules/.cache/candy-alloc/latest.json (or
// --out <file>); scripts/alloc-ratchet.mjs compares it with
// scripts/alloc-baseline.json. `npm run test:alloc` runs both.
//
// ENV / flags:
//   RENDERER=webgl2     hide navigator.gpu so boot takes the WebGL2 fallback
//   ALLOC_PORT=4181     preview port (must be free)
//   --windows N         default: the baseline's `windows` (3)
//   --frames N          frames per window; default: `framesPerWindow` (600)
//   --warmup N          warm-up frames after the world is entered; default:
//                       `warmupFrames` (1800: per-frame bytes fall for the first
//                       ~1500 frames while hot functions tier up)
//   Overriding any of these makes the result incomparable with the baseline.
//   --top N             rows in the top table, default 20
//   --out <file>        result JSON path
//   --per-window        also print each window's top 8 (to see what decays or spikes)
//
// See docs/PERF_BUDGETS.md ("Per-frame allocation").

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceMapConsumer } from 'source-map';
import { checkServerOnPort, launchChromium, startVitePreview } from './support/chromium-launch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const DEFAULT_OUT = join(ROOT, 'node_modules', '.cache', 'candy-alloc', 'latest.json');

function flag(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    if (i === -1) return fallback;
    const v = process.argv[i + 1];
    if (v === undefined) throw new Error(`--${name} needs a value`);
    return v;
}
// The measurement settings live in the baseline, so the gate and the
// numbers it compares against cannot drift apart.
const BASELINE_PATH = join(ROOT, 'scripts', 'alloc-baseline.json');
const BASE = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) : {};
const WINDOWS = Number(flag('windows', BASE.windows ?? 3));
const FRAMES = Number(flag('frames', BASE.framesPerWindow ?? 600));
const WARMUP = Number(flag('warmup', BASE.warmupFrames ?? 1800));
const TOP = Number(flag('top', 20));
const OUT = resolve(flag('out', DEFAULT_OUT));
const PER_WINDOW = process.argv.includes('--per-window');
const SAMPLING_INTERVAL = 4096;
// Typed-array and ArrayBuffer backing stores live outside the V8 JS heap (V8
// keeps a typed array's elements on-heap only up to 64 bytes), so the
// sampling heap profiler sees a `new Float64Array(1024)` as ~130 bytes of
// wrapper and misses the 8 KB. They are counted here instead: the init script
// below wraps every typed-array constructor and ArrayBuffer in a Proxy and
// samples one call stack per BACKING_INTERVAL bytes, the way V8 samples the
// heap. A view on an existing buffer (wasm memory, subarray) allocates nothing
// and is not counted. Not seen: backing stores made by natives
// (TextEncoder.encode, structuredClone, Response.arrayBuffer, ...).
const BACKING_INTERVAL = 16384;
const HARNESS_PREFIX = '__allocHarness_';
const BACKING_COUNTER = `(() => {
    const sampleEvery = ${BACKING_INTERVAL};
    const OrigAB = ArrayBuffer;
    const OrigSAB = typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer : null;
    const isBuffer = (x) => x instanceof OrigAB || (OrigSAB !== null && x instanceof OrigSAB);
    const origin = location.origin;
    let total = 0;
    let untilSample = Math.random() * sampleEvery;
    let sites = new Map();
    const site = function __allocHarness_site(ctor) {
        const limit = Error.stackTraceLimit;
        Error.stackTraceLimit = 12;
        const holder = {};
        Error.captureStackTrace(holder);
        Error.stackTraceLimit = limit;
        for (const line of String(holder.stack).split('\\n')) {
            const m = /^\\s*at (?:(.*?) \\()?(https?:\\/\\/[^\\s()]+):(\\d+):(\\d+)\\)?$/.exec(line);
            if (m && m[2].startsWith(origin)) return m[2] + '|' + m[3] + '|' + m[4] + '|' + (m[1] ?? '') + '|' + ctor;
        }
        return '||||' + ctor;
    };
    const count = function __allocHarness_count(bytes, ctor) {
        total += bytes;
        untilSample -= bytes;
        while (untilSample <= 0) {
            const key = site(ctor);
            sites.set(key, (sites.get(key) ?? 0) + sampleEvery);
            untilSample += sampleEvery;
        }
    };
    const wrap = (name, fresh) => {
        const Orig = globalThis[name];
        if (typeof Orig !== 'function') return;
        const proxy = new Proxy(Orig, {
            construct: function newTypedArrayOrBuffer(target, args, newTarget) {
                const out =
                    newTarget === proxy ? Reflect.construct(target, args) : Reflect.construct(target, args, newTarget);
                if (fresh(args)) count(out.byteLength, name);
                return out;
            },
        });
        // three.js compares array.constructor === Int16Array; species
        // (slice, map, filter) also goes through constructor.
        Object.defineProperty(Orig.prototype, 'constructor', {
            value: proxy, writable: true, configurable: true, enumerable: false,
        });
        Object.defineProperty(globalThis, name, {
            value: proxy, writable: true, configurable: true, enumerable: false,
        });
    };
    for (const name of [
        'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
        'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array',
        'BigInt64Array', 'BigUint64Array',
    ]) {
        wrap(name, (args) => !isBuffer(args[0]));
    }
    wrap('ArrayBuffer', () => true);
    Object.defineProperty(globalThis, '__allocBacking', {
        value: {
            reset() { total = 0; sites = new Map(); },
            take() { return { total, sites: [...sites] }; },
        },
    });
})();
//# sourceURL=alloc-harness.js
`;
const PORT = Number(process.env.ALLOC_PORT ?? 4181);
const RENDERER_ENV = process.env.RENDERER?.toLowerCase();
const FORCE_WEBGL = RENDERER_ENV === 'webgl' || RENDERER_ENV === 'webgl2';

// A scheduler system that throws and is turned off stops allocating, which
// would read as an improvement: such a run measures the wrong loop.
const INVALIDATING = [/\[Scheduler\].*\bthrew\b/, /\[Scheduler\].*\bdisabled\b/];

const fmt = (n) => (n >= 10 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1));
const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ---------------------------------------------------------------- build ---

function describeBuild() {
    if (!existsSync(join(DIST, 'index.html'))) {
        console.error(
            '❌ dist/index.html is missing. Run `npm run build` (or `npm run build:ci`) first.'
        );
        process.exit(1);
    }
    const info = existsSync(join(DIST, 'BUILD_INFO.json'))
        ? JSON.parse(readFileSync(join(DIST, 'BUILD_INFO.json'), 'utf8'))
        : null;
    let head = '?';
    try {
        head = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
    } catch {
        /* not a checkout */
    }
    const builtAt = statSync(join(DIST, 'index.html')).mtime.toISOString();
    const entry = readdirSync(DIST).find((f) => /^main-.*\.js$/.test(f)) ?? '?';
    const nativeInDist = existsSync(join(DIST, 'candy_native.wasm'));
    if (info?.commit) {
        console.log(`Build: dist/BUILD_INFO.json commit=${info.commit} (checkout ${head})`);
    } else {
        console.log(
            `Build: dist/ has no BUILD_INFO.json; built ${builtAt}, entry ${entry}, checkout HEAD ${head}`
        );
    }
    return { commit: info?.commit ?? null, head, builtAt, entry, nativeInDist };
}

// ------------------------------------------------------------ attribution ---

/** Lazily opened source maps, keyed by dist-relative script path. */
const consumers = new Map();
async function consumerFor(url) {
    let path;
    try {
        const u = new URL(url);
        if (u.hostname !== 'localhost' || Number(u.port) !== PORT) return null;
        path = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    } catch {
        return null;
    }
    if (consumers.has(path)) return consumers.get(path);
    const mapFile = join(DIST, `${path}.map`);
    let c = null;
    if (existsSync(mapFile)) {
        c = {
            consumer: await new SourceMapConsumer(readFileSync(mapFile, 'utf8')),
            mapDir: dirname(mapFile),
        };
    }
    consumers.set(path, c);
    return c;
}

/** Repo-relative source path; node_modules paths are shortened to `pkg/...`. */
function tidySource(source, mapDir) {
    const abs = resolve(mapDir, source.replace(/^webpack:\/\/\//, '').replace(/^\/@fs/, ''));
    let rel = relative(ROOT, abs).split('\\').join('/');
    const nm = rel.lastIndexOf('node_modules/');
    if (nm !== -1) rel = rel.slice(nm + 'node_modules/'.length);
    return rel;
}

function suffix(cf) {
    if (cf.backing) return ` → new ${cf.backing} (backing store)`;
    return cf.builtin ? ` → ${cf.builtin}` : '';
}

async function mapFrame(cf) {
    const base = {
        fn: (cf.functionName || '(anonymous)') + suffix(cf),
        file: cf.url || '(no script)',
        line: cf.lineNumber + 1,
        category: 'other',
    };
    if (!cf.url) {
        // (root), (V8 API), (GC), (program), (BYTECODE_COMPILER) ...
        return base;
    }
    const c = await consumerFor(cf.url);
    if (!c) return base;
    const pos = { line: cf.lineNumber + 1, column: cf.columnNumber };
    let o = c.consumer.originalPositionFor({
        ...pos,
        bias: SourceMapConsumer.GREATEST_LOWER_BOUND,
    });
    if (!o.source)
        o = c.consumer.originalPositionFor({ ...pos, bias: SourceMapConsumer.LEAST_UPPER_BOUND });
    if (!o.source) return base;
    const isDep = /(^|\/)node_modules\//.test(o.source) || o.source.includes('/.pnpm/');
    const file = tidySource(o.source, c.mapDir);
    return {
        // A heap frame's position is its function's start, where the map's
        // name is the function's. A backing-store frame's position is the
        // `new X(...)` call inside it, where the map's name is X's: keep the
        // (possibly minified) function name from the stack instead.
        fn:
            (cf.backing
                ? cf.functionName || '(anonymous)'
                : o.name || cf.functionName || '(anonymous)') + suffix(cf),
        file,
        line: o.line,
        category: isDep ? 'node_modules' : file.startsWith('src/') ? 'src' : 'other',
    };
}

/** selfSize per call frame across the tree (one function can appear under many parents). */
function selfByFrame(profile, acc) {
    // A builtin (Set.prototype.add, TypedArray.prototype.subarray, ...) has no
    // script; its bytes are charged to the nearest calling script frame, with
    // the builtin's name kept, so they land in src/ or node_modules.
    const walk = (node, caller) => {
        // The backing-store counter's own bookkeeping (stack capture, the
        // site map) is the harness, not the app: left out of every total.
        if (node.callFrame.functionName.startsWith(HARNESS_PREFIX)) return;
        if (node.selfSize > 0) {
            let cf = node.callFrame;
            if (!cf.url && caller) {
                cf = { ...caller, builtin: cf.functionName || '(builtin)' };
            }
            const key = `${cf.url}|${cf.lineNumber}|${cf.columnNumber}|${cf.functionName}|${cf.builtin ?? ''}`;
            const e = acc.get(key) ?? { callFrame: cf, bytes: 0 };
            e.bytes += node.selfSize;
            acc.set(key, e);
        }
        const next = node.callFrame.url ? node.callFrame : caller;
        for (const child of node.children) walk(child, next);
    };
    walk(profile.head, null);
    return acc;
}

// ------------------------------------------------------------------- page ---

/** Resolve after `n` rAF callbacks; reports the frames and the page time. */
function countFrames(page, n) {
    return page.evaluate(
        (n) =>
            new Promise((resolve) => {
                let c = 0;
                const t0 = performance.now();
                const tick = () => {
                    c++;
                    if (c >= n) resolve({ frames: c, ms: performance.now() - t0 });
                    else requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            }),
        n
    );
}

const streamState = (page) =>
    page.evaluate(() => {
        const t = window.__streamingTelemetry ?? {};
        return {
            spawnedCount: t.spawnedCount ?? 0,
            popEvents: t.popEvents ?? 0,
            loadRingChunks: t.loadRingChunks ?? 0,
        };
    });

// ------------------------------------------------------------------- main ---

async function main() {
    console.log('🍬 Candy World per-frame allocation (main thread)');
    console.log('================================================\n');
    const build = describeBuild();

    if (await checkServerOnPort(PORT)) {
        throw new Error(
            `port ${PORT} is already serving something; this test starts its own vite preview so it ` +
                `knows which dist/ it measures. Stop that server or set ALLOC_PORT.`
        );
    }
    const server = await startVitePreview({ port: PORT });
    let browser = null;
    const invalid = [];
    const pageErrors = [];
    const hardMs = 15 * 60 * 1000;
    const hard = setTimeout(() => {
        console.error(`❌ alloc-loop exceeded ${hardMs / 60000} min (page or GPU wedged)`);
        server.process.kill();
        process.exit(1);
    }, hardMs);
    hard.unref();

    try {
        browser = await launchChromium('loop');
        const page = await browser.newPage();
        page.on('console', (msg) => {
            const text = msg.text();
            if (INVALIDATING.some((re) => re.test(text))) {
                console.error(`[ALLOC INVALID] ${text.split('\n')[0]}`);
                invalid.push(text.split('\n')[0]);
            }
        });
        page.on('pageerror', (err) => {
            pageErrors.push(err.message);
            console.log(`[PAGE ERROR] ${err.message.split('\n')[0]}`);
        });
        let nativeFetched = false;
        page.on('response', (res) => {
            // vite preview answers a missing file with index.html and 200, so check the type too.
            if (
                /\/candy_native(_st)?\.wasm(\?|$)/.test(res.url()) &&
                res.ok() &&
                /wasm/.test(res.headers()['content-type'] ?? '')
            ) {
                nativeFetched = true;
            }
        });
        await page.addInitScript(() => {
            window.__IS_CI_TEST = true;
        });
        await page.addInitScript({ content: BACKING_COUNTER });
        if (FORCE_WEBGL) {
            console.log(`RENDERER=${RENDERER_ENV}: hiding navigator.gpu`);
            await page.addInitScript(() => {
                Object.defineProperty(Navigator.prototype, 'gpu', {
                    get: () => undefined,
                    configurable: true,
                });
            });
        }

        const url = `http://localhost:${PORT}/?boot=explore&graphics=low`;
        console.log(`Navigating to ${url}`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: 120000 });
        await page.waitForSelector('#startButton', { timeout: 30000 });
        await page.evaluate(() => document.getElementById('startButton')?.click());
        await page.waitForFunction(() => !!window.__worldHealth, null, { timeout: 120000 });
        console.log('✓ Scene ready, world entered, __worldHealth published');

        const env = await page.evaluate(async () => {
            const backend = document.getElementById('renderer-badge')?.dataset.backend ?? 'unknown';
            let adapter = null;
            try {
                const a = await navigator.gpu?.requestAdapter();
                if (a) {
                    const i = a.info ?? {};
                    adapter = {
                        vendor: i.vendor ?? '',
                        architecture: i.architecture ?? '',
                        description: i.description ?? '',
                        isFallbackAdapter: Boolean(i.isFallbackAdapter ?? a.isFallbackAdapter),
                    };
                }
            } catch {
                /* no adapter */
            }
            return { backend, adapter, isolated: crossOriginIsolated };
        });
        const renderer = env.backend === 'webgl' ? 'webgl2' : env.backend;
        const adapterLabel = env.adapter
            ? `${env.adapter.vendor || '?'} / ${env.adapter.architecture || '?'}${env.adapter.description ? ` (${env.adapter.description})` : ''}${env.adapter.isFallbackAdapter ? ' [fallback adapter]' : ''}`
            : 'none';
        console.log(
            `Renderer: ${renderer}; adapter: ${adapterLabel}; crossOriginIsolated=${env.isolated}`
        );
        console.log(`Browser: Chromium ${browser.version()}`);

        console.log(`Warm-up: ${WARMUP} frames...`);
        const warm = await countFrames(page, WARMUP);
        console.log(`  ${warm.frames} frames in ${Math.round(warm.ms)} ms`);

        const cdp = await page.context().newCDPSession(page);
        await cdp.send('HeapProfiler.enable');
        const windows = [];
        const acc = new Map();
        for (let w = 0; w < WINDOWS; w++) {
            const s0 = await streamState(page);
            await page.evaluate(() => window.__allocBacking.reset());
            await cdp.send('HeapProfiler.startSampling', {
                samplingInterval: SAMPLING_INTERVAL,
                includeObjectsCollectedByMinorGC: true,
                includeObjectsCollectedByMajorGC: true,
            });
            const run = await countFrames(page, FRAMES);
            const { profile } = await cdp.send('HeapProfiler.stopSampling');
            const backing = await page.evaluate(() => window.__allocBacking.take());
            const s1 = await streamState(page);
            const one = selfByFrame(profile, new Map());
            let heap = 0;
            for (const e of one.values()) heap += e.bytes;
            for (const [key, bytes] of backing.sites) {
                const [url, line, col, fn, ctor] = key.split('|');
                one.set(`backing|${key}`, {
                    callFrame: {
                        url,
                        lineNumber: Number(line) - 1,
                        columnNumber: Number(col) - 1,
                        functionName: fn,
                        backing: ctor,
                    },
                    bytes,
                });
            }
            const total = heap + backing.total;
            for (const [key, e] of one) {
                const a = acc.get(key) ?? { callFrame: e.callFrame, bytes: 0 };
                a.bytes += e.bytes;
                acc.set(key, a);
            }
            const streaming =
                s1.spawnedCount !== s0.spawnedCount ||
                s1.popEvents !== s0.popEvents ||
                s1.loadRingChunks !== s0.loadRingChunks;
            const win = {
                frames: run.frames,
                ms: Math.round(run.ms),
                fps: +(run.frames / (run.ms / 1000)).toFixed(1),
                bytes: total,
                bytesPerFrame: Math.round(total / run.frames),
                heapBytesPerFrame: Math.round(heap / run.frames),
                backingBytesPerFrame: Math.round(backing.total / run.frames),
                samples: profile.samples?.length ?? 0,
                streaming,
            };
            windows.push(win);
            if (PER_WINDOW) {
                const rowsW = [];
                for (const e of one.values()) {
                    rowsW.push({ ...(await mapFrame(e.callFrame)), b: e.bytes / run.frames });
                }
                rowsW.sort((a, b) => b.b - a.b);
                for (const r of rowsW.slice(0, 8)) {
                    console.log(`      ${fmt(r.b).padStart(8)}  ${r.fn} @ ${r.file}:${r.line}`);
                }
            }
            console.log(
                `Window ${w + 1}/${WINDOWS}: ${fmt(win.bytesPerFrame)} B/frame = heap ${fmt(win.heapBytesPerFrame)} + backing stores ${fmt(win.backingBytesPerFrame)}  (${win.frames} frames, ${win.ms} ms, ${win.fps} fps, ${win.samples} samples${streaming ? ', CHUNK STREAMING ACTIVE' : ''})`
            );
        }

        const totalFrames = windows.reduce((s, w) => s + w.frames, 0);
        const rows = [];
        const byCategory = { src: 0, node_modules: 0, other: 0 };
        for (const e of acc.values()) {
            const m = await mapFrame(e.callFrame);
            byCategory[m.category] += e.bytes;
            rows.push({ ...m, bytesPerFrame: e.bytes / totalFrames });
        }
        // Several bundle call frames can map to one source function (inlined copies, chunks).
        const merged = new Map();
        for (const r of rows) {
            const key = `${r.category}|${r.file}|${r.line}|${r.fn}`;
            const m = merged.get(key) ?? { ...r, bytesPerFrame: 0 };
            m.bytesPerFrame += r.bytesPerFrame;
            merged.set(key, m);
        }
        const top = [...merged.values()].sort((a, b) => b.bytesPerFrame - a.bytesPerFrame);

        const perFrame = windows.map((w) => w.bytesPerFrame);
        const med = median(perFrame);
        const spreadPct =
            med > 0 ? ((Math.max(...perFrame) - Math.min(...perFrame)) / med) * 100 : 0;
        const perCat = Object.fromEntries(
            Object.entries(byCategory).map(([k, v]) => [k, Math.round(v / totalFrames)])
        );

        const heapMed = median(windows.map((w) => w.heapBytesPerFrame));
        const backingMed = median(windows.map((w) => w.backingBytesPerFrame));
        console.log(
            `\nMedian: ${fmt(med)} B/frame (heap ${fmt(heapMed)}, backing stores ${fmt(backingMed)}); spread (max-min)/median: ${spreadPct.toFixed(1)}%`
        );
        console.log(
            `By origin: src/ ${fmt(perCat.src)}  node_modules ${fmt(perCat.node_modules)}  other ${fmt(perCat.other)}  (B/frame, all windows)`
        );
        console.log(`\nTop ${TOP} allocators (self bytes per frame, all windows):`);
        console.log('   B/frame  origin        function @ file:line');
        for (const r of top.slice(0, TOP)) {
            console.log(
                `${fmt(r.bytesPerFrame).padStart(10)}  ${r.category.padEnd(12)}  ${r.fn} @ ${r.file}:${r.line}`
            );
        }
        const srcTop = top.filter((r) => r.category === 'src');
        console.log(`\nTop ${Math.min(TOP, srcTop.length)} src/ allocators:`);
        for (const r of srcTop.slice(0, TOP)) {
            console.log(`${fmt(r.bytesPerFrame).padStart(10)}  ${r.fn} @ ${r.file}:${r.line}`);
        }
        if (windows.some((w) => w.streaming)) {
            console.log('\n⚠ Chunk streaming changed during measurement; see the windows above.');
        }
        if (pageErrors.length)
            console.log(`\n⚠ ${pageErrors.length} page error(s) during the run.`);

        const three = JSON.parse(
            readFileSync(join(ROOT, 'node_modules', 'three', 'package.json'), 'utf8')
        ).version;
        const result = {
            measuredAt: new Date().toISOString(),
            build,
            renderer,
            adapter: env.adapter,
            browser: `Chromium ${browser.version()}`,
            three,
            nativeTier: nativeFetched ? 'cpp' : 'as/js',
            windows,
            framesPerWindow: FRAMES,
            warmupFrames: WARMUP,
            samplingInterval: SAMPLING_INTERVAL,
            bytesPerFrame: Math.round(med),
            heapBytesPerFrame: Math.round(heapMed),
            backingBytesPerFrame: Math.round(backingMed),
            backingInterval: BACKING_INTERVAL,
            srcBytesPerFrame: perCat.src,
            nodeModulesBytesPerFrame: perCat.node_modules,
            otherBytesPerFrame: perCat.other,
            spreadPct: +spreadPct.toFixed(1),
            invalid,
            pageErrors: pageErrors.length,
            topAllocators: top.slice(0, TOP).map((r) => ({
                fn: r.fn,
                file: r.file,
                line: r.line,
                category: r.category,
                bytesPerFrame: Math.round(r.bytesPerFrame),
            })),
        };
        mkdirSync(dirname(OUT), { recursive: true });
        writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
        console.log(`\nResult: ${relative(ROOT, OUT)}`);
        if (invalid.length) {
            console.error(
                `\n❌ ${invalid.length} scheduler system(s) threw or were disabled; this run did not measure the full loop.`
            );
            return false;
        }
        return true;
    } finally {
        for (const c of consumers.values()) c?.consumer.destroy?.();
        if (browser) await browser.close().catch(() => {});
        server.process.kill();
    }
}

main().then(
    (ok) => process.exit(ok ? 0 : 1),
    (err) => {
        console.error(`❌ alloc-loop: ${err.stack ?? err.message}`);
        process.exit(1);
    }
);
