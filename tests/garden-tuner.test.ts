/**
 * Music Garden slice C, iteration 3: the figure tuner's model, and that a tune is nothing but an
 * ordinary entity edit.
 *
 * - `tuner.ts` offers exactly the figure fields each instrument has, within the schema's limits.
 * - `tunedSnapshot` writes only those, keeps the other params and the transform, and refuses what
 *   the document schema would refuse.
 * - A tune runs as a `MoveCommand` (serialises as `move`): the live plant plays the new figure,
 *   undo and redo walk it back and forth, a saved `.candyworld` replays it, the shared-world
 *   validator and the room parser refuse a forged one. No new command kind.
 *
 * Real registration, real commands, real document session, plain Node with the asset stubs.
 *
 * Run: npx tsx --import ./tests/support/register-wasm-hooks.mjs tests/garden-tuner.test.ts
 */

import assert from 'node:assert/strict';
import type * as THREE from 'three';
import {
    TUNER_FIELDS,
    describeValue,
    figureValues,
    rolledValues,
    sameValues,
    tunedSnapshot,
} from '../src/audio/garden/tuner.ts';
import { SCALES } from '../src/audio/generative/scales.ts';
import { EditHistory } from '../src/systems/authoring/edit-history.ts';
import { MoveCommand, PlaceCommand } from '../src/systems/authoring/world-commands.ts';
import {
    CURRENT_SNAPSHOT_VERSION,
    snapshotEntity,
    type EntitySnapshot,
} from '../src/systems/entity-snapshot/entity-snapshot-core.ts';
import { parseCmdMessage } from '../src/systems/net/world-sync-protocol.ts';
import { decodeCandyWorld, encodeCandyWorld } from '../src/world/document/codec.ts';
import {
    ARP_VINE_TYPE,
    BASS_ROOT_TYPE,
    CHIME_TULIP_TYPE,
    DRUM_PUFFBALL_TYPE,
    GARDEN_FLORA_TYPES,
    bassHitOn,
    gardenFloraIssue,
    resolveBassRoot,
} from '../src/world/document/garden-flora.ts';
import {
    createEmptyDocument,
    emptyProgress,
    validateWorldDocument,
} from '../src/world/document/schema.ts';
import { WorldDocumentSession } from '../src/world/document/session.ts';
import { validateSharedWorld } from '../src/world/document/shared-validation.ts';
import { MemoryDocumentStore } from '../src/world/document/store.ts';
import { registerBuiltinWorldObjectTypes } from '../src/world/foliage-registry.ts';
import { animatedFoliage, entities } from '../src/world/state.ts';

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

