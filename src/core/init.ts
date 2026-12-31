// src/core/init.ts

import * as THREE from 'three';
import type { UniformNode } from 'three/webgpu';
import { uniform, uv, float, materialOpacity, smoothstep } from 'three/tsl';
import { WebGPURenderer, MeshBasicNodeMaterial } from 'three/webgpu';
import { createCrescendoFogNode, uFogNear, uFogFar } from '../foliage/sky.ts';
import { ensureOutputColorSpace } from '../rendering/color-spaces.ts';
import {
    applyCanvasColorSpace,
    armGpuContext,
    extendedRangeConfigured,
    grantedOptionalFeatures,
    onGpuDeviceRestored,
    probeWebGPU,
    settleWebGLContext,
    timestampQueryGranted,
    watchWebGLContextLoss,
    WebGPUUnavailableError,
    GPU_ALPHA,
    GPU_POWER_PREFERENCE,
    recordCanvasAntialias,
    resolveCanvasAntialias,
    type GpuProbeResult,
} from '../rendering/gpu-context.ts';
import { attachProbeDebug, initIrradianceProbes } from '../rendering/irradiance-probes.ts';
import { keepLightOrder, type LightingLike } from '../rendering/light-order.ts';
import { initLocalLights } from '../rendering/lights.ts';
import {
    isWebGLBackendRenderer,
    resolveRendererBackend,
    type RendererBackend,
} from '../rendering/renderer-mode.ts';
import { countShaderCompiles } from '../rendering/shader-compiles.ts';
import { applyShadowSoftness } from '../rendering/shadow-softness.ts';
import { installViewport } from '../rendering/viewport.ts';
import { isWebGL2Available } from '../rendering/webgl2-available.ts';
import { getInitialFogDistances } from '../systems/environment/atmosphere-fog.ts';
import { getGroundHeight } from '../systems/ground-system.ts';
import {
    initSunCascades,
    attachCascadeDebug,
    getCascadeMapSizes,
} from '../systems/shadow-cascades.ts';
import type { ShadowSettings } from './config/postfx.ts';
import {
    PALETTE,
    CONFIG,
    resolveShadowSettings,
    areGodRaysEnabled,
    isPostStackBypassed,
    resolvePostfxQuality,
    shouldPreferLightWorldLoad,
} from './config.ts';
import { initPlatformCapabilities } from './platform/capabilities.ts';

/**
 * Candy World always uses `WebGPURenderer`: on a real WebGPU backend when the
 * boot probe passes, or on Three's GLSL node backend (`forceWebGL: true`, i.e.
 * WebGL2) when it does not. TSL materials and fog work on both; compute does
 * not run on the WebGL2 path. The fallback is chosen explicitly by
 * `createRenderer()` and shown in the UI; Three's own silent swap to WebGL
 * after a failed WebGPU init is refused by `armGpuContext()`.
 * See docs/WEBGPU_CONTEXT.md.
 */
export type CandyRenderer = WebGPURenderer;

/**
 * Configure sun shadow map, tight ortho frustum, and renderer shadow pass.
 * @returns true when shadows are active
 */
function configureSunShadows(
    sunLight: THREE.DirectionalLight,
    renderer: CandyRenderer,
    scene: THREE.Scene
): ShadowSettings {
    const settings = resolveShadowSettings();

    if (!settings.enabled) {
        sunLight.castShadow = false;
        renderer.shadowMap.enabled = false;
        return settings;
    }

    const cfg = CONFIG.lighting.shadows;
    const renderRadius = cfg.followRadius + cfg.snapHeadroom;

    renderer.shadowMap.enabled = true;
    // PCFSoftShadowMap's node filter ignores `shadow.radius` (fixed 1-texel 3×3).
    // PCFShadowMap honors radius; we still attach a quality-gated TSL kernel via
    // `shadow.filterNode` in applyShadowSoftness() after CSM clones exist.
    renderer.shadowMap.type = THREE.PCFShadowMap;

    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(settings.mapSize, settings.mapSize);
    sunLight.shadow.bias = cfg.bias;
    sunLight.shadow.normalBias = cfg.normalBias;
    sunLight.shadow.radius = settings.radius;

    const cam = sunLight.shadow.camera as THREE.OrthographicCamera;
    cam.left = -renderRadius;
    cam.right = renderRadius;
    cam.top = renderRadius;
    cam.bottom = -renderRadius;
    cam.near = cfg.cameraNear;
    cam.far = cfg.cameraFar;
    cam.updateProjectionMatrix();

    // DirectionalLight aims position → target; target must be in the scene graph.
    scene.add(sunLight.target);
    return settings;
}

