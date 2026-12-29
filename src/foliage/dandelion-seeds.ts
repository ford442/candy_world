import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
    attribute,
    float,
    sin,
    cos,
    positionGeometry,
    normalLocal,
    exp,
    rotate,
    vec3,
    smoothstep,
    step,
} from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
    uTime,
    uWindDirection,
    uWindStrength,
    createSugarSparkle,
} from './material-core.ts';
import { seasonSpawnCpu } from './material-core/season-nodes.ts';
import { createJuicyRimLight, asNode, type FloatNode } from './material-core.ts';
import { SpawnRing } from './spawn-ring.ts';

const MAX_SEEDS = 500;

interface DandelionSeedSystem {
    mesh: THREE.InstancedMesh;
    ring: SpawnRing;
    /** xyz: where it starts, w: `uTime` at birth. */
    spawn: THREE.InstancedBufferAttribute;
    /** xyz: launch velocity, w: seconds it lives. */
    velocity: THREE.InstancedBufferAttribute;
    /** Offsets sway and tumble. */
    phase: THREE.InstancedBufferAttribute;
}

let _system: DandelionSeedSystem | null = null;

// ⚡ OPTIMIZATION: Scratch variables
const _scratchVec3 = new THREE.Vector3();

// Colors
const COLOR_STALK = new THREE.Color(0xffffff); // White
const COLOR_TIP = new THREE.Color(0xffd700); // Gold

/**
 * Seeds blown off cymbal dandelions. {@link spawnDandelionExplosion} writes a
 * seed's spawn data once and the vertex stage floats it from `uTime`.
 */
