/**
 * Rapier's wasm and JS glue, raw and gzip, against the budgets the build
 * checks (tools/build-optimizer/budgets.json; the checker sums raw file sizes,
 * with every .wasm file in the "wasm" bucket). Also: what Vite 5 does with each
 * package without plugins, and init time.
 */
import { execFileSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { AS_WASM, HARNESS, ROOT } from './lib/common.mjs';

const COMPAT = ['rapier3d-compat', 'rapier3d-simd-compat', 'rapier3d-deterministic-compat'];
const PLAIN = ['rapier3d', 'rapier3d-simd', 'rapier3d-deterministic'];
const pkg = (name) => resolve(HARNESS, 'node_modules/@dimforge', name);

const size = (buffers) => {
    const all = Buffer.concat(buffers);
    return { raw: all.length, gzip: gzipSync(all, { level: 9 }).length };
};

function walk(dir, keep) {
    const out = [];
    for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) out.push(...walk(path, keep));
        else if (keep(path)) out.push(path);
    }
    return out;
}

/** A Vite production build of one entry that touches the API the game would use. */
async function probe(name) {
    const { build } = await import('vite');
    const dir = resolve(HARNESS, '.build/probe', name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const load = name.endsWith('-compat')
        ? `import R from '@dimforge/${name}';`
        : `import * as R from '@dimforge/${name}';`;
    writeFileSync(
        join(dir, 'entry.js'),
        `${load}
globalThis.__probe = async () => {
    await R.init?.();
    const world = new R.World({ x: 0, y: -21.5, z: 0 });
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic());
    const collider = world.createCollider(R.ColliderDesc.capsule(0.5, 0.4), body);
    const kcc = world.createCharacterController(0.05);
    kcc.computeColliderMovement(collider, { x: 1, y: 0, z: 0 });
    world.createImpulseJoint(R.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }), body, body, true);
    world.step();
    return kcc.computedMovement();
};
`
    );
    try {
        await build({
            root: dir,
            configFile: false,
            logLevel: 'silent',
            build: {
                target: 'es2022',
                outDir: join(dir, 'dist'),
                rollupOptions: { input: join(dir, 'entry.js') },
            },
        });
    } catch (error) {
        const line =
            String(error.message)
                .split('\n')
                .find((l) => l.trim()) ?? '';
        return { builds: false, error: line.replaceAll(ROOT, '.').slice(0, 240) };
    }
    const files = walk(join(dir, 'dist'), (p) => /\.(js|wasm)$/.test(p));
    return {
        builds: true,
        js: size(files.filter((f) => f.endsWith('.js')).map((f) => readFileSync(f))),
        wasm: size(files.filter((f) => f.endsWith('.wasm')).map((f) => readFileSync(f))),
    };
}

function initMs(specifier) {
    const code = `
        import { readFileSync } from 'node:fs';
        const t0 = process.hrtime.bigint();
        ${
            specifier
                ? `const m = await import('${specifier}'); await (m.default ?? m).init();`
                : `await WebAssembly.instantiate(readFileSync('${AS_WASM}'), { env: { abort() {}, seed: () => 1, now: () => 0 } });`
        }
        process.stdout.write(String(Number(process.hrtime.bigint() - t0) / 1e6));
    `;
    const runs = Array.from({ length: 7 }, () =>
        Number(
            execFileSync(process.execPath, ['--input-type=module', '-e', code], {
                cwd: HARNESS,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            })
        )
    ).sort((a, b) => a - b);
    return Math.round(runs[3] * 10) / 10;
}

const kb = (b) => (b / 1024).toFixed(1);

/**
 * The buckets `npm run budget:check` would see with Rapier added to the current
 * build. Needs the report it writes (run build:ci and budget:check first).
 */
function budgetImpact(packages, vite) {
    const path = resolve(ROOT, 'tools/build-optimizer/stats/budget-report.json');
    if (!existsSync(path)) return null;
    const report = JSON.parse(readFileSync(path, 'utf8'));
    const now = Object.fromEntries(report.results.map((r) => [r.name, r]));
    const row = (change, bucket, added) => ({
        change,
        bucket,
        beforeBytes: now[bucket].actual,
        afterBytes: now[bucket].actual + added,
        budgetBytes: now[bucket].budget,
        pct: Math.round((1000 * (now[bucket].actual + added)) / now[bucket].budget) / 10,
    });
    const compat = vite['rapier3d-compat'].js.raw;
    return [
        row('compat, left to the node_modules chunk rule', 'vendor', compat),
        row('compat, in its own lazy chunk', 'total', compat),
        row('compat in app', 'app', compat),
        row('plain package (.wasm file)', 'wasm', packages.rapier3d.wasm.raw),
    ];
}

export async function run() {
    const packages = {};
    for (const name of PLAIN) {
        const dir = pkg(name);
        packages[name] = {
            wasm: size(walk(dir, (p) => p.endsWith('.wasm')).map((f) => readFileSync(f))),
            glue: size(walk(dir, (p) => p.endsWith('.js')).map((f) => readFileSync(f))),
        };
    }
    for (const name of COMPAT) {
        packages[name] = { inlined: size([readFileSync(join(pkg(name), 'dist/rapier.mjs'))]) };
    }
    const vite = {};
    for (const name of [...PLAIN, ...COMPAT]) vite[name] = await probe(name);
    const asWasm = size([readFileSync(AS_WASM)]);
    const init = {
        'game AS module': initMs(null),
        ...Object.fromEntries(COMPAT.map((n) => [n, initMs(`@dimforge/${n}`)])),
    };
    const budgets = JSON.parse(
        readFileSync(resolve(ROOT, 'tools/build-optimizer/budgets.json'), 'utf8')
    ).budgets;
    const impact = budgetImpact(packages, vite);
    const out = { budgets, asWasm, packages, vite, initMs: init, budgetImpact: impact };

    const lines = [
        '| Package (0.21.0) | wasm raw KB | wasm gzip KB | JS raw KB | JS gzip KB |',
        '|---|---|---|---|---|',
        ...Object.entries(packages).map(([name, p]) =>
            p.inlined
                ? `| ${name} | inlined in JS | | ${kb(p.inlined.raw)} | ${kb(p.inlined.gzip)} |`
                : `| ${name} | ${kb(p.wasm.raw)} | ${kb(p.wasm.gzip)} | ${kb(p.glue.raw)} | ${kb(p.glue.gzip)} |`
        ),
        `| game AS module today | ${kb(asWasm.raw)} | ${kb(asWasm.gzip)} | | |`,
        '',
        '| Vite 5 production build, no plugins | Builds | JS raw KB | JS gzip KB |',
        '|---|---|---|---|',
        ...Object.entries(vite).map(([name, v]) =>
            v.builds
                ? `| ${name} | yes | ${kb(v.js.raw)} | ${kb(v.js.gzip)} |`
                : `| ${name} | **no** | | |`
        ),
        '',
        '| Init in Node (median of 7 processes) | ms |',
        '|---|---|',
        ...Object.entries(init).map(([name, v]) => `| ${name} | ${v} |`),
        '',
        "| Rapier added to today's build | Budget bucket | Now KB | With Rapier KB | Budget KB | % |",
        '|---|---|---|---|---|---|',
        ...(impact ?? []).map(
            (r) =>
                `| ${r.change} | ${r.bucket} | ${kb(r.beforeBytes)} | ${kb(r.afterBytes)} | ${kb(r.budgetBytes)} | ${r.pct} |`
        ),
    ];
    mkdirSync(resolve(HARNESS, 'results'), { recursive: true });
    writeFileSync(resolve(HARNESS, 'results/sizes.json'), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(resolve(HARNESS, 'results/sizes.md'), lines.join('\n') + '\n');
    process.stderr.write(lines.join('\n') + '\n');
}
