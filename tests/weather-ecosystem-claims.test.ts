/**
 * Cloud → mushroom claims in EcosystemManager.updateEcosystem, frame by frame.
 *
 * The claim bookkeeping is per-frame state that is easy to get subtly wrong
 * when it is reworked for allocation (a cleared Set became a frame stamp), so
 * this drives the real updateEcosystem with real foliageClouds and records,
 * every frame, which mushroom each cloud targets, which tracked slots have
 * turned giant, and where every cloud is. The whole trace is compared with a golden taken from
 * the Set implementation, and the rules are also checked one by one:
 *   - no mushroom is targeted by two clouds that both claimed it in one scan
 *   - a cloud never takes a mushroom another cloud already holds
 *   - a falling cloud drops its target, and that mushroom becomes free only
 *     on the next frame (its lock was registered before the loop)
 *   - a giant transform hands the cloud the new giant and lifts it; the new
 *     giant is unclaimed for the rest of that frame (existing behaviour), so
 *     a cloud scanned later in the frame can take it too
 * Giants are named G0, G1, ... in the order they appear: C3 and C1 soak M2
 * and M1 into giants of their own later in the run.
 *
 * Run: npm run test:frame-alloc-parity
 */
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as THREE from 'three';
import { EcosystemManager } from '../src/systems/weather/weather-ecosystem.ts';
import type { WeatherSystem } from '../src/systems/weather/weather.ts';
import type { FoliageObject } from '../src/foliage/types.ts';
import { entities, foliageClouds } from '../src/world/state.ts';

const DT = 0.1;
const FRAMES = 40;
const FALL_FRAME = 5;

interface World {
    manager: EcosystemManager;
    scene: THREE.Scene;
    tracked: FoliageObject[];
    clouds: FoliageObject[];
    names: Map<THREE.Object3D, string>;
    ids: string[];
}

function makeMushroom(name: string, x: number, z: number, scene: THREE.Scene, names: Map<THREE.Object3D, string>) {
    const m = new THREE.Group() as unknown as FoliageObject;
    m.position.set(x, 0, z);
    m.userData.type = 'mushroom';
    m.userData.size = 'regular';
    m.userData.colorIndex = 0;
    m.userData.noteIndex = 0;
    scene.add(m);
    names.set(m, name);
    return m;
}

function makeCloud(x: number, y: number, z: number) {
    const c = new THREE.Group() as unknown as FoliageObject;
    c.position.set(x, y, z);
    c.userData.type = 'cloud';
    c.userData.isFalling = false;
    c.userData.targetMushroom = null;
    return c;
}

function buildWorld(): World {
    const scene = new THREE.Scene();
    const names = new Map<THREE.Object3D, string>();
    const m0 = makeMushroom('M0', 0, 0, scene, names);
    const m1 = makeMushroom('M1', 10, 0, scene, names);
    const m2 = makeMushroom('M2', 30, 0, scene, names);
    const m3 = makeMushroom('M3', 200, 0, scene, names); // out of every cloud's 50 m scan
    const tracked = [m0, m1, m2, m3];

    const clouds = [
        makeCloud(2, 20, 0), // C0: nearest M0, directly over it: soaks it into a giant
        makeCloud(1, 20, 0), // C1: even nearer M0, but C0 scans first; takes M1
        makeCloud(25, 20, 0), // C2: holds M2 from the start, falls at FALL_FRAME
        makeCloud(29, 20, 0), // C3: wants M2, held by C2; gets it the frame after C2 falls
        makeCloud(0, 20, 45), // C4: only in range of M0's spot; picks up the new giant
    ];
    clouds[2].userData.targetMushroom = m2;
    const ids = clouds.map((c) => entities.spawn('foliageCloud', c));

    const weather = { scene, trackedMushrooms: tracked, mushroomPool: [] } as unknown as WeatherSystem;
    return { manager: new EcosystemManager(weather), scene, tracked, clouds, names, ids };
}

function nameOf(w: World, m: THREE.Object3D | null | undefined): string {
    if (!m) return '-';
    if (!w.names.has(m)) {
        assert.strictEqual(m.userData.size, 'giant', 'an unknown target must be the new giant');
        let giants = 0;
        for (const n of w.names.values()) if (n.startsWith('G')) giants++;
        w.names.set(m, `G${giants}`);
    }
    return w.names.get(m)!;
}

