/**
 * The first frame compiles no shaders (#2242): boots the built app (`dist/`) in headless Chromium
 * the way a player's browser does and reads `window.__shaderCompiles`, the renderer's own count of
 * programs by phase. Counts, not milliseconds: they are the same on SwiftShader and on a GPU
 * (docs/PERF_BUDGETS.md, "CI policy").
 *
 * The warmup is skipped under automation, so the main page hides both signs of it that
 * `core/platform/run-mode.ts` reads (`navigator.webdriver` and the headless user agent). Two controls:
 * with the `shader-warmup` chunk blocked, boot still finishes and the first frame does compile its
 * programs, so a counter that stopped counting fails here too; and an ordinary automated page still
 * skips the warmup.
 *
 * Not in `test:fast` (it needs `npm run build` and Chromium). WebGL2 at `graphics=low` only: the
 * fallback path is where links block, and headless WebGPU is a software adapter.
 *
 * Run: npm run build && npm run test:warmup-live
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Programs the first frame may still compile. It compiles none today. */
const MAX_FIRST_FRAME = 2;
const BOOT_TIMEOUT_MS = 180_000;

const server = await preview({ root: ROOT, logLevel: 'error', preview: { port: 4174 } });
const origin = server.resolvedUrls.local[0].replace(/\/$/, '');

async function boot(query, { player = true, blockWarmup = false } = {}) {
    const browser = await chromium.launch({
        args: player ? ['--disable-blink-features=AutomationControlled'] : [],
    });
    try {
        const version = browser.version();
        const page = await browser.newPage(
            player
                ? {
                      userAgent:
                          'Mozilla/5.0 (X11; Linux x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
                          `Chrome/${version} Safari/537.36`,
                  }
                : {}
        );
        if (blockWarmup) await page.route('**/shader-warmup-*.js', (route) => route.abort());
        const failures = [];
        page.on('console', (m) => {
            if (/\[Warmup\].*(error|failed)/i.test(m.text())) failures.push(m.text());
        });
        page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
        await page.goto(`${origin}/?renderer=webgl&graphics=low${query}`, {
            waitUntil: 'domcontentloaded',
            timeout: 60_000,
        });
        // `firstFrame` is final once the frame-hitch counter has closed that frame.
        await page.waitForFunction(() => window.__frameHitches?.firstFrameMs > 0, null, {
            timeout: BOOT_TIMEOUT_MS,
        });
        const counts = await page.evaluate(() => ({ ...window.__shaderCompiles }));
        return { counts, failures };
    } finally {
        await browser.close();
    }
}

try {
    // Side by side: the boots share nothing but the static server.
    const [player, direct, unwarmed, automated] = await Promise.all([
        boot(''),
        boot('&postfx=off'),
        boot('', { blockWarmup: true }),
        boot('', { player: false }),
    ]);
    console.log('player     ', player.counts);
    console.log('postfx=off ', direct.counts);
    console.log('no warmup  ', unwarmed.counts);
    console.log('automation ', automated.counts);

    for (const [name, run] of Object.entries({ player, direct })) {
        assert.deepEqual(run.failures, [], `${name}: no page or warmup errors`);
        assert.ok(run.counts.warmup > 10, `${name}: the loading screen compiled the programs`);
        assert.ok(
            run.counts.firstFrame <= MAX_FIRST_FRAME,
            `${name}: the first frame compiled ${run.counts.firstFrame} programs (at most ` +
                `${MAX_FIRST_FRAME}). Something it draws was missing from the boot warmup, or was ` +
                'built under another cache key: docs/WEBGPU_CONTEXT.md, "Shader warmup".'
        );
    }
    assert.ok(
        unwarmed.counts.firstFrame > MAX_FIRST_FRAME,
        'control: without the warmup the first frame compiles, and the counter sees it'
    );
    assert.equal(automated.counts.warmup, 0, 'automation skips the warmup');
    console.log('shader-warmup-live: all assertions passed');
} finally {
    await server.close();
}
