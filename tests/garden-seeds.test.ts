/**
 * Music Garden slice C, iteration 3: seed packets.
 *
 * - The items and unlocks are real `UNLOCK_DEFINITIONS`: bass roots and arp vines are gated by one
 *   seed each (and left out of the build palette until then); Garden Tuning by two of each.
 * - A planted plant that is heard `RIPEN_NOTES` times ripens; interacting gathers one seed (a vine
 *   seed from melodic plants, a root seed from rhythm plants) and spends the plant, once, for good.
 * - The count follows the entity id, so a tune (which re-places the plant) does not restart it.
 * - A plant the world generated is not part of any of this.
 *
 * State machine against fake deps first, then the real wiring: real `unlockSystem`, real
 * `garden/index.ts` instance, plants placed through the real command log, notes heard through the
 * real conductor and player.
 *
 * Run: npx tsx --import ./tests/support/register-wasm-hooks.mjs tests/garden-seeds.test.ts
 */

import assert from 'node:assert/strict';
import type * as THREE from 'three';
import {
    GATHER_TEXT,
    GardenSeeds,
    RIPEN_NOTES,
    TUNE_TEXT,
    seedFamily,
    seedSiteId,
    type SeedDeps,
    type SeedFamily,
    type SeedPlant,
} from '../src/audio/garden/seeds.ts';
import {
    conductor as realConductor,
    refreshSeeds,
    seeds as realSeeds,
} from '../src/audio/garden/index.ts';
import { GARDEN_STEPS } from '../src/world/document/garden-flora.ts';
import { EditHistory } from '../src/systems/authoring/edit-history.ts';
import { buildPalette } from '../src/systems/authoring/palette.ts';
import { PlaceCommand } from '../src/systems/authoring/world-commands.ts';
import {
    CURRENT_SNAPSHOT_VERSION,
    type EntitySnapshot,
} from '../src/systems/entity-snapshot/entity-snapshot-core.ts';
import { UNLOCK_DEFINITIONS, unlockSystem } from '../src/systems/unlocks.ts';
import { isAuthoredEntity } from '../src/world/authored-entities.ts';
import {
    ARP_VINE_TYPE,
    BASS_ROOT_TYPE,
    CHIME_TULIP_TYPE,
    DRUM_PUFFBALL_TYPE,
} from '../src/world/document/garden-flora.ts';
import {
    getRegisteredTypes,
    getTypeMeta,
    registerBuiltinWorldObjectTypes,
} from '../src/world/foliage-registry.ts';
import { entities } from '../src/world/state.ts';

// Minimal DOM so the toast / announcer paths are inert, and a map-backed localStorage so what the
// unlock system saves can be read back.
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
const savedSites = (): string[] => JSON.parse(store.get('candy_world_unlocks') ?? '{}').sites ?? [];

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

// ---------------------------------------------------------------------------
// The state machine, against fake deps
// ---------------------------------------------------------------------------

function fakeWorld(opts: { tune?: boolean } = {}) {
    const state = {
        authored: new Set<string>(),
        gathered: new Set<string>(),
        tune: opts.tune ?? false,
        gatheredFamilies: [] as SeedFamily[],
        opened: [] as string[],
        said: [] as string[],
    };
    const deps: SeedDeps = {
        isAuthored: (id) => state.authored.has(id),
        isGathered: (id) => state.gathered.has(id),
        markGathered: (id) => void state.gathered.add(id),
        gather: (family) => void state.gatheredFamilies.push(family),
        canTune: () => state.tune,
        openTuner: (_plant, id) => void state.opened.push(id),
        announce: (m) => void state.said.push(m),
    };
    return { state, seeds: new GardenSeeds(deps) };
}
const plantOf = (kind: string): SeedPlant => ({ userData: { gardenKind: kind } });
const hear = (seeds: GardenSeeds, plant: SeedPlant, id: string, n: number) => {
    for (let i = 0; i < n; i++) seeds.heard(plant, id);
};
const interact = (plant: SeedPlant) => (plant.userData.onInteract as (() => void) | undefined)?.();

await test('four instruments, two families: melodic grows vine seeds, rhythm root seeds', () => {
    assert.equal(seedFamily(CHIME_TULIP_TYPE), 'melodic');
    assert.equal(seedFamily(ARP_VINE_TYPE), 'melodic');
    assert.equal(seedFamily(DRUM_PUFFBALL_TYPE), 'rhythm');
    assert.equal(seedFamily(BASS_ROOT_TYPE), 'rhythm');
    assert.equal(seedFamily('mushroom'), null);
    assert.equal(seedFamily(undefined), null);
});

