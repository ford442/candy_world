/**
 * Music Garden slice C, iteration 1: the bass root and the arp vine, the garden's other two
 * instruments. They are added the way slice B's chime tulip and drum puffball were, so this checks
 * the same things for them, in plain Node with the real registration and teardown paths:
 *
 * - registry, category, palette, the generated type list;
 * - the params model (rolled defaults, own params win, bad params fall back) and the figures;
 * - the schema, the shared-world validator and the room parser refuse bad params, wherever a
 *   snapshot appears;
 * - place / move / undo / redo / save / `.candyworld` / reload / replay, with no new command;
 * - the sequencer's notes in the biome key, each at its own register;
 * - the voices: a patch of its own in `PATCH_RANGE.free`, and the `SynthVoice` fallback;
 * - the swell on the real object when its note is heard.
 *
 * Run: npx tsx --import ./tests/support/register-wasm-hooks.mjs tests/garden-instruments.test.ts
 */

import assert from 'node:assert/strict';
import type * as THREE from 'three';
import { livePlants } from '../src/audio/garden/index.ts';
import { GardenPlayer } from '../src/audio/garden/player.ts';
import { GardenPulses } from '../src/audio/garden/pulses.ts';
import {
    ARP_OCTAVE,
    BASS_OCTAVE,
    GARDEN_HEAR_RADIUS,
    GardenSequencer,
    type GardenListener,
    type GardenPlant,
} from '../src/audio/garden/sequencer.ts';
import { playGardenNote } from '../src/audio/garden/voices.ts';
import { getBiomeProfile } from '../src/audio/generative/biome-profiles.ts';
import {
    ENGINE_PATCHES,
    GARDEN_PATCH,
    GARDEN_PATCHES,
} from '../src/audio/generative/dsp-patches.ts';
import { noteNameToMidi, scaleNote } from '../src/audio/generative/scales.ts';
import type { GardenNoteTarget } from '../src/audio/generative/voice-sink.ts';
import { PATCH_RANGE } from '../src/audio/worklet/dsp-abi.ts';
import { EditHistory } from '../src/systems/authoring/edit-history.ts';
import { buildPalette } from '../src/systems/authoring/palette.ts';
import {
    MoveCommand,
    PlaceCommand,
    deserializeWorldCommand,
} from '../src/systems/authoring/world-commands.ts';
import {
    CURRENT_SNAPSHOT_VERSION,
    snapshotEntity,
    type EntitySnapshot,
} from '../src/systems/entity-snapshot/entity-snapshot-core.ts';
import { parseCmdMessage } from '../src/systems/net/world-sync-protocol.ts';
import { decodeCandyWorld, encodeCandyWorld } from '../src/world/document/codec.ts';
import {
    ARP_CHORD,
    ARP_VINE_TYPE,
    BASS_ROOT_TYPE,
    CHIME_TULIP_TYPE,
    GARDEN_FLORA_TYPES,
    arpDegreeOn,
    bassHitOn,
    defaultArpVine,
    defaultBassRoot,
    gardenFloraIssue,
    isGardenFloraType,
    resolveArpVine,
    resolveBassRoot,
} from '../src/world/document/garden-flora.ts';
import {
    createEmptyDocument,
    emptyProgress,
    validateWorldDocument,
    type DocumentCommand,
} from '../src/world/document/schema.ts';
import { WorldDocumentSession } from '../src/world/document/session.ts';
import { validateSharedWorld } from '../src/world/document/shared-validation.ts';
import { MemoryDocumentStore } from '../src/world/document/store.ts';
import {
    getRegisteredTypes,
    getTypeMeta,
    registerBuiltinWorldObjectTypes,
} from '../src/world/foliage-registry.ts';
import { inferCategory } from '../src/world/map-entity-record.ts';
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

const BASS_ID = 'garden-bass-1';
const VINE_ID = 'garden-vine-1';
const HERE: GardenListener = { x: 0, z: 0, rightX: 1, rightZ: 0 };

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

const bass = (params?: Record<string, unknown>) => plant(BASS_ID, BASS_ROOT_TYPE, 3, -4, params);
const vine = (params?: Record<string, unknown>) => plant(VINE_ID, ARP_VINE_TYPE, -5, 6, params);

function liveGarden(id: string): THREE.Object3D[] {
    return entities.byKey(id).filter((o) => o.userData.isGardenFlora === true);
}

