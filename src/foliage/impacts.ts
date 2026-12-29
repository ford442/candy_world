import * as THREE from 'three';
import { attribute, float, sin, exp, positionGeometry, rotate, vec3, smoothstep } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { uTime, uAudioHigh, uAudioLow, asNode, type FloatNode } from './material-core.ts';
import { SpawnRing } from './spawn-ring.ts';

const MAX_PARTICLES = 1000;

export type ImpactType =
    | 'jump'
    | 'land'
    | 'dash'
    | 'berry'
    | 'snare'
    | 'mist'
    | 'rain'
    | 'spore'
    | 'trail'
    | 'muzzle'
    | 'splash'
    | 'magic'
    | 'explosion';

/** `[base, spread]`: a value drawn evenly from `base` to `base + spread`. */
type Range = readonly [base: number, spread: number];
type Rgb = readonly [r: number, g: number, b: number];

interface ImpactProfile {
    /** Particles per burst. */
    count: number;
    /**
     * `ring`: outward in the ground plane at `speed`, and up at `up`.
     * `sphere`: every way at `speed`. `jitter`: up to `speed / 2` on each axis.
     */
    motion: 'ring' | 'sphere' | 'jitter';
    speed: Range;
    up?: Range;
    /** Multiplier on gravity; negative rises. */
    gravity: number;
    life: Range;
    size: Range;
    /** Used when the caller passes no colour, one picked per particle. */
    colors: readonly Rgb[];
}

const LIFE: Range = [0.5, 0.5];
const SIZE: Range = [0.5, 1.0];

// prettier-ignore
const IMPACT_PROFILES: Record<ImpactType, ImpactProfile> = {
    jump:      { count: 20, motion: 'ring',   speed: [0, 2],   up: [3, 4],   gravity: 1,    life: LIFE,         size: SIZE,       colors: [[1, 0.8, 0.2]] },
    land:      { count: 40, motion: 'ring',   speed: [4, 3],   up: [1, 2],   gravity: 1,    life: LIFE,         size: SIZE,       colors: [[0.6, 0.5, 0.4]] },
    dash:      { count: 30, motion: 'sphere', speed: [4, 6],                 gravity: 1,    life: LIFE,         size: SIZE,       colors: [[0, 1, 1]] },
    berry:     { count: 15, motion: 'sphere', speed: [2, 4],                 gravity: 1,    life: LIFE,         size: SIZE,       colors: [[1, 0.6, 0], [1, 0.2, 0.5]] },
    snare:     { count: 25, motion: 'ring',   speed: [2, 3],   up: [2, 5],   gravity: 1,    life: LIFE,         size: SIZE,       colors: [[1, 0.1, 0.1]] },
    mist:      { count: 20, motion: 'ring',   speed: [0, 1.5], up: [2, 3],   gravity: -0.5, life: LIFE,         size: SIZE,       colors: [[0.9, 0.9, 1]] },
    rain:      { count: 30, motion: 'ring',   speed: [0, 1],   up: [-5, -5], gravity: 2,    life: LIFE,         size: SIZE,       colors: [[0.2, 0.2, 1]] },
    spore:     { count: 10, motion: 'ring',   speed: [0, 2],   up: [1, 2],   gravity: -0.2, life: [1.5, 1.5],   size: [0.2, 0.3], colors: [[0, 1, 1], [1, 0, 1], [0.5, 1, 0]] },
    trail:     { count: 1,  motion: 'jitter', speed: [0.5, 0],               gravity: 0,    life: [0.3, 0.2],   size: [0.3, 0.2], colors: [[1, 1, 1]] },
    muzzle:    { count: 5,  motion: 'sphere', speed: [5, 5],                 gravity: 0.5,  life: [0.15, 0.15], size: [0.5, 0.5], colors: [[1, 1, 1]] },
    splash:    { count: 20, motion: 'jitter', speed: [1, 0],                 gravity: 1,    life: LIFE,         size: SIZE,       colors: [[0.2, 0.2, 1]] },
    magic:     { count: 15, motion: 'jitter', speed: [1, 0],                 gravity: 1,    life: LIFE,         size: SIZE,       colors: [[1, 1, 1]] },
    explosion: { count: 50, motion: 'jitter', speed: [1, 0],                 gravity: 1,    life: LIFE,         size: SIZE,       colors: [[1, 1, 1]] },
};

/** A `muzzle` burst with a direction goes that way instead: along it, and off it per axis. */
const MUZZLE_SPEED: Range = [10, 5];
const MUZZLE_SPREAD = 2;

