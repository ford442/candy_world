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
    // A fake Standard-mapping pad from boot, for the palette's pad path (LB, stick aim, A, B).
    await context.addInitScript(() => {
        const pad = {
            index: 0,
            id: 'Fake Pad (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',
            mapping: 'standard',
            connected: true,
            timestamp: 0,
            axes: [0, 0, 0, 0],
            buttons: Array.from({ length: 17 }, () => ({
                pressed: false,
                value: 0,
                touched: false,
            })),
        };
        window.__fakePad = pad;
        Object.defineProperty(navigator, 'getGamepads', { value: () => [pad], configurable: true });
        window.__said = [];
        new MutationObserver((records) => {
            for (const r of records) {
                const node = r.target.nodeType === 3 ? r.target.parentElement : r.target;
                const t = node?.textContent?.trim();
                if (t && node.closest?.('#a11y-announcer-polite')) window.__said.push(t);
            }
        }).observe(document, { subtree: true, childList: true, characterData: true });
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

    // --- The radial build palette ---------------------------------------------
    const title = () =>
        page.evaluate(
            () => document.querySelector('#radial-palette .radial-title')?.textContent ?? null
        );
    const slices = () => page.locator('#radial-palette .radial-slice');
    const tapCenter = async (loc) => {
        const b = await loc.boundingBox();
        await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    };

    // Build mode from the HUD's build slot, by touch; the 🎨 button appears.
    await tapCenter(page.locator('#ability-build'));
    await page.waitForFunction(() => window.__smokeProbe().buildMode === true, null, {
        timeout: 30000,
    });
    await page.waitForTimeout(1500);
    assert.ok(await shown('.touch-btn-palette'), 'build mode shows the 🎨 palette button on touch');

    // Touch: 🎨 opens the categories, a tap opens one, a tap picks a piece and closes.
    await tapCenter(page.locator('.touch-btn-palette'));
    await page.waitForSelector('#radial-palette', { timeout: 5000 });
    assert.equal(await title(), 'Build palette', 'the palette opens on its categories');
    assert.equal(await slices().count(), 6, 'six category slices');
    await tapCenter(slices().nth(0));
    await page.waitForTimeout(200);
    assert.equal(await title(), 'Mushrooms', 'a tapped category opens its pieces');
    // Not the piece already selected (the palette opens focused on it), so the pick shows.
    const n = await slices().count();
    const pick = slices().nth(n > 1 ? 1 : 0);
    const pieceId = await pick.getAttribute('data-id');
    await tapCenter(pick);
    await page.waitForTimeout(300);
    assert.equal(
        await page.locator('#radial-palette').count(),
        0,
        'picking a piece closes the palette'
    );
    const selected = await page.evaluate(
        () =>
            document
                .querySelector('[data-type][aria-selected="true"]')
                ?.getAttribute('data-type') ?? null
    );
    assert.equal(selected, pieceId, 'build mode selected the picked piece');
    console.log(`✓ touch palette: picked ${pieceId}`);

    // Touch hold on the look side opens it too; a tap outside the ring closes it.
    await touch('touchStart', [[330, 200, 3]]);
    await page.waitForTimeout(800);
    await touch('touchEnd', []);
    await page.waitForSelector('#radial-palette', { timeout: 5000 });
    await page.touchscreen.tap(20, 120);
    await page.waitForTimeout(300);
    assert.equal(
        await page.locator('#radial-palette').count(),
        0,
        'a tap outside the ring closes it'
    );
    console.log('✓ touch hold opened it; a tap outside closed it');

    // Pad: LB opens it, the stick aims, A opens a category, B backs out twice.
    const padSet = (fn) => page.evaluate(fn);
    const tapPad = async (i) => {
        await page.evaluate((b) => {
            window.__fakePad.buttons[b] = { pressed: true, value: 1, touched: true };
        }, i);
        await page.waitForTimeout(120);
        await page.evaluate((b) => {
            window.__fakePad.buttons[b] = { pressed: false, value: 0, touched: false };
        }, i);
        await page.waitForTimeout(200);
    };
    await tapPad(4); // LB
    await page.waitForSelector('#radial-palette', { timeout: 5000 });
    await padSet(() => (window.__fakePad.axes[0] = 1)); // stick right
    await page.waitForTimeout(250);
    const aimed = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await padSet(() => (window.__fakePad.axes[0] = 0));
    assert.equal(aimed, 'Flowers', 'the stick aims: right of six is the third slice');
    await padSet(() => (window.__fakePad.axes[1] = -1)); // stick up
    await page.waitForTimeout(250);
    await padSet(() => (window.__fakePad.axes[1] = 0));
    await tapPad(0); // A
    assert.equal(await title(), 'Mushrooms', 'A opens the aimed category');
    await tapPad(1); // B
    assert.equal(await title(), 'Build palette', 'B goes back to the categories');
    await tapPad(1); // B
    assert.equal(await page.locator('#radial-palette').count(), 0, 'B again closes it');
    console.log('✓ pad palette: LB, stick aim, A, B');

    // --- Settings: the joystick side, from the accessibility menu's Controls ---
    await page.evaluate(() => document.getElementById('openA11yBtn')?.click());
    await page.waitForSelector('#tab-motor', { timeout: 15000 });
    await page.evaluate(() => document.getElementById('tab-motor')?.click());
    const sideSelect = page.locator('[id="input.touch.joystickSide"]');
    await sideSelect.waitFor({ timeout: 5000 });
    assert.equal(
        await sideSelect.inputValue(),
        'left',
        'the Controls section shows the joystick side (left)'
    );
    assert.equal(
        await page.locator('[id="input.look.touch"]').count(),
        1,
        'the Controls section has the drag look speed'
    );
    await sideSelect.selectOption('right');
    await page.evaluate(() => document.querySelector('.a11y-close-btn')?.click());
    await page.waitForTimeout(500);
    // Mid-screen: the build toolbar owns the bottom.
    await touch('touchStart', [[300, 450, 4]]);
    await touch('touchMove', [[300, 400, 4]]);
    await page.waitForTimeout(200);
    const rightStick = await page.evaluate(() => {
        const s = document.querySelector('.touch-stick');
        return s?.classList.contains('is-active') ? s.getBoundingClientRect().x : null;
    });
    await touch('touchEnd', []);
    assert.ok(
        rightStick !== null && rightStick > 390 / 2 - 60,
        `with the joystick on the right, a right-hand thumb is the stick (x=${rightStick})`
    );
    const stored = await page.evaluate(
        () =>
            JSON.parse(localStorage.getItem('candy-input-v1') ?? '{}').settings?.touch?.joystickSide
    );
    assert.equal(stored, 'right', 'the side persists in candy-input-v1');
    console.log('✓ Controls: joystick side moved to the right and persisted');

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
