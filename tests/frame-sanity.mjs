/**
 * Does the game draw a sane picture? Boots the built app (`dist/`) in headless Chromium, enters the
 * Core world, reads frames back from `#glCanvas` and checks their statistics: not white, not black,
 * sky and ground different, night darker than day, no flashing. Checks and limits:
 * `tests/support/frame-stats.mjs`. What it catches and what it cannot: docs/CI_CONTRACT.md.
 *
 * `?renderInAutomation=1` (src/core/platform/run-mode.ts) makes a harness page draw the world a
 * player gets, with the player held still. Pinned here: the random seed (`?seed=`), the camera, the
 * season and the weather (both follow the real clock) and the time of day.
 *
 * Not in `test:fast` (it needs `npm run build:ci` and Chromium). CI runs one combination per job.
 *
 * Run: npm run build:ci && npm run test:frame-sanity                 all four, one after another
 *      npm run test:frame-sanity -- webgl night                      one of them
 *      ... -- webgl night --root ../other-checkout --out /tmp/frames another build's dist/
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { judgeFrames, measureFrame } from './support/frame-stats.mjs';

const { positionals, values: opts } = parseArgs({
    allowPositionals: true,
    options: {
        root: { type: 'string', default: path.resolve(fileURLToPath(import.meta.url), '../..') },
        out: { type: 'string', default: 'smoke-artifacts/frame-sanity' },
    },
});
const BACKENDS = ['webgl', 'webgpu'];
const TIMES = ['day', 'night'];
for (const arg of positionals) {
    if (![...BACKENDS, ...TIMES].includes(arg)) throw new Error(`unknown argument "${arg}"`);
}
const pick = (all) => {
    const some = all.filter((v) => positionals.includes(v));
    return some.length ? some : all;
};

const WIDTH = 256;
const HEIGHT = 144;
/** Frames to let a new view or time of day settle, then consecutive frames to measure ahead. */
const SETTLE_FRAMES = 4;
const BURST_FRAMES = 5;
/**
 * Eye height at the spawn point. Set outright: the game puts the player on top of whatever is there,
 * and the Core world scatters clouds to stand on, so one over the spawn point hides the ground.
 */
const CAMERA_AT = [8, 5, -36];
/** The other directions, one frame each. The view is 107° wide, so three cover the horizon. */
const LOOK_AROUND = [(2 * Math.PI) / 3, (-2 * Math.PI) / 3];
/** SwiftShader needs one to two minutes, most of it compiling the world's first frame. */
const CASE_TIMEOUT_MS = 240_000;

// Both backends run on SwiftShader, on any machine: the same picture everywhere.
const CHROMIUM_ARGS = {
    webgl: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    webgpu: [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-angle=swiftshader',
        '--use-vulkan=swiftshader',
        '--use-webgpu-adapter=swiftshader',
    ],
};

/** In the page: hold the view, wait `settle` frames, then copy `count` consecutive ones. */
async function grabFrames({ time, at, yaw, settle, count, width, height }) {
    const { camera, renderer, weatherSystem } = window.game;
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    const source = document.getElementById('glCanvas');

    window.setTimeOfDay(time);
    weatherSystem.setWeather('clear');
    camera.position.set(...at);
    camera.rotation.set(-0.12, yaw, 0, 'YXZ');
    for (let i = 0; i < settle; i++) await nextFrame();

    const drawn = renderer.info.render.calls;
    const frames = [];
    for (let i = 0; i < count; i++) {
        // This callback runs after the game's own in the same frame, while the canvas still holds
        // what it drew: neither backend keeps the picture for the next one.
        await nextFrame();
        ctx.drawImage(source, 0, 0, width, height);
        const { data } = ctx.getImageData(0, 0, width, height);
        let binary = '';
        for (let p = 0; p < data.length; p += 8192) {
            binary += String.fromCharCode(...data.subarray(p, p + 8192));
        }
        frames.push({ rgba: btoa(binary), png: copy.toDataURL('image/png').split(',')[1] });
    }
    return { frames, drew: renderer.info.render.calls - drawn };
}