const sample = (range: Range) => range[0] + Math.random() * range[1];

interface ImpactSystem {
    mesh: THREE.InstancedMesh;
    ring: SpawnRing;
    /** xyz: where it starts, w: `uTime` at birth. */
    spawn: THREE.InstancedBufferAttribute;
    /** xyz: launch velocity, w: seconds it lives. */
    velocity: THREE.InstancedBufferAttribute;
    /** rgb, w: size. */
    color: THREE.InstancedBufferAttribute;
    gravity: THREE.InstancedBufferAttribute;
}

let _system: ImpactSystem | null = null;

/**
 * Candy crumbs thrown by jumps, hits and spells. {@link spawnImpact} writes a
 * particle's spawn data once and the vertex stage moves it from `uTime`.
 */
export function createImpactSystem(): THREE.InstancedMesh {
    if (_system) return _system.mesh;

    // OPTIMIZATION: Use Icosahedron (low poly) instead of Sphere
    const geometry = new THREE.IcosahedronGeometry(0.1, 0);
    const instanced = (name: string, itemSize: number) => {
        const data = new Float32Array(MAX_PARTICLES * itemSize);
        const buffer = new THREE.InstancedBufferAttribute(data, itemSize);
        buffer.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, buffer);
        return buffer;
    };
    const spawn = instanced('aSpawn', 4);
    const velocity = instanced('aVelocity', 4);
    const color = instanced('aTint', 4);
    const gravityAttr = instanced('aGravity', 1);
    for (let i = 0; i < MAX_PARTICLES; i++) spawn.setW(i, -1000); // Long dead

    // JUICE: Custom TSL Material for particles
    const mat = new MeshStandardNodeMaterial({
        color: 0xffffff,
        roughness: 0.4,
        metalness: 0.1,
        transparent: true,
        depthWrite: false, // Particles don't occlude
    });

    // --- TSL LOGIC ---
    const aSpawn = attribute('aSpawn', 'vec4');
    const aVelocity = attribute('aVelocity', 'vec4');
    const aTint = attribute('aTint', 'vec4');

    const spawnPos = aSpawn.xyz;
    const birthTime = aSpawn.w;
    const launch = aVelocity.xyz;
    const lifeSpan = aVelocity.w;
    const colorAttr = aTint.rgb;
    const sizeAttr = aTint.w;
    const gravityScale = attribute('aGravity', 'float');

    // Age & Progress
    const age = uTime.sub(birthTime);
    const lifeProgress = age.div(lifeSpan.add(0.0001)); // prevent div by 0
    const isAlive = lifeProgress.greaterThan(0.0).and(lifeProgress.lessThan(1.0));

    // 1. Physics: Explosive Drag + Gravity
    const drag = float(2.0);
    // Integral of v*exp(-drag*t)
    const explosiveDist = launch.mul(float(1.0).sub(exp(age.mul(drag).negate()))).div(drag);

    const gravity = vec3(0.0, -12.0, 0.0); // Slightly heavier gravity for chunks
    const gravityDrop = gravity.mul(gravityScale).mul(age.mul(age).mul(0.5));

    const particleWorldPos = spawnPos.add(explosiveDist).add(gravityDrop);

    // 2. Rotation (Spin)
    const spinSpeed = float(10.0);
    const rotationAngle = age.mul(spinSpeed);
    // One angle on all three axes (three's rotate() swizzled a float rotation).
    const rotatedLocal = rotate(positionGeometry, vec3(rotationAngle));

    // 3. Scaling (Pop in with Elastic Overshoot, Shrink out)
    // 🎨 PALETTE: Make particles pop in fast, overshoot, and slowly shrink
    const popIn = smoothstep(0.0, 0.15, lifeProgress); // 0 -> 1 very quickly
    const fadeOut = float(1.0).sub(smoothstep(0.15, 1.0, lifeProgress)); // 1 -> 0 slowly

    // Elastic bounce: sin(t * freq) * decay
    // We want the bounce to happen right after popIn
    const bouncePhase = lifeProgress.mul(Math.PI * 8.0);
    const bounceDecay = float(1.0).sub(lifeProgress).pow(4.0);
    const elasticBounce = sin(bouncePhase).mul(bounceDecay).mul(0.4); // Max 40% overshoot

    // Combine base size, pop, fade, and bounce
    const baseScale = popIn.mul(fadeOut);

    // Audio Reactivity (Juice): Pulse size with low frequencies (Kick)
    const audioScale = float(1.0).add(uAudioLow.mul(0.5));
    const finalScale = sizeAttr.mul(baseScale.add(elasticBounce).max(0.0)).mul(audioScale);

    // Apply scale to rotated local vertex
    const scaledLocal = rotatedLocal.mul(finalScale);

    // Placed by the spawn data alone; the instance matrices stay identity.
    mat.positionNode = particleWorldPos.add(scaledLocal);

    // 4. Color & Juice
    // Audio Shimmer (Highs add shimmer, Lows add brightness pulse)
    const shimmer = sin(age.mul(20.0).add(uAudioHigh.mul(10.0)))
        .mul(0.2)
        .add(1.0);
    const bassGlow = uAudioLow.mul(1.5);
    const totalGlow = shimmer.add(bassGlow);

    // Fade Out
    const opacity = float(1.0).sub(smoothstep(0.7, 1.0, lifeProgress));

    mat.colorNode = colorAttr.mul(totalGlow);
    mat.opacityNode = opacity.mul(asNode<FloatNode>(isAlive));

    // 5. Mesh Creation
    const mesh = new THREE.InstancedMesh(geometry, mat, MAX_PARTICLES);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false; // Particles are placed by the shader
    mesh.matrixAutoUpdate = false;
    mesh.userData.isImpactSystem = true;

    const ring = new SpawnRing(MAX_PARTICLES, [spawn, velocity, color, gravityAttr]);
    _system = { mesh, ring, spawn, velocity, color, gravity: gravityAttr };
    return mesh;
}

