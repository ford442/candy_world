/**
 * Preparing the world on the start screen (src/world/world-preparation.ts) and
 * the render throttle behind the loading screen (src/core/render-gate.ts).
 *
 * Runs the real map, chunk index, factories and generateMap(); only fetch and
 * the browser globals are stand-ins.
 */
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let failFetch = false;
let holdFetch: Promise<void> | null = null;
const location = {
    search: '?seed=7',
    pathname: '/',
    hostname: 'localhost',
    href: 'http://localhost/',
    origin: 'null', // what URL.origin gives for the file: asset URLs
};
Object.assign(globalThis, {
    window: { location },
    document: { createElement: () => ({ style: {}, getContext: () => null }) },
    requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(0), 0),
    fetch: async (url: string) => {
        if (failFetch) throw new Error('offline');
        await holdFetch;
        const text = readFileSync(fileURLToPath(url), 'utf8');
        return { ok: true, json: async () => JSON.parse(text) };
    },
});
// Quiet the per-entity world logs; failures still print.
const print = console.log;
console.log = console.time = console.timeEnd = () => {};

const THREE = await import('three');
const { RenderGate } = await import('../src/core/render-gate.ts');
const { CloudBatcher } = await import('../src/foliage/cloud-batcher.ts');
const { initGrassSystem } = await import('../src/foliage/grass.ts');
const { nightMarketBatcher } = await import('../src/foliage/night-market-batcher.ts');
const { optimizedDiscovery } = await import('../src/systems/discovery/discovery-optimized.ts');
const { globalBackgroundProcessor } = await import('../src/utils/background-processor.ts');
const { getSeededRandom } = await import('../src/utils/seeded-random.ts');
const { getActiveChunkStreamer, isSpawnRingHeld, setActiveChunkStreamer } =
    await import('../src/world/chunk-streamer.ts');
const { generateMap } = await import('../src/world/generation-core.ts');
const { bumpWorldGenerationToken } = await import('../src/world/generation-token.ts');
const { obstaclesData } = await import('../src/world/generation-utils.ts');
const { getReport } = await import('../src/world/spawn-tracker.ts');
const { animatedFoliage, foliageClouds, foliageGroup, foliageTraps, obstacles } =
    await import('../src/world/state.ts');
const { preparationScopeFor, prepareWorld } = await import('../src/world/world-preparation.ts');

const plants = new Set<object>();
const weather = {
    registerTree: (o: object) => plants.add(o),
    registerShrub: (o: object) => plants.add(o),
    registerMushroom: (o: object) => plants.add(o),
    unregisterPlant: (o: object) => plants.delete(o),
    registerCave() {},
    unregisterCave() {},
} as never;

let discoveryRegistrations = 0;
optimizedDiscovery.registerObject = () => ++discoveryRegistrations;

const grass = initGrassSystem(new THREE.Scene(), 500);
const enter = (path: 'play' | 'explore' = 'play') =>
    generateMap(weather, undefined, undefined, path);

/** Drawn instances over every batcher mesh in the world. */
function batcherInstances(): number {
    let n = 0;
    foliageGroup.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) n += obj.count;
    });
    return n;
}

/** Every count a leftover or a duplicate would change. */
const counts = () => ({
    entities: animatedFoliage.length,
    obstacles: obstacles.length,
    footprints: obstaclesData.length,
    clouds: foliageClouds.length,
    traps: foliageTraps.length,
    plants: plants.size,
    grass: grass.reduce((n, mesh) => n + mesh.count, 0),
    stalls: nightMarketBatcher.instanceCount,
    puffs: CloudBatcher.getInstance().count + CloudBatcher.getWalkableInstance().count,
    batcherInstances: batcherInstances(),
});

/** Placement plus every random number the factories left on the entity (not its counters). */
const ring = () =>
    animatedFoliage
        .map((obj) => {
            const numbers = Object.entries(obj.userData)
                .filter(
                    ([key, v]) =>
                        typeof v === 'number' &&
                        !/index|instanceid|slot|handle|reactivityid/i.test(key)
                )
                .sort(([a], [b]) => (a < b ? -1 : 1));
            return JSON.stringify([
                obj.userData.mapEntityId,
                obj.userData.type,
                obj.position.toArray(),
                obj.quaternion.toArray(),
                obj.scale.toArray(),
                numbers,
            ]);
        })
        .sort();

/** The placement half of ring(): id, type, position, rotation, scale. */
const placements = (from: string[]) => from.map((s) => JSON.stringify(JSON.parse(s).slice(0, 5)));

const empty = counts();
function reset(): void {
    setActiveChunkStreamer(null);
    globalBackgroundProcessor.clear();
    for (const mesh of grass) mesh.count = 0;
    discoveryRegistrations = 0;
    delete window.__enterSpawnCount;
    location.search = '?seed=7';
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
        await fn();
        passed++;
        print(`  ✓ ${name}`);
    } catch (err) {
        console.error(`  ✗ ${name}\n`, err);
        process.exit(1);
    } finally {
        reset();
    }
}

