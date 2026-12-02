#!/usr/bin/env node
/**
 * Per-frame allocation ratchet.
 *
 * Compares the result of tests/alloc-loop.mjs (median bytes allocated per
 * frame on the main thread: the V8 sampling heap profiler's JS heap bytes plus
 * typed-array/ArrayBuffer backing stores, which live outside the JS heap and
 * are counted by the harness) with scripts/alloc-baseline.json.
 *
 *   median <= baseline * (1 + tolerancePct/100)   pass
 *   above that                                    fail, with the allocators that grew
 *
 * Only `bytesPerFrame` is compared; every other baseline field is
 * informational. The metric is sampled and the frame loop is not perfectly
 * repeatable, so unlike the exact ratchets (tsc, cycles) a lower number does
 * not fail: it prints the command that locks the improvement in.
 *
 * The baseline is for one renderer (webgpu). A result measured on another
 * renderer (RENDERER=webgl2) is printed and not compared.
 *
 * The baseline is only ever written by hand, with --update, which refuses to
 * raise it unless --allow-increase is also given (say why in the PR). It is
 * never updated automatically. scripts/check-baseline-direction.mjs fails a PR
 * that raises it.
 *
 * Usage:
 *   npm run test:alloc                          measure, then compare
 *   npm run test:alloc -- --update              measure, then rewrite the baseline (never raises it)
 *   npm run test:alloc -- --update --allow-increase
 *   node scripts/alloc-ratchet.mjs --result <file>   compare a saved result
 *
 * See docs/PERF_BUDGETS.md ("Per-frame allocation").
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(ROOT, 'scripts', 'alloc-baseline.json');
const DEFAULT_RESULT = join(ROOT, 'node_modules', '.cache', 'candy-alloc', 'latest.json');
const BASELINE_RENDERER = 'webgpu';

const argv = process.argv.slice(2);
const update = argv.includes('--update');
const allowIncrease = argv.includes('--allow-increase');
const ri = argv.indexOf('--result');
const resultPath = resolve(ri !== -1 ? argv[ri + 1] : DEFAULT_RESULT);

const fmt = (n) => Math.round(n).toLocaleString('en-US');

if (!existsSync(resultPath)) {
    console.error(
        `alloc: no result at ${resultPath}; run \`npm run test:alloc\` (it measures first).`
    );
    process.exit(1);
}
const result = JSON.parse(readFileSync(resultPath, 'utf8'));
const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) : null;

console.log(`\nPer-frame allocation ratchet`);
console.log(
    `  result    ${fmt(result.bytesPerFrame)} B/frame median of ${result.windows.length} × ${result.framesPerWindow} frames ` +
        `(windows: ${result.windows.map((w) => fmt(w.bytesPerFrame)).join(', ')}; spread ${result.spreadPct}%)`
);
console.log(
    `            ${result.renderer}, ${result.browser}, three ${result.three}, native ${result.nativeTier}, measured ${result.measuredAt}`
);
if (baseline) {
    console.log(
        `  baseline  ${fmt(baseline.bytesPerFrame)} B/frame ± ${baseline.tolerancePct}% ` +
            `(${baseline.renderer}, ${baseline.browser}, three ${baseline.three}, native ${baseline.nativeTier}, ${baseline.updatedAt})`
    );
}

if (result.invalid?.length) {
    console.error(
        `\n❌ alloc: the run is invalid (${result.invalid.length} scheduler system(s) threw or were disabled), so it measured a smaller loop.`
    );
    process.exit(1);
}

/** The measurement settings a result must share with the baseline to be comparable. */
const METHOD_KEYS = ['framesPerWindow', 'warmupFrames', 'samplingInterval', 'backingInterval'];
function methodMismatch(b) {
    const out = METHOD_KEYS.filter((k) => b[k] !== undefined && b[k] !== result[k]).map(
        (k) => `${k} ${result[k]} (baseline ${b[k]})`
    );
    if (b.windows !== undefined && b.windows !== result.windows.length) {
        out.push(`windows ${result.windows.length} (baseline ${b.windows})`);
    }
    return out;
}