export function createDandelionSeedSystem(): THREE.InstancedMesh {
    if (_system) return _system.mesh;

    // --- 1. Geometry Construction (Stalk + Tip) ---
    // Reusing logic from DandelionBatcher to match visuals

    // A. Stalk
    const stalkGeo = new THREE.CylinderGeometry(0.005, 0.005, 0.4, 3);
    stalkGeo.translate(0, 0.2, 0); // Pivot at bottom

    // B. Tip
    const tipGeo = new THREE.SphereGeometry(0.04, 6, 6);
    tipGeo.translate(0, 0.4, 0); // Tip at end of stalk

    // Add 'color' attribute to distinguish parts
    const stalkCount = stalkGeo.attributes.position.count;
    const tipCount = tipGeo.attributes.position.count;

    const stalkColors = new Float32Array(stalkCount * 3);
    for (let i = 0; i < stalkCount; i++) {
        stalkColors[i * 3] = COLOR_STALK.r;
        stalkColors[i * 3 + 1] = COLOR_STALK.g;
        stalkColors[i * 3 + 2] = COLOR_STALK.b;
    }
    stalkGeo.setAttribute('color', new THREE.BufferAttribute(stalkColors, 3));

    const tipColors = new Float32Array(tipCount * 3);
    for (let i = 0; i < tipCount; i++) {
        tipColors[i * 3] = COLOR_TIP.r;
        tipColors[i * 3 + 1] = COLOR_TIP.g;
        tipColors[i * 3 + 2] = COLOR_TIP.b;
    }
    tipGeo.setAttribute('color', new THREE.BufferAttribute(tipColors, 3));

    const geometry = mergeGeometries([stalkGeo, tipGeo]);
    geometry.computeBoundingSphere();

    const instanced = (name: string, itemSize: number) => {
        const data = new Float32Array(MAX_SEEDS * itemSize);
        const buffer = new THREE.InstancedBufferAttribute(data, itemSize);
        buffer.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, buffer);
        return buffer;
    };
    const spawn = instanced('aSpawn', 4);
    const velocity = instanced('aVelocity', 4);
    const phase = instanced('aPhase', 1);
    for (let i = 0; i < MAX_SEEDS; i++) {
        spawn.setW(i, -1000); // Long dead
        velocity.setW(i, 1);
    }

    // --- 2. TSL Material ---

    const mat = new MeshStandardNodeMaterial({
        vertexColors: true,
        roughness: 0.8,
        metalness: 0.0,
        transparent: true,
        depthWrite: false,
    });

    const aSpawn = attribute('aSpawn', 'vec4');
    const aVelocity = attribute('aVelocity', 'vec4');

    const spawnPos = aSpawn.xyz;
    const birthTime = aSpawn.w;
    const launch = aVelocity.xyz;
    const lifeSpan = aVelocity.w;
    const randomPhase = attribute('aPhase', 'float');

    // Time & Age
    const age = uTime.sub(birthTime);
    const lifeProgress = age.div(lifeSpan);
    const isAlive = lifeProgress.greaterThan(0.0).and(lifeProgress.lessThan(1.0));

    // Physics: Floating
    // 1. Initial burst with drag
    const drag = float(1.5);
    const burstDist = launch.mul(float(1.0).sub(exp(age.mul(drag).negate()))).div(drag);

    // 2. Wind Drift (starts affecting after initial burst slows down).
    // Like pollen.ts, this advects detached particles rather than bending
    // anchored vertices, so calculateWindSway() is the wrong shape for it —
    // it shares the wind uniforms instead.
    const windInfluence = smoothstep(0.5, 2.0, age);
    // Shared gust — seeds surge on the same swell as the foliage they left.
    const windDrift = uWindDirection.mul(uWindStrength).mul(age.mul(windInfluence));

    // 3. Floating Sway (Sine wave up/down/side)
    const swayFreq = float(2.0);
    const swayAmp = float(0.2);
    const sway = vec3(
        sin(age.mul(swayFreq).add(randomPhase)).mul(swayAmp),
        cos(age.mul(swayFreq.mul(0.7)).add(randomPhase)).mul(swayAmp),
        sin(age.mul(swayFreq.mul(1.3)).add(randomPhase)).mul(swayAmp)
    );

    // 4. Gravity (Very slight downward drift, or updraft)
    const gravity = vec3(0.0, -0.2, 0.0);
    const gravityDrop = gravity.mul(age);

    const particleWorldPos = spawnPos.add(burstDist).add(windDrift).add(sway).add(gravityDrop);

    // Rotation: Tumbling
    const tumbleSpeed = float(2.0);
    const tumbleAngle = age.mul(tumbleSpeed).add(randomPhase);
    // One angle on all three axes (three's rotate() swizzled a float rotation).
    const rotatedLocal = rotate(positionGeometry, vec3(tumbleAngle));

    // Apply Position
    mat.positionNode = particleWorldPos.add(rotatedLocal);

    // Color & Opacity
    const vColor = attribute('color', 'vec3');

    // Sparkle on Gold Tip
    // Detect Gold Tip: Red > 0.5 AND Blue < 0.1
    // Stalk: R=1, G=1, B=1
    // Tip: R=1, G=0.84, B=0
    // Low Blue check works
    const isGold = float(1.0).sub(step(0.1, vColor.b));

    const sparkle = createSugarSparkle(normalLocal, float(40.0), float(0.5), float(2.0));
    const emission = vColor.mul(sparkle).mul(isGold);

    // 🎨 PALETTE: Juicy Rim Light for visual pop
    const rim = createJuicyRimLight(vColor, float(2.0), float(3.0), normalLocal);

    mat.colorNode = vColor;
    mat.emissiveNode = emission.add(rim);

    // Fade Out
    const opacity = float(1.0).sub(smoothstep(0.7, 1.0, lifeProgress));
    mat.opacityNode = opacity.mul(asNode<FloatNode>(isAlive));

    // --- 3. Mesh Setup ---

    const mesh = new THREE.InstancedMesh(geometry, mat, MAX_SEEDS);
    mesh.frustumCulled = false; // Seeds are placed by the shader
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.isDandelionSeedSystem = true;

    const ring = new SpawnRing(MAX_SEEDS, [spawn, velocity, phase]);
    _system = { mesh, ring, spawn, velocity, phase };
    return mesh;
}

export function spawnDandelionExplosion(center: THREE.Vector3, count: number = 24) {
    if (!_system) return;

    // Fewer seeds per burst out of season (CONFIG.season.spawnScale.dandelionSeeds).
    const seasonal = Math.min(Math.round(count * seasonSpawnCpu.dandelionSeeds), MAX_SEEDS);
    if (seasonal <= 0) return;

    const { ring, spawn, velocity, phase } = _system;
    const now = uTime.value as number;
    const first = ring.claim(seasonal);

    for (let i = 0; i < seasonal; i++) {
        const slot = (first + i) % ring.size;

        // Spread out start position slightly (radius of head)
        // Dandelion head radius approx 0.2
        const r = 0.2 * Math.cbrt(Math.random()); // Uniform sphere distribution
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);

        const dx = r * Math.sin(phi) * Math.cos(theta);
        const dy = r * Math.sin(phi) * Math.sin(theta);
        const dz = r * Math.cos(phi);
        spawn.setXYZW(slot, center.x + dx, center.y + dy, center.z + dz, now);

        // Velocity: Explode outward from center
        const speed = 2.0 + Math.random() * 3.0;
        _scratchVec3.set(dx, dy, dz).normalize().multiplyScalar(speed);
        const life = 4.0 + Math.random() * 4.0; // 4-8s
        velocity.setXYZW(slot, _scratchVec3.x, _scratchVec3.y, _scratchVec3.z, life);

        phase.setX(slot, Math.random() * Math.PI * 2);
    }
}
