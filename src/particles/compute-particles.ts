/**
 * @file compute-particles.ts
 * @description WebGPU Compute Shader-based Particle System for Candy World
 *
 * This system uses WebGPU compute shaders to simulate particles entirely on the GPU,
 * achieving 100,000+ particles at 60fps vs ~5,000 with CPU-based systems.
 *
 * Features:
 * - GPU-side physics simulation (gravity, wind, turbulence)
 * - Particle lifecycle management (spawn → update → die → respawn)
 * - Ground collision with WASM height lookup
 * - Player attraction/repulsion
 * - Multiple system types: Fireflies, Pollen, Berries, Rain, Sparks
 *
 * @example
 * ```ts
 * // Create firefly system with 50,000 particles
 * const fireflies = new ComputeParticleSystem({
 *     type: 'fireflies',
 *     count: 50000,
 *     bounds: { x: 100, y: 20, z: 100 }
 * });
 *
 * scene.add(fireflies.mesh);
 *
 * // In render loop
 * fireflies.update(renderer, deltaTime, playerPosition, audioData);
 * ```
 */

import * as THREE from 'three';
import {
    Fn,
    storage,
    vertexIndex,
    float,
    mix,
    sin,
    color,
    smoothstep,
} from 'three/tsl';
import {
    PointsNodeMaterial,
    StorageBufferAttribute,
    type Renderer,
} from 'three/webgpu';
import { getCIAdjustedCount } from '../core/config.ts';
import { getPlatformCapabilities } from '../core/platform/capabilities.ts';
import { isWorldReducedForAutomation } from '../core/platform/run-mode.ts';
import {
    uTime,
    uAudioLow,
    uAudioHigh,
    uPlayerPosition,
    uWindSpeed,
    uWindDirection,
} from '../foliage/material-core.ts';
import {
    awaitGpuDevice,
    getGpuContextSync,
    onGpuDeviceLost,
    onGpuDeviceRestored,
} from '../rendering/gpu-context.ts';
import { gemCanopyNoteColorNode, BiomeUniforms } from '../systems/biome-uniforms.ts';
import {
    UPDATE_PARTICLES_WGSL,
    RENDER_PARTICLES_WGSL,
    FRAGMENT_PARTICLES_WGSL,
} from './compute-particles-shaders.ts';
import {
    ComputeParticleType,
    ComputeParticleConfig,
    ParticleBuffers,
    ParticleAudioData,
    FireflyConfig,
    PollenConfig,
    BerryConfig,
    RainConfig,
    SparkConfig,
    GemSparkConfig,
    SparkBurstConfig,
    CandyPuffConfig,
    ParticleAttractor,
    ComputeSystemCollection,
} from './compute-particles-types.ts';
import { CPUParticleSystem } from './cpu-particle-system.ts';
import { activeParticleCount } from '../systems/performance-budget/systems-budget.ts';

// ⚡ OPTIMIZATION: Fast approximations for Math.sin and Math.cos
function fastSin(x: number): number {
    // Bhaskara I approximation for sine
    // Works for x in [0, PI], so we range reduce to [-PI, PI]
    const INV_PI = 0.3183098861837907; // 1 / PI
    let i = x * INV_PI;
    i = i - 2.0 * Math.round(i * 0.5); // Wrap to [-1, 1] range (i.e. [-PI, PI])

    // Now i is in [-1, 1], meaning x is wrapped to [-PI, PI]
    // Taylor minimax approximation or similar continuous polynomial for [-PI, PI]
    // A simple, continuous quadratic-based approximation (Bhaskara I variant)
    // sin(x) ≈ 16*x*(PI - |x|) / (5*PI^2 - 4*|x|*(PI - |x|))  for x in [0, PI]

    const abs_i = Math.abs(i);
    return (16.0 * i * (1.0 - abs_i)) / (5.0 - 4.0 * abs_i * (1.0 - abs_i));
}

function fastCos(x: number): number {
    return fastSin(x + 1.5707963267948966);
}

// Default spawn center used when no config.center is provided
const DEFAULT_SPAWN_CENTER = new THREE.Vector3(0, 5, 0);

/** Attractor slots in the compute kernel's uniform block. Must match MAX_ATTRACTORS in the WGSL. */
export const MAX_PARTICLE_ATTRACTORS = 4;

/** f32 slots in the uniform block: 24 scalars + 4 attractor vec4 + 4 param vec4. */
const UNIFORM_FLOAT_COUNT = 24 + MAX_PARTICLE_ATTRACTORS * 4 * 2;
/** Byte offset of the `attractors` array inside the uniform block. */
const ATTRACTOR_FLOAT_OFFSET = 24;
const ATTRACTOR_PARAM_FLOAT_OFFSET = ATTRACTOR_FLOAT_OFFSET + MAX_PARTICLE_ATTRACTORS * 4;

/** Numeric ids for the WGSL `particleType` switch. Keep in sync with the kernel. */
const PARTICLE_TYPE_ID: Record<ComputeParticleType, number> = {
    fireflies: 0,
    pollen: 1,
    berries: 2,
    rain: 3,
    sparks: 4,
    gem_sparks: 5,
    spark_burst: 6,
    candy_puff: 7,
};

// =============================================================================
// WEBGPU COMPUTE PARTICLE SYSTEM
// =============================================================================

export class ComputeParticleSystem {
    public mesh: THREE.Points;
    public type: ComputeParticleType;
    public count: number;