function doc(commands: DocumentCommand[]) {
    const d = createEmptyDocument({
        seed: 9,
        mapVersion: '1.0',
        id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        now: 1,
    });
    d.commands = commands;
    return d;
}

const baseLive = animatedFoliage.length;
const store = new MemoryDocumentStore();

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

await test('both kinds are registered, classified, and offered in the build palette', () => {
    registerBuiltinWorldObjectTypes();
    const types = getRegisteredTypes();
    for (const t of GARDEN_FLORA_TYPES) {
        assert.ok(types.includes(t), `${t} registered`);
        assert.equal(getTypeMeta(t)?.supportsMusic, true, `${t} supportsMusic`);
        assert.equal(inferCategory(t), 'musical-flora', `${t} category`);
        assert.equal(isGardenFloraType(t), true);
    }
    assert.equal(GARDEN_FLORA_TYPES.length, 4, 'the garden has four instruments');
    assert.equal(isGardenFloraType('music_stone'), false);
    const palette = buildPalette(
        types,
        (t) => getTypeMeta(t)?.supportsMusic === true,
        () => true
    );
    const byType = new Map(palette.map((e) => [e.type, e]));
    assert.equal(byType.get(BASS_ROOT_TYPE)?.category, 'music');
    assert.equal(byType.get(ARP_VINE_TYPE)?.category, 'music');
    assert.equal(byType.get(BASS_ROOT_TYPE)?.label, 'Bass root');
    assert.equal(byType.get(ARP_VINE_TYPE)?.label, 'Arp vine');
    assert.notEqual(byType.get(BASS_ROOT_TYPE)?.icon, byType.get(ARP_VINE_TYPE)?.icon);
});

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

await test('a plant with no params plays the figure rolled from its id, the same everywhere', () => {
    assert.deepEqual(resolveBassRoot('a', undefined), defaultBassRoot('a'));
    assert.deepEqual(resolveBassRoot('a', {}), defaultBassRoot('a'));
    assert.deepEqual(resolveArpVine('a', {}), defaultArpVine('a'));
    const grooves = new Set<string>();
    const shapes = new Set<string>();
    for (let i = 0; i < 80; i++) {
        const b = defaultBassRoot(`b${i}`);
        const a = defaultArpVine(`a${i}`);
        assert.ok(b.degree >= 0 && b.degree <= 6, 'a bass degree stays in one octave');
        assert.ok(a.degree >= 0 && a.degree <= 6);
        grooves.add(b.groove);
        shapes.add(a.shape);
    }
    assert.equal(grooves.size, 3, 'ids roll every groove');
    assert.equal(shapes.size, 3, 'ids roll every shape');
});

await test('own params win, a bad param falls back to the roll', () => {
    assert.deepEqual(resolveBassRoot('a', { degree: 4, groove: 'whole' }), {
        degree: 4,
        groove: 'whole',
    });
    assert.deepEqual(resolveBassRoot('a', { degree: 9 }), defaultBassRoot('a'));
    assert.deepEqual(resolveBassRoot('a', { groove: 'swing' }), defaultBassRoot('a'));
    assert.deepEqual(resolveArpVine('a', { degree: 2, shape: 'down' }), {
        degree: 2,
        shape: 'down',
    });
    assert.deepEqual(resolveArpVine('a', { shape: 'spiral' }), defaultArpVine('a'));
});

await test('figures: bass grooves and the arp contours', () => {
    const hits = (groove: 'whole' | 'pulse' | 'offbeat') =>
        [...Array(16).keys()].filter((s) => bassHitOn({ degree: 0, groove }, s) !== null);
    assert.deepEqual(hits('whole'), [0]);
    assert.equal(bassHitOn({ degree: 0, groove: 'whole' }, 0)?.steps, 16, 'held the whole bar');
    assert.deepEqual(hits('pulse'), [0, 4, 8, 12]);
    assert.deepEqual(hits('offbeat'), [2, 6, 10, 14]);

    const line = (shape: 'up' | 'down' | 'bounce', degree = 0) =>
        [...Array(16).keys()].map((s) => arpDegreeOn({ degree, shape }, s));
    const odd = (l: Array<number | null>) => l.filter((_, s) => s % 2 === 1);
    for (const shape of ['up', 'down', 'bounce'] as const) {
        assert.ok(
            odd(line(shape)).every((d) => d === null),
            `${shape}: only the even sixteenths`
        );
        assert.equal(line(shape).filter((d) => d !== null).length, 8, `${shape}: eight notes`);
    }
    const tones = (l: Array<number | null>) => l.filter((d): d is number => d !== null);
    assert.deepEqual(tones(line('up')), [0, 2, 4, 7, 0, 2, 4, 7]);
    assert.deepEqual(tones(line('down')), [7, 4, 2, 0, 7, 4, 2, 0]);
    assert.deepEqual(tones(line('bounce')), [0, 2, 4, 7, 7, 4, 2, 0]);
    assert.deepEqual(
        tones(line('up', 5)),
        [5, 7, 9, 12, 5, 7, 9, 12],
        'degree transposes the chord'
    );
    assert.deepEqual([...ARP_CHORD], [0, 2, 4, 7], 'root, third, fifth, octave');
});

