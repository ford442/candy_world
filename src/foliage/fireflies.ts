import * as THREE from 'three';
import {
    attribute,
    float,
    instanceIndex,
    vec3,
    mix,
    sin,
    color,
    positionGeometry,
    max,
    length,
    min,
} from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
    uTime,
    uAudioHigh,
    uPlayerPosition,
    sharedGeometries,
    createJuicyRimLight,
} from './material-core.ts';
import { instanceKey01, seasonDensityKeep, uSeasonSpawn } from './material-core/season-nodes.ts';

/** How far a firefly strays from its anchor, per axis (the two-sine axes reach 1.35x). */
const WANDER = { x: 1.2, y: 0.6, z: 1.2 };
/** Fireflies closer than this to the player are pushed away. */
const REPEL_RADIUS = 5.0;
/** Share of the distance inside the radius that a firefly is pushed (below 1, so none cross). */
const REPEL_STRENGTH = 0.6;
const MIN_HEIGHT = 0.5;

/**
 * Fireflies, moved entirely in the vertex stage from `uTime` and two per-instance
 * attributes: nothing to dispatch, and the same graph on WebGPU and WebGL2.
 *
 * Do not read a storage buffer here. three's GLSL builder turns one into a vertex
 * attribute and drops the `.element(index)`, so a non-instanced buffer is read per
 * *vertex*: each corner of a firefly lands on a different firefly, and the swarm
 * draws as field-sized additive triangles that whiten the screen.
 */
export function createFireflies(count = 150, areaSize = 100) {
    const anchors = new Float32Array(count * 3);
    const phases = new Float32Array(count); // Drives wander and blink

    for (let i = 0; i < count; i++) {
        anchors[i * 3] = (Math.random() - 0.5) * areaSize;
        anchors[i * 3 + 1] = 1.0 + Math.random() * 5.0; // Keep above ground (1.0 to 6.0)
        anchors[i * 3 + 2] = (Math.random() - 0.5) * areaSize;
        phases[i] = Math.random() * Math.PI * 2;
    }

    // Low-poly sphere; a clone, because the instance attributes belong to this swarm.
    const geometry = sharedGeometries.sphereLow.clone();
    geometry.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));
    geometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));

    // TSL Material
    const material = new MeshStandardNodeMaterial({
        roughness: 0.4,
        metalness: 0.1,
        transparent: true, // Needed for opacity fade
        depthWrite: false, // Don't occlude other fireflies
        blending: THREE.AdditiveBlending,
    });

    // --- TSL Vertex Logic ---
    const anchor = attribute('aAnchor', 'vec3');
    const phase = attribute('aPhase', 'float');

    // Wander: sines with unrelated rates, offset per firefly, so paths do not repeat visibly.
    const wave = (rate: number, offset: number) => sin(uTime.mul(rate).add(phase.mul(offset)));
    const wander = vec3(
        wave(0.43, 1.0).add(wave(0.97, 2.3).mul(0.35)),
        wave(0.61, 1.7),
        wave(0.37, 3.1).add(wave(0.83, 1.3).mul(0.35))
    ).mul(vec3(WANDER.x, WANDER.y, WANDER.z));
    const drifted = anchor.add(wander);

    // Player repulsion, as an offset from the drifting position.
    const away = drifted.sub(uPlayerPosition);
    const distance = length(away);
    const push = max(float(0.0), float(REPEL_RADIUS).sub(distance)).mul(REPEL_STRENGTH);
    const pushed = drifted.add(away.div(max(distance, float(0.001))).mul(push));
    const center = vec3(pushed.x, max(pushed.y, float(MIN_HEIGHT)), pushed.z);

    // Size: a small pulse, plus excitement on audio highs.
    const baseScale = float(0.15);
    const audioPulse = uAudioHigh.mul(0.5);
    const scalePulse = sin(uTime.mul(5.0).add(phase)).mul(0.1);

    // Seasons thin the swarm (CONFIG.season.spawnScale.fireflies).
    const seasonKeep = seasonDensityKeep(instanceKey01(instanceIndex), uSeasonSpawn.fireflies);
    const finalScale = baseScale.add(scalePulse).add(audioPulse.mul(0.2)).mul(seasonKeep);

    material.positionNode = center.add(positionGeometry.mul(finalScale));

    // --- TSL Color/Emissive Logic ---

    // Blink Logic
    const blinkSpeed = float(2.0);
    const blink = sin(uTime.mul(blinkSpeed).add(phase)); // -1 to 1
    const sharpBlink = max(float(0.0), blink); // 0 to 1

    // Colors
    const colorA = color(0x88ff00); // Green
    const colorB = color(0xffff00); // Gold

    // Mix based on intensity/blink
    const intensity = sharpBlink.add(uAudioHigh.mul(3.0)); // Audio boost
    const mixFactor = min(float(1.0), intensity.mul(0.5));
    const baseColor = mix(colorA, colorB, mixFactor);

    material.colorNode = baseColor;

    // Juicy Rim Light (The "Palette" Polish)
    // Makes them look like magical glass orbs
    const rim = createJuicyRimLight(baseColor, float(2.0), float(3.0), null);

    // Emissive = Base Glow + Rim
    const glow = baseColor.mul(intensity);
    material.emissiveNode = glow.add(rim);

    // Opacity
    material.opacityNode = min(float(1.0), intensity.add(0.2));

    const fireflies = new THREE.InstancedMesh(geometry, material, count);
    fireflies.userData.isFireflies = true;
    fireflies.frustumCulled = false; // Instances are placed by the shader

    return fireflies;
}
