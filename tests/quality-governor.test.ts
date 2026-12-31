/**
 * Quality governor: the controller (`src/rendering/quality-governor.ts`) on
 * synthetic frame traces (what it steps down, when it gives quality back, what
 * it must leave alone), then what each level does (`quality-levers.ts`,
 * `shadow-refresh.ts`).
 *
 * Run with: npm run test:quality-governor
 */

import * as THREE from 'three';
import { CPUParticleSystem } from '../src/particles/cpu-particle-system.ts';
import { setParticleDensity } from '../src/systems/performance-budget/systems-budget.ts';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { shadow as shadowNode } from 'three/tsl';
import {
    isAdaptiveQualityEnabled,
    setAdaptiveQualityEnabled,
} from '../src/rendering/quality-governor-lazy.ts';
import { BackgroundProcessor } from '../src/utils/background-processor.ts';
import {
    createGovernorState,
    defaultGovernorConfig,
    Lever,
    LEVER_COUNT,
    step,
    type GovernorSample,
    type GovernorState,
} from '../src/rendering/quality-governor.ts';
import { createQualityLevers, type LeverTargets } from '../src/rendering/quality-levers.ts';
import {
    advanceShadowFrame,
    applyCascadeRefresh,
    applyShadowRefresh,
    setShadowRefreshInterval,
} from '../src/rendering/shadow-refresh.ts';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = ''): void {
    if (cond) {
        passed++;
        console.log(`  ✓ ${name}`);
    } else {
        failed++;
        console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
    }
}

const VSYNC = 1000 / 60;
/** WebGPU with dynamic resolution: four scale steps below full. */
const ALL_LEVERS = [4, 3, 2, 2, 2];
/** WebGL2: pixel-ratio steps, and shadows are off. */
const WEBGL_LEVERS = [2, 0, 2, 2, 2];
const SCENE_SCALE = [1, 0.9, 0.8, 0.7, 0.6];

/** What a frame costs on the pretend machine, before any step. */
interface Load {
    cpu: number;
    gpu: number;
}

interface Machine {
    load: (atMs: number) => Load;
    /** GPU timestamps available. */
    timestamps: boolean;
    refreshMs?: number;
    /** Strict double buffering: intervals are whole refreshes. */
    quantized?: boolean;
    /** ± ms of noise on each cost. */
    noise?: number;
}

interface Change {
    atMs: number;
    action: string;
    lever: number;
}

interface Run {
    state: GovernorState;
    changes: Change[];
    /** Frame interval of the last frame. */
    lastInterval: number;
    wallMs: number;
}

let seed = 1;
function random(): number {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
}

/** Each step buys a slice of the side it relieves. */
function cost(load: Load, levels: Int8Array): Load {
    const scale = SCENE_SCALE[levels[Lever.resolution]];
    const gpu =
        load.gpu *
        (0.2 + 0.8 * scale * scale) *
        (1 - 0.1 * levels[Lever.shadows]) *
        (1 - 0.08 * levels[Lever.lod]) *
        (1 - 0.07 * levels[Lever.particles]);
    const cpu =
        load.cpu *
        (1 - 0.1 * levels[Lever.shadows]) *
        (1 - 0.1 * levels[Lever.particles]) *
        (1 - 0.1 * levels[Lever.streaming]);
    return { cpu, gpu };
}

const config = defaultGovernorConfig();
const sample: GovernorSample = {
    intervalMs: 0,
    cpuMs: 0,
    gpuMs: -1,
    suspended: false,
    blocked: 0,
};

function newRun(maxLevels: number[] = ALL_LEVERS, refreshMs = 0): Run {
    seed = 1;
    const state = createGovernorState(maxLevels);
    state.refreshMs = refreshMs;
    return { state, changes: [], lastInterval: VSYNC, wallMs: 0 };
}

