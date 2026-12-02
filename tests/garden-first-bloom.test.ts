/**
 * Music Garden slice C, iteration 4: the First Bloom Melody.
 *
 * `assets/melodies/first-bloom.json` walks a new player through planting a chime tulip and a drum
 * puffball, hearing the garden until a plant ripens, and gathering its seeds. It is written with
 * the triggers a Melody already has (`build`, `harvest`). This test plays it through the real
 * thing: the real objective system on the real inventory and the real count of authored plants,
 * plants placed through the real command log, notes heard through the real garden conductor, the
 * seed gathered through the plant's real interaction hook, the reward granted by the real unlock
 * system.
 *
 * Run: npx tsx --import ./tests/support/register-wasm-hooks.mjs tests/garden-first-bloom.test.ts
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type * as THREE from 'three';
import { conductor as realConductor, seeds as realSeeds } from '../src/audio/garden/index.ts';
import { GATHER_TEXT, RIPEN_NOTES } from '../src/audio/garden/seeds.ts';
import {
    createObjectiveSystem,
    type MelodyEvent,
} from '../src/gameplay/objectives/objective-system.ts';
import { parseMelodyFile, type Melody } from '../src/gameplay/objectives/schema.ts';
import { EditHistory } from '../src/systems/authoring/edit-history.ts';
import { PlaceCommand } from '../src/systems/authoring/world-commands.ts';
import {
    CURRENT_SNAPSHOT_VERSION,
    type EntitySnapshot,
} from '../src/systems/entity-snapshot/entity-snapshot-core.ts';
import { unlockSystem } from '../src/systems/unlocks.ts';
import { placedEntityCount } from '../src/world/authored-entities.ts';
import {
    CHIME_TULIP_TYPE,
    DRUM_PUFFBALL_TYPE,
    GARDEN_STEPS,
} from '../src/world/document/garden-flora.ts';
import { registerBuiltinWorldObjectTypes } from '../src/world/foliage-registry.ts';
import { entities } from '../src/world/state.ts';

// Minimal DOM so the toast / announcer paths are inert, and a map-backed localStorage.
const noop = () => {};
const fakeEl: any = new Proxy(function () {}, {
    get: (_t, p) => (p === 'style' ? {} : p === 'classList' ? { add: noop, remove: noop } : fakeEl),
    apply: () => fakeEl,
    set: () => true,
});
(globalThis as any).document = {
    getElementById: () => null,
    createElement: () => fakeEl,
    body: { appendChild: noop, prepend: noop },
    head: { appendChild: noop },
    addEventListener: noop,
};
const store = new Map<string, string>();
(globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
};

let failures = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
        await fn();
        console.log(`✅ ${name}`);
    } catch (err) {
        failures++;
        console.error(`❌ ${name}\n   ${err instanceof Error ? err.stack : String(err)}`);
    }
}

const FILE = 'first-bloom.json';
const raw = JSON.parse(
    readFileSync(new URL(`../assets/melodies/${FILE}`, import.meta.url), 'utf8')
) as unknown;
const bloom: Melody = parseMelodyFile(FILE, raw);

registerBuiltinWorldObjectTypes();

await test('the file is a plain Melody built from triggers that already exist', () => {
    assert.equal(bloom.id, 'first-bloom');
    assert.equal(bloom.prereq, undefined, 'a starter: nothing to finish first');
    assert.equal(bloom.season, undefined);
    assert.deepEqual(
        bloom.steps.map((s) => s.trigger),
        [
            { kind: 'build', count: 1, type: CHIME_TULIP_TYPE },
            { kind: 'build', count: 1, type: DRUM_PUFFBALL_TYPE },
            { kind: 'harvest', item: 'vine_seed', count: 1 },
        ]
    );
    assert.deepEqual(bloom.reward, {
        items: [
            { item: 'root_seed', count: 1 },
            { item: 'vine_seed', count: 1 },
        ],
    });
    for (const step of bloom.steps) assert.ok(step.text.length > 20, 'a step says what to do');
});

function snap(id: string, type: string, x: number, z: number, params = {}): EntitySnapshot {
    return {
        schemaVersion: CURRENT_SNAPSHOT_VERSION,
        id,
        entity: {
            type,
            position: [x, 0.5, z],
            rotation: { quat: [0, 0, 0, 1] },
            scale: 1,
            placement: 'ground',
            params,
        },
    } as EntitySnapshot;
}
const live = (id: string): THREE.Object3D | undefined =>
    entities.byKey(id).find((o) => o.userData.isGardenFlora === true);

/** Hear `bars` bars of the planted garden through the real conductor and player. */
function playBars(plants: Array<{ id: string; type: string; params: unknown }>, bars: number) {
    realConductor.sequencer.setPlants(
        plants.map((p, i) => ({ ...p, x: 2 + i, z: 0 })),
        { x: 0, z: 0, rightX: 1, rightZ: 0 }
    );
    const objects = (realConductor as unknown as { objects: Map<string, unknown> }).objects;
    for (const p of plants) objects.set(p.id, live(p.id));
    (realConductor as unknown as { lastOutput: unknown }).lastOutput = {
        ctx: {},
        dsp: { healthy: true, noteOn: () => true, setGlobal() {}, allOff() {} },
        synth: null,
        destination: null,
    };
    for (let bar = 0; bar < bars; bar++) {
        realConductor.player.clear();
        for (let step = 0; step < GARDEN_STEPS; step++) {
            realConductor.player.scheduleStep(step * 0.1, step, 0.1);
        }
        realConductor.player.fireDue(99);
    }
}