async function runCase(origin, backend, time, report) {
    const browser = await chromium.launch({ args: CHROMIUM_ARGS[backend] });
    report.browser = browser;
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
    page.on('console', (m) => report.console.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => report.console.push(`[pageerror] ${e.message}`));

    const stage = (name) => report.stages.push([name, Date.now()]);
    const measure = async (when, name, yaw = 0, count = BURST_FRAMES) => {
        stage(`drawing ${name}`);
        const { frames, drew } = await page.evaluate(grabFrames, {
            time: when,
            at: CAMERA_AT,
            yaw,
            settle: SETTLE_FRAMES,
            count,
            width: WIDTH,
            height: HEIGHT,
        });
        frames.forEach(({ png }, i) => {
            const file = path.join(opts.out, `${backend}-${time}-${name}-${i}.png`);
            fs.writeFileSync(file, Buffer.from(png, 'base64'));
        });
        if (drew < count) throw new Error(`the renderer drew ${drew} times in ${count} frames`);
        return frames.map(({ rgba }) => measureFrame(Buffer.from(rgba, 'base64'), WIDTH, HEIGHT));
    };
    const judge = () => (report.rows = judgeFrames(time, report));

    stage('booting');
    const query = `boot=core&graphics=low&season=spring&seed=1&renderer=${backend}&renderInAutomation=1`;
    await page.goto(`${origin}/?${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: 0 });
    stage('entering the world');
    await page.evaluate(() => {
        window.addEventListener('candy:start-screen-hidden', () => (window.__worldShown = true));
        document.getElementById('startButton').click();
    });
    await page.waitForFunction(() => window.__worldShown, null, { timeout: 0, polling: 250 });
    const actual = await page.evaluate(() => document.getElementById('glCanvas').dataset.renderer);
    if (actual !== backend) throw new Error(`asked for ${backend}, the page runs on ${actual}`);

    // Night measures day first, on the same page, to compare with.
    report.day = await measure('day', 'day');
    report.frames = time === 'day' ? report.day : await measure('night', 'night');
    judge();
    // A broken picture can take many seconds a frame: with a verdict in hand, stop.
    if (report.rows.every((r) => r.ok)) {
        for (const [i, yaw] of LOOK_AROUND.entries()) {
            report.around.push(...(await measure(time, `${time}-around${i + 1}`, yaw, 1)));
        }
        judge();
    }

    const lost = await page.evaluate(() => window.__gpuContext?.lost === true);
    if (lost) throw new Error('the graphics device was lost');
}

const show = (row) =>
    `${row.ok ? 'ok  ' : 'FAIL'} ${row.check}: ${row.value.toFixed(3)} (${row.limit})`;

function summarise(name, report, seconds) {
    const { error, rows, frames, around, day } = report;
    const ok = !error && rows.every((r) => r.ok);
    console.log(`\n${ok ? '✅' : '❌'} ${name} (${seconds} s)`);
    const times = report.stages.map(([stage, at], i) => {
        const end = report.stages[i + 1]?.[1] ?? Date.now();
        return `${stage} ${Math.round((end - at) / 1000)} s`;
    });
    console.log(`   ${times.join(', ')}`);
    if (error) console.log(`   ${error}`);
    for (const row of rows) console.log(`   ${show(row)}`);
    if (!ok) console.log(`   frames and page console: ${opts.out}`);
    fs.writeFileSync(
        path.join(opts.out, `${name.replace(' ', '-')}.json`),
        JSON.stringify({ ok, error, rows, frames, around, day }, null, 2)
    );
    fs.writeFileSync(
        path.join(opts.out, `${name.replace(' ', '-')}-console.log`),
        report.console.join('\n')
    );
    if (process.env.GITHUB_STEP_SUMMARY) {
        const lines = [
            `### ${ok ? '✅' : '❌'} Frame sanity: ${name} (${seconds} s)`,
            '',
            times.join(', '),
            '',
        ];
        if (error) lines.push(`**${error}**`, '');
        if (rows.length) lines.push('| check | value | limit | |', '| --- | --- | --- | --- |');
        for (const r of rows) {
            lines.push(
                `| ${r.check} | ${r.value.toFixed(3)} | ${r.limit} | ${r.ok ? '✅' : '❌'} |`
            );
        }
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n\n`);
    }
    return ok;
}

fs.mkdirSync(opts.out, { recursive: true });
const server = await preview({ root: opts.root, logLevel: 'error', preview: { port: 4190 } });
const origin = server.resolvedUrls.local[0].replace(/\/$/, '');
let allOk = true;
for (const backend of pick(BACKENDS)) {
    for (const time of pick(TIMES)) {
        const report = {
            stages: [['launching', Date.now()]],
            rows: [],
            frames: [],
            around: [],
            day: [],
            console: [],
            error: null,
        };
        const started = Date.now();
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`no result after ${CASE_TIMEOUT_MS / 1000} s`)),
                CASE_TIMEOUT_MS
            );
        });
        try {
            await Promise.race([runCase(origin, backend, time, report), timeout]);
        } catch (err) {
            report.error = `Could not check the picture (${report.stages.at(-1)[0]}): ${err.message.split('\n')[0]}`;
        } finally {
            clearTimeout(timer);
            await report.browser?.close().catch(() => {});
        }
        const seconds = Math.round((Date.now() - started) / 1000);
        allOk = summarise(`${backend} ${time}`, report, seconds) && allOk;
    }
}
await server.close();
process.exit(allOk ? 0 : 1);