function feed(run: Run, frame: Partial<GovernorSample>): void {
    Object.assign(sample, { suspended: false, blocked: 0, gpuMs: -1, cpuMs: 5 }, frame);
    const before = run.state.changes;
    step(run.state, sample, config);
    run.lastInterval = sample.intervalMs;
    run.wallMs += sample.intervalMs;
    if (run.state.changes !== before) {
        run.changes.push({
            atMs: run.wallMs,
            action: run.state.lastAction,
            lever: run.state.lastLever,
        });
    }
}

function play(
    run: Run,
    seconds: number,
    machine: Machine,
    extra: Partial<GovernorSample> = {}
): Run {
    const refresh = machine.refreshMs ?? VSYNC;
    const end = run.wallMs + seconds * 1000;
    const noise = () => (machine.noise ? (random() * 2 - 1) * machine.noise : 0);
    while (run.wallMs < end) {
        const c = cost(machine.load(run.wallMs), run.state.levels);
        const cpu = Math.max(0, c.cpu + noise());
        const gpu = Math.max(0, c.gpu + noise());
        const work = Math.max(cpu, gpu);
        const intervalMs = machine.quantized
            ? Math.max(1, Math.ceil(work / refresh - 1e-6)) * refresh
            : Math.max(refresh, work);
        feed(run, {
            intervalMs,
            cpuMs: cpu,
            gpuMs: machine.timestamps ? gpu : -1,
            ...extra,
        });
    }
    return run;
}

const steady = (cpu: number, gpu: number) => () => ({ cpu, gpu });
const levelsOf = (state: GovernorState) => Array.from(state.levels).join(',');
const FULL = '0,0,0,0,0';

console.log('steady 60 fps');
for (const timestamps of [true, false]) {
    const label = timestamps ? 'with GPU timestamps' : 'without';
    const run = play(newRun(), 300, { load: steady(6, 9), timestamps, noise: 0.8 });
    check(
        `nothing changes in five minutes, ${label}`,
        run.changes.length === 0,
        levelsOf(run.state)
    );
}

console.log('sustained GPU overload');
for (const timestamps of [true, false]) {
    const label = timestamps ? 'with GPU timestamps' : 'without';
    const run = play(newRun(), 60, { load: steady(6, 28), timestamps, noise: 0.5 });
    const first = run.changes[0];
    check(
        `resolution drops first, ${label}`,
        first?.action === 'drop' && first.lever === Lever.resolution,
        JSON.stringify(first)
    );
    check(
        `first step comes about a second after the warm-up, ${label}`,
        !!first && first.atMs > config.warmupMs + 800 && first.atMs < config.warmupMs + 2500,
        `${first?.atMs}`
    );
    check(
        `the frame gets back inside budget, ${label}`,
        run.lastInterval <= VSYNC * 1.2,
        `${run.lastInterval}`
    );
    check(`the CPU-only lever is left alone, ${label}`, run.state.levels[Lever.streaming] === 0);
    check(
        `no quality is given back under load, ${label}`,
        run.changes.every((c) => c.action === 'drop'),
        JSON.stringify(run.changes)
    );
    check(
        `it stops stepping once inside budget, ${label}`,
        run.changes.at(-1)!.atMs < 20000,
        `${run.changes.at(-1)?.atMs}`
    );
}
{
    const run = play(newRun(WEBGL_LEVERS), 60, { load: steady(6, 26), timestamps: false });
    check('WebGL2: unavailable levers are skipped', run.state.levels[Lever.shadows] === 0);
    check(
        'WebGL2: gets back inside budget',
        run.lastInterval <= VSYNC * 1.2,
        `${run.lastInterval}`
    );
}
for (const gpu of [28, 33, 40]) {
    const run = play(newRun(), 90, { load: steady(6, gpu), timestamps: false, quantized: true });
    check(
        `vsync-locked ${gpu} ms GPU is not mistaken for a frame cap`,
        run.changes.every((c) => c.action !== 'revert') && run.state.levels[Lever.resolution] > 0,
        JSON.stringify(run.changes)
    );
}