await test('a plant ripens on its RIPEN_NOTES-th heard note, not before', () => {
    assert.equal(RIPEN_NOTES, 24, 'documented as 24 heard notes in docs/MUSIC_GARDEN.md');
    const { seeds, state } = fakeWorld();
    state.authored.add('a');
    const p = plantOf(DRUM_PUFFBALL_TYPE);
    hear(seeds, p, 'a', RIPEN_NOTES - 1);
    assert.equal(seeds.isRipe('a'), false);
    assert.equal(p.userData.interactionText, undefined, 'nothing to interact with yet');
    assert.equal(state.said.length, 0);
    seeds.heard(p, 'a');
    assert.equal(seeds.isRipe('a'), true);
    assert.equal(p.userData.interactionText, GATHER_TEXT);
    assert.equal(typeof p.userData.onInteract, 'function');
    assert.equal(state.said.length, 1, 'ripening is announced once');
    hear(seeds, p, 'a', 10);
    assert.equal(state.said.length, 1);
});

await test('gathering yields one seed of the family, spends the plant and is announced', () => {
    for (const [kind, family] of [
        [CHIME_TULIP_TYPE, 'melodic'],
        [ARP_VINE_TYPE, 'melodic'],
        [DRUM_PUFFBALL_TYPE, 'rhythm'],
        [BASS_ROOT_TYPE, 'rhythm'],
    ] as const) {
        const { seeds, state } = fakeWorld();
        state.authored.add('a');
        const p = plantOf(kind);
        hear(seeds, p, 'a', RIPEN_NOTES);
        interact(p);
        assert.deepEqual(state.gatheredFamilies, [family], kind);
        assert.ok(state.gathered.has('a'), 'remembered as spent');
        assert.equal(seeds.isRipe('a'), false);
        assert.equal(p.userData.onInteract, undefined, 'its hooks are gone');
        assert.equal(p.userData.interactionText, undefined);
        assert.match(state.said.at(-1)!, /Gathered a (vine|root) seed/);
        interact(p);
        hear(seeds, p, 'a', RIPEN_NOTES * 2);
        assert.equal(state.gatheredFamilies.length, 1, 'a spent plant never ripens again');
        assert.equal(seeds.isRipe('a'), false);
    }
});

await test('a plant the world generated (not authored) never ripens', () => {
    const { seeds, state } = fakeWorld({ tune: true });
    const p = plantOf(CHIME_TULIP_TYPE);
    hear(seeds, p, 'wild', RIPEN_NOTES * 3);
    assert.equal(seeds.isRipe('wild'), false);
    assert.equal(seeds.notesHeard('wild'), 0);
    assert.equal(p.userData.interactionText, undefined, 'not even a tuner');
    seeds.refresh(p, 'wild');
    assert.equal(p.userData.interactionText, undefined);
    assert.equal(state.gatheredFamilies.length, 0);
});

await test('another kind of flora is left alone', () => {
    const { seeds, state } = fakeWorld({ tune: true });
    state.authored.add('m');
    const p = plantOf('mushroom');
    hear(seeds, p, 'm', RIPEN_NOTES);
    seeds.refresh(p, 'm');
    assert.equal(p.userData.interactionText, undefined);
    assert.equal(seeds.isRipe('m'), false);
});

await test('with Garden Tuning an unripe plant opens the tuner, a ripe one still gathers', () => {
    const { seeds, state } = fakeWorld({ tune: true });
    state.authored.add('a');
    const p = plantOf(BASS_ROOT_TYPE);
    seeds.refresh(p, 'a');
    assert.equal(p.userData.interactionText, TUNE_TEXT);
    interact(p);
    assert.deepEqual(state.opened, ['a']);
    assert.equal(state.gatheredFamilies.length, 0);

    hear(seeds, p, 'a', RIPEN_NOTES);
    assert.equal(p.userData.interactionText, GATHER_TEXT, 'ripe: gathering comes first');
    interact(p);
    assert.equal(state.gatheredFamilies.length, 1);
    assert.equal(p.userData.interactionText, TUNE_TEXT, 'spent: back to tuning');
});

