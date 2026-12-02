// src/foliage/bass-root.ts
//
// Music Garden slice C: the bass root, a candy radish half sunk in the ground whose bulb throbs
// under the music. Its note rides `params.degree` / `params.groove` of its map record (or a figure
// rolled from its id; `world/document/garden-flora.ts`), so it saves, replays and syncs as entity
// state. The garden sequencer (`audio/garden/`, a lazy chunk) plays it in time and throbs the bulb
// when the note is heard. Plain meshes over shared geometry and materials: no batcher.

import * as THREE from 'three';
import { color, float } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { gardenFloraSpawned } from '../audio/garden-hooks.ts';

/** `BASS_ROOT_TYPE` in `world/document/garden-flora.ts` (that module stays off the boot path). */
const BASS_ROOT_TYPE = 'bass_root';

const BULB_RADIUS = 0.34;
// PALETTE: a deep pastel plum for the bulb, mint leaves, a pale cream tip where the sound rings out.
const BULB_COLOR = 0xc9a0ff;
const LEAF_COLOR = 0x98fb98;
const TIP_COLOR = 0xfff4e0;

let _bulb: THREE.SphereGeometry | null = null;
let _leaf: THREE.CapsuleGeometry | null = null;
let _tip: THREE.ConeGeometry | null = null;
let _bulbMat: MeshPhysicalNodeMaterial | null = null;
let _leafMat: MeshPhysicalNodeMaterial | null = null;
let _tipMat: MeshPhysicalNodeMaterial | null = null;

function candyMaterial(hex: number, emissive = 0): MeshPhysicalNodeMaterial {
    const m = new MeshPhysicalNodeMaterial();
    m.colorNode = color(hex);
    m.roughnessNode = float(0.3);
    m.metalnessNode = float(0.0);
    m.clearcoatNode = float(0.8);
    m.clearcoatRoughnessNode = float(0.2);
    if (emissive > 0) m.emissiveNode = color(hex).mul(float(emissive));
    return m;
}

function shared() {
    _bulb ??= new THREE.SphereGeometry(BULB_RADIUS, 16, 12);
    _leaf ??= new THREE.CapsuleGeometry(0.05, 0.42, 3, 6);
    _tip ??= new THREE.ConeGeometry(0.09, 0.2, 6);
    _bulbMat ??= candyMaterial(BULB_COLOR, 0.1);
    _leafMat ??= candyMaterial(LEAF_COLOR);
    _tipMat ??= candyMaterial(TIP_COLOR, 0.3);
    return {
        bulb: _bulb,
        leaf: _leaf,
        tip: _tip,
        bulbMat: _bulbMat,
        leafMat: _leafMat,
        tipMat: _tipMat,
    };
}

export interface BassRootParams {
    /** Unchecked here: the sequencer resolves it (`resolveBassRoot`). */
    degree?: unknown;
    groove?: unknown;
}

/** A bass root whose origin sits on the ground it grows from. */
export function createBassRoot(params: BassRootParams = {}): THREE.Group {
    const parts = shared();
    const group = new THREE.Group();

    // The bulb, its crown of leaves and the pale tip throb together.
    const bulb = new THREE.Group();
    bulb.position.y = BULB_RADIUS * 0.55;
    const body = new THREE.Mesh(parts.bulb, parts.bulbMat);
    body.scale.set(1, 0.9, 1);
    body.userData.preventMaterialDispose = true;
    const tip = new THREE.Mesh(parts.tip, parts.tipMat);
    tip.position.y = BULB_RADIUS * 0.82;
    tip.userData.preventMaterialDispose = true;
    bulb.add(body, tip);
    for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        const leaf = new THREE.Mesh(parts.leaf, parts.leafMat);
        leaf.position.set(Math.cos(a) * 0.1, BULB_RADIUS * 0.95, Math.sin(a) * 0.1);
        leaf.rotation.set(Math.sin(a) * 0.55, 0, -Math.cos(a) * 0.55);
        leaf.userData.preventMaterialDispose = true;
        bulb.add(leaf);
    }
    group.add(bulb);

    group.userData.type = BASS_ROOT_TYPE;
    group.userData.radius = BULB_RADIUS * 1.3;
    group.userData.isGardenFlora = true;
    group.userData.gardenKind = BASS_ROOT_TYPE;
    group.userData.gardenParams = { degree: params.degree, groove: params.groove };
    /** What the sequencer throbs when this plant is heard. */
    group.userData.gardenPulse = bulb;

    gardenFloraSpawned();
    return group;
}
