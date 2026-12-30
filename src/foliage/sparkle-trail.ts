import * as THREE from 'three';
import {
    attribute,
    float,
    mix,
    color,
    vec3,
    smoothstep,
    sin,
    cos,
    positionGeometry,
} from 'three/tsl';
import { PointsNodeMaterial } from 'three/webgpu';
import { uTime, uAudioHigh, uAudioLow } from './material-core.ts';
import { SpawnRing } from './spawn-ring.ts';

const TRAIL_SIZE = 2000; // Increased buffer size for richer trails

interface SparkleTrailUserData {
    isSparkleTrail: true;
    ring: SpawnRing;
}

function ensureUVAttribute(geometry: THREE.BufferGeometry) {
    if (!geometry.attributes.uv && geometry.attributes.position) {
        const count = geometry.attributes.position.count;
        const uvs = new Float32Array(count * 2);
        geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    }
}

/**
 * Sparkles left behind the moving player. {@link updateSparkleTrail} writes a
 * sparkle's spawn data once and the vertex stage moves it from `uTime`.
 */
export function createSparkleTrail(): THREE.Points {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(TRAIL_SIZE * 3);
    const states = new Float32Array(TRAIL_SIZE * 4); // x: birthTime, y: lifeSpan, z: spawnSpeed, w: randomOffset

    // Fill with initial data to avoid empty buffer issues
    for (let i = 0; i < TRAIL_SIZE; i++) {
        states[i * 4] = -1000; // birthTime
        states[i * 4 + 3] = Math.random(); // random scalar
    }

    const position = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
    const stateAttr = new THREE.BufferAttribute(states, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', position);
    geo.setAttribute('state', stateAttr);
    ensureUVAttribute(geo);

    // Material
    const mat = new PointsNodeMaterial({
        size: 0.5,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });

    const state = attribute('state', 'vec4');
    const birthTime = state.x;
    const lifeSpan = state.y;
    const spawnSpeed = state.z;

    const age = uTime.sub(birthTime);
    // Add small epsilon to avoid divide by zero, though lifeSpan should be > 0 when active
    const lifeProgress = age.div(lifeSpan.add(0.001)); // 0.0 to 1.0

    // --- TSL PHYSICS (Juice) ---

    // Speed Factor (0.0 at walking, 1.0 at sprint/dash)
    // Helps modulate effects based on how fast player was moving when particle spawned
    // PALETTE: Lowered threshold to 0.5 so even slow walking generates sparkles
    const speedFactor = smoothstep(0.5, 15.0, spawnSpeed);

    // 1. Drift Upwards (Magic Dust rises)
    // Faster movement = Higher drift
    const driftUp = vec3(0.0, age.mul(1.5).add(age.mul(speedFactor).mul(1.0)), 0.0);

    // 2. Swirl Effect (Spiral out as they rise)
    const swirlFreq = float(5.0).add(speedFactor.mul(5.0)); // Faster swirl when running
    const swirlAmp = age.mul(0.2).add(age.mul(speedFactor).mul(0.3)); // Wider swirl when running

    const swirl = vec3(
        sin(age.mul(swirlFreq)).mul(swirlAmp),
        float(0.0),
        cos(age.mul(swirlFreq)).mul(swirlAmp)
    );

    // Apply displacement to the base position
    mat.positionNode = positionGeometry.add(driftUp).add(swirl);

    // --- VISUALS ---

    // Opacity: Fade in quickly, fade out smoothly
    const fadeIn = smoothstep(0.0, 0.1, lifeProgress);
    const fadeOut = float(1.0).sub(smoothstep(0.4, 1.0, lifeProgress));
    const opacity = fadeIn.mul(fadeOut);

    // Audio Reactivity: Pulse size with High Frequencies (Hi-hats) AND Low (Kick)
    // Adding Kick (uAudioLow) gives it that "heartbeat" feel
    const audioScale = float(1.0).add(uAudioHigh.mul(2.0)).add(uAudioLow.mul(0.5));

    // Size: Shrink over time, scale by Audio, scale by Speed
    // PALETTE: Smaller base size when walking slow to avoid clutter
    const baseSize = float(0.2).add(speedFactor.mul(0.5));
    const sizeNode = baseSize.mul(float(1.0).sub(lifeProgress)).mul(audioScale);
    (mat as { sizeNode?: unknown }).sizeNode = sizeNode;

    // Color: Cycle Gold -> Pink -> Cyan based on age
    // PALETTE: Tuned colors for maximum candy vibe
    const colorGold = color(0xffd700);
    const colorPink = color(0xff69b4);
    const colorCyan = color(0x00ffff);
    const colorHot = color(0xff00aa); // Magenta (Hot Pink) for high speed

    // Mix 1: Gold -> Pink (First half)
    const mix1 = mix(colorGold, colorPink, smoothstep(0.0, 0.5, lifeProgress));
    // Mix 2: Result -> Cyan (Second half)
    const coolMix = mix(mix1, colorCyan, smoothstep(0.5, 1.0, lifeProgress));

    // Final Color: Mix Cool -> Hot based on Speed
    // If sprinting, shift towards fiery/energetic colors
    const finalColor = mix(coolMix, colorHot, speedFactor.mul(0.8)); // Increased mix strength to 0.8

    // Twinkle: High frequency sine flicker to simulate glitter
    const randomFlickerOffset = state.w.mul(100.0);
    const twinkle = sin(age.mul(30.0).add(randomFlickerOffset)).mul(0.5).add(0.5);

    // Emission Boost
    const intensity = float(3.0).add(speedFactor.mul(2.0));
    mat.colorNode = finalColor.mul(twinkle.add(0.5)).mul(intensity);
    // Hide particles that are dead
    mat.opacityNode = opacity.mul(smoothstep(0.0, 0.01, lifeSpan));

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;

    points.userData = {
        isSparkleTrail: true,
        ring: new SpawnRing(TRAIL_SIZE, [position, stateAttr]),
    } satisfies SparkleTrailUserData;

    return points;
}

export function updateSparkleTrail(
    trail: THREE.Points,
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3
) {
    if (!trail || !trail.userData.isSparkleTrail) return;

    const speed = playerVel.length();
    if (speed < 0.5) return;

    const { ring } = trail.userData as SparkleTrailUserData;
    const position = trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    const state = trail.geometry.getAttribute('state') as THREE.BufferAttribute;
    // The clock the material ages them by (it includes the time-of-day offset).
    const now = uTime.value as number;

    // More particles for better trails, but ensure at least 1 when moving slow
    const count = Math.max(1, Math.min(Math.floor(speed / 1.5), 20));
    const first = ring.claim(count);
    for (let i = 0; i < count; i++) {
        const slot = (first + i) % ring.size;
        position.setXYZ(
            slot,
            playerPos.x + (Math.random() - 0.5) * 0.6,
            playerPos.y + 0.1 + Math.random() * 0.4,
            playerPos.z + (Math.random() - 0.5) * 0.6
        );
        const life = 0.8 + Math.random() * 0.6;
        state.setXYZW(slot, now, life, speed, Math.random());
    }
}
