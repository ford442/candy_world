/**
 * FaunaSystem.update writes the same instance matrices for a fixed input.
 *
 * update() is a per-critter loop over the boids buffer that is reworked for
 * allocation (the ground-normal sampler now takes buffer indices, not x/z), so
 * this pins its output: a fixed baked-normal grid that covers part of the
 * world (critters off it take the finite-difference fallback), the default
 * seeded population, 40 frames, and a digest of every species mesh's live
 * instance matrices after each frame, compared with a golden taken before the
 * change. A digest per frame, not the final state, so a difference shows on
 * the frame it starts.
 *
 * Also checks the sampler itself: reading (x, z) from an array gives the same
 * normal as passing them, from Float32 and Float64 sources.
 *
 * Run: npm run test:frame-alloc-parity
 */
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as THREE from 'three';
import { FaunaBatcher } from '../src/foliage/fauna-batcher.ts';
import { FaunaSystem } from '../src/systems/fauna/fauna-system.ts';
import {
    registerGroundNormalData,
    sampleBakedGroundNormalAt,
    sampleBakedGroundNormalInto,
} from '../src/systems/ground-system.ts';

const GRID_SIZE = 160; // covers |x|, |z| <= 80; the population spreads wider
const GRID_RES = 32;

function bakeNormals(): Float32Array {
    const row = GRID_RES + 1;
    const n = new Float32Array(row * row * 3);
    for (let j = 0; j < row; j++) {
        for (let i = 0; i < row; i++) {
            const k = (j * row + i) * 3;
            n[k] = Math.sin(i * 0.37) * 0.3;
            n[k + 1] = 1;
            n[k + 2] = Math.cos(j * 0.23) * 0.25;
        }
    }
    return n;
}

/** FNV-1a over the raw float bits of every live instance matrix. */
function digestMatrices(): string {
    let h = 0x811c9dc5;
    for (const mesh of FaunaBatcher.getInstance().getMeshes()) {
        const a = mesh.instanceMatrix.array as Float32Array;
        const bits = new Uint32Array(a.buffer, a.byteOffset, mesh.count * 16);
        for (let i = 0; i < bits.length; i++) {
            h ^= bits[i];
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        h ^= mesh.count;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

// Taken from main at 698b39b, before update() passed buffer indices.
const GOLDEN =
    '5c15a90e d1a771b4 86274bd2 593d1979 ba3c253c 633caf63 24a9de76 97083bbd 8e4befe9 017cd65c dab78961 57ff07ac eaa56d39 f4b81b27 c6835385 26fd0726 21f66490 16857e56 5a57f521 67f5bab0 064c58c8 4d0c0024 dc025ba3 0350d3fc 1d6021fb a29925d1 30c981e7 1b30b432 a628d4a8 bc79f090 35441e93 e2b0fe79 b8c20192 d16de00c 78b21820 84999fc7 32096750 42a14fdb 3cd691fd b20bbbd0';

test('update writes the golden instance matrices, frame by frame', () => {
    registerGroundNormalData(bakeNormals(), GRID_SIZE, GRID_RES);
    const fauna = FaunaSystem.getInstance();
    fauna.init();
    assert.ok(fauna.count > 0, 'the default population spawns');

    const digests: string[] = [];
    for (let f = 0; f < 40; f++) {
        fauna.update(1 / 60, f / 60);
        digests.push(digestMatrices());
    }
    fauna.dispose();
    assert.deepStrictEqual(digests, GOLDEN.split(' '));
});

test('sampling from an array matches sampling from coordinates', () => {
    registerGroundNormalData(bakeNormals(), GRID_SIZE, GRID_RES);
    const viaXZ = new THREE.Vector3();
    const viaArray = new THREE.Vector3();
    const f32 = new Float32Array(8);
    const f64 = new Float64Array(8);
    let inside = 0;
    for (let k = 0; k < 400; k++) {
        // Some points fall off the grid: both forms must refuse those alike.
        const x = Math.fround(Math.sin(k * 1.7) * 95);
        const z = Math.fround(Math.cos(k * 0.9) * 95);
        f32[3] = x;
        f32[5] = z;
        f64[3] = x;
        f64[5] = z;
        viaXZ.set(9, 9, 9);
        const hit = sampleBakedGroundNormalInto(x, z, viaXZ);
        for (const src of [f32, f64]) {
            viaArray.set(9, 9, 9);
            assert.strictEqual(sampleBakedGroundNormalAt(src, 3, 5, viaArray), hit, `(${x}, ${z})`);
            assert.deepStrictEqual(viaArray.toArray(), viaXZ.toArray(), `(${x}, ${z})`);
        }
        if (hit) inside++;
    }
    assert.ok(inside > 50 && inside < 400, `both on- and off-grid points sampled (${inside} on)`);
});
