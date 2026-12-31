/**
 * (a) Character: walk, slopes, steps, ledge drop, overhang.
 *
 * Timing and determinism: one seeded walk on the game's real terrain.
 *   current-controller  resolveCharacterMovement + reconcileGroundedEyeY, real AS ground
 *   current-full-step   the whole production updatePhysics (empty world)
 *   rapier / rapier-step  KinematicCharacterController on a heightfield of the same terrain
 *
 * Behaviour: platform probes drive the production updatePhysics against real
 * registerPlatform() boxes; ramp probes drive the production controller against
 * an analytic height function (platforms cannot slope).
 */
import { DT, loadRapier, rng } from '../lib/common.mjs';
import { loadGame } from '../lib/game.mjs';
import { makeRapierCharacter } from '../lib/rapier-character.mjs';

// 256 cells: a power of two, or rays on grid lines can miss (see b's heightfieldRayMisses).
const HALF = 64;
const CELL = 0.5;
const ORIGIN = { x: 0, y: 0, z: 0 };
// The walk stays within 40 m of this point: dry ground, clear of Melody Lake.
export const WALK_HOME = { x: 0, z: -100 };

/** The same inputs for every engine: headings follow a virtual point, never the engine. */
export function walkInputs(n, home, seed = 2026) {
    const next = rng(seed);
    const out = [];
    let vx = home.x;
    let vz = home.z;
    let heading = 0;
    let hold = 0;
    let sprint = false;
    for (let i = 0; i < n; i++) {
        if (hold-- <= 0) {
            hold = 30 + Math.floor(next() * 90);
            sprint = next() < 0.3;
            heading = next() * Math.PI * 2;
            if (Math.hypot(vx - home.x, vz - home.z) > 40) {
                heading = Math.atan2(home.z - vz, home.x - vx);
            }
        }
        const speed = sprint ? 22.5 : 14;
        const dx = Math.cos(heading);
        const dz = Math.sin(heading);
        vx += dx * speed * DT;
        vz += dz * speed * DT;
        out.push({
            target: { x: dx * speed, z: dz * speed },
            yaw: Math.atan2(-dx, -dz),
            sprint,
            jump: next() < 0.02,
        });
    }
    return out;
}

function terrainWorld(R, g, home) {
    const world = new R.World({ x: 0, y: -21.5, z: 0 });
    const cells = (2 * HALF) / CELL;
    const heights = new Float32Array((cells + 1) * (cells + 1));
    for (let col = 0; col <= cells; col++) {
        for (let row = 0; row <= cells; row++) {
            heights[col * (cells + 1) + row] = g.ground.getGroundHeight(
                home.x - HALF + col * CELL,
                home.z - HALF + row * CELL
            );
        }
    }
    world.createCollider(
        R.ColliderDesc.heightfield(cells, cells, heights, {
            x: 2 * HALF,
            y: 1,
            z: 2 * HALF,
        }).setTranslation(home.x, 0, home.z)
    );
    world.step();
    return world;
}

/** The production ground follow, as updateDefaultState applies it after the controller. */
function controllerStep(g, inputs, i) {
    const { player, ground } = g;
    const input = inputs[i];
    const prev = i > 0 && inputs[i - 1].jump;
    g.resolveCharacterMovement(DT, player, input.target, input.jump, input.jump && !prev, g.query);
    if (player.isGrounded || player.velocity.y <= 0) {
        const y = ground.reconcileGroundedEyeY(
            player.position.y,
            player.position.x,
            player.position.z,
            DT,
            { isGrounded: player.isGrounded, velocityY: player.velocity.y }
        );
        if (y !== player.position.y) {
            player.position.y = y;
            if (player.isGrounded) player.velocity.y = 0;
        }
    }
}

export async function create({ config, variant = 'compat', steps }) {
    const g = await loadGame();
    const home = WALK_HOME;
    const inputs = walkInputs(steps, home);
    const startFeet = () => g.ground.getGroundHeight(home.x, home.z);
    g.query = {
        sampleFootprint: g.ground.sampleGroundFootprint,
        getGroundHeight: g.ground.getPlayerGroundHeight,
    };
    const state = () => [
        g.player.position.x,
        g.player.position.y,
        g.player.position.z,
        g.player.velocity.x,
        g.player.velocity.y,
        g.player.velocity.z,
    ];

    if (config === 'current-controller') {
        return () => {
            g.place(home.x, startFeet(), home.z);
            g.player.controllerClock = 0;
            g.ground.invalidateHeightCache();
            return { step: (i) => controllerStep(g, inputs, i), state };
        };
    }
    if (config === 'current-full-step') {
        return () => {
            g.place(home.x, startFeet(), home.z);
            g.player.controllerClock = 0;
            g.ground.invalidateHeightCache();
            return {
                step(i) {
                    const input = inputs[i];
                    g.keyStates.forward = true;
                    g.keyStates.sprint = input.sprint;
                    g.keyStates.jump = input.jump;
                    g.camera.rotation.y = input.yaw;
                    g.updatePhysics(DT, g.camera, g.controls, g.keyStates, g.audio);
                },
                state,
            };
        };
    }

    const R = await loadRapier(variant);
    const world = terrainWorld(R, g, home);
    const stepWorld = config === 'rapier-step';
    return () => {
        const ch = makeRapierCharacter(R, world, g.CONFIG, g.player.gravity, {
            x: home.x,
            y: startFeet(),
            z: home.z,
        });
        let kccWorld = world;
        return {
            step(i) {
                const input = inputs[i];
                const prev = i > 0 && inputs[i - 1].jump;
                ch.step(DT, input.target, input.jump, input.jump && !prev);
                if (stepWorld) kccWorld.step();
            },
            state: () => [
                ch.pos.x,
                ch.pos.y,
                ch.pos.z,
                ch.velocity.x,
                ch.velocity.y,
                ch.velocity.z,
            ],
        };
    };
}

