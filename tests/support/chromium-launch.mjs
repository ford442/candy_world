// tests/support/chromium-launch.mjs
// The Chromium flags and the `vite preview` start shared by the browser
// harnesses (tests/smoke-runner.mjs, tests/alloc-loop.mjs), so the boot smoke,
// the loop smoke and the allocation ratchet cannot drift apart.

import { spawn } from 'child_process';
import { request } from 'http';
import { chromium } from '@playwright/test';

/** Flags for the boot smoke (`npm run test`). */
export const SMOKE_CHROMIUM_ARGS = Object.freeze([
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-web-security',
    '--enable-webgl',
    '--enable-webgpu',
    '--enable-features=Vulkan,WebGPU',
    '--enable-unsafe-webgpu',
    '--disable-features=IsolateOrigins,site-per-process',
    '--use-gl=angle',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
]);

/**
 * Flags for a running frame loop (`npm run test:smoke-loop`, `npm run test:alloc`).
 * No --disable-web-security: the page must be crossOriginIsolated.
 */
export const LOOP_CHROMIUM_ARGS = Object.freeze([
    '--no-sandbox',
    '--enable-webgl',
    '--enable-webgpu',
    '--enable-features=Vulkan,WebGPU',
    '--enable-unsafe-webgpu',
    '--use-gl=angle',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
]);

/** @param {'smoke'|'loop'} kind */
export function launchChromium(kind) {
    const args = kind === 'smoke' ? SMOKE_CHROMIUM_ARGS : LOOP_CHROMIUM_ARGS;
    return chromium.launch({ headless: true, args: [...args] });
}

/** Resolve true when anything answers HTTP on localhost:port. */
export function checkServerOnPort(port) {
    return new Promise((resolve) => {
        const req = request({ hostname: 'localhost', port, path: '/', method: 'GET' }, (res) => {
            resolve(res.statusCode !== undefined);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1000);
        req.end();
    });
}

/**
 * Start `vite preview`.
 *
 * With no options this is `npm run preview` on Vite's default port (4173),
 * as the smoke runner has always done. With `port`, the server is started
 * with `--port <port> --strictPort`, so it fails instead of silently moving
 * to another port (and so never serves a different `dist/` than expected).
 *
 * @param {{ port?: number }} [opts]
 * @returns {Promise<{ process: import('child_process').ChildProcess, port: number }>}
 */
export function startVitePreview(opts = {}) {
    const port = opts.port ?? 4173;
    const extra = opts.port ? ['--', '--port', String(port), '--strictPort'] : [];
    return new Promise((resolve, reject) => {
        const child = spawn('npm', ['run', 'preview', ...extra], {
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: false,
        });

        let started = false;
        let timeout;

        const onData = (data) => {
            const text = data.toString();
            if (!started && text.includes('localhost')) {
                started = true;
                clearTimeout(timeout);
                console.log('[Vite] Server started');
                resolve({ process: child, port });
            }
        };

        child.stdout?.on('data', onData);
        child.stderr?.on('data', (data) => {
            console.log('[Vite stderr]', data.toString());
        });

        timeout = setTimeout(() => {
            if (!started) {
                child.kill();
                reject(new Error('Vite preview did not start in time'));
            }
        }, 20000);

        child.on('error', reject);
        child.on('exit', (code) => {
            if (!started) {
                clearTimeout(timeout);
                reject(new Error(`vite preview exited (code ${code}) before listening on ${port}`));
            }
        });
    });
}