if (update) {
    if (result.renderer !== BASELINE_RENDERER) {
        console.error(
            `\nalloc: refusing to write a baseline from a ${result.renderer} run; the committed baseline is for ${BASELINE_RENDERER}.`
        );
        process.exit(1);
    }
    if (baseline) {
        const mismatch = methodMismatch(baseline);
        if (mismatch.length) {
            console.warn(`\nalloc: measurement settings changed: ${mismatch.join(', ')}`);
        }
    }
    if (baseline && result.bytesPerFrame > baseline.bytesPerFrame && !allowIncrease) {
        console.error(
            `\nalloc: refusing to raise the baseline ${fmt(baseline.bytesPerFrame)} → ${fmt(result.bytesPerFrame)} B/frame. ` +
                'Remove the new per-frame allocation, or pass --allow-increase and say why in the PR.'
        );
        process.exit(1);
    }
    const next = {
        bytesPerFrame: result.bytesPerFrame,
        srcBytesPerFrame: result.srcBytesPerFrame,
        heapBytesPerFrame: result.heapBytesPerFrame,
        backingBytesPerFrame: result.backingBytesPerFrame,
        // 8, not 5: nine runs on one build (2026-12-02) gave medians
        // 51,426..57,056 B/frame; the highest is 6.8% over their median.
        tolerancePct: baseline?.tolerancePct ?? 8,
        windows: result.windows.length,
        framesPerWindow: result.framesPerWindow,
        warmupFrames: result.warmupFrames,
        samplingInterval: result.samplingInterval,
        backingInterval: result.backingInterval,
        renderer: result.renderer,
        adapter: result.adapter,
        browser: result.browser,
        three: result.three,
        nativeTier: result.nativeTier,
        updatedAt: new Date().toISOString().slice(0, 10),
        topAllocators: result.topAllocators.map(({ fn, file, line, bytesPerFrame }) => ({
            fn,
            file,
            line,
            bytesPerFrame,
        })),
    };
    writeFileSync(BASELINE_PATH, JSON.stringify(next, null, 4) + '\n');
    console.log(
        `\nBaseline written: ${fmt(next.bytesPerFrame)} B/frame (src/ ${fmt(next.srcBytesPerFrame)}).`
    );
    process.exit(0);
}

if (!baseline) {
    console.error(
        `\nalloc: no baseline at ${BASELINE_PATH}; run \`npm run test:alloc -- --update\` to create it.`
    );
    process.exit(1);
}

if (result.renderer !== baseline.renderer) {
    console.log(
        `\n⚠ NOT COMPARED: this run used ${result.renderer}; the committed baseline is for ${baseline.renderer} only.`
    );
    process.exit(0);
}

const mismatch = methodMismatch(baseline);
if (mismatch.length) {
    console.error(
        `\n❌ alloc: the result was measured differently from the baseline (${mismatch.join(', ')}), so it cannot be compared. ` +
            'Run `npm run test:alloc` without overriding --windows/--frames/--warmup.'
    );
    process.exit(1);
}
for (const k of ['browser', 'three', 'nativeTier']) {
    if (baseline[k] !== undefined && baseline[k] !== result[k]) {
        console.warn(`⚠ ${k} differs from the baseline: ${result[k]} (baseline ${baseline[k]}).`);
    }
}
if (result.adapter?.architecture !== baseline.adapter?.architecture) {
    console.warn(
        `⚠ adapter differs from the baseline: ${result.adapter?.architecture ?? 'none'} (baseline ${baseline.adapter?.architecture ?? 'none'}). ` +
            'The baseline is valid for the machine class that produced it.'
    );
}

const limit = baseline.bytesPerFrame * (1 + baseline.tolerancePct / 100);
const deltaPct = ((result.bytesPerFrame - baseline.bytesPerFrame) / baseline.bytesPerFrame) * 100;
const sign = deltaPct >= 0 ? '+' : '';
console.log(`  limit     ${fmt(limit)} B/frame; delta ${sign}${deltaPct.toFixed(1)}%`);

if (result.bytesPerFrame > limit) {
    const known = new Map(
        (baseline.topAllocators ?? []).map((r) => [`${r.fn}|${r.file}`, r.bytesPerFrame])
    );
    const floor = Math.min(
        ...(baseline.topAllocators ?? [{ bytesPerFrame: 0 }]).map((r) => r.bytesPerFrame)
    );
    const grew = result.topAllocators
        .map((r) => ({ ...r, was: known.get(`${r.fn}|${r.file}`) }))
        .map((r) => ({ ...r, d: r.bytesPerFrame - (r.was ?? 0) }))
        .filter((r) => r.was === undefined || r.d > 0.1 * r.was)
        .sort((a, b) => b.d - a.d);
    console.error(
        `\n❌ alloc: ${fmt(result.bytesPerFrame)} B/frame is ${sign}${deltaPct.toFixed(1)}% over the baseline ${fmt(baseline.bytesPerFrame)} (tolerance ${baseline.tolerancePct}%).`
    );
    if (grew.length) {
        console.error('Top allocators that are new or grew (B/frame):');
        for (const r of grew.slice(0, 10)) {
            const was =
                r.was === undefined
                    ? `new; baseline top-20 floor ${fmt(floor)}`
                    : `was ${fmt(r.was)}`;
            console.error(
                `  ${fmt(r.bytesPerFrame).padStart(8)}  ${r.fn} @ ${r.file}:${r.line}  (${was})`
            );
        }
    }
    console.error(
        '\nSomething in the frame loop now allocates per frame: hoist the object/array/closure out of the\n' +
            'per-frame path, reuse a scratch value, or pool it. If the raise is deliberate, rerun with\n' +
            '`npm run test:alloc -- --update --allow-increase` and say why in the PR.'
    );
    process.exit(1);
}

if (result.bytesPerFrame < baseline.bytesPerFrame * (1 - baseline.tolerancePct / 100)) {
    console.log(
        `\n✅ alloc: below the baseline by more than the tolerance. Lock it in with \`npm run test:alloc -- --update\`.`
    );
} else {
    console.log('\n✅ alloc: within tolerance.');
}