console.log('sustained CPU overload');
for (const timestamps of [true, false]) {
    const label = timestamps ? 'with GPU timestamps' : 'without';
    const run = play(newRun(), 60, { load: steady(24, 6), timestamps, noise: 0.5 });
    check(
        `streaming drops first, ${label}`,
        run.changes[0]?.lever === Lever.streaming,
        JSON.stringify(run.changes[0])
    );
    check(
        `resolution and LOD are left alone, ${label}`,
        run.state.levels[Lever.resolution] === 0 && run.state.levels[Lever.lod] === 0
    );
    check(`the frame improves, ${label}`, run.lastInterval <= VSYNC * 1.2, `${run.lastInterval}`);
}
{
    const run = play(
        newRun(),
        12,
        { load: steady(24, 6), timestamps: false },
        { blocked: 1 << Lever.streaming }
    );
    check(
        'a lever with nothing to do is skipped',
        run.changes[0]?.lever === Lever.shadows,
        JSON.stringify(run.changes[0])
    );
}
{
    // Game logic no lever touches: the CPU stays at 30 ms whatever we do.
    const run = newRun();
    for (let i = 0; i < 4000; i++) feed(run, { intervalMs: 30, cpuMs: 30 });
    check(
        'steps that buy nothing are all undone',
        levelsOf(run.state) === FULL,
        levelsOf(run.state)
    );
    check(
        'and are not tried again',
        run.changes.filter((c) => c.action === 'revert').length === 1 &&
            run.changes.at(-1)!.action === 'revert',
        JSON.stringify(run.changes)
    );
}

console.log('hitches');
{
    const run = play(newRun(), 20, { load: steady(6, 9), timestamps: false });
    feed(run, { intervalMs: 200, cpuMs: 190 });
    play(run, 20, { load: steady(6, 9), timestamps: false });
    check('a single 200 ms hitch changes nothing', run.changes.length === 0);
    for (let i = 0; i < 30; i++) {
        feed(run, { intervalMs: 200, cpuMs: 190 });
        play(run, 3, { load: steady(6, 9), timestamps: false });
    }
    check(
        'nor does one every three seconds',
        run.changes.length === 0,
        JSON.stringify(run.changes)
    );
}

console.log('load hovering at the threshold');
{
    // Just over budget at full quality, comfortably inside one step down, and
    // without timestamps the headroom after that step cannot be measured.
    const run = play(newRun(), 600, { load: steady(6, 21), timestamps: false, quantized: true });
    const raises = run.changes.filter((c) => c.action === 'raise');
    const gaps = raises.slice(1).map((r, i) => r.atMs - raises[i].atMs);
    check(
        'each failed step up waits longer',
        gaps[1] > gaps[0] * 1.5 && gaps[2] > gaps[1] * 1.5,
        gaps.map(Math.round).join(' ')
    );
    check(
        'ten minutes see only a handful of changes',
        run.changes.length <= 16,
        `${run.changes.length}`
    );
}
{
    const run = play(newRun(), 600, { load: steady(6, 16), timestamps: true, noise: 1.2 });
    check(
        'with timestamps it takes one step and holds',
        run.changes.length <= 2,
        JSON.stringify(run.changes)
    );
}
{
    const run = play(newRun(), 600, { load: steady(6, 20), timestamps: false, noise: 0.8 });
    check(
        'noise around the threshold does not pump',
        run.changes.length <= 16,
        `${run.changes.length}`
    );
}