/**
 * Return type for initScene function
 * Contains all created scene objects, lights, materials, and uniforms
 */
export interface SceneInitResult {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: CandyRenderer;
    mode: 'webgpu' | 'webgl';
    requested: RendererBackend;
    fallbackReason: string | null;
    ambientLight: THREE.HemisphereLight;
    sunLight: THREE.DirectionalLight;
    sunGlow: THREE.Mesh<THREE.PlaneGeometry, MeshBasicNodeMaterial>;
    sunCorona: THREE.Mesh<THREE.PlaneGeometry, MeshBasicNodeMaterial>;
    lightShaftGroup: THREE.Group;
    sunGlowMat: MeshBasicNodeMaterial;
    coronaMat: MeshBasicNodeMaterial;
    uShaftOpacity: UniformNode<'float', number>;
}

/**
 * Window interface extension for global TSL uniforms
 * @internal
 */
declare global {
    interface Window {
        uShaftOpacity?: UniformNode<'float', number>;
    }
}

/** True when the renderer is running Three's GLSL node backend (WebGL2). */
export function isWebGLNodeBackend(renderer: CandyRenderer): boolean {
    return isWebGLBackendRenderer(renderer);
}

/**
 * Canvas MSAA: off while the post graph draws the world into its own MSAA scene
 * pass, on for `?postfx=off` (see `resolveCanvasAntialias`).
 */
function canvasAntialias(): boolean {
    const antialias = resolveCanvasAntialias(isPostStackBypassed());
    recordCanvasAntialias(antialias);
    return antialias;
}

/**
 * Build the renderer on the device the probe already brought up.
 *
 * `device` / `context` are passed in, so `WebGPUBackend.init()` takes its
 * "already provided" branch and never issues a second `requestAdapter` /
 * `requestDevice`. That keeps `gpu-context.ts` the single owner.
 *
 * `WebGPURenderer` still installs a fallback that swaps in `WebGLBackend` when
 * `init()` fails, with only a console warning. Three has no public switch for
 * it, so instead of clearing the private `_getFallback` (as on r171),
 * `armGpuContext()` checks the backend after `init()` and hard-fails if Three
 * landed on WebGL behind the passing probe. The deliberate WebGL2 path is
 * `forceWebGL: true` (`createWebGLRenderer`), which installs no fallback.
 *
 * `outputType: HalfFloatType` exactly when the probe configured an
 * extended-range swap chain: Three then targets `rgba16float` with
 * `toneMapping: { mode: 'extended' }` in its own configure and in every
 * pipeline that draws to the canvas. Left unset otherwise, so SDR boots keep
 * the preferred 8-bit format byte for byte.
 */
function createNodeRenderer(canvas: HTMLCanvasElement, probe: GpuProbeResult): WebGPURenderer {
    return new WebGPURenderer({
        canvas,
        antialias: canvasAntialias(),
        alpha: GPU_ALPHA,
        powerPreference: GPU_POWER_PREFERENCE,
        // Informational only: with `device` provided Three requests nothing.
        requiredLimits: probe.requiredLimits,
        device: probe.device,
        context: probe.context,
        trackTimestamp: timestampQueryGranted(probe),
        ...(extendedRangeConfigured(probe) ? { outputType: THREE.HalfFloatType } : {}),
    } as ConstructorParameters<typeof WebGPURenderer>[0]);
}

export interface CreateRendererResult {
    renderer: CandyRenderer;
    mode: RendererBackend;
    requested: RendererBackend;
    /** Why WebGL2 is active (`explicit-webgl`, or `webgpu-unavailable: <stage>: <reason>`). */
    fallbackReason: string | null;
    /** The passing WebGPU probe; null on the WebGL2 path. */
    probe: GpuProbeResult | null;
}