    /** Unset on WebGL2, where `cpuFallback` owns the particles. */
    private buffers!: ParticleBuffers;
    private config: ComputeParticleConfig;
    private computePipeline: GPUComputePipeline | null = null;
    private renderPipeline: GPURenderPipeline | null = null;
    private uniformBuffer: GPUBuffer | null = null;
    private bindGroup: GPUBindGroup | null = null;
    private device: GPUDevice | null = null;
    private usingGPU: boolean = false;
    private cpuFallback: CPUParticleSystem | null = null;
    private particleBuffer: GPUBuffer | null = null;
    private nextSpawnIndex: number = 0;
    /** Slots dispatched and drawn on the GPU path (`activeParticleCount`). */
    private activeCount = 0;
    private unsubscribeDeviceLost: (() => void) | null = null;
    private unsubscribeDeviceRestored: (() => void) | null = null;
    private deviceLost: boolean = false;
    private static scratchFloat32Array = new Float32Array(4);

    /** Reused every frame — the uniform block used to be re-allocated per dispatch. */
    private uniformArray = new Float32Array(UNIFORM_FLOAT_COUNT);
    private attractorCount = 0;
    private lastAttractors: readonly ParticleAttractor[] = [];
    private emitScale = 1.0;

    public initPromise: Promise<void> | null = null;

    // Uniforms
    private uniforms = {
        deltaTime: 0,
        time: 0,
        count: 0,
        boundsX: 100,
        boundsY: 20,
        boundsZ: 100,
        centerX: 0,
        centerY: 5,
        centerZ: 0,
        gravity: 9.8,
        windX: 1,
        windY: 0,
        windZ: 0,
        windSpeed: 0,
        playerX: 0,
        playerY: 0,
        playerZ: 0,
        audioLow: 0,
        audioHigh: 0,
        particleType: 0,
    };

    constructor(config: ComputeParticleConfig) {
        this.config = config;
        this.type = config.type;
        this.count = config.count || 10000;

        // Check CI bypass here
        if (isWorldReducedForAutomation() && (config.type === 'berries' || config.type === 'gem_sparks')) {
            console.log(
                `[ComputeParticles] Stub mode activated for ${config.type} in CI/test (headless memory limit)`
            );
            this.count = 1;
            this.buffers = this.createBuffers();
            this.initializeParticleBuffers();
            this.mesh = this.createMesh();
            this.mesh.userData.computeParticleSystem = this;
            this.initPromise = Promise.resolve();
            return;
        }

        // No compute on WebGL2. Decide now, not when the device lookup rejects:
        // callers put `mesh` in the scene straight away, so a late swap would
        // leave the never-simulated GPU points behind as a static box.
        // (`navigator.gpu` says nothing about which backend is rendering.)
        if (getPlatformCapabilities().backend === 'webgl2') {
            this.cpuFallback = new CPUParticleSystem(config);
            this.mesh = this.cpuFallback.mesh;
            this.mesh.userData.computeParticleSystem = this;
            this.initPromise = Promise.resolve();
            return;
        }

        // Initialize buffers
        this.buffers = this.createBuffers();
        this.initializeParticleBuffers();

        // Create mesh (will be used for both GPU and CPU)
        this.mesh = this.createMesh();
        this.mesh.userData.computeParticleSystem = this;

        // Try to initialize WebGPU
        this.initPromise = this.initWebGPU().catch(() => {
            console.log(`[ComputeParticles] Falling back to CPU for ${this.type}`);
            this.initCPUFallback();
        });
    }

    private createBuffers(): ParticleBuffers {
        const count = this.count;

        return {
            // Use 4 components (vec4) for vec3 data so the underlying GPU buffer is
            // 16-byte-aligned per element, matching WGSL storage buffer requirements.
            // The 4th component is unused padding.
            position: new StorageBufferAttribute(new Float32Array(count * 4), 4) as any,
            velocity: new StorageBufferAttribute(new Float32Array(count * 4), 4) as any,
            life: new StorageBufferAttribute(new Float32Array(count), 1) as any,
            size: new StorageBufferAttribute(new Float32Array(count), 1) as any,
            color: new StorageBufferAttribute(new Float32Array(count * 4), 4) as any,
            seed: new StorageBufferAttribute(new Float32Array(count), 1) as any,
        };
    }