console.log('recovery');
{
    const run = play(newRun(), 30, { load: steady(6, 30), timestamps: true });
    const dropped = run.changes.map((c) => c.lever);
    const loadEnded = run.wallMs;
    play(run, 200, { load: steady(6, 7), timestamps: true });
    const raised = run.changes.filter((c) => c.action === 'raise');
    check('all quality comes back', levelsOf(run.state) === FULL, levelsOf(run.state));
    check(
        'newest step first',
        raised.map((c) => c.lever).join(',') === dropped.slice().reverse().join(','),
        `${dropped} / ${raised.map((c) => c.lever)}`
    );
    check(
        'no sooner than the headroom wait',
        raised[0].atMs - loadEnded >= config.raiseAfterMs,
        `${raised[0].atMs - loadEnded}`
    );
    check(
        'one step per wait',
        raised.slice(1).every((r, i) => r.atMs - raised[i].atMs >= config.raiseAfterMs)
    );
}

console.log('slow displays and frame caps');
{
    const thirty = 1000 / 30;
    const run = play(newRun(ALL_LEVERS, thirty), 120, {
        load: steady(6, 9),
        timestamps: false,
        refreshMs: thirty,
    });
    check(
        'a probed 30 Hz display changes nothing',
        run.changes.length === 0,
        JSON.stringify(run.changes)
    );
}
{
    const thirty = 1000 / 30;
    const run = play(newRun(), 120, { load: steady(6, 9), timestamps: true, refreshMs: thirty });
    check(
        'an unprobed one with timestamps changes nothing (the GPU is idle)',
        run.changes.length === 0,
        JSON.stringify(run.changes)
    );
}
{
    // Probed at 60 Hz, then a battery saver caps the browser at 30.
    const run = play(newRun(ALL_LEVERS, VSYNC), 20, { load: steady(6, 9), timestamps: false });
    play(run, 120, { load: steady(6, 9), timestamps: false, refreshMs: 1000 / 30 });
    check('a frame cap ends at full quality', levelsOf(run.state) === FULL, levelsOf(run.state));
    check(
        'after one try, not repeatedly',
        run.changes.filter((c) => c.action === 'revert').length === 1 &&
            run.changes.at(-1)!.action === 'revert',
        JSON.stringify(run.changes)
    );
    const reverted = run.changes.length;
    play(run, 30, { load: steady(6, 9), timestamps: false });
    play(run, 30, { load: steady(6, 30), timestamps: false });
    check(
        'and when the cap lifts, load is acted on again',
        run.changes.length > reverted && run.state.levels[Lever.resolution] > 0,
        levelsOf(run.state)
    );
}
// A cap on a busy CPU: the steps cut CPU time without moving the frame rate.
for (const [cpu, gpu, timestamps] of [
    [10, 9, false],
    [13, 9, false],
    [6, 13, true],
] as const) {
    const run = play(newRun(ALL_LEVERS, VSYNC), 20, { load: steady(cpu, gpu), timestamps });
    play(run, 180, { load: steady(cpu, gpu), timestamps, refreshMs: 1000 / 30 });
    check(
        `a frame cap ends at full quality with CPU ${cpu} ms, GPU ${gpu} ms`,
        levelsOf(run.state) === FULL,
        levelsOf(run.state)
    );
}
{
    // Steps taken under real load, then a cap arrives and both sides go idle.
    const run = play(newRun(ALL_LEVERS, VSYNC), 60, { load: steady(6, 28), timestamps: true });
    const stepped = levelsOf(run.state);
    play(run, 60, { load: steady(3, 7), timestamps: true, refreshMs: 1000 / 30 });
    check(
        'a cap that leaves the GPU idle gives earlier steps back',
        stepped !== FULL && levelsOf(run.state) === FULL,
        `${stepped} then ${levelsOf(run.state)}`
    );
}
{
    // The boot probe read 30 Hz on a 60 Hz display (a busy boot). One light
    // view in play is enough to show it was wrong.
    const run = play(newRun(ALL_LEVERS, 1000 / 30), 10, { load: steady(6, 9), timestamps: false });
    check(
        'a high refresh probe is corrected by faster frames',
        run.state.refreshMs < VSYNC + 1,
        `${run.state.refreshMs}`
    );
    play(run, 30, { load: steady(6, 30), timestamps: false });
    check(
        'and load is then acted on',
        run.changes.length > 0 && run.state.levels[Lever.resolution] > 0,
        levelsOf(run.state)
    );
}

