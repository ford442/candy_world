/**
 * triggerGrowth and animateFoliage, pinned while they are reworked for
 * allocation (growth limits read from a side cache instead of userData,
 * cached scratch views, the mushroom wobble path, the animationOffset read).
 *
 *   - triggerGrowth: frame-by-frame scales match a golden, and a batch of
 *     four or more plants (the size that would take the WASM batch, if
 *     wasmBatchGrowth were bound) gives the same scales as one plant per call
 *   - growth limits follow userData: preset limits (a copied userData) are
 *     used as they are, and a replaced userData is set up again
 *   - a mushroom without a noteBuffer keeps easing wobbleCurrent toward the
 *     minimum threshold (the JS fallback with an empty buffer), not unchanged
 *   - a mushroom with a noteBuffer takes the WASM smoothWobble path, also
 *     after the AS memory grows (a stale scratch view would feed it old data)
 *   - fallback animations that use animationOffset still see it
 *
 * Run: npm run test:frame-alloc-parity
 */
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as THREE from 'three';
import { CONFIG } from '../src/core/config.ts';
import { animateFoliage, triggerGrowth } from '../src/foliage/animation.ts';
import type { AudioData, FoliageObject } from '../src/foliage/types.ts';
import { asFree, asMalloc, asMemoryBuffer } from '../src/utils/native-memory.ts';
import { isWasmReady } from '../src/utils/wasm-loader.ts';

function plant(type: string, scale: number, userData: Record<string, unknown> = {}): FoliageObject {
    const p = new THREE.Object3D() as FoliageObject;
    p.scale.setScalar(scale);
    Object.assign(p.userData, { type }, userData);
    return p;
}

/** Six plants covering fresh setup, preset limits, a preset initialScale, and a userData swap. */
function growthSet(): FoliageObject[] {
    return [
        plant('mushroom', 1.0),
        plant('tree', 2.0),
        plant('flower', 0.8),
        // Copied userData: limits already set up, used as they are.
        plant('mushroom', 1.2, { _growthLimitsInit: true, maxScale: 1.25, minScale: 1.1 }),
        plant('tree', 1.5), // gets a fresh userData at frame 30
        plant('mushroom', 1.0, { initialScale: 0.5 }),
    ];
}

const intensityAt = (f: number) => (f < 50 ? 6 : f < 90 ? -9 : 2.5);

function scalesDigest(plants: FoliageObject[]): string {
    return plants.map((p) => `${p.scale.x},${p.scale.y},${p.scale.z}`).join(' ');
}