await test('scope: ring for play, map for explore, nothing otherwise', () => {
    const scope = (path: string, extra = {}) =>
        preparationScopeFor(path as never, { memoryTier: 'high', ...extra });
    assert.equal(scope('play'), 'entities');
    assert.equal(scope('play', { outdoorSetBuilt: false }), 'map');
    assert.equal(scope('explore'), 'map');
    assert.equal(scope('lobby'), 'none');
    assert.equal(scope('core'), 'none');
    for (const memoryTier of ['low', 'critical']) {
        assert.equal(scope('play', { memoryTier }), 'none');
        assert.equal(scope('explore', { memoryTier }), 'none');
    }
    assert.equal(scope('play', { disabled: true }), 'none');
});

// The first plant of a type also builds the type's shared materials, and Three
// draws their UUIDs from Math.random(): its sway phase differs from later runs.
// Placement must not. So: placements of the very first run, then a reference
// with everything shared already built.
let firstPlacements: string[] = [];
await test('first run', async () => {
    await enter();
    firstPlacements = placements(ring());
});

// The reference every other route has to match.
let coldRing: string[] = [];
let coldCounts = empty;
let coldQueue = 0;
let coldDiscovery = 0;
await test('?no_prepare: Enter generates the whole ring', async () => {
    location.search = '?seed=7&no_prepare';
    assert.equal(prepareWorld('play', weather), null);
    await enter();
    coldRing = ring();
    assert.deepEqual(placements(coldRing), firstPlacements);
    coldCounts = counts();
    coldQueue = globalBackgroundProcessor.queueLength;
    coldDiscovery = discoveryRegistrations;
    assert.ok(coldRing.length > 50, `ring has ${coldRing.length} entities`);
    for (const [what, n] of Object.entries(coldCounts)) assert.ok(n > 0, `ring has ${what}`);
    assert.equal(window.__enterSpawnCount, window.__playSpawnCount);
    assert.ok(coldQueue > 0 && coldDiscovery > 0);
});

await test('disposing a generated ring leaves nothing but grass behind', () => {
    assert.deepEqual(counts(), empty);
});

const matchesCold = () => {
    assert.deepEqual(ring(), coldRing);
    assert.deepEqual(counts(), coldCounts);
    assert.equal(globalBackgroundProcessor.queueLength, coldQueue);
    assert.equal(discoveryRegistrations, coldDiscovery);
    assert.equal(isSpawnRingHeld(), false);
};

await test('prepared, then Enter: adopted, nothing spawned on Enter, same ring', async () => {
    const prep = prepareWorld('play', weather)!;
    assert.equal(prepareWorld('play', weather), prep, 'asking again keeps the one under way');
    assert.equal(await prep.ready, true);

    // Behind the start screen: entities exist, but the player is not in the world.
    assert.equal(ring().length, coldRing.length);
    assert.equal(isSpawnRingHeld(), true);
    assert.equal(discoveryRegistrations, 0, 'nothing discoverable yet');
    getActiveChunkStreamer()!.update({ x: 0, z: 0 });
    assert.equal(globalBackgroundProcessor.queueLength, 0, 'nothing streams yet');
    const attempted = getReport().attempted;

    await enter();
    assert.equal(window.__enterSpawnCount, 0);
    assert.equal(window.__worldPreparation!.status, 'adopted');
    assert.equal(getReport().attempted, attempted, 'the spawn report keeps the prepared ring');
    matchesCold();
});

await test('Enter before preparation finishes: waits for it, same ring', async () => {
    let release = () => {};
    holdFetch = new Promise((resolve) => (release = resolve));
    prepareWorld('play', weather);
    const entering = enter();
    holdFetch = null;
    release();
    await entering;
    assert.equal(window.__enterSpawnCount, window.__playSpawnCount);
    matchesCold();
});