const _tint = { r: 0, g: 0, b: 0 };

export function spawnImpact(
    pos: THREE.Vector3 | { x: number; y: number; z: number },
    type: ImpactType = 'jump',
    color?: number | { r: number; g: number; b: number } | THREE.Color,
    direction?: THREE.Vector3 | { x: number; y: number; z: number }
) {
    if (!_system) return;

    const profile = IMPACT_PROFILES[type] ?? IMPACT_PROFILES.jump;
    const { count, motion, speed, up, colors } = profile;
    const { ring } = _system;
    const now = uTime.value as number;
    const aimed =
        type === 'muzzle' &&
        direction !== undefined &&
        (direction.x !== 0 || direction.y !== 0 || direction.z !== 0);

    if (typeof color === 'number') {
        _tint.r = ((color >> 16) & 255) / 255;
        _tint.g = ((color >> 8) & 255) / 255;
        _tint.b = (color & 255) / 255;
    } else if (color) {
        _tint.r = color.r;
        _tint.g = color.g;
        _tint.b = color.b;
    }

    const first = ring.claim(count);
    for (let i = 0; i < count; i++) {
        const slot = (first + i) % ring.size;

        let vx: number;
        let vy: number;
        let vz: number;
        if (aimed) {
            const along = sample(MUZZLE_SPEED);
            vx = direction.x * along + (Math.random() - 0.5) * MUZZLE_SPREAD;
            vy = direction.y * along + (Math.random() - 0.5) * MUZZLE_SPREAD;
            vz = direction.z * along + (Math.random() - 0.5) * MUZZLE_SPREAD;
        } else if (motion === 'jitter') {
            vx = (Math.random() - 0.5) * speed[0];
            vy = (Math.random() - 0.5) * speed[0];
            vz = (Math.random() - 0.5) * speed[0];
        } else {
            const theta = Math.random() * Math.PI * 2;
            const phi = motion === 'sphere' ? Math.random() * Math.PI : Math.PI / 2;
            const out = sample(speed);
            vx = Math.sin(phi) * Math.cos(theta) * out;
            vy = up ? sample(up) : Math.cos(phi) * out;
            vz = Math.sin(phi) * Math.sin(theta) * out;
        }

        _system.spawn.setXYZW(
            slot,
            pos.x + (Math.random() - 0.5) * 0.5,
            pos.y + (Math.random() - 0.5) * 0.5,
            pos.z + (Math.random() - 0.5) * 0.5,
            now
        );
        _system.velocity.setXYZW(slot, vx, vy, vz, sample(profile.life));
        const size = sample(profile.size);
        if (color !== undefined) {
            _system.color.setXYZW(slot, _tint.r, _tint.g, _tint.b, size);
        } else {
            const [r, g, b] = colors[Math.floor(Math.random() * colors.length)];
            _system.color.setXYZW(slot, r, g, b, size);
        }
        _system.gravity.setX(slot, profile.gravity);
    }
}