// ---------------------------------------------------------------------------
// Validation at every boundary
// ---------------------------------------------------------------------------

await test('the document schema, shared-world validator and room parser refuse bad params', () => {
    const good = bass({ degree: 3, groove: 'offbeat' });
    assert.equal(gardenFloraIssue(good), null);
    assert.equal(validateWorldDocument(doc([{ type: 'place', snapshot: good }])).ok, true);
    assert.equal(validateWorldDocument(doc([{ type: 'place', snapshot: vine() }])).ok, true);

    for (const bad of [
        bass({ degree: 7 }),
        bass({ degree: -1 }),
        bass({ groove: 'swing' }),
        bass({ groove: 3 }),
        vine({ degree: 1.5 }),
        vine({ shape: 'spiral' }),
        vine({ shape: ['up'] }),
    ]) {
        assert.ok(gardenFloraIssue(bad), JSON.stringify(bad.entity.params));
        assert.equal(validateWorldDocument(doc([{ type: 'place', snapshot: bad }])).ok, false);
        const nested: DocumentCommand = {
            type: 'batch',
            commands: [{ type: 'place', snapshot: bad }],
        };
        assert.equal(validateWorldDocument(doc([nested])).ok, false, 'also inside a batch');
        const moved: DocumentCommand = {
            type: 'move',
            from: plant(bad.id, bad.entity.type, 0, 0),
            to: bad,
        };
        assert.equal(validateWorldDocument(doc([moved])).ok, false, '...and on a move');
        const shared = validateSharedWorld(doc([{ type: 'place', snapshot: bad }]));
        assert.equal(shared.ok, false);
        if (!shared.ok) assert.equal(shared.code, 'schema');
    }

    // A chime's degree range (0..13) is not a bass's (0..6): the check is per kind.
    assert.equal(gardenFloraIssue(plant('t', CHIME_TULIP_TYPE, 0, 0, { degree: 12 })), null);
    assert.ok(gardenFloraIssue(plant('b', BASS_ROOT_TYPE, 0, 0, { degree: 12 })));

    const message = (snapshot: EntitySnapshot): unknown => ({
        author: 'peer-b',
        seq: 1,
        rev: 1,
        baseRev: 0,
        command: { type: 'place', snapshot },
    });
    assert.equal(parseCmdMessage(message(good)).ok, true, 'a real bass root parses');
    assert.equal(
        parseCmdMessage(message(vine({ degree: 40 }))).ok,
        false,
        'a forged vine is a malformed room message'
    );
});

// ---------------------------------------------------------------------------
// Voices
// ---------------------------------------------------------------------------

await test('each has a patch of its own in PATCH_RANGE.free, shipped with the engine', () => {
    assert.equal(Object.keys(GARDEN_PATCH).length, 6, 'chime, kick, snare, hat, bass, arp');
    const slots = Object.values(GARDEN_PATCH);
    assert.equal(new Set(slots).size, slots.length, 'distinct slots');
    const { first, count } = PATCH_RANGE.free;
    for (const slot of [GARDEN_PATCH.bass, GARDEN_PATCH.arp]) {
        assert.ok(slot >= first && slot < first + count, `slot ${slot} is free`);
        assert.ok(
            GARDEN_PATCHES.some(([s]) => s === slot),
            `slot ${slot} has a spec`
        );
        assert.ok(
            ENGINE_PATCHES.some(([s]) => s === slot),
            `slot ${slot} reaches the worklet`
        );
    }
    const spec = (slot: number) => GARDEN_PATCHES.find(([s]) => s === slot)![1];
    assert.ok((spec(GARDEN_PATCH.bass).cutoff ?? 8000) < 800, 'the bass is filtered low');
    assert.ok((spec(GARDEN_PATCH.arp).decay ?? 1) < 0.5, 'the arp is a pluck');
});

