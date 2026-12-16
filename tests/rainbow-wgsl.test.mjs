// tests/rainbow-wgsl.test.mjs
// Builds the rainbow dome's shaders, and the cloud material that samples the
// same table and palette, through three's WGSLNodeBuilder without a GPU (same
// harness as season-tint-wgsl.test.mjs), so a broken TSL graph fails here
// instead of drawing nothing in someone's browser. Checks the fragment stage
// computes θ = acos(dot(view, -sun)) and samples the scattering table. When
// `naga` is on PATH the WGSL is validated too.
//
// Run: npm run test:rainbow

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (condition) {
        console.log(`✅ PASS: ${message}`);
        passed++;
    } else {
        console.log(`❌ FAIL: ${message}`);
        failed++;
    }
}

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
const { createRainbow } = await import('../src/foliage/rainbow.ts');
const { getSharedCloudMaterial } = await import('../src/foliage/cloud-batcher.ts');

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

const NAGA = spawnSync('naga', ['--version'], { encoding: 'utf8' }).status === 0;
const wgslDir = NAGA ? mkdtempSync(join(tmpdir(), 'rainbow-wgsl-')) : null;

function validate(stage, code) {
    if (!NAGA) return;
    const file = join(wgslDir, `${stage.replace(/\W+/g, '-')}.wgsl`);
    writeFileSync(file, code);
    const r = spawnSync('naga', [file], {
        encoding: 'utf8',
        env: { ...process.env, NO_COLOR: '1' },
    });
    assert(
        r.status === 0,
        `${stage} WGSL passes naga${r.status === 0 ? '' : ` — ${(r.stderr || '').slice(0, 300)}`}`
    );
}

console.log('🌈 Rainbow dome WGSL build');
console.log('==========================\n');

const mesh = createRainbow();
let fragment = '';
let vertex = '';
try {
    const b = renderer.backend.createNodeBuilder(mesh, renderer);
    b.scene = scene;
    b.material = mesh.material;
    b.camera = camera;
    b.context.material = mesh.material;
    b.lightsNode = renderer.lighting.getNode(scene, camera);
    b.build();
    fragment = b.fragmentShader;
    vertex = b.vertexShader;
    assert(true, 'rainbow material builds');
} catch (err) {
    assert(false, `rainbow material build threw — ${err.message}`);
}

if (fragment) {
    assert(
        /acos\s*\(/.test(fragment),
        'fragment computes the angle from the antisolar point (acos)'
    );
    assert(/textureSample/.test(fragment), 'fragment samples the scattering table with filtering');
    assert(
        (fragment.match(/textureSample/g) || []).length >= 2,
        'fragment samples both rows (candy and physical) so uRainbowCandy can mix them'
    );
    assert(/cameraPosition/.test(fragment + vertex), 'view ray is built from the camera position');
    validate('vertex', vertex);
    validate('fragment', fragment);
}
// The clouds sample the same table (the bow on clouds at its angle) and the
// candy palette strip (their Fresnel sheen).
{
    const geo = new THREE.SphereGeometry(1, 8, 8);
    geo.setAttribute('aIsWalkable', new THREE.InstancedBufferAttribute(new Float32Array(4), 1));
    const cloud = new THREE.InstancedMesh(geo, getSharedCloudMaterial(), 4);
    try {
        const b = renderer.backend.createNodeBuilder(cloud, renderer);
        b.scene = scene;
        b.material = cloud.material;
        b.camera = camera;
        b.context.material = cloud.material;
        b.lightsNode = renderer.lighting.getNode(scene, camera);
        b.build();
        assert(true, 'cloud material builds with the rainbow glow and candy sheen');
        assert(
            /acos\s*\(/.test(b.fragmentShader),
            'cloud fragment finds its angle from the antisolar point'
        );
        assert(
            (b.fragmentShader.match(/textureSample/g) || []).length >= 3,
            'cloud fragment samples the table (both rows) and the palette strip'
        );
        validate('cloud vertex', b.vertexShader);
        validate('cloud fragment', b.fragmentShader);
    } catch (err) {
        assert(false, `cloud material build threw — ${err.message}`);
    }
    geo.dispose();
}

if (!NAGA) console.log('ℹ️  naga not on PATH: WGSL built but not validated');

const m = mesh.material;
assert(m.fog === false, 'dome ignores fog (the sky sphere behind it is fully fogged)');
assert(m.depthWrite === false && m.transparent === true, 'transparent, no depth write');
assert(
    m.blending === THREE.CustomBlending &&
        m.blendSrc === THREE.OneFactor &&
        m.blendDst === THREE.OneMinusSrcAlphaFactor,
    'blend: scattered light added over the partly blocked background'
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