/** Probe stages that already claimed a `webgpu` context on the world canvas. */
const STAGES_HOLDING_WEBGPU_CONTEXT = new Set(['configure', 'pipeline', 'present']);

/** A failed `present` took the GPU channel down; how long to wait for its replacement. */
const GPU_CHANNEL_RESTART_MS = 3000;

/**
 * A canvas holds one context type for life. When the probe got as far as
 * `getContext('webgpu')` before failing, WebGL2 can only start on a fresh
 * element. Nothing has bound listeners to `#glCanvas` yet (input wiring runs
 * after the scene pipeline), so swapping the node in place is safe.
 */
function replaceCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
    const fresh = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(fresh);
    return fresh;
}

/**
 * Boot Three's GLSL node backend (WebGL2). Throws {@link WebGPUUnavailableError}
 * with stage `webgl` when WebGL2 cannot start either — that is the only case
 * that still ends at the hard-fail screen.
 */
async function createWebGLRenderer(
    canvas: HTMLCanvasElement,
    reason: string,
    waitMs = 0
): Promise<WebGPURenderer> {
    if (!(await isWebGL2Available(waitMs))) {
        throw new WebGPUUnavailableError(
            'webgl',
            `WebGL2 is unavailable too (${reason}) — this browser cannot render the world`
        );
    }

    const renderer = new WebGPURenderer({
        canvas,
        antialias: canvasAntialias(),
        alpha: GPU_ALPHA,
        powerPreference: GPU_POWER_PREFERENCE,
        forceWebGL: true,
    } as ConstructorParameters<typeof WebGPURenderer>[0]);

    try {
        await renderer.init();
    } catch (err) {
        throw new WebGPUUnavailableError(
            'webgl',
            `WebGL2 renderer failed to start: ${err instanceof Error ? err.message : String(err)}`,
            err
        );
    }
    if (!isWebGLNodeBackend(renderer)) {
        throw new WebGPUUnavailableError('webgl', 'Renderer did not start on the WebGL2 backend');
    }

    // No GPUDevice on this path: compute consumers fail closed to their
    // CPU/WASM tier, and per-frame TSL compute dispatch stays off.
    settleWebGLContext(reason);
    // A lost GL context used to leave a silent black canvas; show the reload banner.
    watchWebGLContextLoss(renderer, canvas);
    (window as Window & { __computeDisabled?: boolean }).__computeDisabled = true;
    // Three runs TSL compute on WebGL2 through transform feedback, which cannot
    // express most of our kernels (too many varyings, storage textures) and
    // spams GL errors every frame. Several systems dispatch straight through
    // `renderer.compute()`, so enforce the policy here rather than per caller.
    renderer.compute = () => undefined;
    renderer.computeAsync = async () => {};
    return renderer;
}

/**
 * Create the renderer: WebGPU when the probe passes, WebGL2 otherwise.
 *
 * `probeWebGPU()` walks adapter → device → canvas configure → empty compute
 * pipeline before anything is constructed. Any failure — `navigator.gpu`
 * missing, `requestAdapter()` resolving null, a rejected device — falls back to
 * `WebGPURenderer({ forceWebGL: true })`. The probe report keeps the stage and
 * reason, and the caller publishes them on the renderer badge, so the fallback
 * is never silent. `?renderer=webgl` (or a stored preference) skips the probe.
 *
 * @param canvas The canvas element to render to
 * @param preference Resolved renderer preference
 * @throws {WebGPUUnavailableError} With stage `webgl` when neither backend can start.
 */
