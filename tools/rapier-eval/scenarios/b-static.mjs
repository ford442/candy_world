/**
 * (b) Static colliders at world scale with the game's per-frame query mix.
 *
 *   as-collide / rapier-collide   the player-against-static-colliders query alone
 *   as-mix / rapier-mix           that query plus the frame's ground-height queries
 *
 * Collider sizes follow uploadCollisionObjects (src/utils/wasm-physics.ts).
 * "map": the mushrooms, clouds and ferns of assets/map.json. "cap": 4096
 * objects (MAX_COLLISION_OBJECTS) scattered inside the AS grid.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DT, ROOT, loadAs, loadRapier, rng } from '../lib/common.mjs';
import { loadGame } from '../lib/game.mjs';
import { WALK_HOME, walkInputs } from './a-character.mjs';

const PLAYER_STATE_OFFSET = 16384; // src/utils/native-memory-layout.ts
const TYPE_MUSHROOM = 1;
const TYPE_CLOUD = 2;
const TYPE_FERN = 5;
// Ground-height points per frame, from `behaviour` below (the queryMix output).
const GROUND_QUERIES = 10;
const SPAN = 128;
// Interaction groups: membership in the high half, filter in the low half.
const OBJECTS = 0x0001ffff;
const TERRAIN = 0x0002ffff;
const ONLY_OBJECTS = 0xffff0001;
const ONLY_TERRAIN = 0xffff0002;

function shape(type, x, y, z, d1, d2) {
    const surface = type === TYPE_CLOUD ? y + d2 * 0.8 : y + d2;
    const radius = type === TYPE_CLOUD ? d1 * 2 : type === TYPE_FERN ? 2 : d1;
    return { type, x, y, z, d1, d2, surface, radius };
}

function colliders(set) {
    if (set === 'map') {
        const map = JSON.parse(readFileSync(resolve(ROOT, 'assets/map.json'), 'utf8'));
        const out = [];
        for (const e of map.entities) {
            const [x, y, z] = e.position;
            if (e.type === 'mushroom') out.push(shape(TYPE_MUSHROOM, x, y, z, 2, 3));
            if (e.type === 'cloud') out.push(shape(TYPE_CLOUD, x, y, z, e.scale, e.scale));
            if (e.type === 'arpeggio_fern')
                out.push(shape(TYPE_FERN, x, y, z, 1.35, 4.5 * e.scale));
        }
        return out;
    }
    const next = rng(4096);
    return Array.from({ length: 4096 }, () => {
        const pick = next();
        const type = pick < 0.55 ? TYPE_MUSHROOM : pick < 0.8 ? TYPE_CLOUD : TYPE_FERN;
        const x = (next() - 0.5) * 2 * (SPAN - 8);
        const z = (next() - 0.5) * 2 * (SPAN - 8);
        return shape(type, x, next() * 12, z, 1 + next(), 3);
    });
}

/** Player positions: half near a collider inside the grid, half anywhere. */
function positions(n, list) {
    const next = rng(11);
    const inside = list.filter((o) => Math.abs(o.x) < SPAN && Math.abs(o.z) < SPAN);
    return Array.from({ length: n }, () => {
        if (next() < 0.5) {
            const o = inside[Math.floor(next() * inside.length)];
            return {
                x: o.x + (next() - 0.5) * 2 * o.radius,
                y: o.surface - 2 + next() * 7,
                z: o.z + (next() - 0.5) * 2 * o.radius,
            };
        }
        return {
            x: (next() - 0.5) * 2 * (SPAN - 8),
            y: next() * 14,
            z: (next() - 0.5) * 2 * (SPAN - 8),
        };
    });
}

async function asWorld(list) {
    const as = await loadAs();
    as.initCollisionSystem();
    as.initDynamicFoliageMemory(500);
    let fern = 0;
    for (const o of list) {
        const d3 = o.type === TYPE_FERN ? fern++ : 0;
        as.addCollisionObject(o.type, o.x, o.y, o.z, o.d1, o.d2, d3, 0);
    }
    return as;
}

