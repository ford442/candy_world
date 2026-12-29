// Builds a mesh's node material to GLSL (WebGL2) or WGSL without a GPU.
// Import this before anything that imports three: it stubs the DOM three touches.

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

/** The built node builder of `object`'s material: `vertexShader`, `fragmentShader`, `nodes`. */
export function buildMaterial(object, { forceWebGL }) {
    const renderer = makeRenderer(forceWebGL);
    const builder = renderer.backend.createNodeBuilder(object, renderer);
    builder.scene = scene;
    builder.material = object.material;
    builder.camera = camera;
    builder.context.material = object.material;
    builder.lightsNode = renderer.lighting.getNode(scene, camera);
    builder.build();
    return builder;
}
