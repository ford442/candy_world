/**
 * Touch in a live page (#2027 slice 3): boots the built app (`dist/`) in
 * headless Chromium with touch emulation on a phone-sized viewport, taps
 * Start with a finger (the virtual lock: phones have no pointer lock), then
 * drives real touch events through CDP:
 *
 * - a drag held on the left half (the joystick) must move the player;
 * - a drag on the right half (drag-look) must turn the camera's yaw.
 *
 * Not in `test:fast` (it needs a build and Chromium); emulation is not a real
 * phone. Run: npm run build:ci && node tests/touch-live.mjs
 */
import assert from 'node:assert/strict';
import { launchChromium, startVitePreview } from './support/chromium-launch.mjs';

const VIEWPORT = { width: 390, height: 844 };

let server = null;
let browser = null;
let failed = false;
try {
    server = await startVitePreview();
    await new Promise((r) => setTimeout(r, 1000));
    browser = await launchChromium('smoke');
    const context = await browser.newContext({
        viewport: VIEWPORT,
        hasTouch: true,
        isMobile: true,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('console', (m) => {
        const t = m.text();
        if (
            m.type() === 'error' &&
            !/404|candy_native|Missing required export|AS init attempt/.test(t)
        ) {
            errors.push(t);
        }
    });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.goto(`http://localhost:${server.port}/?graphics=low`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
    });
    await page.waitForFunction(() => window.__sceneReady === true, null, { timeout: 120000 });
    await page.waitForFunction(
        () => {
            const b = document.getElementById('startButton');
            return !!b && !b.disabled && b.getClientRects().length > 0;
        },
        null,
        { timeout: 60000 }
    );

    const cdp = await context.newCDPSession(page);
    const touch = (type, points) =>
        cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: points.map(([x, y, id]) => ({
                x,
                y,
                id,
                radiusX: 4,
                radiusY: 4,
                force: 1,
            })),
        });

    const box = await page.locator('#startButton').boundingBox();
    assert.ok(box, 'the start button is on screen');
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForFunction(
        () => document.getElementById('instructions')?.style.display === 'none',
        null,
        { timeout: 30000 }
    );
    const device = await page.evaluate(() => document.body.classList.contains('touch-input'));
    assert.ok(device, 'a finger on Start made touch the last device (body.touch-input)');
    console.log('✓ entered the world by touch (virtual lock)');
    await page.waitForTimeout(1500);

    const probe = () => page.evaluate(() => window.__smokeProbe().player);
    const yaw = () =>
        page.evaluate(() => {
            const q = window.__inputSession.camera.quaternion;
            // Yaw of a YXZ rotation from the quaternion.
            return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
        });

    // Control: 2 s with no touch, so a player still settling after spawn can't pass for walking.
    const idle0 = await probe();
    await page.waitForTimeout(2000);
    const idle1 = await probe();
    const drift = Math.hypot(idle1[0] - idle0[0], idle1[2] - idle0[2]);
    console.log(`idle drift over 2 s: ${drift.toFixed(3)} m`);

    // Joystick: thumb down on the left, pushed up (forward), held for 2 s.
    const before = await probe();
    const sx = 90;
    const sy = 650;
    await touch('touchStart', [[sx, sy, 1]]);
    for (let i = 1; i <= 6; i++) {
        await touch('touchMove', [[sx, sy - i * 12, 1]]);
        await page.waitForTimeout(16);
    }
    await page.waitForTimeout(2000);
    const overlay = await page.evaluate(() =>
        document.querySelector('.touch-stick')?.classList.contains('is-active')
    );
    await touch('touchEnd', []);
    const after = await probe();
    const walked = Math.hypot(after[0] - before[0], after[2] - before[2]);
    console.log(`joystick: walked ${walked.toFixed(2)} m, overlay stick shown: ${overlay}`);
    assert.ok(
        walked > drift + 1,
        `the joystick moved the player (${walked.toFixed(3)} m, idle drift ${drift.toFixed(3)} m)`
    );
    assert.ok(overlay, 'the overlay drew the joystick while it was held');

    // Drag-look on the right half.
    const y0 = await yaw();
    await touch('touchStart', [[280, 400, 2]]);
    for (let i = 1; i <= 10; i++) {
        await touch('touchMove', [[280 - i * 10, 400, 2]]);
        await page.waitForTimeout(16);
    }
    await touch('touchEnd', []);
    await page.waitForTimeout(200);
    const y1 = await yaw();
    console.log(`drag-look: yaw ${y0.toFixed(3)} → ${y1.toFixed(3)}`);
    assert.ok(
        Math.abs(y1 - y0) > 0.2,
        `drag-look turned the camera (Δyaw ${(y1 - y0).toFixed(3)})`
    );
    assert.ok(y1 > y0, 'dragging left turns left (yaw up)');

    // A tap on the world (interact) must not drop the session or switch devices.
    await page.touchscreen.tap(300, 300);
    await page.waitForTimeout(300);
    const stillPlaying = await page.evaluate(
        () =>
            document.getElementById('instructions')?.style.display === 'none' &&
            document.body.classList.contains('touch-input')
    );
    assert.ok(stillPlaying, 'a tap on the world keeps playing on touch');

    // The overlay's pause button opens the pause menu, and the overlay hides under it.
    const shown = (sel) =>
        page.evaluate((s) => {
            const el = document.querySelector(s);
            return !!el && el.getClientRects().length > 0;
        }, sel);
    assert.ok(await shown('.touch-btn-pause'), 'the pause button shows while playing on touch');
    const pb = await page.locator('.touch-btn-pause').boundingBox();
    await page.touchscreen.tap(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await page.waitForFunction(
        () => document.getElementById('instructions')?.style.display !== 'none',
        null,
        { timeout: 10000 }
    );
    await page.waitForTimeout(300);
    assert.ok(!(await shown('#touch-controls')), 'the overlay hides under the pause menu');
    console.log('✓ pause button paused; overlay hidden under the menu');

    // Resume by touch, then a key press hands the prompts back to the keyboard.
    const sb = await page.locator('#startButton').boundingBox();
    await page.touchscreen.tap(sb.x + sb.width / 2, sb.y + sb.height / 2);
    await page.waitForFunction(
        () => document.getElementById('instructions')?.style.display === 'none',
        null,
        { timeout: 10000 }
    );
    await page.waitForTimeout(300);
    assert.ok(await shown('#touch-controls'), 'the overlay is back after resuming');
    await page.keyboard.press('KeyX');
    await page.waitForTimeout(300);
    assert.ok(!(await shown('#touch-controls')), 'a key press hides the touch overlay');
    await page.touchscreen.tap(300, 300);
    await page.waitForTimeout(300);
    assert.ok(await shown('#touch-controls'), 'the next touch brings it back');
    console.log('✓ overlay follows the last device');

    assert.deepEqual(errors, [], 'no console errors');
    console.log('✓ touch live check passed');
    await context.close();
} catch (err) {
    failed = true;
    console.error('✗ touch live check failed:', err.message);
} finally {
    if (browser) await browser.close().catch(() => {});
    if (server?.process) server.process.kill();
}
process.exit(failed ? 1 : 0);