// Taken from main at 698b39b: scales every 10 frames, then the last frame.
const GROWTH_GOLDEN = `
9: 1.6000000000000005,1.6000000000000005,1.6000000000000005 2.6000000000000005,2.6000000000000005,2.6000000000000005 1.2000000000000002,1.2000000000000002,1.2000000000000002 1.25,1.25,1.25 2.1000000000000005,2.1000000000000005,2.1000000000000005 1.25,1.25,1.25
19: 2.200000000000001,2.200000000000001,2.200000000000001 3,3,3 1.2000000000000002,1.2000000000000002,1.2000000000000002 1.25,1.25,1.25 2.25,2.25,2.25 1.25,1.25,1.25
29: 2.5,2.5,2.5 3,3,3 1.2000000000000002,1.2000000000000002,1.2000000000000002 1.25,1.25,1.25 2.25,2.25,2.25 1.25,1.25,1.25
39: 2.5,2.5,2.5 3,3,3 1.2000000000000002,1.2000000000000002,1.2000000000000002 1.25,1.25,1.25 2.8500000000000005,2.8500000000000005,2.8500000000000005 1.25,1.25,1.25
49: 2.5,2.5,2.5 3,3,3 1.2000000000000002,1.2000000000000002,1.2000000000000002 1.25,1.25,1.25 3.375,3.375,3.375 1.25,1.25,1.25
59: 1.6000000000000003,1.6000000000000003,1.6000000000000003 2.1000000000000014,2.1000000000000014,2.1000000000000014 0.4,0.4,0.4 1.1,1.1,1.1 2.4750000000000014,2.4750000000000014,2.4750000000000014 0.3500000000000001,0.3500000000000001,0.3500000000000001
69: 0.7,0.7,0.7 1.2000000000000008,1.2000000000000008,1.2000000000000008 0.4,0.4,0.4 1.1,1.1,1.1 1.5750000000000017,1.5750000000000017,1.5750000000000017 0.25,0.25,0.25
79: 0.5,0.5,0.5 1,1,1 0.4,0.4,0.4 1.1,1.1,1.1 1.1250000000000013,1.1250000000000013,1.1250000000000013 0.25,0.25,0.25
89: 0.5,0.5,0.5 1,1,1 0.4,0.4,0.4 1.1,1.1,1.1 1.1250000000000013,1.1250000000000013,1.1250000000000013 0.25,0.25,0.25
99: 0.7500000000000002,0.7500000000000002,0.7500000000000002 1.2499999999999991,1.2499999999999991,1.2499999999999991 0.6500000000000002,0.6500000000000002,0.6500000000000002 1.2499999999999996,1.2499999999999996,1.2499999999999996 1.3750000000000004,1.3750000000000004,1.3750000000000004 0.5000000000000002,0.5000000000000002,0.5000000000000002
109: 1.0000000000000004,1.0000000000000004,1.0000000000000004 1.4999999999999982,1.4999999999999982,1.4999999999999982 0.9000000000000005,0.9000000000000005,0.9000000000000005 1.2499999999999996,1.2499999999999996,1.2499999999999996 1.6249999999999996,1.6249999999999996,1.6249999999999996 0.7500000000000004,0.7500000000000004,0.7500000000000004
119: 1.2499999999999996,1.2499999999999996,1.2499999999999996 1.7499999999999973,1.7499999999999973,1.7499999999999973 1.15,1.15,1.15 1.2499999999999996,1.2499999999999996,1.2499999999999996 1.8749999999999987,1.8749999999999987,1.8749999999999987 1.0000000000000007,1.0000000000000007,1.0000000000000007`.trim();

test('triggerGrowth: golden scales, and a batch matches one plant per call', () => {
    const batch = growthSet();
    const single = growthSet();
    const lines: string[] = [];
    for (let f = 0; f < 120; f++) {
        if (f === 30) {
            batch[4].userData = { type: 'tree' } as FoliageObject['userData'];
            single[4].userData = { type: 'tree' } as FoliageObject['userData'];
        }
        triggerGrowth(batch, intensityAt(f));
        for (const p of single) triggerGrowth([p], intensityAt(f));
        assert.strictEqual(scalesDigest(batch), scalesDigest(single), `frame ${f}`);
        if (f % 10 === 9 || f === 119) lines.push(`${f}: ${scalesDigest(batch)}`);
    }
    assert.deepStrictEqual(lines, GROWTH_GOLDEN.split('\n'));
    // The limits still land in userData for anything else that reads them.
    assert.strictEqual(batch[0].userData.maxScale, 2.5);
    assert.strictEqual(batch[0].userData.minScale, 0.5);
    assert.strictEqual(batch[4].userData.initialScale !== undefined, true);
});

const day = { kickTrigger: 0, grooveAmount: 0, beatPhase: 0, channelData: [] } as unknown as AudioData;

test('a mushroom without a noteBuffer eases wobbleCurrent toward the minimum threshold', () => {
    const cfg = CONFIG.reactivity?.mushroom ?? {};
    const floor = cfg.minThreshold ?? 0.01;
    const rate = Math.min(0.25, (cfg.smoothingRate || 8) * 0.02);
    const m = plant('mushroom', 1);
    m.userData.wobbleCurrent = 0.3;
    let expected = 0.3;
    for (let i = 0; i < 12; i++) {
        animateFoliage(m, i * 0.016, day, true);
        // median([]) = 0, so the target is the minThreshold floor.
        expected = THREE.MathUtils.lerp(expected, floor, rate);
        assert.strictEqual(m.userData.wobbleCurrent, expected, `call ${i}`);
    }
});

