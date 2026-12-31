/**
 * @file cpu-particle-system.ts
 * @description CPU-based fallback particle system when WebGPU compute is not available
 */

import * as THREE from 'three';
import { uv, distance, vec2, vec3, smoothstep, sin, float, mix, color, Fn } from 'three/tsl';
import { PointsNodeMaterial } from 'three/webgpu';
import { uTime, uAudioHigh } from '../foliage/material-core.ts';
import { gemCanopyNoteColorNode, BiomeUniforms } from '../systems/biome-uniforms.ts';
import { activeParticleCount } from '../systems/performance-budget/systems-budget.ts';
import { isEmscriptenReady } from '../utils/wasm-loader-core.ts';
import { updateCpuParticlesNative } from '../utils/wasm-particles-cpp.ts';
import {
    ComputeParticleType,
    ComputeParticleConfig,
    ParticleAudioData,
    ParticleAttractor,
} from './compute-particles-types.ts';
import {
    respawnCpuParticle,
    simulateCpuParticles,
    type CpuParticleBuffers,
    type CpuParticleSimParams,
} from './cpu-particle-simulate.ts';

/**
 * CPU-based fallback when WebGPU compute is not available
 * Simulates the same behavior on the CPU for compatibility
 */
export class CPUParticleSystem {
    public mesh: THREE.Points;
    private positions: Float32Array;
    private velocities: Float32Array;
    private lives: Float32Array;
    private sizes: Float32Array;
    private colors: Float32Array;
    private seeds: Float32Array;
    private count: number;
    private type: ComputeParticleType;
    private bounds: { x: number; y: number; z: number };
    private center: THREE.Vector3;
    private sizeRange: { min: number; max: number };
    private buffers: CpuParticleBuffers;
    /** The first `activeCount` slots of `buffers`; rebuilt only when density changes. */
    private activeBuffers: CpuParticleBuffers;
    private activeCount: number;
    private config: ComputeParticleConfig;
    private attractors: readonly ParticleAttractor[] = [];
    private nextSpawnIndex = 0;

    constructor(config: ComputeParticleConfig) {
        this.config = config;
        this.count = config.count || 10000;
        this.type = config.type;
        this.bounds = config.bounds || { x: 100, y: 20, z: 100 };
        this.center = config.center || new THREE.Vector3(0, 5, 0);
        this.sizeRange = config.sizeRange || { min: 0.1, max: 0.3 };

        this.positions = new Float32Array(this.count * 3);
        this.velocities = new Float32Array(this.count * 3);
        this.lives = new Float32Array(this.count);
        this.sizes = new Float32Array(this.count);
        this.colors = new Float32Array(this.count * 4);
        this.seeds = new Float32Array(this.count);
        this.buffers = {
            positions: this.positions,
            velocities: this.velocities,
            lives: this.lives,
            sizes: this.sizes,
            colors: this.colors,
            seeds: this.seeds,
        };
        this.activeBuffers = this.buffers;
        this.activeCount = this.count;

        const respawnParams = this.getRespawnParams();
        for (let i = 0; i < this.count; i++) {
            respawnCpuParticle(this.buffers, respawnParams, i, true);
        }

        const geometry = new THREE.BufferGeometry();
        const quadPositions = new Float32Array(this.count * 4 * 3);
        const quadUvs = new Float32Array(this.count * 4 * 2);
        const quadIndices = new Uint32Array(this.count * 6);

        for (let i = 0; i < this.count; i++) {
            for (let j = 0; j < 4; j++) {
                const baseIdx = (i * 4 + j) * 3;
                quadPositions[baseIdx] = 0;
                quadPositions[baseIdx + 1] = 0;
                quadPositions[baseIdx + 2] = 0;

                const uvIdx = (i * 4 + j) * 2;
                quadUvs[uvIdx] = j % 2 === 0 ? 0 : 1;
                quadUvs[uvIdx + 1] = j < 2 ? 0 : 1;
            }

            const idxBase = i * 6;
            quadIndices[idxBase] = i * 4;
            quadIndices[idxBase + 1] = i * 4 + 1;
            quadIndices[idxBase + 2] = i * 4 + 2;
            quadIndices[idxBase + 3] = i * 4 + 1;
            quadIndices[idxBase + 4] = i * 4 + 3;
            quadIndices[idxBase + 5] = i * 4 + 2;
        }

        geometry.setAttribute('position', new THREE.BufferAttribute(quadPositions, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(quadUvs, 2));
        geometry.setIndex(new THREE.BufferAttribute(quadIndices, 1));

        const material = this.createMaterial();

        this.mesh = new THREE.Points(geometry, material);
        this.mesh.frustumCulled = false;
        this.mesh.userData.isCPUParticles = true;
        if (this.type === 'gem_sparks') {
            this.mesh.renderOrder = -10;
        }
    }

    private getRespawnParams() {
        return {
            type: this.type,
            centerX: this.center.x,
            centerY: this.center.y,
            centerZ: this.center.z,
            boundsX: this.bounds.x,
            boundsY: this.bounds.y,
            boundsZ: this.bounds.z,
            sizeMin: this.sizeRange.min,
            sizeMax: this.sizeRange.max,
        };
    }

    private buildSimParams(
        deltaTime: number,
        playerPosition: THREE.Vector3,
        audioData: ParticleAudioData,
        now: number
    ): CpuParticleSimParams {
        return {
            type: this.type,
            count: this.activeCount,
            deltaTime,
            centerX: this.center.x,
            centerY: this.center.y,
            centerZ: this.center.z,
            boundsX: this.bounds.x,
            boundsY: this.bounds.y,
            boundsZ: this.bounds.z,
            sizeMin: this.sizeRange.min,
            sizeMax: this.sizeRange.max,
            playerX: playerPosition.x,
            playerY: playerPosition.y,
            playerZ: playerPosition.z,
            audioLow: audioData.low,
            audioHigh: audioData.high || 0,
            windX: audioData.windX || 0,
            windZ: audioData.windZ || 0,
            timeOffsetFirefly: Math.cos(now * 0.001),
            timeOffsetPollen: now * 0.0005,
            timeSec: now * 0.001,
            oneShot: this.config.oneShot === true,
        };
    }

    private createMaterial(): THREE.Material {
        const material = new PointsNodeMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });

        const aUv = uv();
        const distFromCenter = distance(aUv, vec2(0.5));
        const alpha = smoothstep(0.5, 0.2, distFromCenter);

        material.opacityNode = alpha;

        let finalColor;
        switch (this.type) {
            case 'fireflies':
                finalColor = vec3(0.88, 1.0, 0.0);
                break;
            case 'pollen':
                finalColor = vec3(0.0, 1.0, 1.0);
                break;
            case 'berries':
                finalColor = vec3(1.0, 0.4, 0.0);
                break;
            case 'rain':
                finalColor = vec3(0.6, 0.8, 1.0);
                break;
            case 'sparks':
                finalColor = vec3(1.0, 0.9, 0.5);
                break;
            case 'spark_burst':
                finalColor = vec3(1.0, 0.85, 0.55);
                break;
            case 'candy_puff':
                finalColor = vec3(1.0, 0.75, 0.85);
                break;
            case 'gem_sparks':
                material.colorNode = Fn(() => {
                    const jewelRuby = color(0xe0115f);
                    const jewelSapphire = color(0x0f52ba);
                    const jewelAmethyst = color(0x9966cc);
                    const baseJewel = mix(
                        jewelRuby,
                        mix(jewelSapphire, jewelAmethyst, float(0.5)),
                        float(0.5)
                    );
                    const musicTint = mix(
                        baseJewel,
                        gemCanopyNoteColorNode,
                        BiomeUniforms.gemCanopy.shimmer
                    );
                    const beatBoost = uAudioHigh.mul(0.5).add(1.0);
                    return musicTint.mul(beatBoost);
                })();
                return material;
            default:
                finalColor = vec3(1.0, 1.0, 1.0);
        }

        material.colorNode = finalColor;