export async function createRenderer(
    canvas: HTMLCanvasElement,
    preference: RendererBackend = resolveRendererBackend()
): Promise<CreateRendererResult> {
    if (!canvas) {
        throw new WebGPUUnavailableError('canvas', 'No #glCanvas element to render into');
    }

    if (preference === 'webgl') {
        const reason = 'explicit-webgl';
        console.log('[Init] WebGL2 requested — creating WebGPURenderer on the GLSL node backend');
        return {
            renderer: await createWebGLRenderer(canvas, reason),
            mode: 'webgl',
            requested: preference,
            fallbackReason: reason,
            probe: null,
        };
    }

    let probe: GpuProbeResult;
    try {
        probe = await probeWebGPU(canvas);
    } catch (err) {
        if (!(err instanceof WebGPUUnavailableError)) throw err;

        const reason = `webgpu-unavailable: ${err.stage}: ${err.message}`;
        console.warn(`[Init] WebGPU unavailable (${err.stage}) — falling back to WebGL2`);
        const target = STAGES_HOLDING_WEBGPU_CONTEXT.has(err.stage)
            ? replaceCanvas(canvas)
            : canvas;
        return {
            renderer: await createWebGLRenderer(
                target,
                reason,
                err.stage === 'present' ? GPU_CHANNEL_RESTART_MS : 0
            ),
            mode: 'webgl',
            requested: preference,
            fallbackReason: reason,
            probe: null,
        };
    }

    console.log('[Init] WebGPU probe passed — creating WebGPURenderer on the probed device');
    return {
        renderer: createNodeRenderer(canvas, probe),
        mode: 'webgpu',
        requested: preference,
        fallbackReason: null,
        probe,
    };
}

/**
 * Initialize the Three.js scene with renderer (WebGPU, or WebGL2 fallback), lighting, fog, and visual effects.
 *
 * Creates:
 * - `WebGPURenderer` on the single probed device, or on the WebGL2 (GLSL node)
 *   backend when the probe fails or `?renderer=webgl` is set (see
 *   docs/webgl-fallback.md)
 * - Scene with TSL-driven fog node plus a standard `THREE.Fog` for distances
 * - Perspective camera positioned at (0, 5, 0)
 * - Hemisphere ambient light + directional sunlight with shadows
 * - Sun glow, corona, and volumetric light shafts
 * - Viewport tracking (size, pixel ratio, camera aspect)
 *
 * @returns Promise<SceneInitResult> containing all scene objects, lights, materials, uniforms, and mode
 */
