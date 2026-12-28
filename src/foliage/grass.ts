// src/foliage/grass.ts

import * as THREE from 'three';
import { time, positionLocal, positionWorld, sin, vec3, color, normalView, float, max, sign, length } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { uWindSpeed, uWindDirection, createClayMaterial, uAudioLow, uAudioHigh, createJuicyRimLight, applyStandardDeformation, calculatePlayerPush, applySeasonTint } from './material-core.ts';
import { uSkyDarkness } from './sky.ts';

let grassMeshes: THREE.InstancedMesh[] = [];
const dummy = new THREE.Object3D();
const MAX_PER_MESH = 1000;
const _scratchMatrix = new THREE.Matrix4();

export function initGrassSystem(scene: THREE.Scene, count = 5000): THREE.InstancedMesh[] {
    grassMeshes = [];
    const height = 0.8;
    const geo = new THREE.BoxGeometry(0.05, height, 0.05);
    geo.translate(0, height / 2, 0);
    // Ensure normals exist for TSL
    geo.computeVertexNormals();

    const mat = new MeshStandardNodeMaterial({
        color: 0x7CFC00,
        roughness: 0.8,
        metalness: 0.0
    });

    // --- PALETTE UPDATE: Dancing Grass ---
    // 1. Dance (Audio Layer) - Fast, twitchy reaction to Hi-Hats/Melody
    const dancePhase = time.mul(15.0).add(positionWorld.x.mul(0.5)).add(positionWorld.z.mul(0.5));
    // "Shiver" effect: High frequency shake, scaled by uAudioHigh
    const danceSway = sin(dancePhase).mul(uAudioHigh).mul(0.15).mul(positionLocal.y);

    // 2. Bounce (Kick Drum) - Squash the grass vertically on the beat
    // When uAudioLow is high, scale Y down and X/Z up slightly (volume preservation)
    const squashFactor = uAudioLow.mul(0.2); // Max 20% squash
    const scaleY = float(1.0).sub(squashFactor);
    // Apply squash relative to pivot (y=0)
    const newY = positionLocal.y.mul(scaleY);

    // PALETTE JUICE: Squash & Stretch Volume Preservation
    // When Y squashes (scaleY < 1), X and Z must bulge (scaleXZ > 1)
    // scaleXZ = 1.0 + squashFactor * 0.1 (Simple approximation)
    const scaleXZ = float(1.0).add(squashFactor.mul(0.1));

    const audioPos = vec3(
        positionLocal.x.mul(scaleXZ).add(danceSway.mul(uWindDirection.x)),
        newY,
        positionLocal.z.mul(scaleXZ).add(danceSway.mul(uWindDirection.z))
    );

    mat.positionNode = applyStandardDeformation(audioPos);

    // --- Material Colors ---
    // Base Colors
    const baseColor = applySeasonTint(color(0x7CFC00), 'leaf');

    // --- 🎨 PALETTE: Juicy Rim Light ---
    // Audio-reactive juicy rim light for music reactivity + visual consistency with other foliage.
    // Tuned with a cooler teal bias and lower intensity specifically for dense grass.
    const grassRimColor = color(0x00FFAA);
    const rimLight = createJuicyRimLight(grassRimColor, float(1.2), float(3.0), null);

    // 4. Night Glow (Bioluminescence)
    // Grass tips glow Cyan/Green when it's dark AND there is high-freq audio
    // Glow Strength = Darkness * AudioHigh * Height (tips only)
    const tipFactor = positionLocal.y.div(float(height)); // 0 at bottom, 1 at top
    const glowStrength = uSkyDarkness.mul(uAudioHigh).mul(tipFactor).mul(2.0); // Boost intensity
    const glowColor = color(0x00FFAA); // Cyan-Green Magic

    // PALETTE JUICE: Touch Glow (Player Interaction)
    // When player pushes grass, it glows Neon Pink
    const touchGlowColor = color(0xFF00FF);
    const touchGlowStrength = length(calculatePlayerPush(audioPos)).mul(2.0); // Bright flash on touch

    mat.colorNode = baseColor;

    // Add Glow and Rim to Emissive Node (so it blooms and respects the "Palette Juice" standards)
    // Combine Audio Glow + Touch Glow + Rim Light
    const totalEmissive = glowColor.mul(glowStrength).add(touchGlowColor.mul(touchGlowStrength)).add(rimLight);
    mat.emissiveNode = totalEmissive;

    const meshCount = Math.ceil(count / MAX_PER_MESH);

    for (let i = 0; i < meshCount; i++) {
        const capacity = Math.min(MAX_PER_MESH, count - i * MAX_PER_MESH);
        const mesh = new THREE.InstancedMesh(geo, mat, capacity);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.count = 0;
        mesh.receiveShadow = true;
        scene.add(mesh);
        grassMeshes.push(mesh);
    }

    return grassMeshes;
}

export function addGrassInstance(x: number, y: number, z: number) {
    const mesh = grassMeshes.find(m => m.count < m.instanceMatrix.count);
    if (!mesh) return;

    const index = mesh.count;

    dummy.position.set(x, y, z);
    dummy.rotation.y = Math.random() * Math.PI;
    const s = 0.8 + Math.random() * 0.4;
    dummy.scale.set(s, s, s);

    _scratchMatrix.compose(dummy.position, dummy.quaternion, dummy.scale);
    // ⚡ OPTIMIZATION: Write directly to instanceMatrix array instead of updateMatrix + setMatrixAt
    _scratchMatrix.toArray(mesh.instanceMatrix.array, (index) * 16);
    mesh.count++;
    mesh.instanceMatrix.needsUpdate = true;
}

/** How much grass is planted now; see {@link restoreGrassInstances}. */
export type GrassMark = ReadonlyArray<{ mesh: THREE.InstancedMesh; count: number }>;

export function markGrassInstances(): GrassMark {
    return grassMeshes.map((mesh) => ({ mesh, count: mesh.count }));
}

/** Drop every blade planted since `mark`. Blades only ever append, so this undoes them exactly. */
export function restoreGrassInstances(mark: GrassMark): void {
    for (const { mesh, count } of mark) {
        if (mesh.count > count) mesh.count = count;
    }
}

export function createGrass(options: { color?: number | string | THREE.Color, shape?: 'tall' | 'bushy' } = {}) {
    const { color = 0x7CFC00, shape = 'tall' } = options;
    const material = createClayMaterial(color);
    let geo;
    if (shape === 'tall') {
        const height = 0.5 + Math.random();
        geo = new THREE.BoxGeometry(0.05, height, 0.05);
        geo.translate(0, height / 2, 0);
        const pos = geo.attributes.position;
        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            if (y > height * 0.5) {
                const bendFactor = (y - height * 0.5) / (height * 0.5);
                pos.setX(i, pos.getX(i) + bendFactor * 0.1);
            }
        }
    } else if (shape === 'bushy') {
        const height = 0.2 + Math.random() * 0.3;
        geo = new THREE.CylinderGeometry(0.1, 0.05, height, 8);
        geo.translate(0, height / 2, 0);
    } else {
        // Fallback for types
        const height = 0.5;
        geo = new THREE.BoxGeometry(0.05, height, 0.05);
    }

    geo.computeVertexNormals();

    const blade = new THREE.Mesh(geo, material);
    blade.castShadow = true;
    blade.userData.type = 'grass';
    blade.userData.animationType = shape === 'tall' ? 'sway' : 'shiver';
    blade.userData.animationOffset = Math.random() * 10;
    return blade;
}
