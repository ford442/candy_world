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

const fakeCanvas = () => ({
    style: {},
    width: 1,
    height: 1,
    addEventListener() {},
    removeEventListener() {},
    getContext() {
        return null;
    },
});
globalThis.document = { createElementNS: fakeCanvas, createElement: fakeCanvas };
globalThis.window = globalThis.window ?? {
    location: { search: '' },
    addEventListener() {},
    removeEventListener() {},
    devicePixelRatio: 1,
};

const QUIET = /before the backend is initialized|WebGPU is not available/;
for (const level of ['warn', 'log']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
        if (typeof args[0] === 'string' && !args[0].startsWith('❌') && QUIET.test(args[0])) return;
        original(...args);
    };
}

const THREE = await import('three/webgpu');
const { createFireflies } = await import('../src/foliage/fireflies.ts');

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();

function makeRenderer(forceWebGL) {
    const renderer = new THREE.WebGPURenderer({ forceWebGL });
    renderer.init = async () => renderer;
    renderer._initialized = true;
    renderer.hasFeature = () => false;
    if (forceWebGL) {
        renderer.backend.gl = {};
        renderer.backend.extensions = { has: () => false, get: () => null };
        renderer.backend.capabilities = { getUniformBufferLimit: () => 65536 };
    } else {
        renderer.backend.device = {
            limits: { maxUniformBufferBindingSize: 65536 },
            features: new Set(),
        };
    }
    return renderer;
}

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
    const renderer = makeRenderer(forceWebGL);
    const builder = renderer.backend.createNodeBuilder(mesh, renderer);
    builder.scene = scene;
    builder.material = mesh.material;
    builder.camera = camera;
    builder.context.material = mesh.material;
    builder.lightsNode = renderer.lighting.getNode(scene, camera);
    builder.build();

    assert.match(builder.vertexShader, forceWebGL ? /#version 300 es/ : /@vertex/);
    const storageNodes = [...builder.nodes].filter((node) => node.isStorageBufferNode);
    assert.equal(storageNodes.length, 0, `${language}: reads no storage buffer`);
    console.log(`✅ fireflies build as ${language} without storage buffers`);
}

process.exit(0);
