/** Shared bits: paths, seeded RNG, statistics, state hashing, wasm loaders. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = resolve(HARNESS, '..', '..');
export const AS_WASM = resolve(ROOT, 'src/wasm/candy_physics.wasm');
export const DT = 1 / 60;

/** mulberry32: the same stream in every process. */
export function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function stats(samples) {
    const s = Float64Array.from(samples).sort();
    const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
    let sum = 0;
    for (const v of s) sum += v;
    return { n: s.length, median: at(0.5), p95: at(0.95), mean: sum / s.length };
}

export function hasher() {
    const h = createHash('sha256');
    return {
        floats(values) {
            const f = Float64Array.from(values);
            h.update(new Uint8Array(f.buffer));
        },
        bytes(b) {
            h.update(b);
        },
        digest: () => h.digest('hex').slice(0, 16),
    };
}

const RAPIER_PACKAGES = {
    compat: '@dimforge/rapier3d-compat',
    simd: '@dimforge/rapier3d-simd-compat',
    deterministic: '@dimforge/rapier3d-deterministic-compat',
};

export async function loadRapier(variant = 'compat') {
    const mod = await import(RAPIER_PACKAGES[variant]);
    const R = mod.default ?? mod;
    await R.init();
    return R;
}

/** The game's AssemblyScript module, instantiated the way tests/rigid-body.mjs does it. */
export async function loadAs(path = AS_WASM) {
    const env = {
        abort: (_m, _f, line, col) => {
            throw new Error(`WASM abort at ${line}:${col}`);
        },
        seed: () => 1,
        now: () => 0,
    };
    const { instance } = await WebAssembly.instantiate(readFileSync(path), { env });
    return instance.exports;
}
