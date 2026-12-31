import * as THREE from 'three';
import type { UniformNode } from 'three/webgpu';
import { color, vec3, sin, cos, uniform, mix, positionLocal, smoothstep, float } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { VisualState } from '../audio/audio-system.ts';
import { BiomeUniforms } from '../systems/biome-uniforms.ts';
import { SkyUniforms, skyNoteColorNode } from '../systems/biome-uniforms.ts';
import { attachReactivity } from './foliage-reactivity.ts';
import {
    CandyPresets,
    uAudioLow,
    uAudioHigh,
    uTime,
    createJuicyRimLight,
} from './material-core.ts';

// Moon Configuration
export const moonConfig = {
    blinkDuration: 0.2, // seconds
    danceAmplitude: 0.5,
    danceSpeed: 2.0
};

export function createMoon(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'Moon';

    // 1. Moon Body (Sphere)
    const geo = new THREE.SphereGeometry(15, 32, 32);

    // TSL Material for Moon Surface + Blink
    const mat = new MeshStandardNodeMaterial({
        roughness: 0.8,
        metalness: 0.1
    });

    // Base Color (Pale Blue/White)
    const baseColor = color(0xDDEEFF);

    // Blink Effect (Emissive Pulse)
    const uBlink = uniform(0.0); // 0 to 1
    (mat as any).uBlink = uBlink; // Expose to JS

    // 🎨 PALETTE: Juicy Audio-Reactive Moon

    // 1. Bass Pulse (Low Frequency / Kick)
    // The moon gently breathes with the beat, intensifying on strong kicks
    const bassPulse = uAudioLow.mul(0.4);
    const breathing = sin(uTime.mul(2.0)).mul(0.1).add(0.9); // Idle breathing 0.8-1.0
    const activeGlow = breathing.add(bassPulse);

    // 2. Note-Color Reactivity (SkyMoon BiomeUniforms)
    // The moon smoothly shifts to the active note's color based on intensity
    const magicColor = BiomeUniforms.skyMoon.moonNoteColor;
    const melodyShift = BiomeUniforms.skyMoon.moonIntensity.mul(0.8); // 0-0.8 blend
    const audioColor = mix(baseColor, magicColor, melodyShift);

    mat.colorNode = audioColor;

    // 3. Emissive logic: Audio Glow + JS Blink + Rim Light
    // Blink adds a strong white flash on top of the audio glow
    const blinkGlow = color(0xFFFFFF).mul(uBlink.mul(2.0));
    const baseEmissive = audioColor.mul(activeGlow).mul(0.5); // Soft inner glow

    // 4. Juicy Rim Light for the edge pop
    // Modulate rim intensity by bass for a dynamic halo effect
    const rimIntensity = float(1.0).add(bassPulse.mul(2.0));
    const rimLight = createJuicyRimLight(audioColor, rimIntensity, float(3.0), null);

    // 5. Moon Dance: note-colour emissive glow (zero during day via SkyUniforms.intensity)
    const noteMoonEmissive = mix(color(0x000000), skyNoteColorNode, SkyUniforms.intensity);

    mat.emissiveNode = baseEmissive.add(blinkGlow).add(rimLight).add(noteMoonEmissive);

    const moonMesh = new THREE.Mesh(geo, mat);
    moonMesh.castShadow = true; // Moon casts shadow (simulated as directional light source usually, but mesh itself can too)
    group.add(moonMesh);

    // 2. Moon Face (Optional - purely decorative geometry)
    // Simple eyes and mouth for "Charming Moon"
    const faceGroup = new THREE.Group();
    faceGroup.position.z = 14.5; // Surface

    const eyeGeo = new THREE.SphereGeometry(1.5, 16, 16);
    const eyeMat = CandyPresets.Clay(0x111111, { roughness: 0.2 });

    const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    leftEye.position.set(-4, 3, 0);
    leftEye.scale.z = 0.5; // Flatten

    const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    rightEye.position.set(4, 3, 0);
    rightEye.scale.z = 0.5;

    // Blink Animation (Scale eyes)
    // We'll handle this in the animate function in main.js or helper here
    group.userData.eyes = [leftEye, rightEye];

    const mouthGeo = new THREE.TorusGeometry(3, 0.5, 8, 16, Math.PI);
    const mouthMat = CandyPresets.Clay(0x111111, { roughness: 0.5 });
    const mouth = new THREE.Mesh(mouthGeo, mouthMat);
    mouth.rotation.z = Math.PI;
    mouth.position.set(0, -2, 0);

    faceGroup.add(leftEye, rightEye, mouth);
    faceGroup.lookAt(0, 0, 100); // Face forward
    group.add(faceGroup);

    // At 350 units the fog would paint the whole moon in the sky's colour.
    group.traverse((o) => {
        if (o instanceof THREE.Mesh) (o.material as MeshStandardNodeMaterial).fog = false;
    });

    // Store state
    group.userData.isMoon = true;
    group.userData.originalPosition = new THREE.Vector3(); // Set when added
    group.userData.velocity = new THREE.Vector3();
    group.userData.blinkTimer = 0;

    // Tag as Sky object
    group.userData.type = 'moon'; // Used for color palette mapping
    group.userData.reactivityType = 'sky';

    return attachReactivity(group);
}

