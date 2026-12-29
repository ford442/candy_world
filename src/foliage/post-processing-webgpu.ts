/**
 * TSL post graph (bloom, optional DoF, optional GTAO, antialiasing, dynamic
 * resolution), on the WGSL backend and on the GLSL node backend (`forceWebGL`)
 * alike.
 *
 * Order: scene pass → HDR composite → tone mapping and output transform →
 * FXAA/SMAA → FSR 1, the last only while the scene pass is below full size.
 *
 * No imports from the app chunk — bootstrap TLA would deadlock.
 * SSR is not in this graph (env-map mirrors; see docs/POSTFX_STACK.md).
 */
import * as THREE from 'three';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import {
    pass,
    mix,
    vec3,
    uniform,
    Fn,
    float,
    uv,
    vec2,
    distance,
    smoothstep,
    mrt,
    output,
    velocity,
    normalView,
    renderOutput,
    max,
    exp,
    select,
    rtt,
    texture,
    vec4,
} from 'three/tsl';
import { RenderPipeline, WebGPURenderer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import type { AntialiasMode } from '../core/config/postfx.ts';
import {
    createDynamicResolution,
    defaultDynamicResolutionConfig,
    type DynamicResolution,
} from '../rendering/dynamic-resolution.ts';
import { candyPulseWarpUv, gradeCandyGlowPulse } from './chromatic-nodes.ts';
import type * as postFxUniforms from './post-processing-uniforms.ts';
import { mixStrobeFlash } from './strobe-nodes.ts';

type U = typeof postFxUniforms;

/** What the ?debug=1 systems-budget row and the walk-around harness read. */
export interface PostFxState {
    passes: number;
    aa: AntialiasMode;
    /** What brings the image up to full size this frame; null when nothing does. */
    upscale: 'fsr1' | 'taau' | null;
    /** Scene-pass resolution scale (1 unless dynamic resolution dropped it). */
    renderScale: number;
    dynamicResolution: boolean;
    /** Last GPU frame time fed to dynamic resolution, ms. */
    gpuMs: number | null;
}

function publishPostFx(state: PostFxState): void {
    const g = globalThis as { __candyPostFxPasses?: number; __candyPostFx?: PostFxState };
    g.__candyPostFxPasses = state.passes;
    g.__candyPostFx = state;
}

/**
 * The texture an effect node renders into, to sample at arbitrary UVs (the
 * composite's chromatic offsets). TRAA / TAA-U have `getTextureNode()`; three's
 * types omit it.
 */
function textureOf(effect: unknown): Node {
    return (effect as { getTextureNode(): Node }).getTextureNode();
}

/**
 * HDR highlight roll-off on the brightest channel: identity up to
 * `knee * peak`, then an exponential shoulder toward `peak` (slope 1 at the
 * knee). One factor for all three channels keeps hue. Same formula as
 * `hdrRolloff()` in `core/platform/hdr-preference.ts`, which the tests pin.
 */
function rolloffHighlights(color: Node<'vec3'>, peak: Node<'float'>, knee: number): Node<'vec3'> {
    const m = max(max(color.x, color.y), max(color.z, float(1e-5)));
    const k = peak.mul(knee);
    const span = max(peak.sub(k), float(1e-5));
    const shoulder = k.add(span.mul(float(1).sub(exp(m.sub(k).negate().div(span)))));
    const scale = select(m.greaterThan(k), shoulder.div(m), float(1));
    return color.mul(scale) as Node<'vec3'>;
}

/** Extra fullscreen passes each AA mode adds (for the pass-count readout). */
const AA_PASSES: Readonly<Record<AntialiasMode, number>> = {
    off: 0,
    msaa: 0,
    fxaa: 2, // the tone-mapped composite to a texture, then FXAA
    smaa: 4, // the composite, then edges, weights, blend
    traa: 1,
};

/** Passes the FSR 1 path adds: the small display image, EASU, RCAS. */
const FSR_PASSES = 3;

/** sRGB (and Display P3) encoding, continued above 1 as the extended swap chain does. */
function encodeTransfer(linear: number): number {
    return linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
}

const _drawingBuffer = new THREE.Vector2();

export function initWebGPUPostProcessing(
    renderer: WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts: {
        aoEnabled: boolean;
        dofEnabled: boolean;
        dofFocalLength: number;
        dofBokehScale: number;
        aoStrength: number;
        /** MSAA samples for `msaa` mode (the scene pass gets 0 in every other mode). */
        sceneSamples: number;
        aa: AntialiasMode;
        /** Scale the scene pass from GPU frame times (needs timestamp-query). */
        dynamicResolution: boolean;
        /**
         * Extended-range swap chain: roll highlights off toward `u.uHdrPeak`.
         * Null on SDR, where the graph is exactly what it was before HDR.
         */
        hdr: { knee: number } | null;
        u: U;
    }
) {
    const {
        uAberrationStrength,
        uAoStrength,
        uBloomRadius,
        uBloomStrength,
        uBloomThreshold,
        uColorContrast,
        uColorSaturation,
        uDofFocus,
        uDofMix,
        uHdrPeak,
        uShaftScatterBoost,
        uVignetteStrength,
    } = opts.u;

    const postProcessing = new RenderPipeline(renderer);
    const { aa } = opts;
    // Samples are set here, not inherited from `renderer.samples`: the canvas
    // is created without MSAA because only the post quad is drawn into it.
    // TRAA reprojects a jittered, single-sample image; MSAA under it is waste.
    const scenePass = pass(scene, camera, { samples: aa === 'msaa' ? opts.sceneSamples : 0 });

    // TRAA (and TAA-U) reproject with per-pixel motion. The same MRT carries
    // view normals, so GTAO samples them instead of rebuilding them from depth.
    const temporal = aa === 'traa';
    if (temporal) {
        scenePass.setMRT(mrt({ output, velocity, normal: normalView }));
    }

    // The colour the composite samples: the scene pass or its temporal resolve.
    let sceneColor: Node = scenePass.getTextureNode();
    if (temporal) {
        const resolve = opts.dynamicResolution ? taau : traa;
        sceneColor = textureOf(
            resolve(
                scenePass.getTextureNode(),
                scenePass.getTextureNode('depth'),
                scenePass.getTextureNode('velocity'),
                camera
            )
        );
    }

    const bloomPass = bloom(
        scenePass,
        uBloomStrength as unknown as number,
        uBloomRadius as unknown as number,
        uBloomThreshold as unknown as number
    );

    let dofColorNode: ReturnType<typeof dof> | null = null;
    if (opts.dofEnabled) {
        const viewZ = scenePass.getViewZNode();
        dofColorNode = dof(
            scenePass,
            viewZ,
            uDofFocus,
            uniform(opts.dofFocalLength),
            uniform(opts.dofBokehScale)
        );
        console.log('[PostFX] Depth of Field enabled (WebGPU TSL bokeh)');
    }

    // Pass count for the ?debug=1 systems-budget readout (scene + bloom are
    // always present; DoF / GTAO are tier-gated, AA by mode, FSR 1 by scale).
    const basePasses = 2 + (opts.dofEnabled ? 1 : 0) + (opts.aoEnabled ? 1 : 0) + AA_PASSES[aa];
    const state: PostFxState = {
        passes: basePasses,
        aa,
        upscale: null,
        renderScale: 1,
        dynamicResolution: opts.dynamicResolution,
        gpuMs: null,
    };
    publishPostFx(state);

    let aoPass: ReturnType<typeof ao> | null = null;
    if (opts.aoEnabled && camera instanceof THREE.PerspectiveCamera) {
        // With the temporal MRT, view normals come from the scene pass; without
        // it GTAO reconstructs them from depth (normalNode null).
        const normals = temporal ? scenePass.getTextureNode('normal') : null;
        aoPass = ao(scenePass.getTextureNode('depth'), normals as never, camera);
        aoPass.resolutionScale = 0.5;
        aoPass.samples.value = 8;
        aoPass.radius.value = 0.4;
        aoPass.scale.value = 0.65;
        uAoStrength.value = opts.aoStrength;
        console.log('[PostFX] GTAO enabled (WebGPU, candy-soft, half-res)');
    } else {
        uAoStrength.value = 0;
    }

    const colorCorrection = Fn(() => {
        const caOffset = uAberrationStrength.mul(0.3);
        const uvNode = uv();
        const warpedUV = candyPulseWarpUv(uvNode as Node<'vec2'>);
        const scatterAmt = uShaftScatterBoost.mul(0.018);

        const sceneTex = sceneColor as Node<'vec4'> & { sample(uv: Node<'vec2'>): Node<'vec4'> };
        const sampleScene = (coords: Node<'vec2'>) => {
            const uvScatter = mix(coords, vec2(0.5, 0.5), scatterAmt);
            const sampledR = sceneTex.sample(uvScatter.add(vec2(caOffset, 0.0)) as Node<'vec2'>).r;
            const sampledG = sceneTex.sample(uvScatter as Node<'vec2'>).g;
            const sampledB = sceneTex.sample(uvScatter.sub(vec2(caOffset, 0.0)) as Node<'vec2'>).b;
            return vec3(sampledR, sampledG, sampledB);
        };

        const pulseDist = warpedUV.sub(0.5).length();
        let caColor = gradeCandyGlowPulse(
            sampleScene,
            warpedUV,
            pulseDist as Node<'float'>,
            opts.u.uPulseNoteColor as any,
            opts.u.uPulseShimmer as any
        );

        if (dofColorNode) {
            // dof() returns the effect node; it outputs the blurred colour (vec4).
            caColor = mix(caColor, (dofColorNode as unknown as Node<'vec4'>).rgb, uDofMix);
        }

        if (aoPass) {
            const cavity = float(1.0).sub(aoPass.r).mul(uAoStrength);
            caColor = mix(caColor, caColor.mul(vec3(0.88, 0.74, 0.84)), cavity);
        }

        const scatterMul = float(1.0).add(uShaftScatterBoost);
        const color = caColor.add(bloomPass.mul(scatterMul));

        const luminanceWeight = vec3(0.299, 0.587, 0.114);
        const lum = color.xyz.dot(luminanceWeight);
        const grayscale = vec3(lum);
        let satColor = mix(grayscale, color.xyz, uColorSaturation);

        const midPoint = vec3(0.5);
        satColor = satColor
            .sub(midPoint)
            .mul(uColorContrast)
            .add(midPoint) as unknown as Node<'vec3'>;

        const dist = distance(uvNode, vec2(0.5, 0.5));
        const vig = float(1.0).sub(smoothstep(0.2, 1.0, dist));
        const vignetteMultiplier = mix(float(1.0), vig, uVignetteStrength);
        satColor = satColor.mul(vignetteMultiplier) as unknown as Node<'vec3'>;

        const graded = mixStrobeFlash(satColor);
        // SDR: ACES and the 8-bit swap chain bound the output, nothing to do.
        // HDR: no tone mapping into an extended swap chain, so the peak
        // has to be enforced here.
        return opts.hdr ? rolloffHighlights(graded, uHdrPeak, opts.hdr.knee) : graded;
    });

    const composite = colorCorrection();
    // FSR 1 upscales the finished display image, so it has to be below full
    // size up to there. TAA-U already resolves to full size before the composite.
    const usesFsr = opts.dynamicResolution && !temporal;
    /** Multiplies the display image: 1, or what brings an HDR peak down to 1 for FSR 1. */
    const uDisplayScale = uniform(1);
    /** The scale the display-image passes run at, relative to the drawing buffer. */
    let displayScale = 1;
    const displayImages: { setResolutionScale(scale: number): unknown }[] = [];

    if (aa === 'fxaa' || aa === 'smaa' || (usesFsr && opts.hdr)) {
        // Post-AA works on the display image: tone map and convert first, then
        // antialias, and do not let the pipeline convert a second time.
        postProcessing.outputColorTransform = false;
        const converted = renderOutput(composite);
        const display =
            usesFsr && opts.hdr ? vec4(converted.rgb.mul(uDisplayScale), converted.a) : converted;
        if (aa === 'fxaa' || aa === 'smaa') {
            const image = rtt(display);
            displayImages.push(image);
            const antialiased = aa === 'fxaa' ? fxaa(image) : smaa(image);
            if (aa === 'smaa') {
                // SMAA sizes its targets from the drawing buffer; follow the image.
                const node = antialiased as unknown as {
                    setSize(width: number, height: number): void;
                };
                const setSize = node.setSize.bind(node);
                node.setSize = (width, height) =>
                    setSize(Math.floor(width * displayScale), Math.floor(height * displayScale));
            }
            postProcessing.outputNode = antialiased;
        } else {
            postProcessing.outputNode = display;
        }
    } else {
        postProcessing.outputNode = composite;
    }

    /**
     * FSR 1, as a second pipeline over the first one's output. FSR 1 is made for
     * tone-mapped, gamma-encoded colour in [0, 1]: its sharpening computes
     * `1 - max(neighbours)`, which is negative on HDR highlights.
     *
     * Two pipelines rather than one graph, because the frame then switches
     * without a rebuild, and because the scene pass keeps its `render()` nesting
     * depth: Three keys every shader on that, so a graph that put FSR 1 around
     * the composite would recompile the world the moment the scale changed.
     */
    let renderUpscaled: (() => void) | null = null;
    if (usesFsr) {
        const small = new THREE.RenderTarget(1, 1, {
            depthBuffer: false,
            type: opts.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
        });
        small.texture.name = 'PostFX.displayImage';
        const upscaled = textureOf(fsr1(texture(small.texture))) as Node<'vec4'>;
        const upscale = new RenderPipeline(renderer);
        upscale.outputColorTransform = false;
        // Alpha is 1 whatever FSR 1 made of it: its taps past the image border read 0.
        upscale.outputNode = vec4(
            opts.hdr ? upscaled.rgb.div(uDisplayScale) : upscaled.rgb,
            float(1)
        );

        renderUpscaled = () => {
            renderer.getDrawingBufferSize(_drawingBuffer);
            small.setSize(
                Math.max(1, Math.floor(_drawingBuffer.x * displayScale)),
                Math.max(1, Math.floor(_drawingBuffer.y * displayScale))
            );
            if (opts.hdr) {
                uDisplayScale.value = 1 / encodeTransfer(Math.max(1, uHdrPeak.value as number));
            }
            const target = renderer.getRenderTarget();
            renderer.setRenderTarget(small);
            try {
                postProcessing.render();
            } finally {
                renderer.setRenderTarget(target);
            }
            upscale.render();
            uDisplayScale.value = 1;
        };
    }

    // Dynamic resolution: GPU frame times in, scene-pass resolution scale out.
    let dynamicResolution: DynamicResolution | null = null;
    const setSceneScale = (scale: number) => {
        scenePass.setResolutionScale(scale);
        const below = scale < 1;
        if (usesFsr) {
            displayScale = scale;
            for (const image of displayImages) image.setResolutionScale(scale);
        }
        state.upscale = !below ? null : usesFsr ? 'fsr1' : 'taau';
        state.passes = basePasses + (state.upscale === 'fsr1' ? FSR_PASSES : 0);
        state.renderScale = scale;
        publishPostFx(state);
    };
    if (opts.dynamicResolution) {
        dynamicResolution = createDynamicResolution(
            setSceneScale,
            defaultDynamicResolutionConfig()
        );
        console.log(
            `[PostFX] Dynamic resolution on: scene pass ${dynamicResolution.config.minScale}–1×, ` +
                `GPU budget ${dynamicResolution.config.budgetMs} ms, upscale ${temporal ? 'TAA-U' : 'FSR 1'}`
        );
    }
    console.log(`[PostFX] Antialiasing: ${aa}`);

    // Renderer size and pixel ratio belong to rendering/viewport.ts, which
    // calls this after every resize (scene-pipeline subscribes it).
    const syncSize = () => {
        postProcessing.needsUpdate = true;
    };

    /**
     * The scene pass alone, for the shader warmup: it draws a few objects at a
     * time during play, which must not reach the canvas or the temporal
     * history. The next frame draws the whole pass over it. The renderer state
     * is what `RenderPipeline.render()` sets around the pass.
     */
    const renderScene = () => {
        const { toneMapping, outputColorSpace } = renderer;
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.outputColorSpace = THREE.ColorManagement.workingColorSpace;
        try {
            (scenePass as unknown as { updateBefore(frame: object): void }).updateBefore({
                renderer,
            });
        } finally {
            renderer.toneMapping = toneMapping;
            renderer.outputColorSpace = outputColorSpace;
        }
    };

    /** GPU frame time from the frame timer; drives dynamic resolution. */
    const onGpuFrameTime = (ms: number) => {
        state.gpuMs = ms;
        dynamicResolution?.sample(ms);
    };

    const takeResolutionControl = opts.dynamicResolution
        ? () => {
              dynamicResolution = null;
              return setSceneScale;
          }
        : undefined;

    return {
        render: () => {
            if (renderUpscaled && displayScale < 1) renderUpscaled();
            else postProcessing.render();
        },
        /** The path `render()` does not take now, for the boot warmup to compile. */
        renderAlternate: renderUpscaled ?? undefined,
        syncSize,
        renderScene,
        onGpuFrameTime,
        takeResolutionControl,
        uniforms: {
            bloomStrength: uBloomStrength,
            bloomThreshold: uBloomThreshold,
            bloomRadius: uBloomRadius,
            aoStrength: uAoStrength,
            saturation: uColorSaturation,
            contrast: uColorContrast,
            vignetteStrength: uVignetteStrength,
            aberrationStrength: uAberrationStrength,
            hdrPeak: uHdrPeak,
        },
    };
}