    /** Seed GPU storage buffers so first-frame render has valid size/seed/life before compute runs. */
    private initializeParticleBuffers(): void {
        const bounds = this.config.bounds || { x: 100, y: 20, z: 100 };
        const center = this.config.center || DEFAULT_SPAWN_CENTER;
        const sizeRange = this.config.sizeRange || { min: 0.1, max: 0.3 };

        const posArr = this.buffers.position.array as Float32Array;
        const velArr = this.buffers.velocity.array as Float32Array;
        const lifeArr = this.buffers.life.array as Float32Array;
        const sizeArr = this.buffers.size.array as Float32Array;
        const seedArr = this.buffers.seed.array as Float32Array;

        for (let i = 0; i < this.count; i++) {
            const pi = i * 4;
            const vi = i * 4;

            posArr[pi] = (Math.random() - 0.5) * bounds.x + center.x;
            posArr[pi + 1] = Math.random() * bounds.y + center.y;
            posArr[pi + 2] = (Math.random() - 0.5) * bounds.z + center.z;
            posArr[pi + 3] = 0;

            seedArr[i] = Math.random() * 1000;
            sizeArr[i] = sizeRange.min + Math.random() * (sizeRange.max - sizeRange.min);

            switch (this.type) {
                case 'fireflies':
                    velArr[vi] = (Math.random() - 0.5) * 2;
                    velArr[vi + 1] = (Math.random() - 0.5) * 0.5;
                    velArr[vi + 2] = (Math.random() - 0.5) * 2;
                    lifeArr[i] = 2 + Math.random() * 4;
                    break;
                case 'pollen':
                    velArr[vi] = (Math.random() - 0.5) * 0.5;
                    velArr[vi + 1] = (Math.random() - 0.5) * 0.2;
                    velArr[vi + 2] = (Math.random() - 0.5) * 0.5;
                    lifeArr[i] = 2 + Math.random() * 4;
                    break;
                case 'berries':
                    velArr[vi] = (Math.random() - 0.5) * 3;
                    velArr[vi + 1] = Math.random() * 2;
                    velArr[vi + 2] = (Math.random() - 0.5) * 3;
                    lifeArr[i] = 3 + Math.random() * 5;
                    break;
                case 'rain':
                    velArr[vi] = (Math.random() - 0.5) * 0.5;
                    velArr[vi + 1] = -5 - Math.random() * 3;
                    velArr[vi + 2] = (Math.random() - 0.5) * 0.5;
                    lifeArr[i] = 5;
                    break;
                case 'sparks': {
                    const angle = Math.random() * Math.PI * 2;
                    const speed = 3 + Math.random() * 5;
                    velArr[vi] = fastCos(angle) * speed;
                    velArr[vi + 1] = Math.random() * speed;
                    velArr[vi + 2] = fastSin(angle) * speed;
                    lifeArr[i] = 0.3 + Math.random() * 0.5;
                    break;
                }
                case 'spark_burst': {
                    // Burst pools start fully dead; gameplay seeds them via burstAt().
                    velArr[vi] = 0;
                    velArr[vi + 1] = 0;
                    velArr[vi + 2] = 0;
                    lifeArr[i] = 0;
                    break;
                }
                case 'candy_puff': {
                    velArr[vi] = 0;
                    velArr[vi + 1] = 0;
                    velArr[vi + 2] = 0;
                    lifeArr[i] = 0;
                    break;
                }
                case 'gem_sparks':
                    velArr[vi] = (Math.random() - 0.5) * 0.12;
                    velArr[vi + 1] = (Math.random() - 0.5) * 0.06;
                    velArr[vi + 2] = (Math.random() - 0.5) * 0.12;
                    lifeArr[i] = 10 + Math.random() * 14;
                    break;
                default:
                    velArr[vi] = 0;
                    velArr[vi + 1] = 0;
                    velArr[vi + 2] = 0;
                    lifeArr[i] = 2 + Math.random() * 4;
            }
            velArr[vi + 3] = 0;
        }

        this.buffers.position.needsUpdate = true;
        this.buffers.velocity.needsUpdate = true;
        this.buffers.life.needsUpdate = true;
        this.buffers.size.needsUpdate = true;
        this.buffers.seed.needsUpdate = true;
    }

    private ensureUVAttribute(geometry: THREE.BufferGeometry): void {
        if (!geometry.hasAttribute('uv')) {
            const vertexCount = geometry.attributes.position.count;
            const uvs = new Float32Array(vertexCount * 2);
            geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        }
    }