export async function initScene(): Promise<SceneInitResult> {
    const canvas = document.querySelector('#glCanvas') as HTMLCanvasElement;
    const scene = new THREE.Scene();

    const requested = resolveRendererBackend();
    const { renderer, mode, fallbackReason, probe } = await createRenderer(canvas, requested);

    if (probe) {
        // Adopt the probed device as the process-wide GPU context. Must complete
        // before setSize so MSAA colorBuffer / swapchain resolve match the canvas.
        // Throws if Three landed on its WebGL backend despite the passing probe.
        await armGpuContext(renderer, probe);
    } else {
        // Bootstrap cached capabilities before the backend was known. Re-resolve
        // now so the shadow / postfx decisions below take the WebGL2 clamp.
        // Dynamic import: a static one closes an init ↔ capabilities cycle
        // (TDZ at module evaluation); bootstrap has already loaded the module.
        const { refreshStartupCapabilities } = await import('./startup/capabilities.ts');
        refreshStartupCapabilities({ forceWebGL: true });
    }

    keepLightOrder((renderer as unknown as { lighting: LightingLike }).lighting);
    // window.__shaderCompiles, on this device and on any that replaces it.
    const countCompiles = () =>
        countShaderCompiles(renderer.backend as Parameters<typeof countShaderCompiles>[0]);
    countCompiles();
    onGpuDeviceRestored(countCompiles);

    // Backend, adapter and granted features are known now: freeze the platform
    // capabilities (after armGpuContext, which seeds the light-load hint).
    const platformCaps = initPlatformCapabilities({
        backend: mode === 'webgpu' ? 'webgpu' : 'webgl2',
        fallbackAdapter:
            probe !== null &&
            Boolean(
                (probe.adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter
            ),
        gpuPrefersLite: shouldPreferLightWorldLoad(),
        timestampQuery: timestampQueryGranted(probe),
        gpuFeatures: grantedOptionalFeatures(probe),
        extendedRange: extendedRangeConfigured(probe),
    });

    const initialFog = getInitialFogDistances();

    // TSL-driven Crescendo Fog (WebGPURenderer — WGSL or GLSL node backend)
    scene.fogNode = createCrescendoFogNode();
    // Standard fog kept for all renderers — distances derived from camera constants
    scene.fog = new THREE.Fog(PALETTE.day.fog, initialFog.near, initialFog.far);
    uFogNear.value = initialFog.near;
    uFogFar.value = initialFog.far;

    const camera = new THREE.PerspectiveCamera(
        60,
        window.innerWidth / window.innerHeight,
        0.1,
        2000
    );
    camera.position.set(CONFIG.player.spawnX, CONFIG.player.spawnEyeHeightY, CONFIG.player.spawnZ);

    // Output color space comes from the probe, which already tagged the
    // swap chain with it — the two must agree or P3 content is shown as
    // sRGB (or vice versa). P3 is used only with a real extended-range swap
    // chain, and is registered with Three first: Three 0.171 knows only
    // sRGB, and an unknown space throws in the output transform (#1972).
    // See docs/WEBGPU_CONTEXT.md#color-space.
    const onWebGpuBackend = probe !== null && !isWebGLNodeBackend(renderer);
    const extendedP3 =
        onWebGpuBackend &&
        platformCaps.hdr.extendedRange &&
        probe.canvas.colorSpace === 'display-p3' &&
        ensureOutputColorSpace('display-p3') === 'display-p3';
    if (extendedP3) {
        console.log(
            '[Init] Extended-range swap chain — Display P3 output, no tone mapping, ' +
                'highlights rolled off at the HDR peak in the post graph.'
        );
        renderer.outputColorSpace = 'display-p3';
        // Values > 1.0 survive only because the swap chain is extended range.
        // Not LinearToneMapping: Three r186's linearToneMapping is
        // `color * exposure` *clamped* to [0, 1], which would clip every
        // highlight the extended swap chain exists for. The post graph's
        // roll-off (post-processing-webgpu.ts) is the only ceiling.
        renderer.toneMapping = THREE.NoToneMapping;
    } else {
        if (!onWebGpuBackend) {
            console.log('[Init] GLSL node backend — using standard SDR configuration.');
        } else {
            console.log(
                platformCaps.hdr.display
                    ? '[Init] HDR display, SDR swap chain — sRGB output with ACES.'
                    : '[Init] HDR not supported, using standard SDR configuration.'
            );
        }
        renderer.outputColorSpace = 'srgb';
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
    }

    // Three's backend init re-configured the canvas without colorSpace;
    // re-tag it with whatever outputColorSpace we actually landed on.
    if (probe) {
        applyCanvasColorSpace(
            probe,
            renderer.outputColorSpace === 'display-p3' ? 'display-p3' : 'srgb'
        );
    }

    // Size, tier-scaled pixel ratio and camera aspect; re-applied on window
    // resize and on a devicePixelRatio change (see rendering/viewport.ts).
    installViewport(renderer, camera, platformCaps.maxPixelRatio);
    renderer.toneMappingExposure = 1.0;

    // --- Lighting ---
    const ambientLight = new THREE.HemisphereLight(PALETTE.day.skyTop, CONFIG.colors.ground, 1.1);
    scene.add(ambientLight);

    const sunLight = new THREE.DirectionalLight(PALETTE.day.sun, 0.9);
    sunLight.position.set(50, 80, 30);

    const shadowSettings = configureSunShadows(sunLight, renderer, scene);

    scene.add(sunLight);

    // CSM parents its per-cascade light proxies to sunLight.parent, so this must
    // run after the light joins the scene graph. Returns null on the GLSL node
    // backend (WebGL2 keeps the single follow map; see isCascadeSupported).
    const cascades = shadowSettings.enabled
        ? initSunCascades(sunLight, renderer, camera, shadowSettings)
        : null;

    if (cascades) attachCascadeDebug(scene);
    applyShadowSoftness(sunLight, shadowSettings, cascades);

    const shadowSummary = !shadowSettings.enabled
        ? 'disabled (quality tier / CONFIG)'
        : cascades
          ? `CSM ${cascades.cascades} cascades, maps ${getCascadeMapSizes().join('/')}, maxFar ${Math.min(CONFIG.lighting.shadows.cascadeMaxFar, camera.far)}u, ${shadowSettings.kernel}×${shadowSettings.kernel} PCF softness ${shadowSettings.softness.toFixed(2)}`
          : `single follow map ${sunLight.shadow.mapSize.width}, ortho ±${CONFIG.lighting.shadows.followRadius}u, ${shadowSettings.kernel}×${shadowSettings.kernel} PCF softness ${shadowSettings.softness.toFixed(2)}`;
    console.log(`[Init] Sun shadows ${shadowSummary}`);

    // Local point/spot registry (sun remains the shadow hero). Authored
    // candy fills mount here so quality tiers and clustered culling share one list.
    initLocalLights(scene, renderer);

    // Lightweight GI. Must precede world generation: unified materials sample
    // the probe volume at build time, and a material compiled without the term
    // can never gain it. No-op on `low` / CI / ?gi=off.
    if (initIrradianceProbes(scene, getGroundHeight)) attachProbeDebug(scene);

    // Sun glow and corona: additive, soft-edged discs on the sky (never a hard sun
    // disk). Unfogged: past the fog's end a fogged one is a square of fog colour.
    const createSunDisc = (hex: number, size: number, distance: number) => {
        const material = new MeshBasicNodeMaterial({
            color: hex,
            transparent: true,
            opacity: 0, // The game loop sets it from the cycle.
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            depthWrite: false,
            fog: false,
        });
        const fromCentre = uv().sub(0.5).length().mul(2.0);
        const falloff = float(1.0).sub(fromCentre).clamp(0.0, 1.0).pow(float(2.0));
        material.opacityNode = materialOpacity.mul(falloff);
        const disc = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
        disc.position.copy(sunLight.position.clone().normalize().multiplyScalar(distance));
        disc.lookAt(0, 0, 0);
        scene.add(disc);
        return { disc, material };
    };
    const { disc: sunGlow, material: sunGlowMat } = createSunDisc(0xffe599, 80, 400);
    const { disc: sunCorona, material: coronaMat } = createSunDisc(0xfff4d6, 150, 390);

    // Add light shafts/god rays for sunrise/sunset drama
    const lightShaftGroup = new THREE.Group();
    const shaftCount = !areGodRaysEnabled() ? 0 : resolvePostfxQuality() === 'high' ? 16 : 8;
    const shaftGeometry = new THREE.PlaneGeometry(8, 200);

    // One shared TSL material for every shaft (WGSL and GLSL node backends).
    const uShaftOpacity = window.uShaftOpacity || (window.uShaftOpacity = uniform(0.0));
    const shaftMaterial = new MeshBasicNodeMaterial({
        color: 0xffe5a0,
        transparent: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
    });

    // TSL Volumetric God Rays:
    // Fade out horizontally at edges to prevent hard intersections
    const uvNode = uv();
    // Use proper boundaries: edge0 < edge1, then invert the result for the right side
    const leftFade = smoothstep(0.0, 0.35, uvNode.x);
    const rightFade = float(1.0).sub(smoothstep(0.65, 1.0, uvNode.x));
    const fadeX = leftFade.mul(rightFade);

    // Visual Impact: longer falloff so beams dissipate instead of a hard quad edge
    const fadeY = float(1.0)
        .sub(smoothstep(0.0, 1.0, uvNode.y))
        .pow(float(2.2));

    // Link combined soft edges to global TSL uniform
    shaftMaterial.opacityNode = fadeX.mul(fadeY).mul(uShaftOpacity);

    for (let i = 0; i < shaftCount; i++) {
        // Shared material instance, no .clone()
        const shaft = new THREE.Mesh(shaftGeometry, shaftMaterial);
        const angle = (i / shaftCount) * Math.PI * 2;
        shaft.rotation.z = angle;
        lightShaftGroup.add(shaft);
    }
    lightShaftGroup.position.copy(sunLight.position.clone().normalize().multiplyScalar(380));
    lightShaftGroup.userData.shaftMaterial = shaftMaterial;
    lightShaftGroup.visible = false; // Only visible during sunrise/sunset
    scene.add(lightShaftGroup);

    return {
        scene,
        camera,
        renderer,
        mode,
        requested,
        fallbackReason,
        ambientLight,
        sunLight,
        sunGlow,
        sunCorona,
        lightShaftGroup,
        sunGlowMat,
        coronaMat,
        uShaftOpacity,
    };
}
