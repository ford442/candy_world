// Impact particles, dandelion seeds, the sparkle trail and the harmony orbs used
// to be spawned by a compute pass, which WebGL2 does not run, so they never
// showed there (#2255). Their spawn data now comes from the CPU: this checks it
// reaches the attributes, and that no material reads a storage buffer.
//
// Run: npm run test:webgl2-effects

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMaterial } from './support/node-material-build.mjs';

const THREE = await import('three');
const { uTime } = await import('../src/foliage/material-core.ts');
const { SpawnRing } = await import('../src/foliage/spawn-ring.ts');
const { createImpactSystem, spawnImpact } = await import('../src/foliage/impacts.ts');
const { createDandelionSeedSystem, spawnDandelionExplosion } =
    await import('../src/foliage/dandelion-seeds.ts');
const { createSparkleTrail, updateSparkleTrail } = await import('../src/foliage/sparkle-trail.ts');
const { harmonyOrbSystem: orbs } = await import('../src/foliage/aurora.ts');

const impacts = createImpactSystem();
const seeds = createDandelionSeedSystem();
const trail = createSparkleTrail();

/** Slots whose birth time (component `at` of `name`) is `time`. */
function bornAt(object, name, at, time) {
    const { array, itemSize, count } = object.geometry.getAttribute(name);
    return [...Array(count).keys()].filter((i) => array[i * itemSize + at] === time);
}

const near = (attribute, slot, p, reach) =>
    Math.hypot(attribute.getX(slot) - p.x, attribute.getY(slot) - p.y, attribute.getZ(slot) - p.z) <
    reach;