    private createMesh(): THREE.Points {
        // Use storage buffers for GPU, regular buffers for CPU fallback
        const geometry = new THREE.BufferGeometry();

        // Set storage buffers as attributes
        geometry.setAttribute('position', this.buffers.position);
        geometry.setAttribute('velocity', this.buffers.velocity);
        geometry.setAttribute('life', this.buffers.life);
        geometry.setAttribute('size', this.buffers.size);
        geometry.setAttribute('color', this.buffers.color);
        geometry.setAttribute('seed', this.buffers.seed);

        this.ensureUVAttribute(geometry);

        // Create TSL material
        const material = new PointsNodeMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });

        // TSL Nodes for position.
        // Use 'vec4' to match the 16-byte-per-element GPU buffer stride required by
        // WGSL (vec3 arrays are padded to vec4 alignment). Only xyz is used for position.
        const positionStorage = storage(this.buffers.position, 'vec4', this.count);
        const instancePos = positionStorage.element(vertexIndex).xyz;

        material.positionNode = instancePos;

        // TSL Nodes for color with type-specific effects
        material.colorNode = this.getColorNode();
        const sizeNode = this.getSizeNode();
        if (sizeNode) {
            (material as any).sizeNode = sizeNode;
        }
        material.opacityNode = this.getOpacityNode();

        const mesh = new THREE.Points(geometry, material);
        mesh.frustumCulled = false;
        mesh.userData.type = `compute_${this.type}`;
        // Render gem motes before faceted gems to avoid z-fighting / blowout
        if (this.type === 'gem_sparks') {
            mesh.renderOrder = -10;
        }

        return mesh;
    }

    private getColorNode(): any {
        const lifeStorage = storage(this.buffers.life, 'float', this.count);
        const seedStorage = storage(this.buffers.seed, 'float', this.count);
        const life = lifeStorage.element(vertexIndex);
        const seed = seedStorage.element(vertexIndex);

        switch (this.type) {
            case 'fireflies':
                return Fn(() => {
                    const intensity = life.div(6.0).clamp(0.0, 1.0);
                    const green = color(0x88ff00);
                    const gold = color(0xffd700);
                    const baseColor = mix(green, gold, intensity);
                    const audioBoost = uAudioHigh.mul(3.0);
                    return baseColor.mul(float(1.0).add(audioBoost));
                })();

            case 'pollen':
                return Fn(() => {
                    // pointUV emits gl_PointCoord which WGSL doesn't support; use seed for variation instead.
                    const hueMix = sin(seed.mul(10.0).add(uTime)).mul(0.5).add(0.5);
                    const cyan = color(0x00ffff);
                    const magenta = color(0xff00ff);
                    return mix(cyan, magenta, hueMix);
                })();

            case 'berries':
                return color(0xff6600);

            case 'rain':
                return color(0x99ccff);

            case 'sparks':
                return Fn(() => {
                    const sparkLife = life.div(0.8).clamp(0.0, 1.0);
                    const white = color(0xffff80);
                    const orange = color(0xff8000);
                    return mix(orange, white, sparkLife);
                })();

            case 'spark_burst':
                return Fn(() => {
                    // Hot white core cooling to ember as life burns down.
                    const heat = life.div(0.7).clamp(0.0, 1.0);
                    const ember = color(0xff3a1f);
                    const core = color(0xfff3c4);
                    return mix(ember, core, heat).mul(float(1.0).add(uAudioHigh.mul(1.5)));
                })();

            case 'candy_puff':
                return Fn(() => {
                    // Pastel candy billow; seed picks a hue so a burst is not monochrome.
                    const huePick = sin(seed.mul(8.7)).mul(0.5).add(0.5);
                    const bubblegum = color(0xff9ed2);
                    const sherbet = color(0xffe9a8);
                    const mint = color(0xb8ffe3);
                    return mix(mix(bubblegum, sherbet, huePick), mint, huePick.mul(huePick));
                })();

            case 'gem_sparks':
                return Fn(() => {
                    // Per-mote static hue jitter from seed (avoids same-note color banding)
                    const huePick = sin(seed.mul(12.9898)).mul(0.5).add(0.5);
                    const jewelRuby = color(0xe0115f);
                    const jewelSapphire = color(0x0f52ba);
                    const jewelAmethyst = color(0x9966cc);
                    const baseJewel = mix(
                        mix(jewelRuby, jewelSapphire, huePick),
                        jewelAmethyst,
                        huePick.mul(huePick)
                    );
                    // Music Impact: harmonize with hanging gems via gem_canopy bindings
                    const musicTint = mix(
                        baseJewel,
                        gemCanopyNoteColorNode,
                        BiomeUniforms.gemCanopy.shimmer
                    );
                    const beatBoost = uAudioHigh.mul(0.5).add(1.0);
                    return musicTint.mul(beatBoost);
                })();

            default:
                return color(0xffffff);
        }
    }

    private getSizeNode(): any {
        const sizeStorage = storage(this.buffers.size, 'float', this.count);
        const lifeStorage = storage(this.buffers.life, 'float', this.count);
        const seedStorage = storage(this.buffers.seed, 'float', this.count);
        const baseSize = sizeStorage.element(vertexIndex);
        const life = lifeStorage.element(vertexIndex);
        const seed = seedStorage.element(vertexIndex);

        switch (this.type) {
            case 'fireflies':
                return Fn(() => {
                    const pulse = sin(uTime.mul(5.0).add(seed.mul(10.0)))
                        .mul(0.3)
                        .add(1.0);
                    const audioPulse = uAudioHigh.mul(0.5);
                    return baseSize.mul(pulse).add(audioPulse);
                })();

            case 'pollen':
                return Fn(() => {
                    const twinkle = sin(uTime.mul(3.0).add(seed.mul(20.0)))
                        .mul(0.2)
                        .add(1.0);
                    return baseSize.mul(twinkle);
                })();

            case 'sparks':
                return baseSize.mul(life.div(0.8));

            case 'spark_burst':
                // Shrinks as it burns out.
                return baseSize.mul(life.div(0.7).clamp(0.0, 1.0));

            case 'candy_puff':
                return Fn(() => {
                    // Puffs expand as they age, so use the inverse of remaining life.
                    const age = float(1.0).sub(life.div(2.0).clamp(0.0, 1.0));
                    return baseSize.mul(float(1.0).add(age.mul(2.5)));
                })();

            case 'gem_sparks':
                return Fn(() => {
                    const twinkleRate = float(4.0).add(seed.mul(0.01));
                    const twinkle = sin(uTime.mul(twinkleRate).add(seed.mul(6.28)))
                        .mul(0.35)
                        .add(1.0);
                    const beatPulse = uAudioHigh.mul(0.8);
                    return baseSize.mul(twinkle).add(beatPulse.mul(0.015));
                })();

            default:
                return null;
        }
    }
    private getOpacityNode(): any {
        const lifeStorage = storage(this.buffers.life, 'float', this.count);
        const seedStorage = storage(this.buffers.seed, 'float', this.count);
        const life = lifeStorage.element(vertexIndex);
        const seed = seedStorage.element(vertexIndex);

        if (this.type === 'gem_sparks') {
            const posStorage = storage(this.buffers.position, 'vec4', this.count);
            const pos = posStorage.element(vertexIndex).xyz;
            const cx = float(this.config.center?.x ?? 0);
            const cy = float(this.config.center?.y ?? 5);
            const cz = float(this.config.center?.z ?? 0);
            const halfX = float((this.config.bounds?.x ?? 40) * 0.5);
            const halfY = float((this.config.bounds?.y ?? 14) * 0.5);
            const halfZ = float((this.config.bounds?.z ?? 18) * 0.5);
            return Fn(() => {
                const relX = pos.x.sub(cx).abs();
                const relY = pos.y.sub(cy).abs();
                const relZ = pos.z.sub(cz).abs();
                const edgeX = smoothstep(halfX, halfX.mul(0.72), relX);
                const edgeY = smoothstep(halfY, halfY.mul(0.72), relY);
                const edgeZ = smoothstep(halfZ, halfZ.mul(0.72), relZ);
                const edgeFade = edgeX.mul(edgeY).mul(edgeZ);
                const twinkle = sin(uTime.mul(4.0).add(seed.mul(6.28)))
                    .mul(0.25)
                    .add(0.75);
                const beat = uAudioHigh.mul(0.35).add(0.65);
                return edgeFade.mul(twinkle).mul(beat).clamp(0.0, 1.0);
            })();
        }

        // pointUV emits gl_PointCoord which WGSL does not support. WebGPU points are
        // single-fragment primitives without point-coord, so we fade by life instead of
        // applying a circular disc mask.
        return smoothstep(float(0.0), float(0.5), life).clamp(0.0, 1.0);
    }
    private async initWebGPU(): Promise<void> {
        if (!navigator.gpu) {
            throw new Error('WebGPU not supported');
        }

        // Borrow the single renderer-owned device instead of requesting one per
        // particle system — N systems used to mean N devices, N heaps.
        // `awaitGpuDevice` resolves null (never hangs, never throws) when the
        // shared device is missing, so we fail closed to the CPU tier.
        const device = await awaitGpuDevice();
        if (!device) {
            const reason = getGpuContextSync().reason ?? 'device unavailable';
            throw new Error(`No shared WebGPU device (${reason})`);
        }
        this.device = device;

        // Device loss is owned by gpu-context. Drop GPU state so update() stops
        // dispatching; the CPU fallback keeps the system alive visually.
        this.unsubscribeDeviceLost = onGpuDeviceLost(() => {
            this.usingGPU = false;
            this.deviceLost = true;
            this.device = null;
            this.computePipeline = null;
            this.bindGroup = null;
            this.particleBuffer = null;
            this.uniformBuffer = null;
            // Compute is paused and the storage buffers are gone, so the points would
            // freeze mid-air. Hide rather than show a stale field until the renderer
            // recovers and the GPU path is rebuilt on the new device.
            this.mesh.visible = false;
        });
        this.unsubscribeDeviceRestored ??= onGpuDeviceRestored(() => this.restoreGpu());

        // Ensure WebGPU resources are created sequentially with rAF yields
        // rather than Promise.all parallel execution, to prevent VRAM allocation spikes.
        await this.createComputePipeline();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await this.createUniformBuffer();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await this.createBindGroup();

        this.usingGPU = true;
        console.log(
            `[ComputeParticles] GPU initialized for ${this.type} with ${this.count} particles`
        );
    }

    /** After a recovered device loss: the same init, from the CPU-side buffers. */
    private restoreGpu(): void {
        if (!this.deviceLost) return;
        this.deviceLost = false;
        this.unsubscribeDeviceLost?.();
        this.unsubscribeDeviceLost = null;
        this.initPromise = this.initWebGPU()
            .then(() => {
                this.mesh.visible = true;
            })
            .catch(() => {
                // As when the first init fails: the CPU tier takes over.
                this.initCPUFallback();
                console.warn(`[ComputeParticles] ${this.type} fell back to CPU after device loss`);
            });
    }

    private initCPUFallback(): void {
        this.cpuFallback = new CPUParticleSystem(this.config);
        this.cpuFallback.setAttractors(this.lastAttractors);
        // Replace mesh with CPU fallback mesh. The old one is usually in the scene
        // by now, so the new one has to take its place there too.
        const old = this.mesh;
        const parent = old.parent;
        old.geometry.dispose();
        (old.material as THREE.Material).dispose();
        this.mesh = this.cpuFallback.mesh;
        this.mesh.userData.computeParticleSystem = this;
        if (parent) {
            parent.remove(old);
            parent.add(this.mesh);
        }
        this.usingGPU = false;
    }

    private async createComputePipeline(): Promise<void> {
        if (!this.device) return;

        const shaderModule = this.device.createShaderModule({
            code: UPDATE_PARTICLES_WGSL.replace(
                'positions: array<vec3<f32>>',
                `positions: array<vec3<f32>, ${this.count}>`
            )
                .replace(
                    'velocities: array<vec3<f32>>',
                    `velocities: array<vec3<f32>, ${this.count}>`
                )
                .replace('lives: array<f32>', `lives: array<f32, ${this.count}>`)
                .replace('sizes: array<f32>', `sizes: array<f32, ${this.count}>`)
                .replace('seeds: array<f32>', `seeds: array<f32, ${this.count}>`),
        });

        const bindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: 'storage' },
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: 'uniform' },
                },
            ],
        });

        const pipelineLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [bindGroupLayout],
        });

        this.computePipeline = this.device.createComputePipeline({
            layout: pipelineLayout,
            compute: {
                module: shaderModule,
                entryPoint: 'main',
            },
        });
    }

    private async createUniformBuffer(): Promise<void> {
        if (!this.device) return;

        // Align to 16 bytes for WGSL
        const uniformSize = Math.ceil((UNIFORM_FLOAT_COUNT * 4) / 16) * 16;

        this.uniformBuffer = this.device.createBuffer({
            size: uniformSize,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            mappedAtCreation: false,
        });
    }

    private async createBindGroup(): Promise<void> {
        if (!this.device || !this.uniformBuffer || !this.computePipeline) return;

        // Create storage buffer from position buffer
        const vec3ArraySize = this.count * 16;
        const f32ArraySize = this.count * 4;
        const totalSize = Math.ceil((vec3ArraySize * 2 + f32ArraySize * 3) / 16) * 16;

        // Stagger allocation to prevent VRAM spikes
        await new Promise((resolve) => requestAnimationFrame(resolve));

        this.particleBuffer = this.device.createBuffer({
            size: totalSize,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
            mappedAtCreation: false,
        });

        await new Promise((resolve) => requestAnimationFrame(resolve));

        this.bindGroup = this.device.createBindGroup({
            layout: this.computePipeline.getBindGroupLayout(0),
            entries: [
                {
                    binding: 0,
                    resource: { buffer: this.particleBuffer },
                },
                {
                    binding: 1,
                    resource: { buffer: this.uniformBuffer },
                },
            ],
        });
    }

    private updateUniforms(
        deltaTime: number,
        playerPosition: THREE.Vector3,
        audioData: ParticleAudioData
    ): void {
        this.uniforms.deltaTime = deltaTime;
        this.uniforms.time = performance.now() * 0.001;
        // The shader skips indices past this: the last workgroup is not full.
        this.uniforms.count = this.activeSlots();
        this.uniforms.boundsX = this.config.bounds?.x || 100;
        this.uniforms.boundsY = this.config.bounds?.y || 20;
        this.uniforms.boundsZ = this.config.bounds?.z || 100;
        this.uniforms.centerX = this.config.center?.x || 0;
        this.uniforms.centerY = this.config.center?.y || 5;
        this.uniforms.centerZ = this.config.center?.z || 0;
        this.uniforms.playerX = playerPosition.x;
        this.uniforms.playerY = playerPosition.y;
        this.uniforms.playerZ = playerPosition.z;
        this.uniforms.audioLow = audioData.low;
        this.uniforms.audioHigh = audioData.high;
        this.uniforms.windSpeed = audioData.windSpeed || 0;

        this.uniforms.particleType = PARTICLE_TYPE_ID[this.type];
    }

    /**
     * Replace this system's attractor set. Positions are read immediately, so the
     * caller may reuse its Vector3s. Extra entries beyond MAX_PARTICLE_ATTRACTORS
     * are ignored. Zero-alloc: values are written straight into the uniform array.
     */
    public setAttractors(attractors: readonly ParticleAttractor[]): void {
        const n = Math.min(attractors.length, MAX_PARTICLE_ATTRACTORS);
        const u = this.uniformArray;
        for (let i = 0; i < n; i++) {
            const a = attractors[i];
            const o = ATTRACTOR_FLOAT_OFFSET + i * 4;
            u[o] = a.position.x;
            u[o + 1] = a.position.y;
            u[o + 2] = a.position.z;
            u[o + 3] = a.radius;
            u[ATTRACTOR_PARAM_FLOAT_OFFSET + i * 4] = a.strength;
        }
        // Zero the radius of unused slots so a stale attractor can never linger.
        for (let i = n; i < MAX_PARTICLE_ATTRACTORS; i++) {
            u[ATTRACTOR_FLOAT_OFFSET + i * 4 + 3] = 0;
            u[ATTRACTOR_PARAM_FLOAT_OFFSET + i * 4] = 0;
        }
        this.attractorCount = n;
        this.cpuFallback?.setAttractors(attractors);
        this.lastAttractors = attractors;
    }

    /** Multiplier on respawn energy — drive from music volume for a zero-alloc pulse. */
    public setEmitScale(scale: number): void {
        this.emitScale = scale;
    }

    /** True while the GPU compute path is live (false on CPU fallback or after device loss). */
    public get isGPU(): boolean {
        return this.usingGPU;
    }

    /** True once the shared device was lost — the mesh is hidden and compute is paused. */
    public get isDeviceLost(): boolean {
        return this.deviceLost;
    }

    public spawn(options: {
        position: THREE.Vector3;
        velocity?: THREE.Vector3;
        life?: number;
        size?: number;
        seed?: number;
    }): number {
        if (this.usingGPU && this.device && this.particleBuffer) {
            // Only drawn slots, so a burst stays visible at a lower density.
            const active = this.activeSlots();
            const i = this.nextSpawnIndex % active;
            this.nextSpawnIndex = (i + 1) % active;

            const vec3ArraySize = this.count * 16;
            const f32ArraySize = this.count * 4;

            const posOffset = i * 16;
            const velOffset = vec3ArraySize + i * 16;
            const lifeOffset = vec3ArraySize * 2 + i * 4;
            const sizeOffset = vec3ArraySize * 2 + f32ArraySize + i * 4;
            const seedOffset = vec3ArraySize * 2 + f32ArraySize * 2 + i * 4;

            ComputeParticleSystem.scratchFloat32Array[0] = options.position.x;
            ComputeParticleSystem.scratchFloat32Array[1] = options.position.y;
            ComputeParticleSystem.scratchFloat32Array[2] = options.position.z;
            ComputeParticleSystem.scratchFloat32Array[3] = 0;
            this.device.queue.writeBuffer(
                this.particleBuffer,
                posOffset,
                ComputeParticleSystem.scratchFloat32Array
            );

            if (options.velocity) {
                ComputeParticleSystem.scratchFloat32Array[0] = options.velocity.x;
                ComputeParticleSystem.scratchFloat32Array[1] = options.velocity.y;
                ComputeParticleSystem.scratchFloat32Array[2] = options.velocity.z;
                ComputeParticleSystem.scratchFloat32Array[3] = 0;
                this.device.queue.writeBuffer(
                    this.particleBuffer,
                    velOffset,
                    ComputeParticleSystem.scratchFloat32Array
                );
            }

            if (options.life !== undefined) {
                ComputeParticleSystem.scratchFloat32Array[0] = options.life;
                this.device.queue.writeBuffer(
                    this.particleBuffer,
                    lifeOffset,
                    ComputeParticleSystem.scratchFloat32Array.subarray(0, 1)
                );
            }

            if (options.size !== undefined) {
                ComputeParticleSystem.scratchFloat32Array[0] = options.size;
                this.device.queue.writeBuffer(
                    this.particleBuffer,
                    sizeOffset,
                    ComputeParticleSystem.scratchFloat32Array.subarray(0, 1)
                );
            }

            if (options.seed !== undefined) {
                ComputeParticleSystem.scratchFloat32Array[0] = options.seed;
                this.device.queue.writeBuffer(
                    this.particleBuffer,
                    seedOffset,
                    ComputeParticleSystem.scratchFloat32Array.subarray(0, 1)
                );
            }
            return i;
        }
        if (this.cpuFallback) {
            return this.cpuFallback.spawn(options);
        }
        return -1;
    }

    /** Slots in use at the current particle density. */
    private activeSlots(): number {
        return this.config.keepAllSlots ? this.count : activeParticleCount(this.count);
    }

    public kill(index: number): void {
        if (this.usingGPU && this.device && this.particleBuffer) {
            const vec3ArraySize = this.count * 16;
            const lifeOffset = vec3ArraySize * 2 + index * 4;
            ComputeParticleSystem.scratchFloat32Array[0] = -1.0;
            this.device.queue.writeBuffer(
                this.particleBuffer,
                lifeOffset,
                ComputeParticleSystem.scratchFloat32Array.subarray(0, 1)
            );
        }
    }

    public burst(
        spawns: {
            position: THREE.Vector3;
            velocity?: THREE.Vector3;
            life?: number;
            size?: number;
            seed?: number;
        }[]
    ): number[] {
        const indices: number[] = [];
        for (const spawn of spawns) {
            indices.push(this.spawn(spawn));
        }
        return indices;
    }

    update(
        renderer: Renderer,
        deltaTime: number,
        playerPosition: THREE.Vector3,
        audioData: ParticleAudioData
    ): void {
        if (this.usingGPU && this.device && this.uniformBuffer) {
            this.updateUniforms(deltaTime, playerPosition, audioData);

            // Write uniforms to GPU. The array is owned by the system and refilled in
            // place — allocating a Float32Array per dispatch showed up as GC churn.
            const u = this.uniformArray;
            u[0] = this.uniforms.deltaTime;
            u[1] = this.uniforms.time;
            u[2] = this.uniforms.count;
            u[3] = this.uniforms.boundsX;
            u[4] = this.uniforms.boundsY;
            u[5] = this.uniforms.boundsZ;
            u[6] = this.uniforms.centerX;
            u[7] = this.uniforms.centerY;
            u[8] = this.uniforms.centerZ;
            u[9] = this.uniforms.gravity;
            u[10] = this.uniforms.windX;
            u[11] = this.uniforms.windY;
            u[12] = this.uniforms.windZ;
            u[13] = this.uniforms.windSpeed;
            u[14] = this.uniforms.playerX;
            u[15] = this.uniforms.playerY;
            u[16] = this.uniforms.playerZ;
            u[17] = this.uniforms.audioLow;
            u[18] = this.uniforms.audioHigh;
            u[19] = this.uniforms.particleType;
            u[20] = this.attractorCount;
            u[21] = this.config.oneShot ? 1 : 0;
            u[22] = this.emitScale;
            u[23] = 0;
            // Attractor slots [24..55] are written by setAttractors().

            this.device.queue.writeBuffer(this.uniformBuffer, 0, u);

            // Dispatch compute shader
            const commandEncoder = this.device.createCommandEncoder();
            const passEncoder = commandEncoder.beginComputePass();
            passEncoder.setPipeline(this.computePipeline!);
            passEncoder.setBindGroup(0, this.bindGroup!);
            const active = this.activeSlots();
            if (active !== this.activeCount) {
                // A retired slot keeps its life: clear it, or an old burst comes
                // back when the density does. Lives follow two vec3 arrays.
                const previous = this.activeCount || this.count;
                if (active < previous) {
                    this.device.queue.writeBuffer(
                        this.particleBuffer!,
                        this.count * 32 + active * 4,
                        new Float32Array(previous - active)
                    );
                }
                this.activeCount = active;
                this.mesh.geometry.setDrawRange(0, active);
            }
            passEncoder.dispatchWorkgroups(Math.ceil(active / 64));
            passEncoder.end();
            this.device.queue.submit([commandEncoder.finish()]);

            // Sync GPU storage buffer back to CPU buffers to bridge with TSL rendering.
            // This is required because TSL uses StorageBufferAttributes which map to separate buffers
            // while our compute shader uses a single unified SoA structure.
        } else if (this.cpuFallback) {
            // Update CPU fallback
            this.cpuFallback.update(deltaTime, playerPosition, audioData);
        }
    }

    dispose(): void {
        if (this.cpuFallback) {
            this.cpuFallback.dispose();
        }

        this.mesh.geometry.dispose();
        (this.mesh.material as THREE.Material).dispose();

        this.unsubscribeDeviceLost?.();
        this.unsubscribeDeviceLost = null;
        this.unsubscribeDeviceRestored?.();
        this.unsubscribeDeviceRestored = null;

        // Release this system's GPU buffers, but never destroy the device —
        // it is the renderer's, shared by every GPU consumer.
        this.particleBuffer?.destroy();
        this.uniformBuffer?.destroy();
        this.particleBuffer = null;
        this.uniformBuffer = null;
        this.computePipeline = null;
        this.bindGroup = null;
        this.device = null;
        this.usingGPU = false;
    }

    /**
     * Spawn multiple particles dynamically.
     */
    spawnMany(
        count: number,
        options: { position?: THREE.Vector3; velocity?: THREE.Vector3; spread?: number } = {}
    ): void {
        if (!this.mesh) return;

        // Use config.center as the default spawn origin, falling back to DEFAULT_SPAWN_CENTER.
        const position = options.position ?? this.config.center ?? DEFAULT_SPAWN_CENTER;

        // Spawn each particle individually via the existing GPU/CPU-aware spawn() path.
        for (let i = 0; i < count; i++) {
            this.spawn({ position, velocity: options.velocity });
        }
    }

    /**
     * Helper to burst multiple particles at a specific location
     */
    burstMany(count: number, position: THREE.Vector3): void {
        this.spawnMany(count, { position, spread: 2.0 });
    }
}

