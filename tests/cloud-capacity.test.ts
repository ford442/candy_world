// The cloud pools must hold every cloud a normal world spawns: boot used to
// fill each pool with the first ~20 clouds and drop the rest.
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CONFIG } from '../src/core/config.ts';
import {
    CloudBatcher,
    PLANNED_SKY_CLOUDS,
    PLANNED_WALKABLE_CLOUDS,
} from '../src/foliage/cloud-batcher.ts';
import { createCloud } from '../src/foliage/clouds.ts';
import { generateCloudLayer } from '../src/foliage/procedural-sky.ts';
import { CLOUD_ARCHIPELAGO, SKY_ISLANDS } from '../src/world/generation-utils.ts';
import { worldExtentForPath } from '../src/world/world-extent.ts';

const MAX_UNIFORM_MATRICES = 65536 / 64;

/** Binomial mean + 3 sigma: extras are seeded, so real counts sit well inside. */
function likelyMax(n: number, p: number): number {
    return Math.ceil(n * p + 3 * Math.sqrt(n * p * (1 - p)));
}
// populateProceduralExtras: 0.2 of extras are clouds, 0.35 of those walkable.
const extras = CONFIG.world.population.proceduralExtras;
const walkableExtras = likelyMax(extras, 0.2 * 0.35);
const cosmeticExtras = likelyMax(extras, 0.2 * 0.65);

function fill(batcher: CloudBatcher, clouds: number, tier: number): void {
    for (let i = 0; i < clouds; i++) {
        const cloud = createCloud({ tier });
        cloud.userData.isWalkable = tier === 1;
        // register() directly: platform registration is not under test
        assert.notEqual(batcher.register(cloud), -1, `cloud ${i} dropped`);
    }
}

test('walkable pool holds the whole map, stairs, ring and extras', () => {
    const map = JSON.parse(readFileSync(new URL('../assets/map.json', import.meta.url), 'utf8'));
    const mapClouds = (map.entities ?? map).filter((e: { type: string }) => e.type === 'cloud');
    assert.ok(mapClouds.length > 0);
    const demand =
        mapClouds.length +
        CLOUD_ARCHIPELAGO.platforms +
        SKY_ISLANDS.cloudRingCount +
        walkableExtras;
    assert.ok(demand <= PLANNED_WALKABLE_CLOUDS, `demand ${demand} exceeds the plan`);

    const b = CloudBatcher.getWalkableInstance();
    fill(b, PLANNED_WALKABLE_CLOUDS, 1);
    assert.equal(b.dropped, 0);
    assert.ok(b.mesh!.instanceMatrix.count <= MAX_UNIFORM_MATRICES);
    // Evenly shared: nobody is starved to feed the first clouds.
    const counts = b.clouds.map((c) => c.userData.batchCount as number);
    assert.ok(Math.min(...counts) >= 5, `thinnest cloud has ${Math.min(...counts)} puffs`);
    b.dispose();
});

test('sky pool holds the background layer and cosmetic extras', () => {
    const b = CloudBatcher.getInstance();
    const candidates = worldExtentForPath('explore').skyCloudCount;
    const sky = generateCloudLayer(null as never, candidates);
    assert.equal(b.clouds.length, sky.length);
    fill(b, cosmeticExtras, 2);
    // The noise threshold culls sky candidates (97-135 of 150 pass over 5,000 rolls).
    assert.ok(135 + cosmeticExtras <= PLANNED_SKY_CLOUDS);
    fill(b, PLANNED_SKY_CLOUDS - b.clouds.length, 2);
    assert.equal(b.dropped, 0);
    assert.ok(b.mesh!.instanceMatrix.count <= MAX_UNIFORM_MATRICES);
    b.dispose();
});

test('the smallest pool still fits every planned cloud', () => {
    const planned = 50;
    const b = new CloudBatcher(planned * 3, planned);
    fill(b, planned, 2);
    assert.equal(b.dropped, 0);
    const warn = console.warn;
    console.warn = () => {};
    try {
        assert.equal(b.register(createCloud({ tier: 2 })), -1);
    } finally {
        console.warn = warn;
        b.dispose();
    }
});