/** One thin disc per object (top face at the landing surface), terrain optional. */
function rapierWorld(R, as, list, withTerrain) {
    const world = new R.World({ x: 0, y: -21.5, z: 0 });
    for (const o of list) {
        world.createCollider(
            R.ColliderDesc.cylinder(0.01, o.radius)
                .setTranslation(o.x, o.surface - 0.01, o.z)
                .setCollisionGroups(OBJECTS)
        );
    }
    if (withTerrain) {
        const cells = 2 * SPAN;
        const heights = new Float32Array((cells + 1) * (cells + 1));
        for (let col = 0; col <= cells; col++) {
            for (let row = 0; row <= cells; row++) {
                heights[col * (cells + 1) + row] = as.getUnifiedGroundHeight(
                    col - SPAN,
                    row - SPAN,
                    0
                );
            }
        }
        world.createCollider(
            R.ColliderDesc.heightfield(cells, cells, heights, {
                x: cells,
                y: 1,
                z: cells,
            }).setCollisionGroups(TERRAIN)
        );
    }
    world.step();
    return world;
}

function asCollide(as, view, p) {
    view[0] = p.x;
    view[1] = p.y;
    view[2] = p.z;
    view[3] = 0;
    view[4] = -1;
    view[5] = 0;
    view[6] = 0;
    return as.resolveGameCollisions(0);
}

/**
 * Same landing rule as resolveGameCollisions: a surface in [y - 3, y + 0.5].
 * A hit at distance 0 means the ray started inside a cap, which AS rejects.
 */
function rapierCollide(world, ray, p) {
    ray.origin.x = p.x;
    ray.origin.y = p.y + 0.5;
    ray.origin.z = p.z;
    const hit = world.castRay(ray, 3.5, true, undefined, ONLY_OBJECTS);
    return hit && hit.timeOfImpact > 0 ? 1 : 0;
}

export async function create({ config, set = 'map', variant = 'compat', steps }) {
    const list = colliders(set);
    const path = positions(steps, list);
    const as = await asWorld(list);
    const mix = config.endsWith('-mix');
    const out = new Float64Array(1);
    const state = () => out;

    if (config.startsWith('as-')) {
        const view = new Float32Array(as.memory.buffer, PLAYER_STATE_OFFSET, 8);
        let now = 0;
        return () => ({
            step(i) {
                const p = path[i];
                let sum = 0;
                if (mix) {
                    now += DT * 1000;
                    for (let k = 0; k < GROUND_QUERIES; k++) {
                        sum += as.getUnifiedGroundHeight(p.x + k * 0.11, p.z, now);
                    }
                }
                out[0] = sum + asCollide(as, view, p);
            },
            state,
        });
    }

    const R = await loadRapier(variant);
    const world = rapierWorld(R, as, list, mix);
    const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    return () => ({
        step(i) {
            const p = path[i];
            let sum = 0;
            if (mix) {
                for (let k = 0; k < GROUND_QUERIES; k++) {
                    ray.origin.x = p.x + k * 0.11;
                    ray.origin.y = 100;
                    ray.origin.z = p.z;
                    const hit = world.castRay(ray, 200, true, undefined, ONLY_TERRAIN);
                    sum += hit ? 100 - hit.timeOfImpact : 0;
                }
            }
            out[0] = sum + rapierCollide(world, ray, p);
        },
        state,
    });
}

/** How many native and grid queries one production physics step makes. */
async function queryMix(steps) {
    const counts = {};
    const real = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
        const result = await real(...args);
        const instance = result.instance ?? result;
        const exports = {};
        for (const [name, value] of Object.entries(instance.exports)) {
            exports[name] =
                typeof value === 'function'
                    ? (...a) => {
                          counts[name] = (counts[name] ?? 0) + 1;
                          if (name === 'batchUnifiedGroundHeight') {
                              counts.batchedGroundPoints = (counts.batchedGroundPoints ?? 0) + a[1];
                          }
                          return value(...a);
                      }
                    : value;
        }
        return result.instance ? { ...result, instance: { exports } } : { exports };
    };
    const g = await loadGame();
    const grids = await import(resolve(ROOT, 'src/systems/physics/physics-grids.ts'));
    const find = grids.PhysicsSpatialGrid.prototype.findNearby;
    grids.PhysicsSpatialGrid.prototype.findNearby = function (...a) {
        counts.gridFindNearby = (counts.gridFindNearby ?? 0) + 1;
        return find.apply(this, a);
    };
    const inputs = walkInputs(steps, WALK_HOME);
    g.place(WALK_HOME.x, g.ground.getGroundHeight(WALK_HOME.x, WALK_HOME.z), WALK_HOME.z);
    g.updatePhysics(DT, g.camera, g.controls, g.keyStates, g.audio);
    for (const k of Object.keys(counts)) delete counts[k];
    for (let i = 0; i < steps; i++) {
        g.keyStates.forward = true;
        g.keyStates.sprint = inputs[i].sprint;
        g.keyStates.jump = inputs[i].jump;
        g.camera.rotation.y = inputs[i].yaw;
        g.updatePhysics(DT, g.camera, g.controls, g.keyStates, g.audio);
    }
    WebAssembly.instantiate = real;
    return Object.fromEntries(
        Object.entries(counts).map(([k, v]) => [k, Math.round((100 * v) / steps) / 100])
    );
}