console.log('tab restore, menus and the warm-up');
{
    const run = play(newRun(), 20, { load: steady(6, 9), timestamps: false });
    feed(run, { intervalMs: 60000 });
    for (let i = 0; i < 15; i++) feed(run, { intervalMs: 100, cpuMs: 90 });
    play(run, 20, { load: steady(6, 9), timestamps: false });
    check(
        'a restored tab and its stutter change nothing',
        run.changes.length === 0,
        JSON.stringify(run.changes)
    );
}
{
    const run = play(newRun(), 20, { load: steady(6, 9), timestamps: false });
    play(run, 30, { load: steady(6, 45), timestamps: false }, { suspended: true });
    check('photo mode, menus and hidden tabs are not judged', run.changes.length === 0);
    for (let i = 0; i < 15; i++) feed(run, { intervalMs: 100, cpuMs: 90 });
    play(run, 20, { load: steady(6, 9), timestamps: false });
    check('nor is the first moment back', run.changes.length === 0, JSON.stringify(run.changes));
}
{
    const run = play(newRun(), 4.9, { load: steady(6, 60), timestamps: false });
    check('the first seconds after entering are ignored', run.changes.length === 0);
}

console.log('limits of the state');
{
    const run = play(newRun([0, 0, 0, 0, 0]), 30, { load: steady(6, 40), timestamps: false });
    check('no levers, no steps', run.changes.length === 0 && levelsOf(run.state) === FULL);
}
{
    const run = play(newRun(), 600, { load: steady(40, 60), timestamps: true });
    check(
        'levels never pass their maximum',
        Array.from({ length: LEVER_COUNT }, (_, i) => run.state.levels[i] <= ALL_LEVERS[i]).every(
            Boolean
        ),
        levelsOf(run.state)
    );
    check(
        'a bad interval is ignored',
        step(run.state, { ...sample, intervalMs: NaN }, config) === run.state
    );
}

console.log('levers');
function targets(overrides: Partial<LeverTargets> = {}): [LeverTargets, string[]] {
    const calls: string[] = [];
    const note = (name: string) => (value: number) => calls.push(`${name} ${+value.toFixed(3)}`);
    return [
        {
            setSceneScale: note('scene'),
            setPixelRatioScale: note('ratio'),
            shadows: true,
            setShadowInterval: note('shadows'),
            setLodDistanceScale: note('lod'),
            setParticleDensity: note('particles'),
            streamingBudgetMs: 8,
            setStreamingBudgetMs: note('streaming'),
            streamingQueued: () => 0,
            ...overrides,
        },
        calls,
    ];
}
{
    const [t, calls] = targets();
    const levers = createQualityLevers(t);
    levers.forEach((lever) => lever.apply(lever.maxLevel));
    check(
        'the lowest level of each lever',
        calls.join(', ') === 'scene 0.6, shadows 4, lod 0.55, particles 0.4, streaming 3.2',
        calls.join(', ')
    );
    calls.length = 0;
    levers.forEach((lever) => lever.apply(0));
    check(
        'level 0 is the game without a governor',
        calls.join(', ') === 'scene 1, shadows 1, lod 1, particles 1, streaming 8',
        calls.join(', ')
    );
    check('one lever per name, in order', levers.length === LEVER_COUNT);
    check(
        'an empty streaming queue blocks its lever',
        levers[Lever.streaming].blocked?.() === true
    );
}
{
    const [t, calls] = targets({ setSceneScale: null, shadows: false });
    const levers = createQualityLevers(t);
    levers[Lever.resolution].apply(levers[Lever.resolution].maxLevel);
    check(
        'without dynamic resolution the pixel ratio is scaled',
        calls.join() === 'ratio 0.7',
        calls.join()
    );
    check('no shadows, no shadow lever', levers[Lever.shadows].maxLevel === 0);
}

