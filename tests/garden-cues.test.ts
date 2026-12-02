/**
 * Music Garden slice C, iteration 2: Living Score `gardenStep` cues.
 *
 * A cue with `"gardenStep": N` in `assets/score-cues.json` fires when a planted note is heard on
 * the N-th sixteenth of the garden's bar, while the player stands in the cue's biome. It fires the
 * cue's event through the same path a tracker row does (`fireScoreEvent`: the same day/night
 * gates, the same `unlock` rule), and a tracker row never fires one.
 *
 * Real file, real living-score module, real garden conductor and player; fake audio only.
 *
 * Run: npx tsx --import ./tests/support/register-wasm-hooks.mjs tests/garden-cues.test.ts
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GardenConductor, type GardenPlantView } from '../src/audio/garden/conductor.ts';
import { GARDEN_STEPS } from '../src/world/document/garden-flora.ts';
import { getBiomeProfile } from '../src/audio/generative/biome-profiles.ts';
import { conductor as realConductor, heardStep, updateGarden } from '../src/audio/garden/index.ts';
import { BiomeUniforms } from '../src/systems/biome-uniforms.ts';
import {
    attachLivingScoreAudioListener,
    fireGardenStepCues,
    getLivingScoreDebugState,
    initLivingScore,
    listScoreCues,
    updateLivingScore,
    type ScoreCue,
} from '../src/systems/living-score.ts';
import { setBiomeRegions } from '../src/systems/net/biome-at-position.ts';
import { UNLOCK_DEFINITIONS, unlockSystem } from '../src/systems/unlocks.ts';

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

const CUES_URL = new URL('../assets/score-cues.json', import.meta.url);
const file = JSON.parse(readFileSync(CUES_URL, 'utf8')) as { cues: ScoreCue[] };
globalThis.fetch = (async () => ({ ok: true, json: async () => file })) as unknown as typeof fetch;

/** Every biome id `getBiomeAtPosition` can answer: the map's regions, or `global` between them. */
const WORLD_BIOMES = new Set(['global', 'sky_islands', 'sugar_caves', 'night_market']);
const KNOWN_EVENTS = new Set([
    'lanternPhrase',
    'geyserBurst',
    'cavePulse',
    'islandGlow',
    'faunaImpulse',
    'weatherBump',
]);

const garden = file.cues.filter((c) => c.gardenStep !== undefined);
const tracker = file.cues.filter((c) => c.gardenStep === undefined);
const lastCue = () => getLivingScoreDebugState().lastFiredCues[0];

await initLivingScore();

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

await test('every cue is well formed; a garden cue is addressed by step, not by tracker channel', () => {
    const ids = file.cues.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, 'cue ids are unique');
    for (const cue of file.cues) {
        assert.ok(KNOWN_EVENTS.has(cue.event), `${cue.id}: unknown event ${cue.event}`);
        if (cue.unlock !== undefined) {
            assert.ok(UNLOCK_DEFINITIONS[cue.unlock], `${cue.id}: unknown unlock ${cue.unlock}`);
        }
    }
    for (const cue of tracker) {
        assert.ok(
            Number.isInteger(cue.channel) && cue.channel >= 0,
            `${cue.id}: a tracker channel`
        );
    }
    assert.ok(garden.length >= 3, 'the garden has cues');
    for (const cue of garden) {
        assert.ok(
            Number.isInteger(cue.gardenStep) &&
                cue.gardenStep! >= 0 &&
                cue.gardenStep! < GARDEN_STEPS,
            `${cue.id}: gardenStep is a sixteenth of the bar`
        );
        assert.equal(cue.channel, undefined, `${cue.id}: no tracker channel`);
        assert.equal(cue.instrument, undefined, `${cue.id}: no tracker instrument`);
        assert.equal(cue.note, undefined, `${cue.id}: no tracker note`);
        assert.equal(cue.rowMod, undefined, `${cue.id}: no tracker rowMod`);
        assert.ok(
            WORLD_BIOMES.has(cue.biome),
            `${cue.id}: ${cue.biome} is a biome the world reports`
        );
    }
    const listed = listScoreCues().map((c) => c.id);
    for (const cue of garden) assert.ok(listed.includes(cue.id), 'listed for the composer too');
});

await test('the garden cues cover different biomes and steps', () => {
    assert.ok(new Set(garden.map((c) => c.biome)).size >= 3);
    assert.ok(new Set(garden.map((c) => c.gardenStep)).size >= 3);
});

// ---------------------------------------------------------------------------
// Firing
// ---------------------------------------------------------------------------

const lantern = garden.find((c) => c.event === 'lanternPhrase')!;
const gated = garden.find((c) => c.unlock !== undefined)!;

await test('a heard step fires the cue for that step, in that biome', () => {
    assert.ok(lantern && gated);
    const shimmer = BiomeUniforms.nightMarket.shimmer;
    shimmer.value = 0;
    assert.equal(fireGardenStepCues((lantern.gardenStep! + 1) % GARDEN_STEPS, lantern.biome), 0);
    assert.equal(shimmer.value, 0, 'another step: nothing');
    assert.equal(fireGardenStepCues(lantern.gardenStep!, 'global'), 0, 'another biome: nothing');
    assert.equal(shimmer.value, 0);

    const n = fireGardenStepCues(lantern.gardenStep!, lantern.biome);
    assert.ok(n >= 1, 'fired');
    assert.ok(getLivingScoreDebugState().lastFiredCues.includes(lantern.id));
    assert.ok(shimmer.value > 0, 'the lantern event ran: the same event a tracker row fires');
});

