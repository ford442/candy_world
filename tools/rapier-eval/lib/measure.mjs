/**
 * The three per-scenario measurements. `make()` returns a fresh simulation
 * `{ step(i), state(), finish?() }`, so every run does identical work.
 */
import v8 from 'node:v8';
import { hasher, stats } from './common.mjs';

export function measureTime(make, { steps, warmupRuns = 2, rounds = 5 }) {
    for (let r = 0; r < warmupRuns; r++) {
        const sim = make();
        for (let i = 0; i < steps; i++) sim.step(i);
        sim.free?.();
    }
    const samples = new Float64Array(steps * rounds);
    for (let r = 0; r < rounds; r++) {
        const sim = make();
        for (let i = 0; i < steps; i++) {
            const t0 = process.hrtime.bigint();
            sim.step(i);
            samples[r * steps + i] = Number(process.hrtime.bigint() - t0) / 1e6;
        }
        sim.free?.();
    }
    return stats(samples);
}

/**
 * Bytes allocated on the JS heap per step: heapUsed growth over a run with a
 * young generation too large to be collected (run.mjs passes the V8 flags).
 * `gcs` must be 0 for the number to mean anything.
 */
export function measureAlloc(make, { steps, warmupRuns = 2 }) {
    for (let r = 0; r < warmupRuns; r++) {
        const sim = make();
        for (let i = 0; i < steps; i++) sim.step(i);
        sim.free?.();
    }
    const sim = make();
    globalThis.gc();
    const profiler = new v8.GCProfiler();
    profiler.start();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < steps; i++) sim.step(i);
    const after = process.memoryUsage().heapUsed;
    const gcs = profiler.stop().statistics.length;
    sim.free?.();
    return { bytesPerStep: Math.round((after - before) / steps), gcs };
}

/** Hash of the full state's float bits after every step. */
export function measureState(make, { steps }) {
    const sim = make();
    const h = hasher();
    for (let i = 0; i < steps; i++) {
        sim.step(i);
        h.floats(sim.state());
    }
    const end = sim.finish?.() ?? {};
    sim.free?.();
    return { hash: h.digest(), ...end };
}