console.log('shadow refresh');
{
    const map = () => ({ autoUpdate: true, needsUpdate: false });
    /** Frames out of 12 on which Three would redraw (`needsUpdate || autoUpdate`). */
    const redraws = (interval: number, shadows: ReturnType<typeof map>[], run: () => void) => {
        setShadowRefreshInterval(interval);
        const counts = shadows.map(() => 0);
        const together: number[] = [];
        for (let frame = 0; frame < 12; frame++) {
            advanceShadowFrame();
            run();
            let n = 0;
            shadows.forEach((s, i) => {
                if (s.needsUpdate || s.autoUpdate) {
                    counts[i]++;
                    n++;
                }
                s.needsUpdate = false; // as ShadowNode does after drawing
            });
            together.push(n);
        }
        return { counts: counts.join(), peak: Math.max(...together) };
    };

    const single = map();
    check(
        'every frame by default',
        redraws(1, [single], () => applyShadowRefresh(single, 1)).counts === '12'
    );
    check(
        'the single map redraws every third frame',
        redraws(3, [single], () => applyShadowRefresh(single, 3)).counts === '4'
    );
    check(
        'and goes back to every frame',
        redraws(1, [single], () => applyShadowRefresh(single, 1)).counts === '12'
    );

    const cascades = [map(), map(), map()];
    const lights = cascades.map((shadow) => ({ shadow }));
    const three = redraws(2, cascades, () => applyCascadeRefresh(lights));
    check(
        'the near cascade follows every frame, far ones every second',
        three.counts === '12,6,6',
        three.counts
    );
    check('far cascades take turns', three.peak === 2, `${three.peak}`);
}

console.log('against three.js');
{
    // The real nodes, with the draw itself stubbed out.
    type Node = {
        shadow: THREE.LightShadow;
        shadowMap: unknown;
        updateShadow: () => void;
        updateBefore: (frame: unknown) => void;
    };
    const sun = new THREE.DirectionalLight();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    const csm = new CSMShadowNode(sun, { cascades: 3, maxFar: 100 }) as unknown as {
        _init(context: unknown): void;
        lights: Array<{ shadow: THREE.LightShadow }>;
        _shadowNodes: Node[];
    };
    csm._init({ camera, renderer: { coordinateSystem: 2001, reversedDepthBuffer: false } });
    check(
        'each cascade node reads the shadow the refresh flags',
        csm._shadowNodes.every((node, i) => node.shadow === csm.lights[i].shadow)
    );

    const single = shadowNode(sun) as unknown as Node;
    check('the single map node reads light.shadow', single.shadow === sun.shadow);

    const draws = (node: Node, run: () => void) => {
        let count = 0;
        node.shadowMap = { depthTexture: { version: 0 } };
        node.updateShadow = () => count++;
        for (let frameId = 1; frameId <= 12; frameId++) {
            advanceShadowFrame();
            run();
            node.updateBefore({ renderer: {}, camera, frameId });
        }
        return count;
    };
    setShadowRefreshInterval(4);
    const flagged = draws(single, () => applyShadowRefresh(sun.shadow, 4));
    check('ShadowNode draws every fourth frame', flagged === 3, `${flagged}`);
    sun.shadow.autoUpdate = true;
    const onTarget = draws(single, () => {
        sun.shadow.map = sun.shadow.map ?? new THREE.RenderTarget(1, 1);
        (sun.shadow.map as unknown as { autoUpdate: boolean }).autoUpdate = false;
    });
    check('flags on shadow.map are ignored (the old toggle)', onTarget === 12, `${onTarget}`);
    setShadowRefreshInterval(1);
}