for (const [name, object] of Object.entries({ impacts, seeds, trail, orbs: orbs.mesh })) {
    for (const forceWebGL of [true, false]) {
        test(`${name}: ${forceWebGL ? 'GLSL' : 'WGSL'} reads no storage buffer`, () => {
            const { envMap } = object.material;
            object.material.envMap = null; // prefiltering it needs a real GPU
            const builder = buildMaterial(object, { forceWebGL });
            object.material.envMap = envMap;
            assert.match(builder.vertexShader, forceWebGL ? /#version 300 es/ : /@vertex/);
            assert.equal([...builder.nodes].filter((n) => n.isStorageBufferNode).length, 0);
        });
    }
}

test('a spawn ring wraps, and uploads both ends', () => {
    const attribute = new THREE.BufferAttribute(new Float32Array(20), 2);
    const ring = new SpawnRing(10, [attribute]);
    assert.equal(ring.claim(8), 0);
    attribute.clearUpdateRanges(); // what the renderer does after an upload
    const { version } = attribute;
    assert.equal(ring.claim(5), 8);
    assert.deepEqual(attribute.updateRanges, [
        { start: 16, count: 4 },
        { start: 0, count: 6 },
    ]);
    assert.ok(attribute.version > version);
    assert.equal(ring.claim(1), 3);
});

test('an impact writes its particles', () => {
    uTime.value = 12;
    const at = { x: 3, y: 4, z: 5 };
    const { version } = impacts.geometry.getAttribute('aSpawn');
    spawnImpact(at, 'berry', 0xff8000);
    const spawn = impacts.geometry.getAttribute('aSpawn');
    const velocity = impacts.geometry.getAttribute('aVelocity');
    const tint = impacts.geometry.getAttribute('aTint');
    const born = bornAt(impacts, 'aSpawn', 3, 12);
    assert.equal(born.length, 15);
    assert.ok(spawn.version > version, 'uploaded');
    for (const slot of born) {
        assert.ok(near(spawn, slot, at, 0.5));
        assert.ok(velocity.getW(slot) >= 0.5 && velocity.getW(slot) <= 1);
        assert.ok(tint.getX(slot) === 1 && tint.getZ(slot) === 0 && tint.getW(slot) >= 0.5);
    }
});

test('every impact type has a visible colour of its own', () => {
    const types =
        'jump land dash berry snare mist rain spore trail muzzle splash magic explosion'.split(' ');
    const tint = impacts.geometry.getAttribute('aTint');
    types.forEach((type, i) => {
        uTime.value = 100 + i;
        spawnImpact({ x: 0, y: 0, z: 0 }, type);
        const born = bornAt(impacts, 'aSpawn', 3, 100 + i);
        assert.ok(born.length > 0, type);
        for (const slot of born) {
            const rgb = [tint.getX(slot), tint.getY(slot), tint.getZ(slot)];
            assert.ok(Math.min(...rgb) >= 0 && Math.max(...rgb) > 0.5, `${type}: ${rgb}`);
        }
    });
});

test('a muzzle flash follows its direction', () => {
    uTime.value = 200;
    spawnImpact({ x: 0, y: 0, z: 0 }, 'muzzle', undefined, { x: 0, y: 0, z: -1 });
    const velocity = impacts.geometry.getAttribute('aVelocity');
    const born = bornAt(impacts, 'aSpawn', 3, 200);
    assert.equal(born.length, 5);
    for (const slot of born) assert.ok(velocity.getZ(slot) <= -9);
});

test('a dandelion burst writes its seeds', () => {
    uTime.value = 12;
    const at = new THREE.Vector3(1, 2, 3);
    spawnDandelionExplosion(at, 24);
    const born = bornAt(seeds, 'aSpawn', 3, 12);
    assert.equal(born.length, 24);
    const velocity = seeds.geometry.getAttribute('aVelocity');
    for (const slot of born) {
        assert.ok(near(seeds.geometry.getAttribute('aSpawn'), slot, at, 0.21));
        assert.ok(velocity.getW(slot) >= 4 && velocity.getW(slot) <= 8);
    }
});

test('the trail follows a moving player, on the shader clock', () => {
    const at = new THREE.Vector3(10, 0, 10);
    uTime.value = 500; // includes the time-of-day offset
    updateSparkleTrail(trail, at, new THREE.Vector3(0.1, 0, 0));
    assert.equal(bornAt(trail, 'state', 0, 500).length, 0, 'none while standing');
    updateSparkleTrail(trail, at, new THREE.Vector3(9, 0, 0));
    const born = bornAt(trail, 'state', 0, 500);
    assert.equal(born.length, 6);
    for (const slot of born) {
        assert.ok(near(trail.geometry.getAttribute('position'), slot, at, 0.7));
        assert.equal(trail.geometry.getAttribute('state').getZ(slot), 9);
    }
});

test('an orb falls, is drawn, and can be taken', () => {
    const player = new THREE.Vector3(0, 0, 0);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const place = () => {
        orbs.mesh.getMatrixAt(0, matrix);
        return position.setFromMatrixPosition(matrix).y;
    };
    assert.equal(orbs.mesh.visible, false, 'nothing to draw yet');

    orbs.spawnOrb(player);
    orbs.update(1 / 60, null, player);
    assert.equal(orbs.mesh.visible, true);
    assert.equal(orbs.mesh.count, 1);
    const { version } = orbs.mesh.instanceMatrix;
    const before = place();
    for (let i = 0; i < 60; i++) orbs.update(1 / 60, null, player);
    assert.ok(orbs.mesh.instanceMatrix.version > version, 'uploaded');
    assert.ok(place() < before - 4, 'falls');
    assert.equal(matrix.elements[0], 1, 'full size after a second');
    assert.equal(place(), Math.fround(orbs.orbs[0].position.y), 'drawn where it is collected');

    orbs.removeOrb(0);
    orbs.update(1 / 60, null, player);
    assert.equal(orbs.orbs[0].active, false);
    assert.equal(orbs.mesh.visible, false);
});

test('an orb burns out', () => {
    const player = new THREE.Vector3(0, 0, 0);
    orbs.spawnOrb(player);
    for (let i = 0; i < 21; i++) orbs.update(1, null, player);
    assert.equal(orbs.mesh.visible, false);
});