await test('DSP path: a patch each; SynthVoice fallback: its own channels', () => {
    const dspNotes: Array<{ patch: number; note: number }> = [];
    const target: GardenNoteTarget = {
        healthy: true,
        noteOn(_t, patch, note) {
            dspNotes.push({ patch, note });
            return true;
        },
        setGlobal() {},
        allOff() {},
    };
    const synthNotes: Array<{ note: string; channel: number }> = [];
    const synth = {
        playNote(note: string, channel: number) {
            synthNotes.push({ note, channel });
        },
        setBrightness() {},
        setReverbWet() {},
    };
    const out = (dsp: GardenNoteTarget | null) =>
        ({ ctx: {}, dsp, synth, destination: {} }) as unknown as Parameters<
            typeof playGardenNote
        >[0];

    assert.equal(playGardenNote(out(target), 'bass', 36, 0.5, 1, 0.5, 0), 'dsp');
    assert.equal(playGardenNote(out(target), 'arp', 72, 0.5, 1, 0.1, 0), 'dsp');
    assert.deepEqual(
        dspNotes.map((n) => n.patch),
        [GARDEN_PATCH.bass, GARDEN_PATCH.arp]
    );
    assert.equal(playGardenNote(out(null), 'bass', 36, 0.5, 1, 0.5, 0), 'synth');
    assert.equal(playGardenNote(out(null), 'arp', 72, 0.5, 1, 0.1, 0), 'synth');
    assert.deepEqual(synthNotes, [
        { note: 'C2', channel: 5 },
        { note: 'C5', channel: 3 },
    ]);
});

// ---------------------------------------------------------------------------
// The sequencer
// ---------------------------------------------------------------------------

const asPlant = (s: EntitySnapshot): GardenPlant => ({
    id: s.id,
    type: s.entity.type,
    x: s.entity.position[0],
    z: s.entity.position[2],
    params: s.entity.params,
});

await test('the sequencer plays them in the biome key, each at its own register', () => {
    const profile = getBiomeProfile('arpeggio_grove');
    const seq = new GardenSequencer();
    seq.setKey(profile);
    seq.setPlants(
        [asPlant(bass({ degree: 4, groove: 'pulse' })), asPlant(vine({ degree: 1, shape: 'up' }))],
        HERE
    );
    assert.equal(seq.playing, 2);
    const bassMidi = (degree: number) =>
        noteNameToMidi(scaleNote(profile.root, profile.scale, degree, BASS_OCTAVE));
    const arpMidi = (degree: number) =>
        noteNameToMidi(scaleNote(profile.root, profile.scale, degree, ARP_OCTAVE));

    const bar = [...Array(16).keys()].map((s) => seq.notesAt(s).map((n) => ({ ...n })));
    const bassNotes = bar.flat().filter((n) => n.instrument === 'bass');
    const arpNotes = bar.flat().filter((n) => n.instrument === 'arp');
    assert.deepEqual(
        bassNotes.map((n) => n.step),
        [0, 4, 8, 12]
    );
    assert.ok(
        bassNotes.every((n) => n.midi === bassMidi(4)),
        'the key, two octaves down'
    );
    assert.deepEqual(
        arpNotes.map((n) => n.step),
        [0, 2, 4, 6, 8, 10, 12, 14]
    );
    assert.deepEqual(
        arpNotes.map((n) => n.midi),
        [1, 3, 5, 8, 1, 3, 5, 8].map(arpMidi)
    );
    assert.ok(Math.max(...bassNotes.map((n) => n.midi)) < 52, 'the bass sits under E3');
    assert.ok(Math.min(...arpNotes.map((n) => n.midi)) >= 60, 'the arp sits at or above C4');
    for (const n of [...bassNotes, ...arpNotes]) {
        assert.ok(n.velocity > 0 && n.velocity <= 1, `velocity ${n.velocity}`);
        assert.equal(n.plantId, n.instrument === 'bass' ? BASS_ID : VINE_ID);
    }

    // Distance still falls off and a far plant is silent.
    const far: GardenPlant = { ...asPlant(bass()), x: GARDEN_HEAR_RADIUS + 5, z: 0 };
    seq.setPlants([far], HERE);
    assert.equal(seq.playing, 0, 'beyond earshot');
});

