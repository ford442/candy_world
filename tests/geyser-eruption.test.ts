/**
 * Kick-drum geysers erupt on the kick and on the `geyserBurst` score cue, and
 * fall back gently. Both paths used to be written but never run: the batcher
 * read a `channels.kick` no audio code produces, and had no `triggerErupt()`.
 *
 * Run: npm run test:geysers
 */
import './support/register-hooks.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as THREE from 'three';
import {
    KickDrumGeyserBatcher,
    kickDrumGeyserBatcher,
} from '../src/foliage/kick-drum-geyser-batcher.ts';
import { fireScoreCue, initLivingScore } from '../src/systems/living-score.ts';
import type { ActiveWave } from '../src/systems/music-reactivity/music-wave.ts';

const DT = 1 / 60;
const IDLE = 0.1;
const HEIGHT = 5;

function place(batcher: KickDrumGeyserBatcher, x = 0): THREE.Object3D {
    const proxy = new THREE.Group();
    batcher.register(proxy, { maxHeight: HEIGHT });
    proxy.position.set(x, 2, 0);
    proxy.userData.onPlacement();
    return proxy;
}

/** Y scale of slot `slot`'s plume, which is its height. */
const plume = (b: KickDrumGeyserBatcher, slot = 0) =>
    b.plumeMesh.instanceMatrix.array[slot * 16 + 5];

const update = (b: KickDrumGeyserBatcher, kickTrigger: number, wave: ActiveWave | null = null) =>
    b.legacyUpdate(0, DT, { kickTrigger }, wave);

const near = (actual: number, expected: number, message: string) =>
    assert.ok(Math.abs(actual - expected) < 0.02, `${message}: ${actual} != ${expected}`);

/** A sky wave that set out `ageMs` ago from the world origin at 25 units/s. */
const wave = (ageMs: number) =>
    ({ timestamp: performance.now() - ageMs, speed: 25 }) as unknown as ActiveWave;

test('a placed geyser draws where it was put, not at the origin', () => {
    const b = new KickDrumGeyserBatcher();
    place(b, 7);
    for (const mesh of [b.baseMesh, b.coreMesh, b.plumeMesh]) {
        assert.deepEqual(Array.from(mesh.instanceMatrix.array.slice(12, 15)), [7, 2, 0]);
    }
    b.dispose();
});

test('kickTrigger raises the plume, which then eases down', () => {
    const b = new KickDrumGeyserBatcher();
    place(b);
    update(b, 0);
    near(plume(b), IDLE, 'idle');

    update(b, 1);
    near(plume(b), HEIGHT + IDLE, 'full eruption on the kick');

    let previous = plume(b);
    update(b, 0);
    assert.ok(plume(b) > HEIGHT * 0.85, `no snap shut after one frame: ${plume(b)}`);
    for (let i = 0; i < 90; i++) {
        assert.ok(plume(b) <= previous, 'falls without bouncing');
        previous = plume(b);
        update(b, 0);
    }
    near(plume(b), IDLE, 'settled after 1.5 s');
    b.dispose();
});

test('a sky wave still drives the plume, and a new wave does not snap it shut', () => {
    const b = new KickDrumGeyserBatcher();
    place(b, 10); // 0.4 s from the origin at 25 units/s

    update(b, 1, wave(100));
    near(plume(b), IDLE, 'the wave has not arrived, and it overrides the kick');
    update(b, 0, wave(450));
    near(plume(b), HEIGHT + IDLE, 'wave front');

    update(b, 0, wave(0));
    assert.ok(plume(b) > HEIGHT * 0.85, `eases when the next wave sets out: ${plume(b)}`);
    b.dispose();
});

test('removing a geyser keeps the other plume where it was', () => {
    const b = new KickDrumGeyserBatcher();
    const first = place(b, 1);
    place(b, 2);
    update(b, 1);
    update(b, 0);
    const before = plume(b, 1);

    b.removeInstance(first);
    update(b, 0);
    near(plume(b, 0), before * Math.exp(-5 * DT), 'the moved plume keeps its eruption');
    b.dispose();
});

test('the geyserBurst score cue erupts the geysers', async () => {
    const cues = readFileSync(new URL('../assets/score-cues.json', import.meta.url), 'utf8');
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(cues)) as typeof fetch;
    await initLivingScore();
    globalThis.fetch = realFetch;

    const proxy = place(kickDrumGeyserBatcher);
    update(kickDrumGeyserBatcher, 0);
    near(plume(kickDrumGeyserBatcher), IDLE, 'silent');

    assert.ok(fireScoreCue('grove.geyser'), 'cue is loaded');
    update(kickDrumGeyserBatcher, 0);
    near(plume(kickDrumGeyserBatcher), HEIGHT + IDLE, 'cue erupts');

    // At night a wave is usually travelling; the cue must show through it.
    for (let i = 0; i < 120; i++) update(kickDrumGeyserBatcher, 0);
    fireScoreCue('grove.geyser');
    update(kickDrumGeyserBatcher, 0, wave(0));
    near(plume(kickDrumGeyserBatcher), HEIGHT + IDLE, 'cue erupts during a sky wave');

    // With no geysers a cue is dropped, not held for the next one placed.
    kickDrumGeyserBatcher.removeInstance(proxy);
    fireScoreCue('grove.geyser');
    update(kickDrumGeyserBatcher, 0);
    place(kickDrumGeyserBatcher);
    update(kickDrumGeyserBatcher, 0);
    near(plume(kickDrumGeyserBatcher), IDLE, 'no stale eruption');
});
