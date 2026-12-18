/**
 * The melody ribbon's normals, computed in place (computeRibbonNormals), are
 * bit-identical to three's BufferGeometry.computeVertexNormals.
 *
 * The ribbon geometry is rebuilt every frame and its normals were recomputed
 * with three's method, which boxes every component through Vector3/setXYZ.
 * The in-place version must not change a single bit, so the golden is three
 * itself: after each frame of the real ribbon update, the same positions and
 * index go through three's method on a copy and the two normal arrays are
 * compared as raw float bits. Also: degenerate faces (a repeated vertex,
 * coincident points) that add nothing, a vertex only they touch (its normal
 * stays 0, not NaN), and geometries outside the fast path falling back to
 * three.
 *
 * Run: npm run test:frame-alloc-parity
 */
import { test } from 'node:test';
import * as assert from 'node:assert';
import * as THREE from 'three';
import { computeRibbonNormals, createMelodyRibbon, updateMelodyRibbons } from '../src/foliage/ribbons.ts';
import type { AudioData } from '../src/foliage/types.ts';

function threeNormals(src: THREE.BufferGeometry): Float32Array {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', src.getAttribute('position').clone());
    g.setAttribute('normal', src.getAttribute('normal').clone());
    if (src.index) g.setIndex(src.index.clone());
    g.computeVertexNormals();
    return g.getAttribute('normal').array as Float32Array;
}

function sameBits(a: Float32Array, b: Float32Array, label: string): void {
    assert.strictEqual(a.length, b.length, label);
    const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
    const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
    for (let i = 0; i < ua.length; i++) {
        if (ua[i] !== ub[i]) assert.fail(`${label}: normal[${i}] ${a[i]} !== three's ${b[i]}`);
    }
}

test('the ribbon update produces three-identical normals, frame by frame', () => {
    const scene = new THREE.Scene();
    const ribbon = createMelodyRibbon(scene);
    const mesh = ribbon.userData.mesh as THREE.Mesh;
    const channel = { trigger: 0, note: 0 };
    const audio = { channelData: [{}, {}, channel] } as unknown as AudioData;
    let nonZero = 0;
    for (let f = 0; f < 260; f++) {
        // A melody that comes and goes, so the width and height change and
        // the path bends (zero-width and zero-length segments included).
        channel.trigger = f % 37 < 20 ? 0.3 + (f % 7) * 0.1 : 0;
        channel.note = 48 + ((f * 5) % 30);
        updateMelodyRibbons(ribbon, 1 / 60 + (f % 3) * 0.004, audio);
        const ours = mesh.geometry.getAttribute('normal').array as Float32Array;
        sameBits(ours, threeNormals(mesh.geometry), `frame ${f}`);
        if (f === 259) for (let i = 0; i < ours.length; i++) if (ours[i] !== 0) nonZero++;
    }
    assert.ok(nonZero > 300, `the ribbon has real normals by the end (${nonZero} non-zero components)`);
});

test('degenerate faces and the fallback match three', () => {
    const positions = new Float32Array([0, 0, 0, 1.25, 0.1, 0, 0.3, 1.7, 0.2, 2, 2, 2, 2, 2, 2, -1, 0.5, 3]);
    const indexed = new THREE.BufferGeometry();
    indexed.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
    indexed.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(18).fill(7), 3));
    // Triangle 2 repeats vertex 1; triangle 3 uses only the coincident 3 and 4, so their normals stay 0.
    indexed.setIndex([0, 1, 2, 1, 1, 5, 3, 4, 3, 2, 5, 0]);
    const expected = threeNormals(indexed);
    computeRibbonNormals(indexed);
    sameBits(indexed.getAttribute('normal').array as Float32Array, expected, 'indexed');

    // Non-indexed: not the fast path; three's own method runs.
    const flat = new THREE.BufferGeometry();
    flat.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
    flat.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(18), 3));
    const flatExpected = threeNormals(flat);
    computeRibbonNormals(flat);
    sameBits(flat.getAttribute('normal').array as Float32Array, flatExpected, 'non-indexed');

    // No normal attribute yet: three creates it.
    const bare = new THREE.BufferGeometry();
    bare.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
    bare.setIndex([0, 1, 2]);
    computeRibbonNormals(bare);
    assert.ok(bare.getAttribute('normal'), 'normal attribute created');
});
