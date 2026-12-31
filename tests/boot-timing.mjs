// tests/boot-timing.mjs
// Measures Play-path Enter → playable, twice: a cold Enter (?boot=instant, nothing
// prepared) and a prepared one (the start screen finished preparing the spawn ring).
// Not a PR-required gate (headless GPU is flaky).
//
//   node tests/boot-timing.mjs
//   STRICT_BOOT_TIMING=1 node tests/boot-timing.mjs   # 8s product target
//   BOOT_TIMING_LOOP=1 node tests/boot-timing.mjs     # with the render loop running
//
// Requires a built dist/ (vite preview on :4173), same as npm run test.

import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { chromium } from '@playwright/test';
import { request } from 'http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const budgets = JSON.parse(readFileSync(join(__dirname, 'boot-budgets.json'), 'utf8'));
const STRICT = process.env.STRICT_BOOT_TIMING === '1';
// A running loop is what players have, but software-rendered frames take seconds.
const LOOP_FLAG = process.env.BOOT_TIMING_LOOP === '1' ? '' : '&freezeLoop=1';
const playableBudget = STRICT ? budgets.playableAfterEnterMsStrict : budgets.playableAfterEnterMs;

function checkServerOnPort(port) {
    return new Promise((resolve) => {
        const req = request({ hostname: 'localhost', port, path: '/', method: 'GET' }, (res) => {
            resolve(res.statusCode !== undefined);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1000);
        req.end();
    });
}

function startVitePreview() {
    return new Promise((resolve, reject) => {
        const proc = spawn('npm', ['run', 'preview'], {
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: false,
        });
        let started = false;
        const timeout = setTimeout(() => {
            if (!started) {
                proc.kill();
                reject(new Error('Vite preview did not start in time'));
            }
        }, 20000);
        const onData = (data) => {
            if (!started && data.toString().includes('localhost')) {
                started = true;
                clearTimeout(timeout);
                resolve({ process: proc, port: 4173 });
            }
        };
        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);
        proc.on('error', reject);
    });
}

const waitPlayable = (page) =>
    page.waitForFunction(
        () => {
            const el = document.getElementById('instructions');
            return !el || el.style.display === 'none';
        },
        undefined,
        { timeout: playableBudget + 5000 }
    );