await test('the player counts what each instrument sent (the live check reads it)', () => {
    const seq = new GardenSequencer();
    seq.setPlants(
        [asPlant(bass({ degree: 0, groove: 'pulse' })), asPlant(vine({ degree: 0, shape: 'up' }))],
        HERE
    );
    const target: GardenNoteTarget = {
        healthy: true,
        noteOn: () => true,
        setGlobal() {},
        allOff() {},
    };
    const out = { ctx: {}, dsp: target, synth: null, destination: null } as never;
    const player = new GardenPlayer(
        seq,
        () => out,
        () => {}
    );
    for (let step = 0; step < 16; step++) player.scheduleStep(step * 0.1, step, 0.1);
    assert.equal(player.sent.instruments.bass, 4);
    assert.equal(player.sent.instruments.arp, 8);
    assert.equal(player.sent.instruments.chime + player.sent.instruments.kick, 0);
    assert.equal(player.sent.dsp, 12);
    player.resetStats();
    assert.equal(player.sent.instruments.bass + player.sent.instruments.arp, 0);
});

await test('a plant whose type changes under the same id is re-resolved', () => {
    const seq = new GardenSequencer();
    const params = { degree: 0 };
    seq.setPlants([{ id: 'x', type: BASS_ROOT_TYPE, x: 2, z: 0, params }], HERE);
    assert.ok(seq.figureOf('x') && 'groove' in seq.figureOf('x')!);
    seq.setPlants([{ id: 'x', type: ARP_VINE_TYPE, x: 2, z: 0, params }], HERE);
    assert.ok(seq.figureOf('x') && 'shape' in seq.figureOf('x')!);
});

// ---------------------------------------------------------------------------
// Place, undo, redo, save, export, reload, replay
// ---------------------------------------------------------------------------

let saved: Uint8Array | null = null;

await test('placing spawns the real plant; the garden finds it; undo takes it out', () => {
    const history = new EditHistory();
    assert.equal(history.execute(new PlaceCommand(bass({ degree: 4, groove: 'whole' }))), true);
    assert.equal(history.execute(new PlaceCommand(vine({ shape: 'bounce' }))), true);
    const b = liveGarden(BASS_ID);
    const v = liveGarden(VINE_ID);
    assert.equal(b.length, 1);
    assert.equal(v.length, 1);
    assert.equal(b[0].userData.gardenKind, BASS_ROOT_TYPE);
    assert.equal(v[0].userData.mapEntityType, ARP_VINE_TYPE);
    assert.deepEqual(
        { degree: b[0].userData.gardenParams.degree, groove: b[0].userData.gardenParams.groove },
        { degree: 4, groove: 'whole' }
    );
    assert.ok(
        b[0].userData.gardenPulse && v[0].userData.gardenPulse,
        'something to move when heard'
    );
    assert.ok(animatedFoliage.includes(b[0] as never));
    const found = [...livePlants()].map((p) => p.type).sort();
    assert.deepEqual(found, [ARP_VINE_TYPE, BASS_ROOT_TYPE]);
    assert.equal(history.undo(), true);
    assert.equal(history.undo(), true);
    assert.equal(liveGarden(BASS_ID).length + liveGarden(VINE_ID).length, 0);
    assert.equal(animatedFoliage.length, baseLive, 'nothing left behind');
});

