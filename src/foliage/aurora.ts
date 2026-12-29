// src/foliage/aurora.ts

import * as THREE from 'three';
import {
    color,
    float,
    vec3,
    vec4,
    uv,
    mix,
    smoothstep,
    uniform,
    Fn,
    time,
    mx_noise_float,
    positionGeometry,
    dot,
    sin,
} from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { getCIAdjustedCount } from '../core/config.ts';
import { getBiomeUniforms, type BiomeId } from '../systems/biome-uniforms.ts';
import { getSphereGeometry } from '../utils/geometry-dedup.ts';
import {
    uAudioLow,
    uAudioHigh,
    CandyPresets,
    uTime,
    createJuicyRimLight,
} from './material-core.ts';
import { instanceMatrixNode } from './material-core/instance-space.ts';

// Global uniforms for Aurora control
export const uAuroraIntensity = uniform(0.0); // 0.0 to 1.0
export const uAuroraColor = uniform(color(0x00ff99)); // Base color (Greenish default)
export const uAuroraSpeed = uniform(0.2); // Speed of the wave movement

export function createAurora(): THREE.Mesh {
    // Create a tall cylinder for the aurora curtain
    // Radius ~800, Height ~500, High segment count for smooth waves
    const geometry = new THREE.CylinderGeometry(800, 800, 500, 128, 32, true);
    geometry.translate(0, 300, 0); // Lift it up into the sky

    // TSL Shader Logic
    const mainAurora = (Fn as any)(() => {
        const vUv = uv();

        // 1. Organic Curtain Movement (Noise-based)
        // Displace UVs with noise to create "folds"
        // Bass boosts speed slightly
        const timeScaled = time.mul(uAuroraSpeed.add(uAudioLow.mul(0.1)));

        // Large slow wave
        const noise1 = mx_noise_float(vec3(vUv.x.mul(5.0), timeScaled.mul(0.5), float(0.0)));
        // Smaller fast ripple
        const noise2 = mx_noise_float(
            vec3(vUv.x.mul(15.0).add(noise1), timeScaled.mul(1.5), float(0.0))
        );

        const distortedX = vUv.x.add(noise1.mul(0.2)).add(noise2.mul(0.1));

        // 2. Vertical Rays
        // High frequency noise for the "curtain rays"
        const rayNoise = mx_noise_float(vec3(distortedX.mul(30.0), float(0.0), float(0.0)));
        const rayIntensity = smoothstep(0.3, 0.7, rayNoise).mul(0.8).add(0.2);

        // 3. Audio Reactivity (Juice)
        // Bass pushes the curtain "up" (modulates vertical fade)
        const bassLift = uAudioLow.mul(0.2);

        // Treble adds "sparkle" or "shimmer" to the rays
        const shimmer = uAudioHigh.mul(
            mx_noise_float(vec3(vUv.x.mul(100.0), time.mul(5.0), vUv.y))
        );

        // 4. Vertical Fade (Soft top and bottom)
        const bottomFade = smoothstep(0.0, 0.3, vUv.y.add(bassLift));
        const topFade = float(1.0).sub(smoothstep(0.7, 1.0, vUv.y));
        const verticalFade = bottomFade.mul(topFade);

        // 5. Spectral Color Shift
        // Base color mixed with a "Magic" color (Purple/Pink) based on height and Audio
        const magicColor = color(0x9933ff);
        // More purple when bass hits or at top
        const colorMix = vUv.y.mul(0.5).add(uAudioLow.mul(0.4)).min(1.0);

        const finalColorRGB = mix(uAuroraColor, magicColor, colorMix).add(
            getBiomeUniforms('sky_moon').noteColor.mul(0.12)
        );

        // 6. Combine
        // Rays + Shimmer + Fade + Global Intensity
        const combinedIntensity = rayIntensity.add(shimmer).mul(verticalFade).mul(uAuroraIntensity);

        return vec4(finalColorRGB, combinedIntensity);
    });

    const material = new MeshBasicNodeMaterial();
    material.colorNode = mainAurora();
    material.transparent = true;
    material.blending = THREE.AdditiveBlending;
    material.side = THREE.DoubleSide;
    material.depthWrite = false;
    material.fog = false; // Aurora glows through fog

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.type = 'aurora';
    mesh.frustumCulled = false; // Always visible in sky

    return mesh;
}

// --- HARMONY ORBS SYSTEM ---

const MAX_ORBS = getCIAdjustedCount(50, 0.2, 10);

interface HarmonyOrb {
    active: boolean;
    life: number;
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    scale: number;
}

const ORB_LIFE = 20;

/**
 * Glowing orbs that fall from the sky on harmonic notes. A few are in the air at
 * a time, so they are simulated here and drawn from the instance matrices, on
 * WebGPU and WebGL2 alike; `checkHarmonyOrbs()` collects from the same `orbs`.
 */
class HarmonyOrbSystem {
    mesh: THREE.InstancedMesh;
    orbs: HarmonyOrb[];
    dropCooldown: number = 0;

