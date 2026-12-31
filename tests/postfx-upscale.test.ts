/**
 * FSR 1 runs on the tone-mapped image, and only while the scene pass is below
 * full size. Builds the real post graph on a renderer that records each
 * fullscreen draw instead of drawing it.
 *
 * Run: npm run test:postfx-upscale
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import * as u from '../src/foliage/post-processing-uniforms.ts';
import {
    initWebGPUPostProcessing,
    type PostFxState,
} from '../src/foliage/post-processing-webgpu.ts';
import type { AntialiasMode } from '../src/core/config/postfx.ts';

// SMAANode makes its lookup textures from data URLs; nothing here samples them.
(globalThis as { Image?: unknown }).Image ??= class {};

const WIDTH = 1000;
const HEIGHT = 500;

interface Draw {
    /** The target drawn into, `canvas` for none. */
    target: string;
    width: number;
    height: number;
}

function recorder() {
    let target: THREE.RenderTarget | null = null;
    const draws: Draw[] = [];
    const renderer = {
        toneMapping: THREE.ACESFilmicToneMapping,
        outputColorSpace: THREE.SRGBColorSpace,
        xr: { enabled: false },
        getRenderTarget: () => target,
        setRenderTarget: (next: THREE.RenderTarget | null) => (target = next),
        getDrawingBufferSize: (out: THREE.Vector2) => out.set(WIDTH, HEIGHT),
        render: () =>
            draws.push({
                target: target ? target.texture.name : 'canvas',
                width: target?.width ?? WIDTH,
                height: target?.height ?? HEIGHT,
            }),
    };
    return { renderer: renderer as unknown as WebGPURenderer, draws };
}

function build(aa: AntialiasMode, dynamicResolution = true, hdr: { knee: number } | null = null) {
    const { renderer, draws } = recorder();
    const post = initWebGPUPostProcessing(
        renderer,
        new THREE.Scene(),
        new THREE.PerspectiveCamera(),
        {
            aoEnabled: false,
            dofEnabled: false,
            dofFocalLength: 1,
            dofBokehScale: 1,
            aoStrength: 0,
            sceneSamples: 4,
            aa,
            dynamicResolution,
            hdr,
            u,
        }
    );
    const frame = (): Draw[] => {
        draws.length = 0;
        post.render();
        return draws.slice();
    };
    const state = () => (globalThis as { __candyPostFx?: PostFxState }).__candyPostFx!;
    return { post, frame, state, renderer };
}

const log = console.log;
console.log = () => {};

for (const hdr of [null, { knee: 0.75 }]) {
    for (const aa of ['msaa', 'fxaa', 'smaa', 'off'] as const) {
        const label = `${aa}${hdr ? ' + HDR' : ''}`;
        const { post, frame, state, renderer } = build(aa, true, hdr);
        const setScale = post.takeResolutionControl!();
        const native = state().passes;

        assert.equal(state().upscale, null, `${label}: no FSR at boot`);
        assert.deepEqual(
            frame(),
            [{ target: 'canvas', width: WIDTH, height: HEIGHT }],
            `${label}: at scale 1 the composite goes straight to the canvas`
        );

        setScale(0.6);
        assert.equal(state().upscale, 'fsr1', `${label}: FSR below scale 1`);
        assert.equal(state().passes, native + 3, `${label}: and its passes are counted`);
        assert.equal(state().renderScale, 0.6);
        assert.deepEqual(
            frame(),
            [
                { target: 'PostFX.displayImage', width: 600, height: 300 },
                { target: 'canvas', width: WIDTH, height: HEIGHT },
            ],
            `${label}: below it, a small display image, then its upscale`
        );
        assert.equal(renderer.getRenderTarget(), null, 'the render target is put back');

        setScale(1);
        assert.equal(state().upscale, null, `${label}: and none again at scale 1`);
        assert.equal(state().passes, native);
        assert.equal(frame().length, 1);
        assert.ok(post.renderAlternate, `${label}: the warmup can reach the other path`);
    }
}

// TAA-U reconstructs at full size itself: one path, whatever the scale.
{
    const { post, frame, state } = build('traa');
    assert.equal(post.renderAlternate, undefined);
    post.takeResolutionControl!()(0.7);
    assert.equal(state().upscale, 'taau');
    assert.equal(frame().length, 1);
}

// Without dynamic resolution there is no second path to build or warm.
{
    const { post, frame, state } = build('fxaa', false);
    assert.equal(post.renderAlternate, undefined);
    assert.equal(post.takeResolutionControl, undefined);
    assert.equal(state().upscale, null);
    assert.equal(frame().length, 1);
}

console.log = log;
console.log('✅ FSR 1: after tone mapping, only below full scale, in every AA mode');
process.exit(0);