await test('the unlock rule applies as for a tracker row', () => {
    assert.equal(unlockSystem.isUnlocked(gated.unlock!), false, 'precondition');
    const before = getLivingScoreDebugState().lastFiredCues.filter((id) => id === gated.id).length;
    fireGardenStepCues(gated.gardenStep!, gated.biome);
    const locked = getLivingScoreDebugState().lastFiredCues.filter((id) => id === gated.id).length;
    assert.equal(locked, before, `${gated.id} stays silent until ${gated.unlock}`);

    unlockSystem.restore([gated.unlock!], {});
    fireGardenStepCues(gated.gardenStep!, gated.biome);
    assert.equal(lastCue(), gated.id, 'unlocked: it fires');
});

await test('a tracker row never fires a garden cue, and the tracker cues are unchanged', () => {
    class Audio {
        onRowEdge: ((order: number, row: number, channels: unknown[]) => void) | null = null;
    }
    const audio = new Audio();
    attachLivingScoreAudioListener(audio as never);
    const before = getLivingScoreDebugState().lastFiredCues.slice();
    // Every channel playing something on every row: a garden cue must still stay out of it.
    const channels = Array.from({ length: 8 }, () => ({ instrument: 12, note: 'C-5' }));
    for (let row = 0; row < 64; row++) {
        audio.onRowEdge?.(0, row, channels);
        updateLivingScore(audio as never, 0, 0.016);
    }
    const fired = new Set(getLivingScoreDebugState().lastFiredCues);
    for (const cue of garden) {
        assert.ok(
            !fired.has(cue.id) || before.includes(cue.id),
            `${cue.id} fired from a tracker row`
        );
    }
    assert.ok(
        fired.has('market.lantern_fill') || fired.has('grove.geyser'),
        'tracker cues still fire'
    );
});

// ---------------------------------------------------------------------------
// Wiring: the heard step
// ---------------------------------------------------------------------------

await test('the conductor reports each heard step that has notes, and only those', () => {
    const heard: number[] = [];
    const plants: GardenPlantView[] = [
        {
            id: 'k',
            type: 'drum_puffball',
            x: 2,
            z: 0,
            params: { drum: 'kick', shift: 0 },
            object: {},
        },
    ];
    const conductor = new GardenConductor({
        audio: () => null,
        beats: () => null,
        plants: () => plants,
        biomeKey: () => getBiomeProfile('global'),
        seasonTempoScale: () => 1,
        onHeard: () => {},
        onStepHeard: (step) => heard.push(step),
    });
    // Drive the player directly: the conductor's heard callback is the production one.
    const player = conductor.player;
    conductor.sequencer.setPlants(plants, { x: 0, z: 0, rightX: 1, rightZ: 0 });
    (conductor as unknown as { objects: Map<string, unknown> }).objects.set('k', {});
    const out = {
        ctx: {},
        dsp: { healthy: true, noteOn: () => true, setGlobal() {}, allOff() {} },
        synth: null,
        destination: null,
    };
    (conductor as unknown as { lastOutput: unknown }).lastOutput = out;
    for (let step = 0; step < GARDEN_STEPS; step++) {
        player.scheduleStep(step * 0.1, step, 0.1);
    }
    player.fireDue(99);
    assert.deepEqual(heard, [0, 8], 'a kick plays on 0 and 8; the silent steps report nothing');
});

await test('heardStep fires the cues of the biome the player stands in', () => {
    setBiomeRegions([
        {
            id: 'night_market',
            name: 'Night Market',
            bounds: { min: [100, 100], max: [140, 140] },
            biome: 'night_market',
        },
    ] as never);
    const shimmer = BiomeUniforms.nightMarket.shimmer;
    shimmer.value = 0;
    updateGarden(0.016, 0, 0); // on the meadow
    assert.equal(heardStep(lantern.gardenStep!), 0, 'the meadow has no cue for this step');
    assert.equal(shimmer.value, 0);
    updateGarden(0.016, 120, 120); // in the market
    assert.ok(heardStep(lantern.gardenStep!) >= 1);
    assert.ok(shimmer.value > 0);
    setBiomeRegions(undefined);
});

await test('the real conductor: a snare heard on the lantern step lights the lanterns, in the market only', () => {
    setBiomeRegions([
        {
            id: 'night_market',
            name: 'Night Market',
            bounds: { min: [100, 100], max: [140, 140] },
            biome: 'night_market',
        },
    ] as never);
    const snare = [
        { id: 's', type: 'drum_puffball', x: 2, z: 0, params: { drum: 'snare', shift: 0 } },
    ];
    const run = (): void => {
        realConductor.sequencer.setPlants(snare, { x: 0, z: 0, rightX: 1, rightZ: 0 });
        (realConductor as unknown as { objects: Map<string, unknown> }).objects.set('s', { userData: {} });
        (realConductor as unknown as { lastOutput: unknown }).lastOutput = {
            ctx: {},
            dsp: { healthy: true, noteOn: () => true, setGlobal() {}, allOff() {} },
            synth: null,
            destination: null,
        };
        realConductor.player.clear();
        for (let step = 0; step < GARDEN_STEPS; step++) {
            realConductor.player.scheduleStep(step * 0.1, step, 0.1);
        }
        realConductor.player.fireDue(99);
    };
    const shimmer = BiomeUniforms.nightMarket.shimmer;
    assert.equal(lantern.gardenStep, 4, 'the snare plays on 4 and 12');

    shimmer.value = 0;
    updateGarden(0.016, 0, 0);
    run();
    assert.equal(shimmer.value, 0, 'on the meadow the lanterns stay dark');

    updateGarden(0.016, 120, 120);
    run();
    assert.ok(shimmer.value > 0, 'in the market the snare on the four lights them');
    setBiomeRegions(undefined);
});

if (failures > 0) {
    console.error(`\n${failures} garden cue test(s) failed`);
    process.exit(1);
}
console.log('\nAll garden cue tests passed');
process.exit(0);