function plant(
    id: string,
    type: string,
    x: number,
    z: number,
    params: Record<string, unknown> = {}
): EntitySnapshot {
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

const live = (id: string): THREE.Object3D[] =>
    entities.byKey(id).filter((o) => o.userData.isGardenFlora === true);

registerBuiltinWorldObjectTypes();
const baseLive = animatedFoliage.length;
const KEY = { root: 'G' as const, scale: SCALES.lydian };

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

await test('every instrument offers exactly the fields of its figure, within the schema limits', () => {
    for (const type of GARDEN_FLORA_TYPES) {
        const rolled = rolledValues(type, 'model-a');
        const fields = TUNER_FIELDS[type];
        assert.deepEqual(
            fields.map((f) => f.key).sort(),
            Object.keys(rolled).sort(),
            `${type}: the dialog covers the whole figure`
        );
        const base = plant('model-a', type, 0, 0);
        for (const field of fields) {
            const candidates = field.kind === 'choice' ? field.options : [field.min, field.max];
            for (const value of candidates) {
                const to = tunedSnapshot(base, { ...rolled, [field.key]: value });
                assert.ok(to, `${type}.${field.key}=${value} is a figure`);
                assert.equal(gardenFloraIssue(to!), null);
            }
            if (field.kind === 'number') {
                for (const value of [field.min - 1, field.max + 1, 0.5]) {
                    assert.equal(
                        tunedSnapshot(base, { ...rolled, [field.key]: value }),
                        null,
                        `${type}.${field.key}=${value} is refused`
                    );
                }
            } else {
                assert.equal(tunedSnapshot(base, { ...rolled, [field.key]: 'tuba' }), null);
            }
        }
    }
});

await test('a plant with no params shows the figure its id rolled; its own params win', () => {
    for (const type of GARDEN_FLORA_TYPES) {
        assert.deepEqual(figureValues(type, 'x', undefined), rolledValues(type, 'x'));
        assert.deepEqual(figureValues(type, 'x', {}), rolledValues(type, 'x'));
    }
    assert.deepEqual(figureValues(BASS_ROOT_TYPE, 'x', { degree: 3, groove: 'offbeat' }), {
        degree: 3,
        groove: 'offbeat',
    });
    assert.deepEqual(figureValues('mushroom', 'x', { degree: 3 }), {}, 'not a garden plant');
    assert.ok(sameValues({ a: 1, b: 'x' }, { b: 'x', a: 1 }));
    assert.ok(!sameValues({ a: 1 }, { a: 2 }));
    assert.ok(!sameValues({ a: 1 }, { a: 1, b: 2 }));
});

await test('values are named for the player: notes in the key, steps from 1, drums by name', () => {
    const [degree, groove] = TUNER_FIELDS[BASS_ROOT_TYPE];
    assert.match(describeValue(BASS_ROOT_TYPE, degree, 0, KEY), /^G2 \(degree 1\)$/);
    assert.match(describeValue(BASS_ROOT_TYPE, degree, 2, KEY), /degree 3/);
    assert.equal(describeValue(BASS_ROOT_TYPE, groove, 'offbeat', KEY), 'A note on each off-beat');
    const [, step] = TUNER_FIELDS[CHIME_TULIP_TYPE];
    assert.equal(describeValue(CHIME_TULIP_TYPE, step, 0, KEY), 'Step 1 of 16');
    const [drum, shift] = TUNER_FIELDS[DRUM_PUFFBALL_TYPE];
    assert.equal(describeValue(DRUM_PUFFBALL_TYPE, drum, 'snare', KEY), 'Snare');
    assert.equal(describeValue(DRUM_PUFFBALL_TYPE, shift, 0, KEY), 'On the beat');
    assert.equal(describeValue(DRUM_PUFFBALL_TYPE, shift, 1, KEY), '1 sixteenth late');
    assert.equal(describeValue(DRUM_PUFFBALL_TYPE, shift, 3, KEY), '3 sixteenths late');
    const [chord] = TUNER_FIELDS[ARP_VINE_TYPE];
    assert.match(describeValue(ARP_VINE_TYPE, chord, 0, KEY), /^G4 \(degree 1\)$/);
});

await test('tunedSnapshot changes the figure only: other params and the transform ride along', () => {
    const from = plant('t1', BASS_ROOT_TYPE, 5, -7, {
        degree: 1,
        groove: 'whole',
        provenance: 'authored',
        color: '#ff99cc',
    });
    const to = tunedSnapshot(from, { degree: 4, groove: 'pulse' })!;
    assert.deepEqual(to.entity.params, {
        degree: 4,
        groove: 'pulse',
        provenance: 'authored',
        color: '#ff99cc',
    });
    assert.deepEqual(to.entity.position, from.entity.position);
    assert.equal(to.id, from.id);
    assert.equal((from.entity.params as { degree: number }).degree, 1, 'the original is untouched');
});

await test('tunedSnapshot refuses a key the instrument does not have, and other kinds of entity', () => {
    assert.equal(tunedSnapshot(plant('t2', BASS_ROOT_TYPE, 0, 0), { drum: 'kick' }), null);
    assert.equal(tunedSnapshot(plant('t2', CHIME_TULIP_TYPE, 0, 0), { groove: 'pulse' }), null);
    assert.equal(
        tunedSnapshot(plant('t3', 'prism_rose_bush', 0, 0), { degree: 2 }),
        null,
        'not a garden instrument'
    );
});

// ---------------------------------------------------------------------------
// A tune is an ordinary edit
// ---------------------------------------------------------------------------

const ID = 'tune-bass-1';
let saved: Uint8Array | null = null;
const store = new MemoryDocumentStore();
const docOf = () =>
    createEmptyDocument({
        seed: 31,
        mapVersion: '1.0',
        id: '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
        now: 1,
    });

await test('a tune re-places the plant with the new figure; undo and redo walk it back and forth', async () => {
    const history = new EditHistory();
    const session = new WorldDocumentSession(docOf(), {
        history,
        store,
        readProgress: emptyProgress,
        readPlayer: () => ({ position: [0, 2, 0], yaw: 0 }),
    });
    assert.equal(
        history.execute(
            new PlaceCommand(plant(ID, BASS_ROOT_TYPE, 4, 4, { degree: 0, groove: 'whole' }))
        ),
        true
    );
    const before = live(ID)[0];
    const from = snapshotEntity(before, { id: ID, includeLegacyHash: false })!;
    const to = tunedSnapshot(from, { degree: 3, groove: 'offbeat' })!;
    assert.equal(history.execute(new MoveCommand(from, to)), true);

    assert.equal(live(ID).length, 1, 'a tune never duplicates the plant');
    const after = live(ID)[0];
    assert.notEqual(after, before, 're-placed');
    assert.deepEqual(
        resolveBassRoot(ID, after.userData.gardenParams),
        { degree: 3, groove: 'offbeat' },
        'the live plant carries the new figure'
    );
    assert.ok(
        bassHitOn(resolveBassRoot(ID, after.userData.gardenParams), 2),
        'and plays it: an off-beat bass hits on step 2'
    );
    assert.ok(Math.abs(after.position.x - 4) < 1e-6 && Math.abs(after.position.z - 4) < 1e-6);

    assert.equal(history.undo(), true);
    assert.deepEqual(resolveBassRoot(ID, live(ID)[0].userData.gardenParams), {
        degree: 0,
        groove: 'whole',
    });
    assert.equal(history.redo(), true);
    assert.deepEqual(resolveBassRoot(ID, live(ID)[0].userData.gardenParams), {
        degree: 3,
        groove: 'offbeat',
    });

    assert.deepEqual(
        session.commands().map((c) => c.type),
        ['place', 'move'],
        'a tune is a move in the log'
    );
    const document = await session.save(true);
    assert.equal(validateWorldDocument(document).ok, true);
    const shared = validateSharedWorld(document);
    assert.equal(shared.ok, true, JSON.stringify(shared));
    saved = await encodeCandyWorld(document);

    // Leave nothing behind for the replay.
    session.revertAll();
    assert.equal(live(ID).length, 0);
    assert.equal(animatedFoliage.length, baseLive);
    session.dispose();
});

await test('a saved .candyworld replays the tune: the same plant, the same figure, twice over', async () => {
    assert.ok(saved, 'the previous test saved a file');
    for (let round = 0; round < 2; round++) {
        const result = await decodeCandyWorld(saved!);
        assert.ok(result.ok, result.ok ? '' : result.error.message);
        const history = new EditHistory();
        const session = new WorldDocumentSession(result.doc, {
            history,
            store,
            readProgress: emptyProgress,
        });
        assert.deepEqual(session.replay(), { applied: 2, failed: 0 }, `round ${round}`);
        assert.equal(live(ID).length, 1);
        assert.deepEqual(resolveBassRoot(ID, live(ID)[0].userData.gardenParams), {
            degree: 3,
            groove: 'offbeat',
        });
        const snap = snapshotEntity(live(ID)[0], { id: ID, includeLegacyHash: false })!;
        assert.equal((snap.entity.params as Record<string, unknown>).groove, 'offbeat');
        session.revertAll();
        assert.equal(live(ID).length, 0);
        session.dispose();
    }
});

await test('a forged tune is refused by the schema, the shared-world validator and the room parser', () => {
    const from = plant(ID, BASS_ROOT_TYPE, 4, 4, { degree: 0, groove: 'whole' });
    const forged = plant(ID, BASS_ROOT_TYPE, 4, 4, { degree: 0, groove: 'earthquake' });
    const farOut = plant(ID, BASS_ROOT_TYPE, 4, 4, { degree: 60, groove: 'pulse' });
    for (const bad of [forged, farOut]) {
        const doc = docOf();
        doc.commands = [
            { type: 'place', snapshot: from },
            { type: 'move', from, to: bad },
        ];
        assert.equal(validateWorldDocument(doc).ok, false);
        const shared = validateSharedWorld(doc);
        assert.equal(shared.ok, false);
        const message = {
            author: 'peer-b',
            seq: 2,
            rev: 2,
            baseRev: 1,
            command: { type: 'move', from, to: bad },
        };
        assert.equal(parseCmdMessage(message).ok, false, 'a malformed room message');
    }
    const good = plant(ID, BASS_ROOT_TYPE, 4, 4, { degree: 2, groove: 'pulse' });
    assert.equal(
        parseCmdMessage({
            author: 'peer-b',
            seq: 2,
            rev: 2,
            baseRev: 1,
            command: { type: 'move', from, to: good },
        }).ok,
        true,
        'a real tune parses'
    );
});

if (failures > 0) {
    console.error(`\n${failures} garden tuner test(s) failed`);
    process.exit(1);
}
console.log('\nAll garden tuner tests passed');
process.exit(0);