await test('a new player can finish First Bloom by planting, listening and gathering', async () => {
    unlockSystem.reset();
    const events: Array<[MelodyEvent, string]> = [];
    const system = createObjectiveSystem({
        melodies: [bloom],
        snapshot: {
            itemCount: (id) => unlockSystem.getItemCount(id),
            isDiscovered: () => false,
            awakenedCount: () => 0,
            builtCount: (type) => placedEntityCount(type),
        },
        announce: (event, title) => events.push([event, title]),
        grant: (item, count) => unlockSystem.harvest(item, count, 'Melody reward'),
    });
    unlockSystem.onHarvest(() => system.evaluate());
    const step = () => system.getProgress().step['first-bloom'] ?? 0;
    const done = () => system.getProgress().completed.includes('first-bloom');
    const history = new EditHistory();

    system.evaluate();
    assert.deepEqual(events, [['started', 'First Bloom']]);
    assert.equal(step(), 0);

    // A drum puffball first does not skip the tulip: the steps are in order.
    const kick = snap('bloom-kick', DRUM_PUFFBALL_TYPE, 3, 3, { drum: 'kick', shift: 0 });
    assert.ok(history.execute(new PlaceCommand(kick)));
    system.evaluate();
    assert.equal(step(), 0, 'the tulip is still the first thing to plant');

    const tulip = snap('bloom-tulip', CHIME_TULIP_TYPE, -3, 3, { degree: 2, step: 5 });
    assert.ok(history.execute(new PlaceCommand(tulip)));
    system.evaluate();
    assert.equal(step(), 2, 'both planted: on to the seeds');
    assert.equal(done(), false);

    // Listen: 22 planted notes is not yet ripe, the 24th is.
    const views = [
        { id: 'bloom-kick', type: DRUM_PUFFBALL_TYPE, params: { drum: 'kick', shift: 0 } },
        { id: 'bloom-tulip', type: CHIME_TULIP_TYPE, params: { degree: 2, step: 5 } },
    ];
    playBars(views, 11);
    assert.equal(realSeeds.isRipe('bloom-tulip'), false);
    assert.equal(live('bloom-tulip')!.userData.interactionText, undefined);
    system.evaluate();
    assert.equal(step(), 2);
    playBars(views, 1);
    assert.equal(realSeeds.notesHeard('bloom-tulip'), RIPEN_NOTES);
    assert.equal(live('bloom-tulip')!.userData.interactionText, GATHER_TEXT);

    // Gather it: the vine seed lands, the Melody completes on the harvest listener, the reward pays.
    (live('bloom-tulip')!.userData.onInteract as () => void)();
    assert.equal(done(), true, 'completed by the harvest itself');
    assert.deepEqual(events.at(-1), ['completed', 'First Bloom']);
    assert.equal(unlockSystem.getItemCount('vine_seed'), 2, 'the seed and the reward');
    assert.equal(unlockSystem.getItemCount('root_seed'), 1, 'the reward');
    assert.equal(unlockSystem.isUnlocked('arp_vines'), true);
    assert.equal(unlockSystem.isUnlocked('bass_roots'), true);
    assert.equal(unlockSystem.isUnlocked('garden_tuning'), false, 'one root seed short');

    // It pays once, however often it is evaluated.
    system.evaluate();
    system.evaluate();
    assert.equal(unlockSystem.getItemCount('vine_seed'), 2);
    assert.equal(unlockSystem.getItemCount('root_seed'), 1);

    // The puffball is the other half: its root seed is the one Garden Tuning waits for.
    assert.equal(realSeeds.isRipe('bloom-kick'), true);
    (live('bloom-kick')!.userData.onInteract as () => void)();
    assert.equal(unlockSystem.getItemCount('root_seed'), 2);
    assert.equal(unlockSystem.isUnlocked('garden_tuning'), true);

    history.undo();
    history.undo();
});

await test('planting counts what the player placed, and undo un-plants it', () => {
    unlockSystem.reset();
    const before = placedEntityCount(CHIME_TULIP_TYPE);
    const history = new EditHistory();
    assert.ok(history.execute(new PlaceCommand(snap('bloom-own', CHIME_TULIP_TYPE, 1, 1))));
    assert.equal(placedEntityCount(CHIME_TULIP_TYPE), before + 1);
    history.undo();
    assert.equal(placedEntityCount(CHIME_TULIP_TYPE), before, 'taking it back un-plants it');
});

if (failures > 0) {
    console.error(`\n${failures} First Bloom test(s) failed`);
    process.exit(1);
}
console.log('\nAll First Bloom tests passed');
process.exit(0);