// Taken from main at 698b39b.
const WOBBLE_GOLDEN =
    '0.08160000294446945,0.15014401078224182,0.20772098004817963,0.2560856342315674,0.2967119514942169,0.33083805441856384 | 0.024000000208616257,0.04416000097990036,0.06109440326690674,0.07531929761171341,0.08726821094751358,0.0973052978515625';

function wobbleRun(notes: number[]): number[] {
    const m = plant('mushroom', 1, { noteBuffer: notes });
    const out: number[] = [];
    for (let i = 0; i < 6; i++) {
        animateFoliage(m, i * 0.016, day, true);
        out.push(m.userData.wobbleCurrent as number);
    }
    return out;
}

test('a mushroom with a noteBuffer takes the WASM wobble path, before and after AS memory grows', () => {
    assert.ok(isWasmReady(), 'AS module loaded (tests/support/register-wasm-hooks.mjs)');
    const a = wobbleRun([0.9, 0.8, 0.7, 0.95]);
    const b = wobbleRun([0.2, 0.3]);
    const got = `${a.join(',')} | ${b.join(',')}`;
    assert.strictEqual(got, WOBBLE_GOLDEN);

    // Grow AS memory: the old buffer is detached. A scratch view kept from
    // before would write the notes nowhere, and smoothWobble would read
    // whatever the block held last (a's notes), so b would come out wrong.
    wobbleRun([0.9, 0.8, 0.7, 0.95]);
    const before = asMemoryBuffer();
    const ptr = asMalloc(6 << 20);
    assert.ok(ptr, 'malloc for growth');
    assert.notStrictEqual(asMemoryBuffer(), before, 'AS memory grew');
    try {
        assert.deepStrictEqual(wobbleRun([0.2, 0.3]), b);
    } finally {
        asFree(ptr);
    }
});

// Taken from main at 698b39b: rotation and position after each fallback animation.
const OFFSET_GOLDEN = `
vineSway deep=false: 0,0,0 -0.025234318560387346,0,-0.3404958039570266
vineSway deep=true: 0,0,0 0.004498457802466274,0,0.008996915604932548
spin deep=false: 0,0,0 0,0.0225,0
spin deep=true: 0,0,0 0.004498457802466274,0,0.008996915604932548
glowPulse deep=false: 0,0.04941133511386082,0 0,0,0
glowPulse deep=true: 0,0,0 0.004498457802466274,0,0.008996915604932548
retriggerPulse deep=false: 0,0,0 0,0,-0.0034970610392690647
retriggerPulse deep=true: 0,0,0 0.004498457802466274,0,0.008996915604932548`.trim();

test('fallback animations still use animationOffset', () => {
    const night = { kickTrigger: 0.5, grooveAmount: 0.25, beatPhase: 0.125, channelData: [] } as unknown as AudioData;
    const lines: string[] = [];
    for (const type of ['vineSway', 'spin', 'glowPulse', 'retriggerPulse']) {
        for (const [isDay, deep] of [
            [false, false],
            [false, true],
        ] as const) {
            const o = plant('fern', 1, { animationType: type, animationOffset: 1.3 });
            animateFoliage(o, 2.75, night, isDay, deep);
            const p = o.position;
            const r = o.rotation;
            lines.push(`${type} deep=${deep}: ${p.x},${p.y},${p.z} ${r.x},${r.y},${r.z}`);
        }
    }
    assert.deepStrictEqual(lines, OFFSET_GOLDEN.split('\n'));
    // The offset moves the result: the same object without it lands elsewhere.
    const withOffset = plant('fern', 1, { animationType: 'vineSway', animationOffset: 1.3 });
    const without = plant('fern', 1, { animationType: 'vineSway' });
    animateFoliage(withOffset, 2.75, night, false);
    animateFoliage(without, 2.75, night, false);
    assert.notStrictEqual(withOffset.rotation.z, without.rotation.z);
});