/**
 * Downward rays that hit nothing, for rays exactly on a heightfield grid line.
 * 256 cells over 160 m divide exactly in binary; 320 cells do not.
 */
function seamMisses(R) {
    const size = 160;
    const out = {};
    for (const cells of [256, 320]) {
        const heights = new Float32Array((cells + 1) * (cells + 1));
        for (let col = 0; col <= cells; col++) {
            for (let row = 0; row <= cells; row++) {
                heights[col * (cells + 1) + row] =
                    Math.sin(((col * size) / cells) * 0.05) * 2 +
                    Math.cos(((row * size) / cells) * 0.05) * 2;
            }
        }
        const world = new R.World({ x: 0, y: -21.5, z: 0 });
        world.createCollider(
            R.ColliderDesc.heightfield(cells, cells, heights, { x: size, y: 1, z: size })
        );
        world.step();
        const ray = new R.Ray({ x: 0, y: 200, z: 0 }, { x: 0, y: -1, z: 0 });
        const next = rng(5);
        const miss = (x) => {
            ray.origin.x = x;
            ray.origin.z = (next() - 0.5) * 100;
            return world.castRay(ray, 400, true) ? 0 : 1;
        };
        let onLine = 0;
        let anywhere = 0;
        for (let i = 0; i < 20000; i++) {
            onLine += miss(((1 + Math.floor(next() * (cells - 2))) * size) / cells - size / 2);
            anywhere += miss((next() - 0.5) * 100);
        }
        out[`${cells} cells`] = {
            onGridLine: `${onLine} of 20000`,
            anywhere: `${anywhere} of 20000`,
        };
        world.free();
    }
    return out;
}

export async function behaviour({ variant = 'compat' }) {
    const mix = await queryMix(3000);
    const R = await loadRapier(variant);
    const out = {
        queryMixPerStep: mix,
        heightfieldRayMisses: seamMisses(R),
    };
    for (const set of ['map', 'cap']) {
        const list = colliders(set);
        const as = await asWorld(list);
        const asBuild = [];
        const rapierBuild = [];
        let world;
        for (let r = 0; r < 7; r++) {
            const t0 = process.hrtime.bigint();
            as.initCollisionSystem();
            let fern = 0;
            for (const o of list) {
                const d3 = o.type === TYPE_FERN ? fern++ : 0;
                as.addCollisionObject(o.type, o.x, o.y, o.z, o.d1, o.d2, d3, 0);
            }
            const t1 = process.hrtime.bigint();
            world?.free();
            const t2 = process.hrtime.bigint();
            world = rapierWorld(R, as, list, false);
            const t3 = process.hrtime.bigint();
            asBuild.push(Number(t1 - t0) / 1e6);
            rapierBuild.push(Number(t3 - t2) / 1e6);
        }
        const median = (a) => Math.round(a.sort((x, y) => x - y)[a.length >> 1] * 100) / 100;
        const view = new Float32Array(as.memory.buffer, PLAYER_STATE_OFFSET, 8);
        const ray = new R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
        let asHits = 0;
        let rapierHits = 0;
        let differ = 0;
        const path = positions(20000, list);
        for (const p of path) {
            const a = asCollide(as, view, p);
            const b = rapierCollide(world, ray, p);
            asHits += a;
            rapierHits += b;
            differ += a === b ? 0 : 1;
        }
        world.free();
        out[set] = {
            colliders: list.length,
            insideAsGrid: list.filter((o) => Math.abs(o.x) < SPAN && Math.abs(o.z) < SPAN).length,
            buildMs: { as: median(asBuild), rapier: median(rapierBuild) },
            queries: path.length,
            asLandings: asHits,
            rapierLandings: rapierHits,
            disagreements: differ,
        };
    }
    return out;
}