        return material;
    }

    /** Mirror of the GPU path's attractor set; applied on the CPU each frame. */
    setAttractors(attractors: readonly ParticleAttractor[]): void {
        this.attractors = attractors;
    }

    /**
     * Seed one particle slot. Round-robins through the pool exactly like the GPU
     * path so a burst behaves the same on either tier.
     */
    spawn(options: {
        position: THREE.Vector3;
        velocity?: THREE.Vector3;
        life?: number;
        size?: number;
        seed?: number;
    }): number {
        // Only drawn slots, so a burst stays visible at a lower density.
        const active = this.activeSlots();
        const i = this.nextSpawnIndex % active;
        this.nextSpawnIndex = (i + 1) % active;
        const idx = i * 3;

        this.positions[idx] = options.position.x;
        this.positions[idx + 1] = options.position.y;
        this.positions[idx + 2] = options.position.z;

        if (options.velocity) {
            this.velocities[idx] = options.velocity.x;
            this.velocities[idx + 1] = options.velocity.y;
            this.velocities[idx + 2] = options.velocity.z;
        }
        this.lives[i] = options.life ?? 1.0;
        this.sizes[i] =
            options.size ??
            this.sizeRange.min + Math.random() * (this.sizeRange.max - this.sizeRange.min);
        this.seeds[i] = options.seed ?? Math.random() * 1000;
        return i;
    }

    /** Slots in use at the current particle density. */
    private activeSlots(): number {
        return this.config.keepAllSlots ? this.count : activeParticleCount(this.count);
    }

    /** Simulate and draw only the first `count` slots. */
    private setActiveCount(count: number): void {
        if (count === this.activeCount) return;
        // A retired slot keeps its life: clear it, or an old burst comes back
        // when the density does. Continuous types respawn from zero.
        if (count < this.activeCount) this.lives.fill(0, count, this.activeCount);
        this.activeCount = count;
        // The native kernel copies whole arrays, so it gets views of the live part.
        this.activeBuffers =
            count === this.count
                ? this.buffers
                : {
                      positions: this.positions.subarray(0, count * 3),
                      velocities: this.velocities.subarray(0, count * 3),
                      lives: this.lives.subarray(0, count),
                      sizes: this.sizes.subarray(0, count),
                      colors: this.colors.subarray(0, count * 4),
                      seeds: this.seeds.subarray(0, count),
                  };
        this.mesh.geometry.setDrawRange(0, count * 6);
    }

    // ⚡ OPTIMIZATION: Batched attractor application and quad expansion into a single
    // pass over the particle array, eliminating function call overhead and multiple loops.
    update(deltaTime: number, playerPosition: THREE.Vector3, audioData: ParticleAudioData): void {
        this.setActiveCount(this.activeSlots());
        const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const quadPositions = posAttr.array as Float32Array;
        const now = Date.now();
        const simParams = this.buildSimParams(deltaTime, playerPosition, audioData, now);

        if (isEmscriptenReady() && updateCpuParticlesNative(this.activeBuffers, simParams)) {
            // Native path handled simulation; only expand quads below.
        } else {
            simulateCpuParticles(this.activeBuffers, simParams);
        }

        const count = this.activeCount;
        const attractors = this.attractors;
        const numAttractors = attractors.length;
        const positions = this.positions;
        const velocities = this.velocities;
        const lives = this.lives;
        const sizes = this.sizes;

        for (let i = 0; i < count; i++) {
            const isAlive = lives[i] > 0;
            const idx = i * 3;
            const px = positions[idx];
            const py = positions[idx + 1];
            const pz = positions[idx + 2];

            // Apply attractors
            if (isAlive && numAttractors > 0) {
                let vx = velocities[idx];
                let vy = velocities[idx + 1];
                let vz = velocities[idx + 2];
                let velChanged = false;

                for (let a = 0; a < numAttractors; a++) {
                    const attractor = attractors[a];
                    const radius = attractor.radius;
                    if (radius <= 0) continue;

                    const dx = attractor.position.x - px;
                    const dy = attractor.position.y - py;
                    const dz = attractor.position.z - pz;
                    const distSq = dx * dx + dy * dy + dz * dz;

                    if (distSq >= radius * radius || distSq < 1e-8) continue;

                    // ⚡ OPTIMIZATION: Bypassed Math.sqrt() + two divides in the attractor×particle loop; one invsqrt, same linear falloff.
                    const invDist = 1 / Math.sqrt(distSq);
                    const force = (invDist - 1 / radius) * attractor.strength * deltaTime;

                    vx += dx * force;
                    vy += dy * force;
                    vz += dz * force;
                    velChanged = true;
                }

                if (velChanged) {
                    velocities[idx] = vx;
                    velocities[idx + 1] = vy;
                    velocities[idx + 2] = vz;
                }
            }

            // Expand quad vertices
            const size = isAlive ? sizes[i] : 0;
            const baseIdx = i * 12; // i * 4 * 3

            quadPositions[baseIdx]     = px - size;
            quadPositions[baseIdx + 1] = py - size;
            quadPositions[baseIdx + 2] = pz;

            quadPositions[baseIdx + 3] = px + size;
            quadPositions[baseIdx + 4] = py - size;
            quadPositions[baseIdx + 5] = pz;

            quadPositions[baseIdx + 6] = px - size;
            quadPositions[baseIdx + 7] = py + size;
            quadPositions[baseIdx + 8] = pz;

            quadPositions[baseIdx + 9]  = px + size;
            quadPositions[baseIdx + 10] = py + size;
            quadPositions[baseIdx + 11] = pz;
        }

        posAttr.needsUpdate = true;
    }

    dispose(): void {
        this.mesh.geometry.dispose();
        (this.mesh.material as THREE.Material).dispose();
    }
}
