/**
 * The production physics modules, loaded unmodified from src/ (the same way
 * tests/fixed-step-determinism.test.ts does it). Needs the wasm test hooks.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './common.mjs';

const src = (p) => import(pathToFileURL(resolve(ROOT, p)).href);

export async function loadGame() {
    const THREE = await import('three');
    const { CONFIG } = await src('src/core/config.ts');
    const { keyStates } = await src('src/core/input/input-types.ts');
    const physics = await src('src/systems/physics/index.ts');
    const ground = await src('src/systems/ground-system.ts');
    const types = await src('src/systems/physics/physics-types.ts');
    const controller = await src('src/systems/physics/character-controller.ts');

    // Stubbed after import, as in the determinism test: physics reads a few
    // window flags and raises toasts.
    // Rapier's wasm reads window.performance when a window exists.
    globalThis.window ??= { performance: globalThis.performance };
    const sink = new Proxy(function () {}, {
        get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : sink),
        apply: () => sink,
        construct: () => sink,
        set: () => true,
    });
    globalThis.document ??= new Proxy(
        {},
        {
            get: (_t, key) =>
                key === 'getElementById' || key === 'querySelector' ? () => null : sink,
        }
    );

    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    camera.rotation.order = 'YXZ';
    const controls = { isLocked: true, getObject: () => camera, lock() {}, unlock() {} };
    // bpm 60 and no groove: the music adds no wind and no gravity change.
    const audio = { bpm: 60, beatPhase: 0, kickTrigger: 0, grooveAmount: 0, channelData: [] };
    const { player } = physics;

    /** Put the player at rest with its feet at (x, feetY, z). */
    function place(x, feetY, z) {
        const eye = feetY + CONFIG.player.eyeHeight;
        player.position.set(x, eye, z);
        player.velocity.set(0, 0, 0);
        player.currentState = types.PlayerState.DEFAULT;
        player.isGrounded = false;
        player.spawnProtectFrames = 0;
        player.lastGroundedTime = -Infinity;
        player.jumpPressedTime = -Infinity;
        camera.position.copy(player.position);
        for (const k of Object.keys(keyStates)) keyStates[k] = false;
    }

    return {
        THREE,
        CONFIG,
        keyStates,
        player,
        camera,
        controls,
        audio,
        place,
        ground,
        updatePhysics: physics.updatePhysics,
        resolveCharacterMovement: controller.resolveCharacterMovement,
    };
}