await test('earning Garden Tuning later turns on the prompt at the next refresh', () => {
    const { seeds, state } = fakeWorld();
    state.authored.add('a');
    const p = plantOf(ARP_VINE_TYPE);
    seeds.refresh(p, 'a');
    assert.equal(p.userData.interactionText, undefined);
    state.tune = true;
    seeds.refresh(p, 'a');
    assert.equal(p.userData.interactionText, TUNE_TEXT);
});

await test('the count follows the entity id: a re-placed plant (a tune) keeps its progress', () => {
    const { seeds, state } = fakeWorld();
    state.authored.add('a');
    const before = plantOf(CHIME_TULIP_TYPE);
    hear(seeds, before, 'a', 10);
    const after = plantOf(CHIME_TULIP_TYPE); // the same entity, a new object
    hear(seeds, after, 'a', RIPEN_NOTES - 10);
    assert.equal(seeds.isRipe('a'), true);
    assert.equal(after.userData.interactionText, GATHER_TEXT);
});

await test('a plant gathered in an earlier session stays spent', () => {
    const { seeds, state } = fakeWorld();
    state.authored.add('a');
    state.gathered.add('a');
    const p = plantOf(DRUM_PUFFBALL_TYPE);
    hear(seeds, p, 'a', RIPEN_NOTES * 2);
    assert.equal(seeds.isRipe('a'), false);
    assert.equal(p.userData.interactionText, undefined);
    assert.equal(seeds.gatherFrom(p, 'a'), false);
    assert.equal(state.gatheredFamilies.length, 0);
});

await test('hooks are written once per state, not once per note', () => {
    const { seeds, state } = fakeWorld();
    state.authored.add('a');
    const p = plantOf(DRUM_PUFFBALL_TYPE);
    hear(seeds, p, 'a', RIPEN_NOTES);
    const hook = p.userData.onInteract;
    hear(seeds, p, 'a', 5);
    assert.equal(p.userData.onInteract, hook);
});

// ---------------------------------------------------------------------------
// Unlocks and the palette (the real unlock system)
// ---------------------------------------------------------------------------

await test('seed packets are real unlocks with the items they are gathered as', () => {
    assert.deepEqual(UNLOCK_DEFINITIONS.bass_roots.requirements, [
        { itemId: 'root_seed', count: 1 },
    ]);
    assert.deepEqual(UNLOCK_DEFINITIONS.arp_vines.requirements, [
        { itemId: 'vine_seed', count: 1 },
    ]);
    assert.deepEqual(UNLOCK_DEFINITIONS.garden_tuning.requirements, [
        { itemId: 'root_seed', count: 2 },
        { itemId: 'vine_seed', count: 2 },
    ]);
});

registerBuiltinWorldObjectTypes();
const offered = () =>
    new Set(
        buildPalette(getRegisteredTypes(), (t) => getTypeMeta(t)?.supportsMusic === true).map(
            (e) => e.type
        )
    );

await test('bass roots and arp vines are left out of the palette until their seed is held', () => {
    unlockSystem.reset();
    let types = offered();
    assert.ok(
        types.has(CHIME_TULIP_TYPE) && types.has(DRUM_PUFFBALL_TYPE),
        'slice B plants: always'
    );
    assert.equal(types.has(BASS_ROOT_TYPE), false);
    assert.equal(types.has(ARP_VINE_TYPE), false);

    unlockSystem.harvest('root_seed', 1, 'Root seed');
    types = offered();
    assert.equal(types.has(BASS_ROOT_TYPE), true, 'one root seed: bass roots');
    assert.equal(types.has(ARP_VINE_TYPE), false, 'a root seed is not a vine seed');

    unlockSystem.harvest('vine_seed', 1, 'Vine seed');
    assert.equal(offered().has(ARP_VINE_TYPE), true);
});

await test('Garden Tuning takes two of each seed, nothing less', () => {
    unlockSystem.reset();
    unlockSystem.harvest('root_seed', 2, 'Root seed');
    assert.equal(unlockSystem.isUnlocked('garden_tuning'), false);
    unlockSystem.harvest('vine_seed', 1, 'Vine seed');
    assert.equal(unlockSystem.isUnlocked('garden_tuning'), false);
    unlockSystem.harvest('vine_seed', 1, 'Vine seed');
    assert.equal(unlockSystem.isUnlocked('garden_tuning'), true);
    assert.equal(unlockSystem.isUnlocked('bass_roots'), true);
    assert.equal(unlockSystem.isUnlocked('arp_vines'), true);
});

