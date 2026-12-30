// tests/firefly-shader.test.mjs
// On WebGL2, three turns a storage buffer read in a vertex shader into a vertex
// attribute and drops the element index. The fireflies' non-instanced buffers
// were then read per vertex, and every night the swarm drew as field-sized
// additive triangles that whitened the screen. This builds the material for
// GLSL and WGSL without a GPU (same harness as instance-space-wgsl.test.mjs)
// and checks it reads no storage buffer and keeps its data per instance.
//
// Run: npm run test:fireflies

import assert from 'node:assert/strict';
import { buildMaterial } from './support/node-material-build.mjs';

const { createFireflies } = await import('../src/foliage/fireflies.ts');

const mesh = createFireflies(16, 10);
assert.equal(mesh.userData.computeNode, undefined, 'fireflies need no compute pass');
for (const name of ['aAnchor', 'aPhase']) {
    const attribute = mesh.geometry.getAttribute(name);
    assert.ok(attribute?.isInstancedBufferAttribute, `${name} advances per instance`);
    assert.equal(attribute.count, 16, `${name} holds one value per firefly`);
}
assert.notEqual(
    createFireflies(16, 10).geometry,
    mesh.geometry,
    'each swarm owns its geometry, so a second one does not overwrite the first'
);

for (const [language, forceWebGL] of [
    ['WGSL', false],
    ['GLSL', true],
]) {
    const builder = buildMaterial(mesh, { forceWebGL });

    assert.match(builder.vertexShader, forceWebGL ? /#version 300 es/ : /@vertex/);
    const storageNodes = [...builder.nodes].filter((node) => node.isStorageBufferNode);
    assert.equal(storageNodes.length, 0, `${language}: reads no storage buffer`);
    console.log(`✅ fireflies build as ${language} without storage buffers`);
}

process.exit(0);