// =============================================================================
// FACTORY FUNCTIONS
// =============================================================================

/**
 * Creates a firefly particle system with GPU compute
 * @param config Firefly configuration
 * @returns ComputeParticleSystem instance
 */
export function createComputeFireflies(config: FireflyConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'fireflies',
        count: config.count || 50000,
        bounds: config.bounds || { x: 100, y: 15, z: 100 },
        center: config.center || new THREE.Vector3(0, 3, 0),
        sizeRange: config.sizeRange || { min: 0.1, max: 0.25 },
        ...config,
    });
}

/**
 * Creates a pollen particle system with GPU compute
 * @param config Pollen configuration
 * @returns ComputeParticleSystem instance
 */
export function createComputePollen(config: PollenConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'pollen',
        count: config.count || 30000,
        bounds: config.bounds || { x: 50, y: 20, z: 50 },
        center: config.center || new THREE.Vector3(0, 8, 0),
        sizeRange: config.sizeRange || { min: 0.05, max: 0.15 },
        ...config,
    });
}

/**
 * Creates a berry physics particle system with GPU compute
 * @param config Berry configuration
 * @returns ComputeParticleSystem instance
 */
export function createComputeBerries(config: BerryConfig = {}): ComputeParticleSystem {
    if (isWorldReducedForAutomation()) {
        return new ComputeParticleSystem({
            type: 'berries',
            count: 1,
            bounds: { x: 1, y: 1, z: 1 },
            center: new THREE.Vector3(),
        });
    }

    return new ComputeParticleSystem({
        type: 'berries',
        count: config.count || 5000,
        bounds: config.bounds || { x: 80, y: 30, z: 80 },
        center: config.center || new THREE.Vector3(0, 20, 0),
        sizeRange: config.sizeRange || { min: 0.08, max: 0.15 },
        ...config,
        // Falling berries are collectible, and each holds its slot's index.
        keepAllSlots: true,
    });
}

