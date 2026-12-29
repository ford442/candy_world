/**
 * (d) Joint chains, hanging clear of the terrain: a 32-link hinge chain released
 * horizontal, a 32-link spring chain and a 16-link welded cantilever.
 * `as` is assembly/joints.ts; `rapier` uses impulse joints at default settings;
 * `rapier-mb` uses multibody (reduced-coordinate) joints.
 */
import { DT, loadAs, loadRapier } from '../lib/common.mjs';

const C = { x: 0, y: 40, z: -100 };
const LINK = 0.5;
const RADIUS = 0.1;
const STRIDE = 16;
const STIFFNESS = 200;
const DAMPING = 10;
const LENGTH = { hinge: 32, spring: 32, fixed: 16 };
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const ZERO = { x: 0, y: 0, z: 0 };

/** Link i sits along +x (hinge, fixed) or hangs below the anchor (spring). */
function linkAt(kind, i) {
    return kind === 'spring'
        ? { x: C.x, y: C.y - LINK * (i + 1), z: C.z }
        : { x: C.x + LINK * (i + 1), y: C.y, z: C.z };
}

const gapStats = () => {
    let max = 0;
    let sum = 0;
    let n = 0;
    return {
        add(v) {
            max = Math.max(max, v);
            sum += v;
            n++;
        },
        result: () => ({
            maxGapM: Math.round(max * 1e4) / 1e4,
            meanGapM: Math.round((sum / n) * 1e4) / 1e4,
        }),
    };
};

export async function create({ config, chain = 'hinge', variant = 'compat' }) {
    const n = LENGTH[chain];
    if (config === 'as') {
        const as = await loadAs();
        const pointer = as.initRigidBodySystem();
        return () => {
            as.rbClear();
            as.jointsClear();
            as.rbDisablePlayerProxy();
            const ids = Array.from({ length: n }, (_, i) => {
                const p = linkAt(chain, i);
                return as.rbSpawn(0, p.x, p.y, p.z, 1, 0, 0, RADIUS, RADIUS, RADIUS, 0);
            });
            const joints = ids.map((id, i) => {
                const prev = i === 0 ? -1 : ids[i - 1];
                if (chain === 'fixed') return as.jointCreateFixed(prev, id);
                if (chain === 'spring') {
                    return as.jointCreateSpring(prev, id, -1, STIFFNESS, DAMPING);
                }
                return as.jointCreateHinge(prev, id, C.x + LINK * i + LINK / 2, C.y, C.z, 0, 0, 1);
            });
            if (joints.some((j) => j < 0)) throw new Error('AS refused a joint');
            const pool = new Float32Array(as.memory.buffer, pointer, 64 * STRIDE);
            const out = new Float64Array(n * 6);
            const gaps = gapStats();
            let now = 0;
            return {
                step() {
                    now += DT * 1000;
                    as.stepRigidBodies(DT, now);
                },
                state() {
                    for (let i = 0; i < n; i++) {
                        for (let f = 0; f < 6; f++) out[i * 6 + f] = pool[ids[i] * STRIDE + f];
                    }
                    for (const j of joints) gaps.add(as.jointGetError(j));
                    return out;
                },
                finish: () => ({
                    ...gaps.result(),
                    tipY: Math.round(pool[ids[n - 1] * STRIDE + 1] * 100) / 100,
                }),
            };
        };
    }

    const R = await loadRapier(variant);
    return () => {
        const world = new R.World({ x: 0, y: -22, z: 0 });
        world.timestep = DT;
        const anchorAt = chain === 'spring' ? linkAt(chain, 0) : C;
        const anchor = world.createRigidBody(
            R.RigidBodyDesc.fixed().setTranslation(anchorAt.x, anchorAt.y, anchorAt.z)
        );
        const links = [];
        const ends = [];
        for (let i = 0; i < n; i++) {
            const p = linkAt(chain, i);
            const body = world.createRigidBody(
                R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z)
            );
            world.createCollider(R.ColliderDesc.ball(RADIUS).setMass(1), body);
            const prev = i === 0 ? anchor : links[i - 1];
            const from = prev.translation();
            let a = ZERO;
            let b = ZERO;
            let data;
            if (chain === 'hinge') {
                const pivot = C.x + LINK * i + LINK / 2;
                a = { x: pivot - from.x, y: 0, z: 0 };
                b = { x: pivot - p.x, y: 0, z: 0 };
                data = R.JointData.revolute(a, b, { x: 0, y: 0, z: 1 });
            } else if (chain === 'spring') {
                // Body origin to body origin, rest = the spawn separation.
                const rest = i === 0 ? 0 : LINK;
                data = R.JointData.spring(rest, STIFFNESS, DAMPING, a, b);
            } else {
                a = { x: p.x - from.x, y: 0, z: 0 };
                data = R.JointData.fixed(a, IDENTITY, b, IDENTITY);
            }
            if (config === 'rapier-mb') world.createMultibodyJoint(data, prev, body, true);
            else world.createImpulseJoint(data, prev, body, true);
            links.push(body);
            ends.push({ prev, body, a, b, rest: chain === 'spring' && i > 0 ? LINK : 0 });
        }
        const out = new Float64Array(n * 10);
        const gaps = gapStats();
        const worldPoint = (body, local) => {
            const t = body.translation();
            const q = body.rotation();
            const tx = 2 * (q.y * local.z - q.z * local.y);
            const ty = 2 * (q.z * local.x - q.x * local.z);
            const tz = 2 * (q.x * local.y - q.y * local.x);
            return {
                x: t.x + local.x + q.w * tx + q.y * tz - q.z * ty,
                y: t.y + local.y + q.w * ty + q.z * tx - q.x * tz,
                z: t.z + local.z + q.w * tz + q.x * ty - q.y * tx,
            };
        };
        return {
            step: () => world.step(),
            state() {
                for (let i = 0; i < n; i++) {
                    const t = links[i].translation();
                    const q = links[i].rotation();
                    const v = links[i].linvel();
                    out.set([t.x, t.y, t.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z], i * 10);
                }
                for (const e of ends) {
                    const p = worldPoint(e.prev, e.a);
                    const s = worldPoint(e.body, e.b);
                    gaps.add(Math.abs(Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z) - e.rest));
                }
                return out;
            },
            finish: () => ({
                ...gaps.result(),
                tipY: Math.round(links[n - 1].translation().y * 100) / 100,
            }),
            free: () => world.free(),
        };
    };
}
