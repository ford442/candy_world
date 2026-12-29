/**
 * Runs the scenarios, one child process per measurement, and writes
 * results/<suite>.json plus results/<suite>.md.
 *
 *   node run.mjs            everything
 *   node run.mjs a c        some suites (a b c d sizes worker)
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { AS_WASM, HARNESS, ROOT } from './lib/common.mjs';

const VARIANTS = ['compat', 'simd', 'deterministic'];
const rapierVariants = (spec) => VARIANTS.map((variant) => ({ ...spec, variant }));

const SUITES = {
    a: {
        scenario: 'a-character',
        rows: [
            { config: 'current-controller', steps: 3000 },
            { config: 'current-full-step', steps: 3000 },
            ...rapierVariants({ config: 'rapier', steps: 3000 }),
            { config: 'rapier-step', steps: 3000 },
        ],
    },
    b: {
        scenario: 'b-static',
        rows: ['map', 'cap'].flatMap((set) =>
            ['as-collide', 'rapier-collide', 'as-mix', 'rapier-mix'].map((config) => ({
                config,
                set,
                steps: 3000,
            }))
        ),
    },
    c: {
        scenario: 'c-pile',
        // 180 steps: the pile is still moving. 600 steps: includes sleep.
        rows: [180, 600].flatMap((steps) => [
            { config: 'as', bodies: 64, steps },
            ...rapierVariants({ config: 'rapier', bodies: 64, steps }),
            { config: 'rapier-norot', bodies: 64, steps },
            { config: 'as200', bodies: 200, steps },
            ...rapierVariants({ config: 'rapier', bodies: 200, steps }),
            { config: 'rapier-norot', bodies: 200, steps },
            { config: 'rapier-bare', bodies: 200, steps },
        ]),
    },
    d: {
        scenario: 'd-joints',
        rows: ['hinge', 'spring', 'fixed'].flatMap((chain) => [
            { config: 'as', chain, steps: 600 },
            ...rapierVariants({ config: 'rapier', chain, steps: 600 }),
            // Multibody joints exist for fixed and revolute, not for springs.
            ...(chain === 'spring' ? [] : [{ config: 'rapier-mb', chain, steps: 600 }]),
        ]),
    },
};

const HOOKS = ['--import', 'tsx', '--import', './tests/support/register-wasm-hooks.mjs'];
const ALLOC_FLAGS = [
    '--expose-gc',
    '--max-semi-space-size=512',
    '--min-semi-space-size=512',
    // Otherwise sweeping from the forced gc() lands inside the measured window.
    '--no-concurrent-sweeping',
];

function child(spec) {
    const flags = spec.mode === 'alloc' ? ALLOC_FLAGS : [];
    const out = execFileSync(
        process.execPath,
        [...flags, ...HOOKS, resolve(HARNESS, 'child.mjs'), JSON.stringify(spec)],
        { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }
    );
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) throw new Error(`no result for ${JSON.stringify(spec)}:\n${out.slice(-2000)}`);
    return JSON.parse(line.slice(7));
}

/** A copy of assembly/ with the body cap raised, for the 200-body comparison only. */
function buildAs200() {
    const dir = resolve(HARNESS, '.build');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    cpSync(resolve(ROOT, 'assembly'), resolve(dir, 'assembly'), { recursive: true });
    const constants = resolve(dir, 'assembly/constants.ts');
    const source = readFileSync(constants, 'utf8');
    const patched = source.replace(
        'MAX_DYNAMIC_BODIES: i32 = 64;',
        'MAX_DYNAMIC_BODIES: i32 = 200;'
    );
    if (patched === source) throw new Error('MAX_DYNAMIC_BODIES line not found');
    writeFileSync(constants, patched);
    const script = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')).scripts;
    const args = script['build:wasm']
        .replace(/^asc assembly\/index\.ts --outFile \S+\s*/, '')
        .split(/\s+/);
    execFileSync(
        process.execPath,
        [
            resolve(ROOT, 'node_modules/assemblyscript/bin/asc.js'),
            resolve(dir, 'assembly/index.ts'),
            '--outFile',
            resolve(dir, 'as-200.wasm'),
            ...args,
        ],
        { cwd: ROOT, stdio: 'pipe' }
    );
}

const environment = () => ({
    node: process.version,
    cpu: `${cpus()[0].model} x${cpus().length}`,
    rapier: JSON.parse(
        readFileSync(
            resolve(HARNESS, 'node_modules/@dimforge/rapier3d-compat/package.json'),
            'utf8'
        )
    ).version,
});

const ms = (v) => (v < 0.01 ? v.toFixed(4) : v.toFixed(3));
const label = (row) =>
    [row.config, row.variant, row.set, row.chain, row.bodies && `${row.bodies} bodies`, row.steps]
        .filter(Boolean)
        .join(' · ');

/** Median of three processes, with the range of their medians. */
function timed(spec) {
    const runs = [1, 2, 3].map(() => child({ ...spec, mode: 'time' }));
    runs.sort((a, b) => a.median - b.median);
    return { ...runs[1], medians: runs.map((r) => r.median) };
}

function runSuite(name) {
    const { scenario, rows } = SUITES[name];
    const out = { suite: name, environment: environment(), rows: [] };
    if (name === 'c') buildAs200();
    if (name === 'a' || name === 'b') {
        out.behaviour = child({ scenario, mode: 'behaviour' });
    }
    for (const row of rows) {
        const spec = { scenario, ...row };
        const time = timed(spec);
        const alloc = child({ ...spec, mode: 'alloc' });
        const first = child({ ...spec, mode: 'state' });
        const second = child({ ...spec, mode: 'state' });
        out.rows.push({
            ...row,
            time,
            alloc,
            state: first,
            sameAcrossRuns: first.hash === second.hash,
        });
        process.stderr.write(`${name} ${label(row)}: ${ms(time.median)} ms\n`);
    }
    const table = [
        '| Run | median ms (range of 3) | p95 ms | JS bytes/step | GCs | Two runs identical | State hash |',
        '|---|---|---|---|---|---|---|',
        ...out.rows.map(
            (r) =>
                `| ${label(r)} | ${ms(r.time.median)} (${ms(r.time.medians[0])}–${ms(r.time.medians[2])}) | ${ms(r.time.p95)} | ${r.alloc.bytesPerStep} | ${r.alloc.gcs} | ${r.sameAcrossRuns ? 'yes' : '**no**'} | \`${r.state.hash}\` |`
        ),
    ];
    mkdirSync(resolve(HARNESS, 'results'), { recursive: true });
    writeFileSync(resolve(HARNESS, `results/${name}.json`), JSON.stringify(out, null, 2) + '\n');
    writeFileSync(resolve(HARNESS, `results/${name}.md`), table.join('\n') + '\n');
}

if (!existsSync(AS_WASM)) {
    throw new Error('src/wasm/candy_physics.wasm is missing: run `npm run build:wasm` in the root');
}
const wanted = process.argv.slice(2);
for (const name of wanted.length ? wanted : [...Object.keys(SUITES), 'sizes', 'worker']) {
    if (SUITES[name]) runSuite(name);
    else await (await import(`./${name}.mjs`)).run();
}
