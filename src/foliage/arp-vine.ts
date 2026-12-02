// src/foliage/arp-vine.ts
//
// Music Garden slice C: the arp vine, a candy tendril that coils up a chord. Its notes ride
// `params.degree` / `params.shape` of its map record (or a figure rolled from its id;
// `world/document/garden-flora.ts`), so it saves, replays and syncs as entity state. The garden
// sequencer (`audio/garden/`, a lazy chunk) plays it in time and sways the coil when a note is
// heard. Plain meshes over shared geometry and materials: no batcher.

import * as THREE from 'three';
import { color, float } from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { gardenFloraSpawned } from '../audio/garden-hooks.ts';

/** `ARP_VINE_TYPE` in `world/document/garden-flora.ts` (that module stays off the boot path). */
const ARP_VINE_TYPE = 'arp_vine';

const VINE_HEIGHT = 1.5;
const COIL_RADIUS = 0.22;
const COIL_TURNS = 2.5;
// PALETTE: a mint coil with four glowing beads, one per chord tone.
const VINE_COLOR = 0x7ee8b4;
const BEAD_COLORS: readonly number[] = [0xff8fab, 0xffd6a5, 0xa0c4ff, 0xe7c6ff];

let _coil: THREE.TubeGeometry | null = null;
let _bead: THREE.SphereGeometry | null = null;
let _vineMat: MeshPhysicalNodeMaterial | null = null;
const _beadMats: MeshPhysicalNodeMaterial[] = [];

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

/** The coil's centre line: a helix that narrows towards the top. */
export function coilPoint(t: number, out = new THREE.Vector3()): THREE.Vector3 {
    const angle = t * COIL_TURNS * Math.PI * 2;
    const r = COIL_RADIUS * (1 - 0.55 * t);
    return out.set(Math.cos(angle) * r, t * VINE_HEIGHT, Math.sin(angle) * r);
}

function shared() {
    if (!_coil) {
        const points: THREE.Vector3[] = [];
        const segments = 40;
        for (let i = 0; i <= segments; i++) points.push(coilPoint(i / segments));
        _coil = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 64, 0.032, 6, false);
    }
    _bead ??= new THREE.SphereGeometry(0.075, 10, 8);
    _vineMat ??= candyMaterial(VINE_COLOR);
    if (_beadMats.length === 0)
        for (const hex of BEAD_COLORS) _beadMats.push(candyMaterial(hex, 0.45));
    return { coil: _coil, bead: _bead, vineMat: _vineMat, beadMats: _beadMats };
}

export interface ArpVineParams {
    /** Unchecked here: the sequencer resolves it (`resolveArpVine`). */
    degree?: unknown;
    shape?: unknown;
}

/** An arp vine whose origin sits on the ground it grows from. */
export function createArpVine(params: ArpVineParams = {}): THREE.Group {
    const parts = shared();
    const group = new THREE.Group();

    // The coil and its beads sway together when a note is heard.
    const coil = new THREE.Group();
    const tube = new THREE.Mesh(parts.coil, parts.vineMat);
    tube.userData.preventMaterialDispose = true;
    coil.add(tube);
    // One bead per chord tone (root, third, fifth, octave), spaced up the coil.
    for (let i = 0; i < parts.beadMats.length; i++) {
        const bead = new THREE.Mesh(parts.bead, parts.beadMats[i]);
        coilPoint(0.28 + i * 0.24, bead.position);
        bead.userData.preventMaterialDispose = true;
        coil.add(bead);
    }
    group.add(coil);

    group.userData.type = ARP_VINE_TYPE;
    group.userData.radius = COIL_RADIUS * 1.5;
    group.userData.isGardenFlora = true;
    group.userData.gardenKind = ARP_VINE_TYPE;
    group.userData.gardenParams = { degree: params.degree, shape: params.shape };
    /** What the sequencer sways when this plant is heard. */
    group.userData.gardenPulse = coil;

    gardenFloraSpawned();
    return group;
}