    constructor() {
        // High quality sphere for glossy look
        const geometry = getSphereGeometry(0.3, 32, 32);

        this.orbs = [];
        for (let i = 0; i < MAX_ORBS; i++) {
            this.orbs.push({
                active: false,
                life: 0,
                position: new THREE.Vector3(0, -9999, 0),
                velocity: new THREE.Vector3(),
                scale: 0,
            });
        }

        // CandyPresets.Gummy base
        const opts = {
            transmission: 0.8,
            thickness: 1.5,
            roughness: 0.1,
            ior: 1.5,
            subsurfaceStrength: 1.0,
            subsurfaceColor: 0x9933ff,
        };
        const material = CandyPresets.Gummy(0x9933ff, opts);

        // TSL Logic for Audio-Reactive Pulse and Glow
        const baseColor = color(0x00ff99);
        const magicColor = color(0x9933ff);

        // Mix colors based on audio high
        const orbColor = mix(baseColor, magicColor, uAudioHigh.add(float(0.5)).min(1.0));

        // Emissive: Pulse with bass and rim light
        const phase = dot(positionGeometry, vec3(0.5)).mul(5.0);
        const beatSpeed = float(8.0);
        const heartbeat = sin(uTime.mul(beatSpeed).add(phase)).pow(4.0);
        const glowIntensity = float(0.5).add(heartbeat.mul(uAudioLow));

        // Add rim light for juice
        const rim = createJuicyRimLight(orbColor, float(1.5), float(3.0), null);

        // Music Impact: subtle sky-moon noteColor tint on harmony orbs
        const skyMoonUniforms = getBiomeUniforms('sky_moon');
        const skyTint = skyMoonUniforms.noteColor.mul(skyMoonUniforms.shimmer).mul(0.25);
        material.emissiveNode = orbColor.mul(glowIntensity).add(rim).add(skyTint);

        // Vertex displacement (Squishy feel based on audio): scale with bass about
        // the orb's own center, then place it with its instance matrix.
        const pulse = float(1.0).add(heartbeat.mul(uAudioLow).mul(0.3));
        material.positionNode = instanceMatrixNode().mul(
            vec4(positionGeometry.mul(pulse), 1.0)
        ).xyz;

        this.mesh = new THREE.InstancedMesh(geometry, material, MAX_ORBS);
        this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.mesh.castShadow = true;
        this.mesh.receiveShadow = false;
        this.mesh.frustumCulled = false; // Orbs move; three would keep the first bounds it computes
        this.mesh.visible = false;
        for (let i = 0; i < MAX_ORBS; i++) this.writeInstance(i);
    }

    addToScene(scene: THREE.Scene) {
        scene.add(this.mesh);
    }

    spawnOrb(playerPos: THREE.Vector3) {
        // Lowest free slot, so that the drawn range stays short
        const orb = this.orbs.find((o) => !o.active);
        if (!orb) return;

        const spawnRadius = 30.0;
        orb.active = true;
        orb.life = ORB_LIFE;
        orb.scale = 0.1;
        orb.position.set(
            playerPos.x + (Math.random() - 0.5) * spawnRadius,
            200.0 + Math.random() * 50.0,
            playerPos.z + (Math.random() - 0.5) * spawnRadius
        );
        orb.velocity.set((Math.random() - 0.5) * 5.0, -10.0, (Math.random() - 0.5) * 5.0);
    }

    /** Take an orb out of the air (collected, burnt out or fallen through the floor). */
    removeOrb(index: number) {
        this.orbs[index].active = false;
        this.writeInstance(index);
    }

    /** ⚡ OPTIMIZATION: Direct matrix write bypasses Object3D overhead */
    private writeInstance(index: number) {
        const { active, scale, position } = this.orbs[index];
        const s = active ? scale : 0;
        const te = this.mesh.instanceMatrix.array;
        const offset = index * 16;
        te[offset] = s;
        te[offset + 5] = s;
        te[offset + 10] = s;
        te[offset + 12] = position.x;
        te[offset + 13] = active ? position.y : -9999;
        te[offset + 14] = position.z;
        this.mesh.instanceMatrix.needsUpdate = true;
    }

    update(dt: number, audioState: any, playerPos: THREE.Vector3) {
        let harmonicTrigger = 0;
        let audioSway = 0;
        if (audioState && audioState.channelData) {
            if (audioState.channelData[4] && audioState.channelData[4].trigger > 0.8)
                harmonicTrigger = 1;
            if (audioState.channelData[5] && audioState.channelData[5].trigger > 0.8)
                harmonicTrigger = 1;

            audioSway = (audioState.channelData[0]?.trigger || 0) * 5.0;
        }

        if (this.dropCooldown > 0) {
            this.dropCooldown -= dt;
        } else if (this.mesh.parent && harmonicTrigger > 0 && Math.random() < 0.3) {
            this.spawnOrb(playerPos);
            this.dropCooldown = 5.0; // Drop one every 5 seconds max
        }

        let drawn = 0;
        for (let i = 0; i < MAX_ORBS; i++) {
            const orb = this.orbs[i];
            if (!orb.active) continue;

            orb.life -= dt;

            // Physics: Gravity, Wind, Floatiness
            orb.velocity.y -= 9.8 * 0.2 * dt; // Slow, floaty gravity (feather-like)

            // Add some sway based on sine wave (like a falling leaf or bubble)
            orb.velocity.x += (Math.sin(orb.life * 2.0) * 2.0 + audioSway) * dt;
            orb.velocity.z += Math.cos(orb.life * 1.5) * 2.0 * dt;

            // Terminal velocity (slow fall)
            if (orb.velocity.y < -5.0) orb.velocity.y = -5.0;

            orb.position.addScaledVector(orb.velocity, dt);

            // Ground collision
            // We do a simple height check. Ideally we use getGroundHeight, but since orbs are floaty, we can just say y < 0 is destroyed.
            if (orb.life <= 0 || orb.position.y < -5.0) {
                this.removeOrb(i);
                continue;
            }

            // Scale up smoothly
            orb.scale = Math.min(orb.scale + dt, 1.0);
            this.writeInstance(i);
            drawn = i + 1;
        }

        this.mesh.visible = drawn > 0;
        if (drawn > 0) this.mesh.count = drawn;
    }
}

export const harmonyOrbSystem = new HarmonyOrbSystem();