// ---------------------------------------------------------------------------
// The real wiring: placed plants, the real conductor, the real unlock system
// ---------------------------------------------------------------------------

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

/** Run `bars` bars of the real garden: schedule every step, then hear them all. */
function playBars(plantViews: Array<{ id: string; type: string; params: unknown }>, bars: number) {
    const sequencer = realConductor.sequencer;
    sequencer.setPlants(
        plantViews.map((p, i) => ({ ...p, x: 2 + i, z: 0 })),
        { x: 0, z: 0, rightX: 1, rightZ: 0 }
    );
    const objects = (realConductor as unknown as { objects: Map<string, unknown> }).objects;
    for (const p of plantViews) objects.set(p.id, live(p.id));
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

await test('placed plants ripen from what the real garden plays, and gather into the real inventory', () => {
    unlockSystem.reset();
    const history = new EditHistory();
    const kick = snap('seed-kick', DRUM_PUFFBALL_TYPE, 3, 3, { drum: 'kick', shift: 0 });
    const tulip = snap('seed-tulip', CHIME_TULIP_TYPE, -3, 3, { degree: 2, step: 5 });
    assert.ok(history.execute(new PlaceCommand(kick)));
    assert.ok(history.execute(new PlaceCommand(tulip)));
    assert.ok(isAuthoredEntity('seed-kick') && isAuthoredEntity('seed-tulip'));
    const views = [
        { id: 'seed-kick', type: DRUM_PUFFBALL_TYPE, params: { drum: 'kick', shift: 0 } },
        { id: 'seed-tulip', type: CHIME_TULIP_TYPE, params: { degree: 2, step: 5 } },
    ];

    // A kick plays twice a bar, a tulip twice: 11 bars is 22 notes.
    playBars(views, 11);
    assert.equal(realSeeds.notesHeard('seed-kick'), 22);
    assert.equal(realSeeds.isRipe('seed-kick'), false);
    assert.equal(live('seed-kick')!.userData.interactionText, undefined);

    playBars(views, 1);
    assert.equal(realSeeds.isRipe('seed-kick'), true);
    assert.equal(realSeeds.isRipe('seed-tulip'), true);
    const kickObj = live('seed-kick')!;
    assert.equal(kickObj.userData.interactionText, GATHER_TEXT);

    (kickObj.userData.onInteract as () => void)();
    assert.equal(unlockSystem.getItemCount('root_seed'), 1, 'a drum puffball grows a root seed');
    assert.equal(unlockSystem.getItemCount('vine_seed'), 0);
    assert.equal(unlockSystem.isSiteHarvested(seedSiteId('seed-kick')), true);
    assert.ok(savedSites().includes('garden_seed:seed-kick'), 'saved with the unlocks');
    assert.equal(unlockSystem.isUnlocked('bass_roots'), true);

    (live('seed-tulip')!.userData.onInteract as () => void)();
    assert.equal(unlockSystem.getItemCount('vine_seed'), 1, 'a chime tulip grows a vine seed');
    assert.equal(unlockSystem.isUnlocked('arp_vines'), true);

    playBars(views, 14);
    assert.equal(realSeeds.isRipe('seed-kick'), false, 'a spent plant stays spent');
    assert.equal(unlockSystem.getItemCount('root_seed'), 1);

    history.undo();
    history.undo();
});

await test('refreshSeeds gives a freshly placed plant its prompt once Garden Tuning is earned', () => {
    unlockSystem.reset();
    const history = new EditHistory();
    assert.ok(history.execute(new PlaceCommand(snap('seed-bass', BASS_ROOT_TYPE, 4, -3))));
    refreshSeeds();
    assert.equal(live('seed-bass')!.userData.interactionText, undefined, 'no tuning yet');
    unlockSystem.restore(['garden_tuning'], {});
    refreshSeeds();
    assert.equal(live('seed-bass')!.userData.interactionText, TUNE_TEXT);
    history.undo();
});

if (failures > 0) {
    console.error(`\n${failures} garden seed test(s) failed`);
    process.exit(1);
}
console.log('\nAll garden seed tests passed');
process.exit(0);
