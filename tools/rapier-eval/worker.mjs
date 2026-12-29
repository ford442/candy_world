/**
 * Slice 4 question: can the world step in a worker with state shared each
 * frame? Steps the same simulation in-thread and in a worker over a
 * SharedArrayBuffer, in Node and in Chromium served with COOP/COEP.
 *
 * The round trip here blocks (Node) or awaits (browser) so it can be timed. A
 * game would not wait: it would read the last finished state, one step late.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { AS_WASM, HARNESS, ROOT, loadAs, loadRapier, stats } from './lib/common.mjs';
import { asSim, bytesFor, rapierSim } from './lib/worker-sim.mjs';

const WARMUP = 120;
const STEPS = 600;

async function nodeRun(kind) {
    const make = async () =>
        kind === 'rapier' ? rapierSim(await loadRapier()) : asSim(await loadAs());

    // A throwaway run first, so neither side pays for wasm tier-up.
    const warm = await make();
    for (let i = 0; i < WARMUP + STEPS; i++) warm.step(0.05, 0);

    const local = await make();
    const out = new Float32Array(local.floats);
    const inThread = [];
    for (let i = 0; i < WARMUP + STEPS; i++) {
        const t0 = process.hrtime.bigint();
        local.step(0.05, 0);
        local.write(out);
        if (i >= WARMUP) inThread.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }

    const shared = new SharedArrayBuffer(bytesFor(local.floats));
    const header = new Int32Array(shared, 0, 2);
    const input = new Float32Array(shared, 8, 2);
    const state = new Float32Array(shared, 16, local.floats);
    const worker = new Worker(resolve(HARNESS, 'lib/worker-node.mjs'), {
        workerData: { kind, shared },
    });
    await new Promise((done, fail) => worker.once('message', done).once('error', fail));
    const roundTrip = [];
    for (let i = 0; i < WARMUP + STEPS; i++) {
        const t0 = process.hrtime.bigint();
        input[0] = 0.05;
        Atomics.store(header, 0, i + 1);
        Atomics.notify(header, 0);
        while (Atomics.load(header, 1) <= i) Atomics.wait(header, 1, i);
        if (i >= WARMUP) roundTrip.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    let identical = true;
    for (let i = 0; i < local.floats; i++) identical &&= Object.is(state[i], out[i]);
    await worker.terminate();
    return {
        stateBytes: local.floats * 4,
        inThread: stats(inThread),
        roundTrip: stats(roundTrip),
        workerStateMatchesInThread: identical,
    };
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>worker probe</title>
<script type="module" src="/main.js"></script>`;

const BROWSER_MAIN = `
import { bytesFor } from '/worker-sim.mjs';
const quantile = (a, q) => a.sort((x, y) => x - y)[Math.floor(q * (a.length - 1))];
async function run(kind, floats) {
    const shared = new SharedArrayBuffer(bytesFor(floats));
    const header = new Int32Array(shared, 0, 2);
    const worker = new Worker('/worker.js', { type: 'module' });
    await new Promise((done, fail) => {
        worker.onmessage = done;
        worker.onerror = (e) => fail(new Error(e.message));
        worker.postMessage({ kind, shared });
    });
    const times = [];
    for (let i = 0; i < ${WARMUP + STEPS}; i++) {
        const t0 = performance.now();
        Atomics.store(header, 0, i + 1);
        Atomics.notify(header, 0);
        while (Atomics.load(header, 1) <= i) {
            const wait = Atomics.waitAsync(header, 1, i);
            if (wait.async) await wait.value;
        }
        if (i >= ${WARMUP}) times.push(performance.now() - t0);
    }
    worker.terminate();
    return { median: quantile(times, 0.5), p95: quantile(times, 0.95) };
}
window.__result = (async () => ({
    crossOriginIsolated,
    rapier: await run('rapier', 200 * 7 + 3),
    as: await run('as', 64 * 16),
}))();
`;

const BROWSER_WORKER = `
import R from '/rapier.mjs';
import { asSim, rapierSim, serve } from '/worker-sim.mjs';
self.onmessage = async ({ data }) => {
    let sim;
    if (data.kind === 'rapier') {
        await R.init();
        sim = rapierSim(R);
    } else {
        const bytes = await (await fetch('/physics.wasm')).arrayBuffer();
        const env = { abort() {}, seed: () => 1, now: () => 0 };
        sim = asSim((await WebAssembly.instantiate(bytes, { env })).instance.exports);
    }
    self.postMessage('ready');
    serve(sim, data.shared);
};
`;

async function browserRun() {
    const files = {
        '/': ['text/html', () => PAGE],
        '/main.js': ['text/javascript', () => BROWSER_MAIN],
        '/worker.js': ['text/javascript', () => BROWSER_WORKER],
        '/worker-sim.mjs': [
            'text/javascript',
            () => readFileSync(resolve(HARNESS, 'lib/worker-sim.mjs')),
        ],
        '/rapier.mjs': [
            'text/javascript',
            () =>
                readFileSync(
                    resolve(HARNESS, 'node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs')
                ),
        ],
        '/physics.wasm': ['application/wasm', () => readFileSync(AS_WASM)],
    };
    const server = createServer((request, response) => {
        const entry = files[request.url];
        response.writeHead(entry ? 200 : 404, {
            'Content-Type': entry?.[0] ?? 'text/plain',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
        });
        response.end(entry ? entry[1]() : 'not found');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const { chromium } = createRequire(resolve(ROOT, 'package.json'))('@playwright/test');
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        await page.waitForFunction('window.__result', null, { timeout: 30_000 });
        const result = await page.evaluate('window.__result');
        return { ...result, browser: `Chromium ${browser.version()}`, errors };
    } finally {
        await browser.close();
        server.close();
    }
}

export async function run() {
    const node = { rapier: await nodeRun('rapier'), as: await nodeRun('as') };
    const browser = await browserRun();
    const out = { node, browser };
    const f = (v) => v.toFixed(3);
    const lines = [
        '| Where | Simulation | In-thread median ms | Worker round trip median ms | p95 ms | State bytes per step |',
        '|---|---|---|---|---|---|',
        `| Node worker_threads | Rapier, 200 bodies + character | ${f(node.rapier.inThread.median)} | ${f(node.rapier.roundTrip.median)} | ${f(node.rapier.roundTrip.p95)} | ${node.rapier.stateBytes} |`,
        `| Node worker_threads | AS, 64 bodies | ${f(node.as.inThread.median)} | ${f(node.as.roundTrip.median)} | ${f(node.as.roundTrip.p95)} | ${node.as.stateBytes} |`,
        `| ${browser.browser} Web Worker | Rapier, 200 bodies + character | | ${f(browser.rapier.median)} | ${f(browser.rapier.p95)} | ${node.rapier.stateBytes} |`,
        `| ${browser.browser} Web Worker | AS, 64 bodies | | ${f(browser.as.median)} | ${f(browser.as.p95)} | ${node.as.stateBytes} |`,
        '',
        `crossOriginIsolated in the browser: ${browser.crossOriginIsolated}. Page errors: ${browser.errors.length}.`,
        `Worker state identical to in-thread after ${WARMUP + STEPS} steps: Rapier ${node.rapier.workerStateMatchesInThread}, AS ${node.as.workerStateMatchesInThread}.`,
    ];
    mkdirSync(resolve(HARNESS, 'results'), { recursive: true });
    writeFileSync(resolve(HARNESS, 'results/worker.json'), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(resolve(HARNESS, 'results/worker.md'), lines.join('\n') + '\n');
    process.stderr.write(lines.join('\n') + '\n');
}
