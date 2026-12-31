/**
 * WebGL2 runs no compute pass, so the rainbow blaster's and glitch grenade's
 * CPU positions are what must reach the GPU. They used to be uploaded only when
 * a shot died: a lone blaster shot stayed at scale 0, and a grenade hung where
 * it was thrown.
 *
 * Run: npm run test:webgl2-projectiles
 */
import './support/register-hooks.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { fireRainbow, updateBlaster } from '../src/gameplay/rainbow-blaster.ts';
import { glitchGrenadeSystem } from '../src/systems/glitch-grenade.ts';

// What inferBackend() reads before initScene() has resolved the capabilities.
(globalThis as { window?: unknown }).window = {
    usingWebGL: true,
    location: { search: '' },
    addEventListener() {},
    removeEventListener() {},
};

const origin = new THREE.Vector3(0, 50, 0);
const forward = new THREE.Vector3(0, 0, -1);

/** The first instance's uploaded state, and the version the renderer compares. */
function state(scene: THREE.Scene) {
    const mesh = scene.children[0] as THREE.InstancedMesh;
    const attribute = mesh.geometry.getAttribute('aState') as THREE.BufferAttribute;
    return { version: attribute.version, z: attribute.getZ(0) };
}

function assertFollows(scene: THREE.Scene, step: () => void) {
    let previous = state(scene);
    for (let frame = 0; frame < 3; frame++) {
        step();
        const next = state(scene);
        assert.ok(next.version > previous.version, `frame ${frame}: positions uploaded`);
        assert.ok(next.z < previous.z, `frame ${frame}: the shot moved forward`);
        previous = next;
    }
}

test('rainbow blaster shots move on WebGL2', () => {
    const scene = new THREE.Scene();
    fireRainbow(scene, origin, forward);
    assertFollows(scene, () => updateBlaster(1 / 60, scene, null, 0));
});

test('glitch grenades move on WebGL2', () => {
    const scene = new THREE.Scene();
    glitchGrenadeSystem.throwGrenade(scene, origin, forward);
    assertFollows(scene, () => glitchGrenadeSystem.update(1 / 60, scene));
});
