/**
 * Play-path streaming: the background queue restarts after it drains, and the
 * spawn ring is not claimed by update() while loadSpawnPlayable() yields.
 */
import assert from 'node:assert';

// requestIdleCallback is absent in node, so the processor schedules with rAF.
Object.assign(globalThis, {
    window: { location: { search: '', pathname: '/', hostname: 'localhost' } },
    document: { createElement: () => ({ style: {} }) },
    requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(0), 0),
});

const { BackgroundProcessor } = await import('../src/utils/background-processor.ts');
const { ChunkStreamer } = await import('../src/world/chunk-streamer.ts');
const { __resetRunModeForTests } = await import('../src/core/platform/run-mode.ts');

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let passed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try {
        await fn();
        passed++;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        console.error(`  ✗ ${name}\n`, err);
        process.exit(1);
    }
}

function harness() {
    const processor = new BackgroundProcessor(8);
    const ran: string[] = [];
    const completions: number[] = [];
    const progress: number[] = [];
    processor.onComplete((completed) => completions.push(completed));
    processor.onProgress((completed) => progress.push(completed));
    const add = (id: string, priority?: number) =>
        processor.enqueue({ id, priority, execute: () => void ran.push(id) });
    return { processor, ran, completions, progress, add };
}

for (const automation of [false, true]) {
    const mode = automation ? 'automation' : 'player';
    Object.assign(window, { __IS_FULL_BOOT_TEST: automation });
    __resetRunModeForTests();

    await test(`${mode}: tasks queued before the first start() wait for it`, async () => {
        const h = harness();
        h.add('a');
        await settle();
        assert.deepEqual(h.ran, []);
        assert.equal(h.processor.running, false);
        await h.processor.start();
        await settle();
        assert.deepEqual(h.ran, ['a']);
    });

    await test(`${mode}: tasks enqueued after a drain run, without reporting again`, async () => {
        const h = harness();
        h.add('a');
        await h.processor.start();
        await settle();
        assert.deepEqual(h.completions, [1]);
        const reported = h.progress.length;

        h.add('low', 1);
        h.add('high', 40);
        await settle();
        assert.deepEqual(h.ran, ['a', 'high', 'low']);
        assert.equal(h.processor.queueLength, 0);
        assert.equal(h.processor.running, false);
        assert.deepEqual(h.completions, [1], 'onComplete fires once per start()');
        assert.equal(h.progress.length, reported, 'no progress for streaming bursts');
    });

    await test(`${mode}: each start() reports completion once`, async () => {
        const h = harness();
        await h.processor.start();
        h.add('a');
        await settle();
        await h.processor.start();
        await settle();
        assert.equal(h.completions.length, 2);
    });

    await test(`${mode}: stop() holds new tasks until start()`, async () => {
        const h = harness();
        await h.processor.start();
        h.processor.stop();
        h.add('a');
        await settle();
        assert.deepEqual(h.ran, []);
        await h.processor.start();
        await settle();
        assert.deepEqual(h.ran, ['a']);
    });

    await test(`${mode}: clear() and resetCounters() make tasks wait again`, async () => {
        for (const method of ['clear', 'resetCounters'] as const) {
            const h = harness();
            await h.processor.start();
            h.processor[method]();
            h.add(method);
            await settle();
            assert.deepEqual(h.ran, [], method);
        }
    });

    await test(`${mode}: stop() then start() mid-task leaves one processing loop`, async () => {
        const processor = new BackgroundProcessor(8);
        let release = () => {};
        let active = 0;
        let maxActive = 0;
        const work = async () => {
            maxActive = Math.max(maxActive, ++active);
            await settle();
            active--;
        };
        processor.enqueue({
            id: 'blocked',
            execute: () => new Promise<void>((resolve) => (release = resolve)),
        });
        void processor.start();
        await settle();
        processor.stop();
        for (let i = 0; i < 3; i++) processor.enqueue({ id: `t${i}`, execute: work });
        void processor.start();
        release();
        await new Promise((resolve) => setTimeout(resolve, 150));
        assert.equal(maxActive, 1);
        assert.equal(processor.queueLength, 0);
    });
}

await test('update() during loadSpawnPlayable() leaves the whole ring ready', async () => {
    const idsByChunk = new Map<string, string[]>();
    for (let cx = -4; cx <= 4; cx++) {
        for (let cz = -5; cz <= 3; cz++) idsByChunk.set(`${cx},${cz}`, [`e_${cx}_${cz}`]);
    }
    let streamer: InstanceType<typeof ChunkStreamer> | null = null;
    let framesRun = 0;
    const fakeMap = {
        // A missing entity spawns nothing; the lookup doubles as the hook that
        // queues a "frame" to run at the next yield.
        getEntityById: (id: string) => {
            queueMicrotask(() => {
                framesRun++;
                streamer!.update({ x: 0, z: -36 });
            });
            return { id, type: 'test_marker', position: [0, 0, 0] };
        },
    };
    streamer = new ChunkStreamer(fakeMap as never, null as never, {
        chunkSize: 32,
        entityCount: idsByChunk.size,
        chunks: idsByChunk,
    });
    // processMapEntity is not under test.
    Object.assign(streamer, { spawnEntity: () => {} });

    const spawned = await streamer.loadSpawnPlayable(1, 96);
    assert.ok(framesRun > 0, 'a frame ran mid-spawn');
    assert.equal(spawned, 9, 'all nine ring chunks spawned before returning');
});

console.log(`\n✅ All ${passed} tests passed`);
process.exit(0);