/** Resolves once some, but not all, of the ring exists. */
async function untilPartlySpawned(): Promise<void> {
    for (let i = 0; i < 2000; i++) {
        if (animatedFoliage.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.ok(animatedFoliage.length > 0 && animatedFoliage.length < coldRing.length);
}

await test('cancelled halfway, then restarted: no leftovers, same ring', async () => {
    // Make every entity end its slice, so there is a halfway.
    const now = performance.now.bind(performance);
    let skew = 0;
    performance.now = () => now() + (skew += 20);
    try {
        const first = prepareWorld('play', weather)!;
        await untilPartlySpawned();
        first.cancel();
        assert.deepEqual(counts(), empty);
        assert.equal(getActiveChunkStreamer(), null);
        assert.equal(await first.ready, false);
        assert.deepEqual(counts(), empty, 'a cancelled run spawns nothing later');
        assert.equal(getReport().attempted, 0);
    } finally {
        performance.now = now;
    }
    const second = prepareWorld('play', weather)!;
    assert.equal(await second.ready, true);
    await enter();
    matchesCold();
});

await test('Play → Lobby → Play → Enter: no duplicates', async () => {
    await prepareWorld('play', weather)!.ready;
    assert.equal(prepareWorld('lobby', weather), null);
    assert.deepEqual(counts(), empty);
    await prepareWorld('play', weather)!.ready;
    await enter();
    matchesCold();
});

await test('Explore prepares the map only, and drops a Play ring', async () => {
    await prepareWorld('play', weather)!.ready;
    const prep = prepareWorld('explore', weather)!;
    assert.equal(prep.scope, 'map');
    assert.equal(await prep.ready, true);
    assert.deepEqual(counts(), empty);
});

await test('Enter on another path than the prepared one cancels it', async () => {
    prepareWorld('explore', weather);
    await enter('play');
    assert.equal(window.__worldPreparation!.status, 'cancelled');
    matchesCold();
});

await test('a failed preparation leaves Enter on the normal route', async () => {
    // The parsed map is cached by now: fail the ring instead of the fetch.
    const { ChunkStreamer } = await import('../src/world/chunk-streamer.ts');
    const original = ChunkStreamer.prototype.prepareSpawnRing;
    const warn = console.warn;
    console.warn = () => {};
    ChunkStreamer.prototype.prepareSpawnRing = async function (pacer) {
        await original.call(this, pacer);
        throw new Error('boom');
    };
    try {
        assert.equal(await prepareWorld('play', weather)!.ready, false);
    } finally {
        ChunkStreamer.prototype.prepareSpawnRing = original;
        console.warn = warn;
    }
    assert.equal(window.__worldPreparation!.status, 'failed');
    assert.deepEqual(counts(), empty);
    await enter();
    matchesCold();
});

await test('spawning the ring does not advance the shared random sequence', async () => {
    const { applyWorldSeed } = await import('../src/utils/seeded-random.ts');
    const drawAfter = async (work: () => Promise<unknown>) => {
        applyWorldSeed(1);
        applyWorldSeed(7);
        await work();
        return getSeededRandom();
    };
    const untouched = await drawAfter(async () => {});
    assert.equal(await drawAfter(() => prepareWorld('play', weather)!.ready), untouched);
    reset();
    assert.equal(await drawAfter(() => enter()), untouched);
});

await test('a failed map fetch is retried, not cached', async () => {
    const fresh = (await import(
        `../src/world/loaded-map.ts?fresh`
    )) as typeof import('../src/world/loaded-map.ts');
    failFetch = true;
    await assert.rejects(fresh.getLoadedMap());
    failFetch = false;
    assert.ok((await fresh.getLoadedMap()).entities.length > 0);
});

await test('generation tokens never repeat', () => {
    const tokens = Array.from({ length: 50 }, bumpWorldGenerationToken);
    assert.equal(new Set(tokens).size, tokens.length);
});

await test('render gate: ~2 fps while covered, every frame otherwise', async () => {
    const gate = new RenderGate();
    let draws = 0;
    let covering = true;
    const run = (from: number, to: number) => {
        const before = draws;
        for (let t = from; t < to; t += 16) gate.frame(t, () => draws++);
        return draws - before;
    };
    assert.equal(run(0, 160), 10);
    gate.throttle(() => covering);
    const covered = run(160, 2160);
    assert.ok(covered >= 3 && covered <= 5, `${covered} draws in 2 s`);
    covering = false;
    assert.equal(run(2160, 2320), 10, 'a dismissed loading screen uncovers a live canvas');
    covering = true;
    assert.equal(run(2320, 2480), 0);
    gate.release();
    assert.equal(run(2480, 2640), 10);
});

await test('render gate: slow frames are throttled by what they cost', async () => {
    const gate = new RenderGate();
    gate.throttle(() => true);
    // A drawn frame takes 2 s of loop time, a skipped one 16 ms.
    let drawing = 0;
    let now = 0;
    while (now < 60_000) {
        let drawn = false;
        gate.frame(now, () => (drawn = true));
        now += drawn ? 2000 : 16;
        if (drawn) drawing += 2000;
    }
    assert.ok(drawing > 0 && drawing <= 0.25 * now, `${drawing} of ${now} ms went to drawing`);
});

await test('render gate: nextFrame waits for a draw, but never forever', async () => {
    const gate = new RenderGate();
    await gate.nextFrame(); // the loop never ran (?freezeLoop=1)
    gate.frame(0, () => {});

    let done = false;
    const next = gate.nextFrame().then(() => (done = true));
    await Promise.resolve();
    assert.equal(done, false);
    assert.throws(() =>
        gate.frame(16, () => {
            throw new Error('device lost');
        })
    );
    await next; // a draw that throws still counts as the loop being alive
    await gate.nextFrame(); // stalled loop: times out
});

print(`\n✅ All ${passed} tests passed`);
process.exit(0);