/**
 * Update Moon Animation
 * @param {THREE.Group} moon - Moon group
 * @param {number} delta - Time delta
 * @param {object} audioData - Audio state
 */
export function updateMoon(moon: THREE.Group, delta: number, audioData: VisualState): void {
    if (!moon || !moon.userData.isMoon) return;

    // 1. Dance (Bobbing to beat)
    const timeVal = performance.now() * 0.001;
    const beatPhase = audioData?.beatPhase || 0;
    const groove = audioData?.grooveAmount || 0;

    // Gentle bob always
    const bob = Math.sin(timeVal * moonConfig.danceSpeed) * moonConfig.danceAmplitude;

    // Beat bounce
    const beatBounce = Math.max(0, Math.sin(beatPhase * Math.PI * 2)) * groove * 2.0;

    // Apply to local Y (assuming moon is placed in a container or we modify local position relative to orbit)
    // Since moon moves across sky, we should apply this as a local offset if possible.
    // However, moon is likely child of scene.
    // We might need to handle this carefully if moon position is driven by Day/Night cycle.
    // Recommendation: Add moon mesh to a "MoonContainer" which handles orbit, and animate mesh local position.
    // For now, let's assume moon.children[0] (the mesh) can be animated locally.

    const mesh = moon.children[0] as THREE.Mesh;
    if (mesh) {
        mesh.position.y = bob + beatBounce;
        mesh.rotation.z = Math.sin(timeVal) * 0.05; // Gentle tilt
    }

    // 2. Blink Logic
    // Random blink or on beat
    if (moon.userData.blinkTimer > 0) {
        moon.userData.blinkTimer -= delta;
        // Update uniform
        if ((mesh.material as any).uBlink) {
             // 0..1..0 curve
             const t = 1.0 - (moon.userData.blinkTimer / moonConfig.blinkDuration);
             const val = Math.sin(t * Math.PI);
             (mesh.material as any).uBlink.value = val;
        }

        // Squash eyes
        const eyes = moon.userData.eyes as THREE.Object3D[];
        if (eyes) {
            for (let i = 0; i < eyes.length; i++) { eyes[i].scale.y = 0.1 + (1.0 - Math.sin(Math.PI * (1.0 - moon.userData.blinkTimer/moonConfig.blinkDuration))) * 0.9; }
        }
    } else {
        // Reset eyes
        const eyes = moon.userData.eyes as THREE.Object3D[];
        if (eyes) { for (let i = 0; i < eyes.length; i++) { eyes[i].scale.y = 1.0; } }

        if ((mesh.material as any).uBlink) (mesh.material as any).uBlink.value = 0;

        // Random chance to blink
        if (Math.random() < 0.005) {
            triggerMoonBlink(moon);
        }

        // React to channel trigger via system (flashIntensity set by attachReactivity)
        if (moon.userData.flashIntensity > 0.1) {
             triggerMoonBlink(moon);
             // Consume trigger
             moon.userData.flashIntensity = 0;
        }
    }
}

export function triggerMoonBlink(moon: THREE.Group): void {
    moon.userData.blinkTimer = moonConfig.blinkDuration;
}
