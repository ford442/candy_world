/**
 * The simulations stepped by the worker test. No imports: the same file is
 * loaded by Node's worker_threads and served to a browser Web Worker.
 */

/** 200 dynamic bodies on a floor plus one character-controller query per step. */
export function rapierSim(R, bodies = 200) {
    const world = new R.World({ x: 0, y: -22, z: 0 });
    world.createCollider(R.ColliderDesc.cuboid(45, 1, 45).setTranslation(0, -1, 0));
    const side = Math.ceil(Math.cbrt(bodies));
    const handles = Array.from({ length: bodies }, (_, i) => {
        const body = world.createRigidBody(
            R.RigidBodyDesc.dynamic()
                .setAngularDamping(0.5)
                .setTranslation(
                    ((i % side) - side / 2) * 1.15,
                    1.5 + Math.floor(i / (side * side)) * 1.25,
                    ((Math.floor(i / side) % side) - side / 2) * 1.15
                )
        );
        world.createCollider(R.ColliderDesc.ball(0.5).setMass(1).setFriction(0.6), body);
        return body;
    });
    const character = world.createCollider(
        R.ColliderDesc.capsule(0.5, 0.4).setTranslation(12, 0.95, 0)
    );
    const kcc = world.createCharacterController(0.05);
    const at = { x: 12, y: 0.95, z: 0 };
    const move = { x: 0, y: 0, z: 0 };
    const t = { x: 0, y: 0, z: 0 };
    const q = { x: 0, y: 0, z: 0, w: 1 };
    return {
        floats: bodies * 7 + 3,
        step(inputX, inputZ) {
            kcc.computeColliderMovement(character, { x: inputX, y: -0.006, z: inputZ });
            kcc.computedMovement(move);
            at.x += move.x;
            at.y += move.y;
            at.z += move.z;
            character.setTranslation(at);
            world.step();
        },
        write(out) {
            for (let i = 0; i < bodies; i++) {
                handles[i].translation(t);
                handles[i].rotation(q);
                out.set([t.x, t.y, t.z, q.x, q.y, q.z, q.w], i * 7);
            }
            out.set([at.x, at.y, at.z], bodies * 7);
        },
    };
}

/** The game's AS rigid bodies at their 64 cap. */
export function asSim(as) {
    const bodies = 64;
    const pointer = as.initRigidBodySystem();
    as.addGroundPlatform(-45, 45, -125, -35, 20);
    as.invalidateGroundCache();
    for (let i = 0; i < bodies; i++) {
        as.rbSpawn(
            0,
            ((i % 4) - 2) * 1.15,
            21.5 + Math.floor(i / 16) * 1.25,
            -80 + ((Math.floor(i / 4) % 4) - 2) * 1.15,
            1,
            0.2,
            0.6,
            0.5,
            0.5,
            0.5,
            0
        );
    }
    let now = 0;
    return {
        floats: bodies * 16,
        step() {
            now += 1000 / 60;
            as.stepRigidBodies(1 / 60, now);
        },
        write(out) {
            const pool = new Float32Array(as.memory.buffer, pointer, bodies * 16);
            out.set(pool);
        },
    };
}

/**
 * Worker side. `header[0]` counts requested steps, `header[1]` finished ones;
 * `input` holds the frame's movement; the state is written back into `state`.
 */
export function serve(sim, shared) {
    const header = new Int32Array(shared, 0, 2);
    const input = new Float32Array(shared, 8, 2);
    const state = new Float32Array(shared, 16, sim.floats);
    let done = 0;
    for (;;) {
        Atomics.wait(header, 0, done);
        if (Atomics.load(header, 0) < 0) return;
        sim.step(input[0], input[1]);
        sim.write(state);
        done++;
        Atomics.store(header, 1, done);
        Atomics.notify(header, 1);
    }
}

export const bytesFor = (floats) => 16 + floats * 4;
