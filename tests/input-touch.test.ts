/**
 * Touch device (#2027 slice 3): the floating joystick (deadzone and curve
 * shared with the pad), drag-look, multi-touch by pointer id, `lastDevice()`,
 * tap and hold through each context, the context stack blocking touch, the
 * radial palette's model, and the touch settings and their persistence.
 * Headless: the DOM-free `TouchDevice` is driven with plain coordinates.
 *
 * Run with: npx tsx tests/input-touch.test.ts
 */

import * as THREE from 'three';
import { ActionLayer, type PersistedInput } from '../src/core/input/actions/action-layer.ts';
import { bindInputFrame, updateInputActions } from '../src/core/input/actions/frame.ts';
import { applyLookCurve, radialDeadzone } from '../src/core/input/actions/gamepad.ts';
import { input } from '../src/core/input/actions/index.ts';
import {
    HOLD_MS,
    STICK_CURVE,
    STICK_DEADZONE,
    STICK_RADIUS_PX,
    TAP_MS,
    TAP_SLOP_PX,
    TOUCH_LOOK_RAD_PER_PX,
    TouchDevice,
} from '../src/core/input/actions/touch.ts';
import { keyStates } from '../src/core/input/input-types.ts';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
    if (cond) {
        passed++;
        console.log(`  ✓ ${name}`);
    } else {
        failed++;
        console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;

const W = 800;
const LEFT_X = 100;
const RIGHT_X = 600;
const Y = 400;

function rig(persisted: Partial<PersistedInput> = {}) {
    let saved: PersistedInput | null = null;
    const layer = new ActionLayer(persisted, (p) => (saved = p));
    let t = 1000;
    const dev = new TouchDevice(layer, { width: () => W, now: () => t });
    const frame = (ms = 16) => {
        t += ms;
        dev.poll(t);
        layer.sample();
    };
    return {
        layer,
        dev,
        frame,
        at: () => t,
        advance: (ms: number) => (t += ms),
        saved: () => saved,
    };
}

console.log('\nShared stick math');
{
    // The joystick is the pad's radial deadzone and curve applied to pixels.
    const { layer, dev, frame } = rig();
    dev.down(1, LEFT_X, Y);
    dev.move(1, LEFT_X + STICK_RADIUS_PX * 0.5, Y);
    frame();
    const want = applyLookCurve(radialDeadzone(0.5, 0, STICK_DEADZONE), STICK_CURVE);
    const move = layer.get('move');
    check(
        'half deflection right → move.x = curve(deadzone(0.5))',
        near(move.axis.x, want.x, 1e-9),
        `got ${move.axis.x}, want ${want.x}`
    );
    check('move.y stays 0 for a sideways push', near(move.axis.y, 0));

    dev.move(1, LEFT_X, Y - STICK_RADIUS_PX * 3);
    frame();
    check(
        'past the radius the stick reads full (1), up is +y',
        near(layer.get('move').axis.y, 1, 1e-9),
        `got ${layer.get('move').axis.y}`
    );

    dev.move(1, LEFT_X + STICK_DEADZONE * STICK_RADIUS_PX * 0.5, Y);
    frame();
    check('inside the deadzone the stick is centered', !layer.get('move').pressed);

    dev.up(1);
    frame();
    check('lifting the thumb stops walking', !layer.get('move').pressed);
}

console.log('\nJoystick and drag-look');
{
    const { layer, dev, frame } = rig();
    check('starts on keyboard and mouse', layer.lastDevice() === 'kbm');
    check('left half is the joystick', dev.down(1, LEFT_X, Y) === 'stick');
    check('lastDevice() is touch from the first touch', layer.lastDevice() === 'touch');
    check('right half is look', dev.down(2, RIGHT_X, Y) === 'look');

    // Both fingers at once, tracked by pointer id.
    dev.move(1, LEFT_X, Y - STICK_RADIUS_PX);
    dev.move(2, RIGHT_X + 40, Y - 20);
    frame();
    const look = layer.get('look').axis;
    check('stick walks forward while the other finger looks', layer.get('move').axis.y > 0.99);
    check(
        'drag right turns right (radians per px)',
        near(look.x, 40 * TOUCH_LOOK_RAD_PER_PX),
        `got ${look.x}`
    );
    check('drag up looks up', near(look.y, 20 * TOUCH_LOOK_RAD_PER_PX), `got ${look.y}`);

    frame();
    check('look is a delta: no motion, no look', !layer.get('look').pressed);
    check('the held stick keeps walking without motion', layer.get('move').axis.y > 0.99);

    // A second finger on the stick side while the stick is held is a look finger.
    check('second finger on the stick side looks', dev.down(3, LEFT_X + 50, Y) === 'look');
    dev.move(3, LEFT_X + 60, Y);
    frame();
    check('only the first look finger drives the look', !layer.get('look').pressed);
    dev.up(2);
    dev.move(3, LEFT_X + 80, Y);
    frame();
    check(
        'when it lifts, the next look finger takes over',
        near(layer.get('look').axis.x, 20 * TOUCH_LOOK_RAD_PER_PX)
    );
    dev.releaseAll();
    frame();
    check('releaseAll lets every finger go', dev.activeCount() === 0 && !layer.get('move').pressed);
}

console.log('\nSettings: sensitivity, invert Y, joystick side');
{
    const { layer, dev, frame, saved } = rig();
    layer.updateSettings({
        lookSensitivity: { ...layer.getSettings().lookSensitivity, touch: 2 },
        invertY: true,
    });
    dev.down(2, RIGHT_X, Y);
    dev.move(2, RIGHT_X + 10, Y - 10);
    frame();
    const look = layer.get('look').axis;
    check(
        'touch look sensitivity scales the drag',
        near(look.x, 20 * TOUCH_LOOK_RAD_PER_PX),
        `got ${look.x}`
    );
    check('invert Y applies to touch', near(look.y, -20 * TOUCH_LOOK_RAD_PER_PX), `got ${look.y}`);
    dev.up(2);

    layer.updateSettings({ touch: { joystickSide: 'right' } });
    check('joystick on the right: right half is the stick', dev.down(4, RIGHT_X, Y) === 'stick');
    check('joystick on the right: left half looks', dev.down(5, LEFT_X, Y) === 'look');
    check('the setting persists', saved()?.settings.touch.joystickSide === 'right');

    const reloaded = new ActionLayer({ settings: saved()!.settings });
    check(
        'a reload keeps the side and the speed',
        reloaded.getSettings().touch.joystickSide === 'right' &&
            reloaded.getSettings().lookSensitivity.touch === 2
    );
    const bad = new ActionLayer({
        settings: { touch: { joystickSide: 'up' } } as unknown as PersistedInput['settings'],
    });
    check('a corrupt side falls back to left', bad.getSettings().touch.joystickSide === 'left');
}

console.log('\nTap and hold through the contexts');
{
    const { layer, dev, frame, advance } = rig();
    const seen: string[] = [];
    for (const a of ['interact', 'build.place', 'build.palette'] as const) {
        layer.onPress(a, () => seen.push(a));
    }
    dev.down(1, RIGHT_X, Y);
    advance(TAP_MS - 50);
    dev.up(1);
    frame();
    check('a short still tap is interact in gameplay', seen.join() === 'interact', seen.join());

    seen.length = 0;
    dev.down(1, RIGHT_X, Y);
    dev.move(1, RIGHT_X + TAP_SLOP_PX + 5, Y);
    dev.up(1);
    frame();
    check('a drag is not a tap', seen.length === 0, seen.join());

    dev.down(1, RIGHT_X, Y);
    advance(TAP_MS + 50);
    dev.up(1);
    frame();
    check('a slow press is not a tap', seen.length === 0, seen.join());

    dev.down(1, LEFT_X, Y);
    dev.up(1);
    frame();
    check('the joystick never taps', seen.length === 0, seen.join());

    const popBuild = layer.pushContext('build');
    dev.down(1, RIGHT_X, Y);
    dev.up(1);
    frame();
    check('in build mode a tap places instead', seen.join() === 'build.place', seen.join());

    seen.length = 0;
    dev.down(1, RIGHT_X, Y);
    frame(HOLD_MS + 10);
    check(
        'a still hold opens the palette in build mode',
        seen.join() === 'build.palette',
        seen.join()
    );
    dev.up(1);
    frame();
    check('releasing a hold does not also tap', seen.join() === 'build.palette', seen.join());
    popBuild();

    seen.length = 0;
    dev.down(1, RIGHT_X, Y);
    frame(HOLD_MS + 10);
    dev.up(1);
    frame();
    check('no hold binding in gameplay: nothing fires', seen.length === 0, seen.join());

    // The context stack blocks touch exactly as it blocks keys.
    for (const ctx of ['menu', 'photo', 'gizmo'] as const) {
        const pop = layer.pushContext(ctx);
        check(
            `${ctx}: touches are left to the DOM`,
            dev.down(9, RIGHT_X, Y) === null && dev.down(10, LEFT_X, Y) === null
        );
        dev.up(9);
        frame();
        check(`${ctx}: a tap reaches nothing`, seen.length === 0, seen.join());
        check(`${ctx}: still counts as a touch for prompts`, layer.lastDevice() === 'touch');
        pop();
    }

    // A stick held when a menu opens stops walking, and walks again once it closes.
    dev.down(1, LEFT_X, Y);
    dev.move(1, LEFT_X, Y - STICK_RADIUS_PX);
    frame();
    const pop = layer.pushContext('menu');
    frame();
    check('a menu over a held stick stops the walk', !layer.get('move').pressed);
    pop();
    frame();
    check('closing the menu resumes it', layer.get('move').axis.y > 0.99);
}

console.log('\nThe app layer: move becomes keyStates, look turns the camera');
{
    const dev = new TouchDevice(input, { width: () => W });
    const object = new THREE.Object3D();
    const target = {
        object,
        enabled: true,
        isLocked: true,
        minPolarAngle: 0,
        maxPolarAngle: Math.PI,
        dispatchEvent: () => {},
    };
    const unbind = bindInputFrame({
        look: target as never,
        isMenuOpen: () => false,
        isExploreHybrid: () => false,
        poll: () => dev.poll(),
        hud: {},
    });
    dev.down(1, LEFT_X, Y);
    dev.move(1, LEFT_X, Y - STICK_RADIUS_PX);
    dev.down(2, RIGHT_X, Y);
    dev.move(2, RIGHT_X + 50, Y);
    updateInputActions(false);
    check('the joystick drives keyStates.forward', keyStates.forward && !keyStates.backward);
    const yaw = new THREE.Euler().setFromQuaternion(object.quaternion, 'YXZ').y;
    check(
        'drag-look turned the camera right (yaw down)',
        near(yaw, -50 * TOUCH_LOOK_RAD_PER_PX, 1e-6),
        `yaw ${yaw}`
    );
    dev.releaseAll();
    updateInputActions(false);
    check('releasing stops keyStates', !keyStates.forward);
    unbind();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