/**
 * One line per frame: each cloud's target, the tracked mushroom slots (a
 * slot turns Gn on the frame its wetness crosses the threshold, which pins
 * the wetness accumulation without reading where it is stored), and every
 * cloud's position.
 */
function runTrace(): { trace: string[]; world: World } {
    const w = buildWorld();
    const trace: string[] = [];
    try {
        assert.strictEqual(foliageClouds.length, w.clouds.length, 'the test owns every foliage cloud');
        for (let f = 0; f < FRAMES; f++) {
            if (f === FALL_FRAME) w.clouds[2].userData.isFalling = true;
            const heldBefore = new Map<THREE.Object3D, number>();
            for (let i = 0; i < w.clouds.length; i++) {
                const t = w.clouds[i].userData.targetMushroom;
                if (t) heldBefore.set(t, i);
            }

            w.manager.updateEcosystem(DT);

            const targets = w.clouds.map((c) => c.userData.targetMushroom as THREE.Object3D | null);
            // A cloud that had no target and got one this frame must not have
            // taken a mushroom another cloud held before the frame.
            for (let i = 0; i < targets.length; i++) {
                const t = targets[i];
                if (!t) continue;
                const holder = heldBefore.get(t);
                if (holder !== undefined && holder !== i && targets[holder] === t) {
                    // Two clouds on one mushroom is only allowed for the giant
                    // that appeared mid-frame (see the giant test below).
                    assert.match(nameOf(w, t), /^G\d$/, `frame ${f}: C${i} took ${nameOf(w, t)} held by C${holder}`);
                }
            }
            // Falling clouds hold nothing.
            w.clouds.forEach((c, i) => {
                if (c.userData.isFalling) assert.strictEqual(c.userData.targetMushroom, null, `frame ${f}: falling C${i} kept its target`);
            });

            const at = w.clouds.map((c) => `${c.position.x.toFixed(4)},${c.position.y.toFixed(4)},${c.position.z.toFixed(4)}`).join(' ');
            trace.push(`${f}: ${targets.map((t) => nameOf(w, t)).join(' ')} | ${w.tracked.map((m) => nameOf(w, m)).join(' ')} | ${at}`);
        }
    } finally {
        for (const id of w.ids) entities.despawn(id);
    }
    return { trace, world: w };
}