/**
 * Creates a rain particle system with GPU compute
 * @param config Rain configuration
 * @returns ComputeParticleSystem instance
 */
export function createComputeRain(config: RainConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'rain',
        count: config.count || 100000,
        bounds: config.bounds || { x: 200, y: 50, z: 200 },
        center: config.center || new THREE.Vector3(0, 40, 0),
        sizeRange: config.sizeRange || { min: 0.02, max: 0.05 },
        ...config,
    });
}

/**
 * Creates a spark particle system with GPU compute
 * @param config Spark configuration
 * @returns ComputeParticleSystem instance
 */
export function createComputeSparks(config: SparkConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'sparks',
        count: config.count || 20000,
        bounds: config.bounds || { x: 30, y: 20, z: 30 },
        center: config.center || new THREE.Vector3(0, 5, 0),
        sizeRange: config.sizeRange || { min: 0.05, max: 0.12 },
        ...config,
    });
}

/**
 * Creates a gem-canopy sparkle / dust-mote field with GPU compute.
 * Tiny additive motes that drift on noise and twinkle to gem_canopy music bindings.
 */
export function createComputeGemSparks(config: GemSparkConfig = {}): ComputeParticleSystem {
    if (isWorldReducedForAutomation()) {
        return new ComputeParticleSystem({
            type: 'gem_sparks',
            count: 1,
            bounds: { x: 1, y: 1, z: 1 },
            center: new THREE.Vector3(),
        });
    }

    return new ComputeParticleSystem({
        type: 'gem_sparks',
        count: config.count ?? getCIAdjustedCount(512, 0.1, 80),
        bounds: config.bounds || { x: 40, y: 14, z: 18 },
        center: config.center || new THREE.Vector3(0, 6, 0),
        sizeRange: config.sizeRange || { min: 0.025, max: 0.045 },
        ...config,
    });
}

