/**
 * One measurement in one process (game physics state is module-level).
 * Spawned by run.mjs with the repo's wasm test hooks registered:
 *   child.mjs '{"scenario":"a-character","config":"current","mode":"time"}'
 */
import { measureAlloc, measureState, measureTime } from './lib/measure.mjs';

const spec = JSON.parse(process.argv[2]);
// The game logs on first use; keep stdout for the RESULT line.
console.log = console.info = console.debug = () => {};

const scenario = await import(`./scenarios/${spec.scenario}.mjs`);
let result;
if (spec.mode === 'behaviour') {
    result = await scenario.behaviour(spec);
} else {
    const make = await scenario.create(spec);
    const opts = { steps: spec.steps };
    if (spec.mode === 'time') result = measureTime(make, opts);
    else if (spec.mode === 'alloc') result = measureAlloc(make, opts);
    else if (spec.mode === 'state') result = measureState(make, opts);
    else throw new Error(`unknown mode ${spec.mode}`);
}
process.stdout.write(`RESULT ${JSON.stringify(result)}\n`, () => process.exit(0));