// Taken from the Set-based claim tracking (main at 698b39b) before it was
// replaced by a frame stamp.
const GOLDEN = `
0: M0 M1 M2 - - | M0 M1 M2 M3 | 1.6000,20.0000,0.0000 1.4000,20.0000,0.0000 25.4000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
1: M0 M1 M2 - - | M0 M1 M2 M3 | 1.2000,20.0000,0.0000 1.8000,20.0000,0.0000 25.8000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
2: M0 M1 M2 - - | M0 M1 M2 M3 | 0.8000,20.0000,0.0000 2.2000,20.0000,0.0000 26.2000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
3: M0 M1 M2 - - | M0 M1 M2 M3 | 0.6400,20.0000,0.0000 2.6000,20.0000,0.0000 26.6000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
4: M0 M1 M2 - - | M0 M1 M2 M3 | 0.5120,20.0000,0.0000 3.0000,20.0000,0.0000 27.0000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
5: M0 M1 - - - | M0 M1 M2 M3 | 0.4096,20.0000,0.0000 3.4000,20.0000,0.0000 27.0000,20.0000,0.0000 29.0000,20.0000,0.0000 0.0000,20.0000,45.0000
6: M0 M1 - M2 - | M0 M1 M2 M3 | 0.3277,20.0000,0.0000 3.8000,20.0000,0.0000 27.0000,20.0000,0.0000 29.2000,20.0000,0.0000 0.0000,20.0000,45.0000
7: M0 M1 - M2 - | M0 M1 M2 M3 | 0.2621,20.0000,0.0000 4.2000,20.0000,0.0000 27.0000,20.0000,0.0000 29.3600,20.0000,0.0000 0.0000,20.0000,45.0000
8: M0 M1 - M2 - | M0 M1 M2 M3 | 0.2097,20.0000,0.0000 4.6000,20.0000,0.0000 27.0000,20.0000,0.0000 29.4880,20.0000,0.0000 0.0000,20.0000,45.0000
9: M0 M1 - M2 - | M0 M1 M2 M3 | 0.1678,20.0000,0.0000 5.0000,20.0000,0.0000 27.0000,20.0000,0.0000 29.5904,20.0000,0.0000 0.0000,20.0000,45.0000
10: M0 M1 - M2 - | M0 M1 M2 M3 | 0.1342,20.0000,0.0000 5.4000,20.0000,0.0000 27.0000,20.0000,0.0000 29.6723,20.0000,0.0000 0.0000,20.0000,45.0000
11: M0 M1 - M2 - | M0 M1 M2 M3 | 0.1074,20.0000,0.0000 5.8000,20.0000,0.0000 27.0000,20.0000,0.0000 29.7379,20.0000,0.0000 0.0000,20.0000,45.0000
12: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0859,20.0000,0.0000 6.2000,20.0000,0.0000 27.0000,20.0000,0.0000 29.7903,20.0000,0.0000 0.0000,20.0000,45.0000
13: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0687,20.0000,0.0000 6.6000,20.0000,0.0000 27.0000,20.0000,0.0000 29.8322,20.0000,0.0000 0.0000,20.0000,45.0000
14: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0550,20.0000,0.0000 7.0000,20.0000,0.0000 27.0000,20.0000,0.0000 29.8658,20.0000,0.0000 0.0000,20.0000,45.0000
15: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0440,20.0000,0.0000 7.4000,20.0000,0.0000 27.0000,20.0000,0.0000 29.8926,20.0000,0.0000 0.0000,20.0000,45.0000
16: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0352,20.0000,0.0000 7.8000,20.0000,0.0000 27.0000,20.0000,0.0000 29.9141,20.0000,0.0000 0.0000,20.0000,45.0000
17: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0281,20.0000,0.0000 8.2000,20.0000,0.0000 27.0000,20.0000,0.0000 29.9313,20.0000,0.0000 0.0000,20.0000,45.0000
18: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0225,20.0000,0.0000 8.6000,20.0000,0.0000 27.0000,20.0000,0.0000 29.9450,20.0000,0.0000 0.0000,20.0000,45.0000
19: M0 M1 - M2 - | M0 M1 M2 M3 | 0.0180,20.0000,0.0000 9.0000,20.0000,0.0000 27.0000,20.0000,0.0000 29.9560,20.0000,0.0000 0.0000,20.0000,45.0000
20: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0144,25.0000,0.0000 9.2000,20.0000,0.0000 27.0000,20.0000,0.0000 29.9648,20.0000,0.0000 0.0000,20.0000,44.6000
21: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0115,25.0000,0.0000 9.3600,20.0000,0.0000 27.0000,20.0000,0.0000 29.9719,20.0000,0.0000 0.0000,20.0000,44.2000
22: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0092,25.0000,0.0000 9.4880,20.0000,0.0000 27.0000,20.0000,0.0000 29.9775,20.0000,0.0000 0.0000,20.0000,43.8000
23: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0074,25.0000,0.0000 9.5904,20.0000,0.0000 27.0000,20.0000,0.0000 29.9820,20.0000,0.0000 0.0000,20.0000,43.4000
24: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0059,25.0000,0.0000 9.6723,20.0000,0.0000 27.0000,20.0000,0.0000 29.9856,20.0000,0.0000 0.0000,20.0000,43.0000
25: G0 M1 - M2 G0 | G0 M1 M2 M3 | 0.0047,25.0000,0.0000 9.7379,20.0000,0.0000 27.0000,20.0000,0.0000 29.9885,20.0000,0.0000 0.0000,20.0000,42.6000
26: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0038,25.0000,0.0000 9.7903,20.0000,0.0000 27.0000,20.0000,0.0000 29.9908,25.0000,0.0000 0.0000,20.0000,42.2000
27: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0030,25.0000,0.0000 9.8322,20.0000,0.0000 27.0000,20.0000,0.0000 29.9926,25.0000,0.0000 0.0000,20.0000,41.8000
28: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0024,25.0000,0.0000 9.8658,20.0000,0.0000 27.0000,20.0000,0.0000 29.9941,25.0000,0.0000 0.0000,20.0000,41.4000
29: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0019,25.0000,0.0000 9.8926,20.0000,0.0000 27.0000,20.0000,0.0000 29.9953,25.0000,0.0000 0.0000,20.0000,41.0000
30: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0015,25.0000,0.0000 9.9141,20.0000,0.0000 27.0000,20.0000,0.0000 29.9962,25.0000,0.0000 0.0000,20.0000,40.6000
31: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0012,25.0000,0.0000 9.9313,20.0000,0.0000 27.0000,20.0000,0.0000 29.9970,25.0000,0.0000 0.0000,20.0000,40.2000
32: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0010,25.0000,0.0000 9.9450,20.0000,0.0000 27.0000,20.0000,0.0000 29.9976,25.0000,0.0000 0.0000,20.0000,39.8000
33: G0 M1 - G1 G0 | G0 M1 G1 M3 | 0.0008,25.0000,0.0000 9.9560,20.0000,0.0000 27.0000,20.0000,0.0000 29.9981,25.0000,0.0000 0.0000,20.0000,39.4000
34: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0006,25.0000,0.0000 9.9648,25.0000,0.0000 27.0000,20.0000,0.0000 29.9985,25.0000,0.0000 0.0000,20.0000,39.0000
35: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0005,25.0000,0.0000 9.9719,25.0000,0.0000 27.0000,20.0000,0.0000 29.9988,25.0000,0.0000 0.0000,20.0000,38.6000
36: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0004,25.0000,0.0000 9.9775,25.0000,0.0000 27.0000,20.0000,0.0000 29.9990,25.0000,0.0000 0.0000,20.0000,38.2000
37: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0003,25.0000,0.0000 9.9820,25.0000,0.0000 27.0000,20.0000,0.0000 29.9992,25.0000,0.0000 0.0000,20.0000,37.8000
38: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0003,25.0000,0.0000 9.9856,25.0000,0.0000 27.0000,20.0000,0.0000 29.9994,25.0000,0.0000 0.0000,20.0000,37.4000
39: G0 G2 - G1 G0 | G0 G2 G1 M3 | 0.0002,25.0000,0.0000 9.9885,25.0000,0.0000 27.0000,20.0000,0.0000 29.9995,25.0000,0.0000 0.0000,20.0000,37.0000`.trim();