/** Wait on the start screen until the world is prepared, then press Enter. */
async function measurePreparedEnter(browser, report) {
    const page = await browser.newPage();
    await page.addInitScript(() => {
        window.__IS_CI_TEST = true;
    });
    await page
        .goto(`http://localhost:4173/?boot=play&graphics=low${LOOP_FLAG}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
        })
        .catch(() => {});
    await page.waitForFunction(() => window.__sceneReady === true, undefined, { timeout: 60000 });
    const readyAt = Date.now();
    await page.waitForFunction(
        () => ['ready', 'failed'].includes(window.__worldPreparation?.status),
        undefined,
        { timeout: 60000 }
    );
    report.prepareMs = Date.now() - readyAt;
    report.preparation = await page.evaluate(() => ({ ...window.__worldPreparation }));

    const enterAt = Date.now();
    await page.evaluate(() => document.getElementById('startButton')?.click());
    await waitPlayable(page);
    report.preparedPlayableAfterEnterMs = Date.now() - enterAt;
    report.preparedEnterSpawnCount = await page.evaluate(() => window.__enterSpawnCount ?? null);
    report.preparedPlaySpawnCount = await page.evaluate(() => window.__playSpawnCount ?? null);
    await page.close();
    console.log(
        `✓ prepared Enter: playable in ${report.preparedPlayableAfterEnterMs}ms ` +
            `(prepared in ${report.prepareMs}ms, ${report.preparedEnterSpawnCount} of ` +
            `${report.preparedPlaySpawnCount} ring entities spawned on Enter)`
    );
}

async function main() {
    console.log('⏱  Candy World boot-timing (Play path)');
    console.log(`    budget playableAfterEnter=${playableBudget}ms${STRICT ? ' (STRICT)' : ''}\n`);

    let viteServer = null;
    let browser = null;
    let shouldKill = false;
    const report = {
        sceneReadyMs: null,
        playableAfterEnterMs: null,
        prepareMs: null,
        preparedPlayableAfterEnterMs: null,
        preparedEnterSpawnCount: null,
        preparedPlaySpawnCount: null,
        preparation: null,
        playSpawnCount: null,
        worldSize: null,
        streaming: null,
        walkPopEvents: null,
        walkHitchCount: null,
        phases: {},
        ok: true,
        failures: [],
    };

    try {
        if (!(await checkServerOnPort(4173))) {
            viteServer = await startVitePreview();
            shouldKill = true;
        }

        browser = await chromium.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--enable-unsafe-webgpu',
                '--enable-features=Vulkan,WebGPU',
            ],
        });
        const page = await browser.newPage();
        await page.addInitScript(() => {
            window.__IS_CI_TEST = true;
        });

        const url = `http://localhost:4173/?boot=instant&graphics=low${LOOP_FLAG}`;
        console.log(`Navigating to ${url}`);
        const navStart = Date.now();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});

        await page.waitForFunction(() => window.__sceneReady === true, { timeout: 25000 });
        report.sceneReadyMs = Date.now() - navStart;
        console.log(`✓ __sceneReady in ${report.sceneReadyMs}ms`);

        const enterAt = Date.now();
        await waitPlayable(page);
        report.playableAfterEnterMs = Date.now() - enterAt;
        console.log(
            `✓ cold Enter: start-screen hidden (playable) in ${report.playableAfterEnterMs}ms after ready`
        );

        report.playSpawnCount = await page.evaluate(() => window.__playSpawnCount ?? null);
        report.worldSize = await page.evaluate(
            () =>
                window.__startupCapabilities?.world?.size ??
                window.__streamingTelemetry?.worldSize ??
                null
        );
        report.streaming = await page.evaluate(() => window.__streamingTelemetry ?? null);
        console.log(`  spawn count: ${report.playSpawnCount}`);
        console.log(`  world size: ${report.worldSize}`);
        console.log('  streaming:', report.streaming);

        // Walk east across a few 32 m chunks to record pop/hitch telemetry.
        await page.evaluate(() => {
            const walk = window.__updateChunkStreamer;
            if (typeof walk !== 'function') return;
            for (let x = 16; x <= 96; x += 32) walk(x, -36);
        });
        const afterWalk = await page.evaluate(() => window.__streamingTelemetry ?? null);
        report.walkPopEvents = afterWalk?.popEvents ?? null;
        report.walkHitchCount = afterWalk?.hitchCount ?? null;
        console.log(
            `  after walk: popEvents=${report.walkPopEvents} hitchCount=${report.walkHitchCount}`
        );

        report.phases = await page.evaluate(() => {
            const names = [
                'Core Scene Setup',
                'Shader Warmup',
                'Map Generation',
                'Map Streaming Phase 1 (Spawn Chunk)',
            ];
            const out = {};
            for (const name of names) {
                const entries = performance.getEntriesByName(name);
                const last = entries[entries.length - 1];
                if (last && typeof last.duration === 'number')
                    out[name] = Math.round(last.duration);
            }
            return out;
        });
        console.log('  phases:', report.phases);

        await page.close();
        await measurePreparedEnter(browser, report);

        if (report.preparedEnterSpawnCount !== 0 || !report.preparedPlaySpawnCount) {
            report.failures.push(
                `prepared Enter spawned ${report.preparedEnterSpawnCount} of ` +
                    `${report.preparedPlaySpawnCount} ring entities (expected 0)`
            );
        }
        if (report.preparedPlaySpawnCount !== report.playSpawnCount) {
            report.failures.push(
                `prepared ring has ${report.preparedPlaySpawnCount} entities, cold ring ` +
                    `${report.playSpawnCount}`
            );
        }
        if (report.preparedPlayableAfterEnterMs > playableBudget) {
            report.failures.push(
                `prepared playableAfterEnter ${report.preparedPlayableAfterEnterMs}ms > ` +
                    `${playableBudget}ms`
            );
        }

        if (report.sceneReadyMs > budgets.sceneReadyMs) {
            report.failures.push(
                `__sceneReady ${report.sceneReadyMs}ms > ${budgets.sceneReadyMs}ms`
            );
        }
        if (report.playableAfterEnterMs > playableBudget) {
            report.failures.push(
                `playableAfterEnter ${report.playableAfterEnterMs}ms > ${playableBudget}ms`
            );
        }
        if (
            typeof report.playSpawnCount === 'number' &&
            report.playSpawnCount > budgets.maxPlaySpawnCount
        ) {
            report.failures.push(
                `playSpawnCount ${report.playSpawnCount} > ${budgets.maxPlaySpawnCount}`
            );
        }
        report.ok = report.failures.length === 0;

        const fs = await import('fs');
        fs.writeFileSync(
            join(__dirname, 'boot-timing-report.json'),
            JSON.stringify(report, null, 2),
            'utf8'
        );

        console.log('\n' + JSON.stringify(report, null, 2));
        if (!report.ok) {
            console.error('\n❌ boot-timing failed:\n  • ' + report.failures.join('\n  • '));
            process.exitCode = 1;
        } else {
            console.log('\n✅ boot-timing within budget');
        }
    } catch (err) {
        console.error('❌ boot-timing error:', err.message);
        process.exitCode = 1;
    } finally {
        if (browser) await browser.close();
        if (viteServer?.process && shouldKill) viteServer.process.kill();
    }
}

main();
