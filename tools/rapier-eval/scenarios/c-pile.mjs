/**
 * (c) Rigid-body pile: the same spheres, boxes and capsules dropped on the same
 * flat floor (a registered ground platform, so neither side rolls downhill).
 *
 *   as            assembly/rigidbody.ts as built (64-body cap)
 *   as200         a copy of assembly/ compiled with the cap raised to 200
 *                 (.build/, made by run.mjs; never shipped)
 *   rapier        dynamic bodies, rotations on
 *   rapier-norot  rotations locked, the closest match to the AS solver
 *   rapier-bare   rapier, calling PhysicsPipeline.step alone: without the
 *                 per-step JavaScript bookkeeping of World.step (internal API,
 *                 measured only to attribute the cost)
 */
import { resolve } from 'node:path';
import { DT, HARNESS, loadAs, loadRapier, rng } from '../lib/common.mjs';

const C = { x: 0, z: -80 };
const HALF = 45;
const FLOOR = 20; // above the terrain, clear of the lake bounds
const GRAVITY = -22; // assembly/rigidbody.ts
const SPHERE = 0;
const CAPSULE = 1;
const BOX = 2;
const STRIDE = 16;

function spawnList(n, groundY) {
    const next = rng(64);
    const side = Math.ceil(Math.cbrt(n));
    return Array.from({ length: n }, (_, i) => ({
        shape: [SPHERE, BOX, CAPSULE][i % 3],
        x: C.x + ((i % side) - side / 2) * 1.15 + (next() - 0.5) * 0.1,
        y: groundY + 1.5 + Math.floor(i / (side * side)) * 1.25,
        z: C.z + ((Math.floor(i / side) % side) - side / 2) * 1.15 + (next() - 0.5) * 0.1,
    }));
}

const DIMS = {
    [SPHERE]: [0.5, 0.5, 0.5],
    [CAPSULE]: [0.35, 0.25, 0.35],
    [BOX]: [0.45, 0.45, 0.45],
};

function summary(points, asleep) {
    let top = 0;
    let spread = 0;
    let below = 0;
    for (const p of points) {
        const above = p.y - FLOOR;
        top = Math.max(top, above);
        spread = Math.max(spread, Math.hypot(p.x - C.x, p.z - C.z));
        if (above < 0.2) below++;
    }
    const r2 = (v) => Math.round(v * 100) / 100;
    return { bodies: points.length, asleep, topM: r2(top), spreadM: r2(spread), sunk: below };
}

export async function create({ config, bodies = 64, variant = 'compat', steps }) {
    const as = await loadAs(
        config === 'as200' ? resolve(HARNESS, '.build/as-200.wasm') : undefined
    );
    const list = spawnList(bodies, FLOOR);

    as.addGroundPlatform(C.x - HALF, C.x + HALF, C.z - HALF, C.z + HALF, FLOOR);
    as.invalidateGroundCache();

    if (config.startsWith('as')) {
        const pointer = as.initRigidBodySystem();
        return () => {
            as.rbClear();
            as.rbDisablePlayerProxy();
            const ids = list.map((b) =>
                as.rbSpawn(b.shape, b.x, b.y, b.z, 1, 0.2, 0.6, ...DIMS[b.shape], 0)
            );
            if (ids.some((id) => id < 0)) {
                throw new Error(`AS refused a body (capacity ${as.rbCapacity()})`);
            }
            const view = () =>
                new Float32Array(as.memory.buffer, pointer, as.rbCapacity() * STRIDE);
            const pool = view();
            const out = new Float64Array(bodies * 6);
            let now = 0;
            return {
                step() {
                    now += DT * 1000;
                    as.stepRigidBodies(DT, now);
                },
                state() {
                    for (let i = 0; i < bodies; i++) {
                        for (let f = 0; f < 6; f++) out[i * 6 + f] = pool[ids[i] * STRIDE + f];
                    }
                    return out;
                },
                finish: () =>
                    summary(
                        ids.map((id) => ({
                            x: pool[id * STRIDE],
                            y: pool[id * STRIDE + 1],
                            z: pool[id * STRIDE + 2],
                        })),
                        ids.filter((id) => as.rbIsSleeping(id) === 1).length
                    ),
            };
        };
    }

    const R = await loadRapier(variant);

    return () => {
        const world = new R.World({ x: 0, y: GRAVITY, z: 0 });
        world.timestep = DT;
        world.createCollider(
            R.ColliderDesc.cuboid(HALF, 1, HALF)
                .setTranslation(C.x, FLOOR - 1, C.z)
                .setFriction(0.6)
        );
        const handles = list.map((b) => {
            let desc = R.RigidBodyDesc.dynamic().setTranslation(b.x, b.y, b.z);
            // Rapier has no rolling friction; without damping spheres never stop.
            desc = desc.setAngularDamping(0.5);
            if (config === 'rapier-norot') desc = desc.lockRotations();
            const body = world.createRigidBody(desc);
            const [d1, d2, d3] = DIMS[b.shape];
            const shape =
                b.shape === SPHERE
                    ? R.ColliderDesc.ball(d1)
                    : b.shape === BOX
                      ? R.ColliderDesc.cuboid(d1, d2, d3)
                      : R.ColliderDesc.capsule(d2, d1);
            world.createCollider(shape.setMass(1).setRestitution(0.2).setFriction(0.6), body);
            return body;
        });
        const out = new Float64Array(bodies * 10);
        const t = { x: 0, y: 0, z: 0 };
        const q = { x: 0, y: 0, z: 0, w: 1 };
        const v = { x: 0, y: 0, z: 0 };
        return {
            step:
                config === 'rapier-bare'
                    ? () =>
                          world.physicsPipeline.step(
                              world.gravity,
                              world.integrationParameters,
                              world.islands,
                              world.broadPhase,
                              world.narrowPhase,
                              world.bodies,
                              world.colliders,
                              world.softBodies,
                              world.impulseJoints,
                              world.multibodyJoints,
                              world.ccdSolver
                          )
                    : () => world.step(),
            state() {
                for (let i = 0; i < bodies; i++) {
                    handles[i].translation(t);
                    handles[i].rotation(q);
                    handles[i].linvel(v);
                    out.set([t.x, t.y, t.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z], i * 10);
                }
                return out;
            },
            finish() {
                const snapshot = world.takeSnapshot();
                return {
                    ...summary(
                        handles.map((h) => h.translation()),
                        handles.filter((h) => h.isSleeping()).length
                    ),
                    snapshotBytes: snapshot.length,
                };
            },
            free: () => world.free(),
        };
    };
}