test('claims, giant swaps and cloud paths match the golden trace frame by frame', () => {
    const { trace } = runTrace();
    assert.deepStrictEqual(trace, GOLDEN.split('\n'));
});

test('a mushroom held by one cloud is never taken by another', () => {
    const { trace } = runTrace();
    // Before C2 falls, C3 has nothing: M2 is held, M0/M1 are claimed first.
    for (let f = 0; f < FALL_FRAME; f++) assert.match(trace[f], /^\d+: M0 M1 M2 - /, `frame ${f}`);
});

test('a falling cloud releases its target, free on the next frame', () => {
    const { trace } = runTrace();
    // On the fall frame C2 drops M2, but its lock was registered before the
    // loop, so C3 still cannot take it; the frame after, it can.
    assert.match(trace[FALL_FRAME], /^\d+: \S+ M1 - - /, 'fall frame');
    assert.match(trace[FALL_FRAME + 1], /^\d+: \S+ M1 - M2 /, 'frame after the fall');
});

test('a giant transform retargets the cloud, lifts it, and leaves the giant free that frame', () => {
    const { trace, world } = runTrace();
    const first = trace.findIndex((l) => /^\d+: G0 /.test(l));
    assert.ok(first > 0, 'M0 turns giant within the run');
    assert.match(trace[first - 1], /^\d+: M0 /, 'C0 held M0 until the swap');
    // C4 (scanned after C0) picks up the new giant in the swap frame.
    assert.match(trace[first], /^\d+: G0 M1 - M2 G0 /, 'swap frame');
    assert.strictEqual(world.tracked[0].userData.size, 'giant', 'the registry slot now holds the giant');
    assert.ok(world.clouds[0].position.y >= world.tracked[0].position.y + 25 - 1e-9, 'C0 lifted over the giant');
});