/**
 * Creates a one-shot spark-burst pool: hot radial shrapnel for impacts, hits and
 * ability recoil. The pool starts empty — call `spawn()`/`burst()` (or drive it
 * through the emitter API) to fire particles.
 */
export function createComputeSparkBurst(config: SparkBurstConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'spark_burst',
        count: config.count ?? getCIAdjustedCount(2048, 0.1, 64),
        bounds: config.bounds || { x: 20, y: 20, z: 20 },
        center: config.center || new THREE.Vector3(0, 2, 0),
        sizeRange: config.sizeRange || { min: 0.04, max: 0.1 },
        oneShot: true,
        ...config,
    });
}

/**
 * Creates a one-shot candy-puff pool: soft pastel billows that rise and spread.
 * Intended for debris, pickups and dissolve effects.
 */
export function createComputeCandyPuff(config: CandyPuffConfig = {}): ComputeParticleSystem {
    return new ComputeParticleSystem({
        type: 'candy_puff',
        count: config.count ?? getCIAdjustedCount(1024, 0.1, 64),
        bounds: config.bounds || { x: 20, y: 20, z: 20 },
        center: config.center || new THREE.Vector3(0, 2, 0),
        sizeRange: config.sizeRange || { min: 0.12, max: 0.3 },
        oneShot: true,
        ...config,
    });
}