await test('place, move, undo, redo, save and export: the live plants follow every step', async () => {
    const history = new EditHistory();
    const session = new WorldDocumentSession(
        createEmptyDocument({ seed: 77, mapVersion: '1.0', id: 'garden-doc-c', now: 1 }),
        {
            history,
            store,
            readProgress: emptyProgress,
            readPlayer: () => ({ position: [0, 2, 0], yaw: 0 }),
        }
    );
    assert.equal(history.execute(new PlaceCommand(bass({ degree: 4, groove: 'whole' }))), true);
    assert.equal(history.execute(new PlaceCommand(vine({ degree: 2, shape: 'down' }))), true);
    const from = snapshotEntity(liveGarden(BASS_ID)[0], { id: BASS_ID, includeLegacyHash: false })!;
    const to = {
        ...from,
        entity: { ...from.entity, position: [12, from.entity.position[1], 9] },
    } as EntitySnapshot;
    assert.equal(history.execute(new MoveCommand(from, to)), true);
    assert.equal(liveGarden(BASS_ID).length, 1, 'a move never duplicates');
    assert.deepEqual(
        { d: liveGarden(BASS_ID)[0].userData.gardenParams.degree },
        { d: 4 },
        'params survive a move'
    );
    assert.equal(history.undo(), true);
    assert.ok(Math.abs(liveGarden(BASS_ID)[0].position.x - 3) < 1e-6);
    assert.equal(history.redo(), true);
    assert.ok(Math.abs(liveGarden(BASS_ID)[0].position.x - 12) < 1e-6);

    assert.deepEqual(
        session.commands().map((c) => c.type),
        ['place', 'place', 'move'],
        'no garden-specific command'
    );
    const document = await session.save(true);
    assert.equal(validateWorldDocument(document).ok, true);
    saved = await encodeCandyWorld(document);
    session.revertAll();
    assert.equal(liveGarden(BASS_ID).length + liveGarden(VINE_ID).length, 0, 'revertAll');
    assert.equal(animatedFoliage.length, baseLive);
    session.dispose();
});

await test('reload from .candyworld: the same plants with the same params, twice over', async () => {
    const result = await decodeCandyWorld(saved!);
    assert.ok(result.ok, result.ok ? '' : result.error.message);
    const decoded = result.doc;
    const session = new WorldDocumentSession(decoded, {
        history: new EditHistory(),
        store,
        readProgress: emptyProgress,
    });
    assert.deepEqual(session.replay(), { applied: 3, failed: 0 });
    const b = liveGarden(BASS_ID);
    const v = liveGarden(VINE_ID);
    assert.equal(b.length, 1);
    assert.equal(v.length, 1);
    assert.ok(Math.abs(b[0].position.x - 12) < 1e-6 && Math.abs(b[0].position.z - 9) < 1e-6);
    assert.deepEqual(
        { d: b[0].userData.gardenParams.degree, g: b[0].userData.gardenParams.groove },
        { d: 4, g: 'whole' }
    );
    assert.deepEqual(
        { d: v[0].userData.gardenParams.degree, s: v[0].userData.gardenParams.shape },
        { d: 2, s: 'down' }
    );
    const snap = snapshotEntity(v[0], { id: VINE_ID, includeLegacyHash: false })!;
    assert.equal((snap.entity.params as Record<string, unknown>).shape, 'down');

    for (const data of decoded.commands) deserializeWorldCommand(data).apply();
    assert.equal(liveGarden(BASS_ID).length, 1, 'replaying over a live world is idempotent');
    assert.equal(liveGarden(VINE_ID).length, 1);
    session.revertAll();
    assert.equal(animatedFoliage.length, baseLive);
    session.dispose();
});

// ---------------------------------------------------------------------------
// The swell on the heard note
// ---------------------------------------------------------------------------

await test('a heard note moves the real object, and it settles back to rest', () => {
    const history = new EditHistory();
    history.execute(new PlaceCommand(bass()));
    history.execute(new PlaceCommand(vine()));
    const pulses = new GardenPulses();
    const rest = (o: THREE.Object3D) => {
        const t = o.userData.gardenPulse as THREE.Object3D;
        return { s: t.scale.toArray(), r: t.rotation.z };
    };
    const b = liveGarden(BASS_ID)[0];
    const v = liveGarden(VINE_ID)[0];
    const b0 = rest(b);
    const v0 = rest(v);
    pulses.hit(b, 1);
    pulses.hit(v, 1);
    const b1 = rest(b);
    const v1 = rest(v);
    assert.ok(b1.s[0] > b0.s[0] && b1.s[1] < b0.s[1], 'the bulb throbs wider and lower');
    assert.ok(v1.s[0] > v0.s[0] && v1.r !== v0.r, 'the coil swells and sways');
    const soft = rest(b);
    pulses.hit(b, 0.1);
    assert.ok(rest(b).s[0] <= soft.s[0] + 1e-9, 'a softer note does not undo a louder one');
    for (let i = 0; i < 120; i++) pulses.settle(1 / 60);
    assert.deepEqual(rest(b), b0);
    assert.deepEqual(rest(v), v0);
    history.undo();
    history.undo();
    assert.equal(animatedFoliage.length, baseLive);
});

if (failures > 0) {
    console.error(`\n${failures} garden instrument test(s) failed`);
    process.exit(1);
}
console.log('\nAll garden instrument tests passed');
process.exit(0);