// ---------------------------------------------------------------------------
// Behaviour probes
// ---------------------------------------------------------------------------

const BASE = 20; // flat floor height for the platform probes, far above the terrain
const C = { x: 0, z: -100 }; // outside the lake bounds

function box(x0, x1, top, bottom = BASE, z0 = -6, z1 = 6) {
    return {
        minX: C.x + x0,
        maxX: C.x + x1,
        minZ: C.z + z0,
        maxZ: C.z + z1,
        minY: bottom,
        maxY: top,
    };
}

/** Walk +x for `steps` over `boxes` on the production path. */
function probeCurrent(g, { boxes, start, speed, steps }) {
    g.ground.clearPlatforms();
    [box(-30, 30, BASE, BASE - 1, -30, 30), ...boxes].forEach((b, i) =>
        g.ground.registerPlatform({ id: `probe${i}`, priority: 1, ...b })
    );
    g.place(C.x + start.x, start.y, C.z);
    const idle = () => g.updatePhysics(DT, g.camera, g.controls, g.keyStates, g.audio);
    for (let i = 0; i < 10; i++) idle();
    g.camera.rotation.y = -Math.PI / 2;
    g.keyStates.forward = true;
    g.keyStates.sneak = speed === 5;
    g.keyStates.sprint = speed === 22.5;
    const trace = [];
    for (let i = 0; i < steps; i++) {
        idle();
        trace.push({
            x: g.player.position.x - C.x,
            feet: g.player.position.y - g.CONFIG.player.eyeHeight - BASE,
            grounded: g.player.isGrounded,
        });
    }
    return trace;
}