// =============================================================================
// SYSTEM MANAGER
// =============================================================================

let activeSystems: ComputeSystemCollection = {};

export function initComputeParticleSystems(): ComputeSystemCollection {
    activeSystems = {};
    return activeSystems;
}

export function addComputeSystem(type: ComputeParticleType, system: ComputeParticleSystem): void {
    activeSystems[type] = system;
}

export function removeComputeSystem(type: ComputeParticleType): void {
    if (activeSystems[type]) {
        activeSystems[type].dispose();
        delete activeSystems[type];
    }
}

export function updateAllComputeSystems(
    renderer: Renderer,
    deltaTime: number,
    playerPosition: THREE.Vector3,
    audioData: ParticleAudioData
): void {
    // ⚡ OPTIMIZATION: Bypassed Object.entries() to eliminate array allocations and GC spikes in hot update loop.
    for (const type in activeSystems) {
        const system = (activeSystems as any)[type];
        if (system) {
            system.update(renderer, deltaTime, playerPosition, audioData);
        }
    }
}

export function disposeAllComputeSystems(): void {
    // ⚡ OPTIMIZATION: Bypassed Object.entries() to eliminate array allocations and GC spikes during cleanup.
    for (const type in activeSystems) {
        const system = (activeSystems as any)[type];
        if (system) {
            system.dispose();
        }
    }
    activeSystems = {};
}

export function getActiveComputeSystems(): ComputeSystemCollection {
    return activeSystems;
}

// Export WGSL shaders for advanced users
export {
    UPDATE_PARTICLES_WGSL,
    RENDER_PARTICLES_WGSL,
    FRAGMENT_PARTICLES_WGSL,
} from './compute-particles-shaders.ts';

// Re-export ParticleAudioData for backward compatibility
export type { ParticleAudioData } from './compute-particles-types.ts';

// Default export
export default ComputeParticleSystem;
