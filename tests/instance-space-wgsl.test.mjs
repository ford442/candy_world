// tests/instance-space-wgsl.test.mjs
// three applies the instance matrix to `positionLocal` before `positionNode`
// runs, so a deformation that treats it as plant-local bends by altitude and
// pivots on the world origin: clouds and arpeggio ferns became shards across
// the whole sky. This builds the vertex shaders without a GPU (same harness as
// rainbow-wgsl.test.mjs) and checks they deform in the instance's own frame.
//
// Run: npm run test:instance-space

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

const renderer = new THREE.WebGPURenderer();
renderer.init = async () => renderer;
renderer.render = () => {};
renderer.renderAsync = async () => {};
renderer.compileAsync = async () => {};
renderer.backend.device = { limits: { maxUniformBufferBindingSize: 65536 }, features: new Set() };
renderer._initialized = true;
renderer.hasFeature = () => false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();

const { CloudBatcher } = await import('../src/foliage/cloud-batcher.ts');
const { createCloud } = await import('../src/foliage/clouds.ts');
const { ArpeggioFernBatcher } = await import('../src/foliage/arpeggio-batcher.ts');
const { KickDrumGeyserBatcher } = await import('../src/foliage/kick-drum-geyser-batcher.ts');
const { MAX_BEND_HEIGHT, applyStandardDeformation } =
    await import('../src/foliage/material-core.ts');
const { positionLocal } = await import('three/tsl');

/** Body of the vertex stage for `mesh`. */
function vertexMain(mesh) {
    const b = renderer.backend.createNodeBuilder(mesh, renderer);
    b.scene = scene;
    b.material = mesh.material;
    b.camera = camera;
    b.context.material = mesh.material;
    b.lightsNode = renderer.lighting.getNode(scene, camera);
    b.build();
    return b.vertexShader.slice(b.vertexShader.indexOf('@vertex'));
}

const instanceMatrixBuffers = (code) =>
    new Set(code.match(/NodeBuffer_\d+(?=\.value\[ instanceIndex \])/g) ?? []).size;

/** Wind bend is height squared: the height must be clamped, whatever feeds it. */
function assertBoundedBend(code, label) {
    const bend = new RegExp(`pow\\( clamp\\( .+?, 0\\.0, ${MAX_BEND_HEIGHT}\\.0 \\), 2\\.0 \\)`);
    assert.match(code, bend, `${label}: wind bend height is clamped`);
    assert.doesNotMatch(code, /pow\( max\(/, `${label}: no unbounded height squared`);
}

// Clouds: placed high up, as the sky layer does.
const clouds = new CloudBatcher(64);
const cloud = createCloud({ scale: 8, puffCount: 12, tier: 2 });
cloud.position.set(600, 140, -300);
clouds.register(cloud, { scale: 8, puffCount: 12 });
assert.ok(clouds.count > 0, 'cloud registered');
assert.ok(
    clouds.mesh.instanceMatrix.array.every(Number.isFinite),
    'every cloud instance matrix is finite, unused slots included'
);
const cloudCode = vertexMain(clouds.mesh);
assert.equal(instanceMatrixBuffers(cloudCode), 2, 'cloud deformation reads the instance matrix');
assert.match(
    cloudCode,
    /varyings\.positionLocal - nodeVar\d+ \) \/ vec3<f32>/,
    'cloud puffs deform around their own centre'
);
assertBoundedBend(cloudCode, 'cloud');
console.log('✅ clouds deform in the puff frame, matrices finite');

const ferns = new ArpeggioFernBatcher();
ferns.init();
const fernCode = vertexMain(ferns.mesh);
assert.equal(instanceMatrixBuffers(fernCode), 2, 'fern curl is placed by the instance matrix');
assert.match(
    fernCode,
    /position\.y - 0\.4/,
    'fern curl starts from the geometry, not the placed position'
);
assert.doesNotMatch(fernCode, /positionLocal\.y - 0\.4/);
assertBoundedBend(fernCode, 'fern');
console.log('✅ arpeggio ferns curl in fern space');

// Geyser plumes: placed on high ground, they droop and bend from their base.
const geysers = new KickDrumGeyserBatcher();
const geyserCode = vertexMain(geysers.plumeMesh);
assert.equal(instanceMatrixBuffers(geyserCode), 2, 'plume height is measured from its base');
assertBoundedBend(geyserCode, 'geyser plume');
console.log('✅ geyser plumes deform from their own base');

// The default path every other batcher takes.
const material = new THREE.MeshStandardNodeMaterial();
material.positionNode = applyStandardDeformation(positionLocal);
const plain = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, 4);
const plainCode = vertexMain(plain);
assertBoundedBend(plainCode, 'default');
assert.match(plainCode, /\* clamp\( .+?, 0\.0, 4\.0 \)/, 'player push height is clamped');
console.log('✅ shared deformation is bounded at any altitude');

process.exit(0);