function probeRapier(R, g, { boxes, start, speed, steps }) {
    const world = new R.World({ x: 0, y: -21.5, z: 0 });
    for (const b of [box(-30, 30, BASE, BASE - 1, -30, 30), ...boxes]) {
        world.createCollider(
            R.ColliderDesc.cuboid(
                (b.maxX - b.minX) / 2,
                (b.maxY - b.minY) / 2,
                (b.maxZ - b.minZ) / 2
            ).setTranslation((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2)
        );
    }
    const skin = g.CONFIG.player.skinWidth;
    const ch = makeRapierCharacter(R, world, g.CONFIG, g.player.gravity, {
        x: C.x + start.x,
        y: start.y + skin,
        z: C.z,
    });
    world.step();
    for (let i = 0; i < 10; i++) ch.step(DT, ORIGIN);
    const trace = [];
    for (let i = 0; i < steps; i++) {
        ch.step(DT, { x: speed, z: 0 });
        trace.push({ x: ch.pos.x - C.x, feet: ch.feetY() - BASE, grounded: ch.grounded });
    }
    world.free();
    return trace;
}

const r2 = (v) => Math.round(v * 100) / 100;

function platformProbes(R, g) {
    const both = (spec, read) => ({
        current: read(probeCurrent(g, spec)),
        rapier: read(probeRapier(R, g, spec)),
    });
    const steps = {};
    for (const h of [0.2, 0.3, 0.34, 0.4, 0.5, 1.0, 2.0]) {
        steps[`${h} m`] = both(
            { boxes: [box(0, 12, BASE + h)], start: { x: -3, y: BASE }, speed: 14, steps: 45 },
            (t) => ({
                climbed: t.at(-1).feet > h - 0.1,
                endX: r2(t.at(-1).x),
                feet: r2(t.at(-1).feet),
            })
        );
        const alone = controllerClimb(g, (x) => (x >= 0 ? h : 0), 14, false);
        steps[`${h} m`].controllerAlone = { climbed: alone > h - 0.1 };
    }
    const ledge = {};
    for (const speed of [5, 14, 22.5]) {
        ledge[`${speed} m/s`] = both(
            {
                boxes: [box(-12, 0, BASE + 3)],
                start: { x: -3, y: BASE + 3 },
                speed,
                steps: 150,
            },
            (t) => {
                const off = t.findIndex((s) => !s.grounded && s.feet < 2.9);
                const down = t.findIndex((s, i) => i > off && s.grounded && s.feet < 0.2);
                return {
                    leftAtX: r2(t[off]?.x),
                    landedAtX: r2(t[down]?.x),
                    airSteps: down - off,
                };
            }
        );
    }
    const overhang = both(
        {
            boxes: [box(0, 6, BASE + 6, BASE + 5.4)],
            start: { x: -3, y: BASE },
            speed: 14,
            steps: 60,
        },
        (t) => ({ highestFeet: r2(Math.max(...t.map((s) => s.feet))), endX: r2(t.at(-1).x) })
    );
    g.ground.clearPlatforms();
    return { steps, ledgeDrop3m: ledge, walkUnderDeck6m: overhang };
}

/** Footprint query over an analytic height function, as sampleGroundFootprint computes it. */
function analyticQuery(THREE, height) {
    const d = 0.05;
    const tx = new THREE.Vector3();
    const tz = new THREE.Vector3();
    const normal = new THREE.Vector3();
    return {
        getGroundHeight: height,
        sampleFootprint(x, z, radius, points) {
            let minY = height(x, z);
            let maxY = minY;
            let sum = minY;
            for (let i = 0; i < points; i++) {
                const a = (i / points) * Math.PI * 2;
                const y = height(x + Math.cos(a) * radius, z + Math.sin(a) * radius);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
                sum += y;
            }
            tx.set(2 * d, height(x + d, z) - height(x - d, z), 0).normalize();
            tz.set(0, height(x, z + d) - height(x, z - d), 2 * d).normalize();
            normal.crossVectors(tz, tx).normalize();
            if (normal.y < 0.2) {
                normal.y = 0.2;
                normal.normalize();
            }
            return { minY, maxY, avgY: sum / (points + 1), normal };
        },
    };
}

/** reconcileGroundedEyeY with the eye target from the analytic height. */
function reconcile(CONFIG, player, height) {
    const eyeY = height(player.position.x, player.position.z) + CONFIG.player.eyeHeight;
    const y = player.position.y;
    let next = y;
    if (y < eyeY) next = eyeY;
    else if (player.isGrounded && player.velocity.y <= 0.05) {
        if (y - eyeY <= CONFIG.ground.platformElevationThreshold) {
            next = y + (eyeY - y) * Math.min(DT * CONFIG.ground.followLerpSpeed, 1);
        }
    }
    if (next !== y) {
        player.position.y = next;
        if (player.isGrounded) player.velocity.y = 0;
    }
}

/** Highest feet height reached walking +x from x = -3 for 1.5 s on an analytic surface. */
function controllerClimb(g, height, speed, follow) {
    const query = analyticQuery(g.THREE, height);
    g.place(-3, 0, 0);
    g.player.isGrounded = true;
    let best = 0;
    for (let i = 0; i < 90; i++) {
        g.resolveCharacterMovement(DT, g.player, { x: speed, z: 0 }, false, false, query);
        if (follow && (g.player.isGrounded || g.player.velocity.y <= 0)) {
            reconcile(g.CONFIG, g.player, height);
        }
        best = Math.max(best, g.player.position.y - g.CONFIG.player.eyeHeight);
    }
    return best;
}

function rampProbes(R, g) {
    const out = {};
    for (const deg of [20, 30, 40, 44, 46, 50, 60]) {
        const run = 6;
        const rise = run * Math.tan((deg * Math.PI) / 180);
        const height = (x) => (x <= 0 ? 0 : x >= run ? rise : (x / run) * rise);
        for (const speed of [14, 22.5]) {
            const best = controllerClimb(g, height, speed, true);
            const alone = controllerClimb(g, height, speed, false);

            const world = new R.World({ x: 0, y: -21.5, z: 0 });
            world.createCollider(R.ColliderDesc.cuboid(20, 0.5, 6).setTranslation(0, -0.5, 0));
            const wedge = [];
            for (const z of [-6, 6]) wedge.push(0, 0, z, run, 0, z, run, rise, z);
            world.createCollider(R.ColliderDesc.convexHull(new Float32Array(wedge)));
            world.createCollider(
                R.ColliderDesc.cuboid(5, rise / 2, 6).setTranslation(run + 5, rise / 2, 0)
            );
            const ch = makeRapierCharacter(R, world, g.CONFIG, g.player.gravity, {
                x: -3,
                y: g.CONFIG.player.skinWidth,
                z: 0,
            });
            ch.grounded = true;
            world.step();
            let bestR = 0;
            for (let i = 0; i < 90; i++) {
                ch.step(DT, { x: speed, z: 0 });
                bestR = Math.max(bestR, ch.feetY());
            }
            world.free();
            out[`${deg}° at ${speed} m/s`] = {
                rise: r2(rise),
                current: r2(best),
                controllerAlone: r2(alone),
                rapier: r2(bestR),
            };
        }
    }
    return out;
}

/** Free-running walk on real terrain: how soon and how far the two paths part. */
function walkDifference(R, g, steps) {
    const home = WALK_HOME;
    const inputs = walkInputs(steps, home);
    g.query = {
        sampleFootprint: g.ground.sampleGroundFootprint,
        getGroundHeight: g.ground.getPlayerGroundHeight,
    };
    g.ground.clearPlatforms();
    const feet = g.ground.getGroundHeight(home.x, home.z);
    g.place(home.x, feet, home.z);
    g.player.controllerClock = 0;
    const world = terrainWorld(R, g, home);

    // How closely the heightfield reproduces the game's terrain (no character yet).
    const ray = new R.Ray({ x: 0, y: 200, z: 0 }, { x: 0, y: -1, z: 0 });
    const next = rng(7);
    let maxTerrainError = 0;
    let missedRays = 0;
    for (let i = 0; i < 2000; i++) {
        const x = home.x + (next() - 0.5) * HALF;
        const z = home.z + (next() - 0.5) * HALF;
        ray.origin.x = x;
        ray.origin.z = z;
        const hit = world.castRay(ray, 400, true);
        if (!hit) {
            missedRays++;
            continue;
        }
        maxTerrainError = Math.max(
            maxTerrainError,
            Math.abs(200 - hit.timeOfImpact - g.ground.getGroundHeight(x, z))
        );
    }
    const ch = makeRapierCharacter(R, world, g.CONFIG, g.player.gravity, {
        x: home.x,
        y: feet,
        z: home.z,
    });

    let groundedCurrent = 0;
    let groundedRapier = 0;
    let firstDivergence = -1;
    let maxGap = 0;
    for (let i = 0; i < steps; i++) {
        const prev = i > 0 && inputs[i - 1].jump;
        controllerStep(g, inputs, i);
        ch.step(DT, inputs[i].target, inputs[i].jump, inputs[i].jump && !prev);
        groundedCurrent += g.player.isGrounded ? 1 : 0;
        groundedRapier += ch.grounded ? 1 : 0;
        const gap = Math.hypot(g.player.position.x - ch.pos.x, g.player.position.z - ch.pos.z);
        if (gap > 0.5 && firstDivergence < 0) firstDivergence = i;
        maxGap = Math.max(maxGap, gap);
    }
    world.free();
    return {
        steps,
        maxTerrainErrorM: Math.round(maxTerrainError * 1000) / 1000,
        missedTerrainRays: `${missedRays} of 2000`,
        groundedPctCurrent: r2((100 * groundedCurrent) / steps),
        groundedPctRapier: r2((100 * groundedRapier) / steps),
        firstStepOver05m: firstDivergence,
        maxHorizontalGapM: r2(maxGap),
    };
}

function jumpProbe(R, g) {
    const flat = () => 0;
    const query = analyticQuery(g.THREE, flat);
    g.place(0, 0, 0);
    g.player.isGrounded = true;
    const world = new R.World({ x: 0, y: -21.5, z: 0 });
    world.createCollider(R.ColliderDesc.cuboid(20, 0.5, 20).setTranslation(0, -0.5, 0));
    const ch = makeRapierCharacter(R, world, g.CONFIG, g.player.gravity, {
        x: 0,
        y: g.CONFIG.player.skinWidth,
        z: 0,
    });
    ch.grounded = true;
    world.step();
    const cur = { apex: 0, airSteps: 0 };
    const rap = { apex: 0, airSteps: 0 };
    for (let i = 0; i < 90; i++) {
        g.resolveCharacterMovement(DT, g.player, ORIGIN, i === 5, i === 5, query);
        cur.apex = Math.max(cur.apex, g.player.position.y - g.CONFIG.player.eyeHeight);
        cur.airSteps += g.player.isGrounded ? 0 : 1;
        ch.step(DT, ORIGIN, i === 5, i === 5);
        rap.apex = Math.max(rap.apex, ch.feetY());
        rap.airSteps += ch.grounded ? 0 : 1;
    }
    world.free();
    return {
        current: { apexM: r2(cur.apex), airSteps: cur.airSteps },
        rapier: { apexM: r2(rap.apex), airSteps: rap.airSteps },
    };
}

export async function behaviour({ variant = 'compat' }) {
    const g = await loadGame();
    const R = await loadRapier(variant);
    return {
        walk: walkDifference(R, g, 3600),
        ...platformProbes(R, g),
        ramps: rampProbes(R, g),
        flatJump: jumpProbe(R, g),
    };
}