console.log('particle density');
{
    const count = 1000;
    const system = new CPUParticleSystem({ type: 'sparks', count });
    const audio = {
        low: 0,
        mid: 0,
        high: 0,
        beat: false,
        groove: 0,
        kickTrigger: 0,
        windX: 0,
        windZ: 0,
        windSpeed: 0,
    };
    const positions = () => (system as unknown as { positions: Float32Array }).positions;
    const step = () => system.update(1 / 60, new THREE.Vector3(), audio);

    const moved = (before: Float32Array, from: number, to: number) => {
        const now = positions();
        for (let i = from * 3; i < to * 3; i++) if (now[i] !== before[i]) return true;
        return false;
    };

    setParticleDensity(0.4);
    let before = positions().slice();
    step();
    const quads = system.mesh.geometry.drawRange.count / 6;
    check('lower density draws only the active quads', quads === 400, `${quads}`);
    check('and simulates only those', moved(before, 0, 400) && !moved(before, 400, count));

    const spawned: number[] = [];
    for (let i = 0; i < 450; i++) {
        spawned.push(
            system.spawn({ position: new THREE.Vector3(), velocity: new THREE.Vector3() })
        );
    }
    check('bursts land in drawn slots', Math.max(...spawned) === 399);

    setParticleDensity(1);
    before = positions().slice();
    step();
    check(
        'full density restores the whole pool',
        system.mesh.geometry.drawRange.count === count * 6
    );
    check('and simulates it again', moved(before, 400, count));
}

{
    const count = 100;
    const audio = {
        low: 0,
        mid: 0,
        high: 0,
        beat: false,
        groove: 0,
        kickTrigger: 0,
        windX: 0,
        windZ: 0,
        windSpeed: 0,
    };
    const lives = (system: CPUParticleSystem) =>
        (system as unknown as { lives: Float32Array }).lives;

    const burst = new CPUParticleSystem({ type: 'sparks', count, oneShot: true });
    const live = () =>
        lives(burst)
            .subarray(40)
            .filter((life) => life > 0).length;
    for (let i = 0; i < count; i++) {
        burst.spawn({ position: new THREE.Vector3(), life: 0.5 });
    }
    setParticleDensity(0.4);
    for (let i = 0; i < 90; i++) burst.update(1 / 60, new THREE.Vector3(), audio);
    setParticleDensity(1);
    burst.update(1 / 60, new THREE.Vector3(), audio);
    check('an old burst does not come back with the density', live() === 0, `${live()}`);

    const kept = new CPUParticleSystem({ type: 'berries', count, keepAllSlots: true });
    setParticleDensity(0.4);
    kept.update(1 / 60, new THREE.Vector3(), audio);
    const slots = new Set<number>();
    for (let i = 0; i < count; i++) slots.add(kept.spawn({ position: new THREE.Vector3() }));
    check(
        'slots that gameplay tracks are never thinned',
        slots.size === count && kept.mesh.geometry.drawRange.count >= count * 6,
        `${slots.size}`
    );
    setParticleDensity(1);
}

console.log('the switch and the streaming budget');
{
    const storage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
            throw new Error('storage is off');
        },
    });
    check('on by default without storage', isAdaptiveQualityEnabled());
    setAdaptiveQualityEnabled(false);
    check('the choice holds for the page without storage', !isAdaptiveQualityEnabled());
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
}
{
    globalThis.requestAnimationFrame = (callback) =>
        setTimeout(() => callback(performance.now()), 0) as unknown as number;
    const processor = new BackgroundProcessor();
    processor.enqueue({
        id: 'throws',
        execute: () => {
            const end = performance.now() + 5;
            while (performance.now() < end);
            throw new Error('expected by the test');
        },
    });
    const done = new Promise<void>((resolve) => processor.onComplete(() => resolve()));
    const { warn, error } = console;
    console.warn = console.error = () => {};
    await processor.start();
    await done;
    Object.assign(console, { warn, error });
    const busy = processor.consumeBusyMs();
    // Two attempts: the first and its retry.
    check('a task that throws still counts its time', busy >= 9, `${busy.toFixed(1)}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
