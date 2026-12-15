// src/foliage/rainbow.ts
//
// The rainbow as a sky material: every sky pixel looks up how much light the
// drop field scatters toward it from its angle to the antisolar point, using
// the table built in rainbow-optics.ts. The bow therefore sits wherever the
// optics put it (42° primary, 51° secondary, Alexander's band between) and
// follows the sun through the day on its own. See docs/RAINBOW_OPTICS.md.
//
// It is a separate dome just inside the sky sphere rather than a term in the
// sky's colorNode: the sky sphere sits past the fog's far distance and is
// fogged to the fog colour, which would hide the bow. Drops in a rain curtain
// are in front of that haze anyway.

import * as THREE from 'three';
import {
    acos,
    cameraPosition,
    dot,
    positionWorld,
    smoothstep,
    texture,
    uniform,
    vec2,
} from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
    buildRainbowLut,
    clearingMistEnvelope,
    rainbowConditionsFromWeather,
    rainbowStrength,
    RAINBOW_LUT_MAX_DEG,
    RAINBOW_LUT_STEP_DEG,
    type RainbowConditions,
} from './rainbow-optics.ts';

/** Direction toward the sun (world space, unit length). */
export const uRainbowSunDir = uniform(new THREE.Vector3(0, 1, 0));
/** Overall strength from sun, cloud and drops (rainbowStrength), 0..1. */
export const uRainbowIntensity = uniform(0.0);
/** Scene-linear radiance of the primary's peak at full strength. */
export const uRainbowBrightness = uniform(0.9);
/**
 * Share of the light from behind the drop field that the drops block at full
 * strength. With the scattered light added back, this is what makes the band
 * between the bows read darker than the sky on either side.
 */
export const uRainbowExtinction = uniform(0.2);

/** Radius of the rainbow dome; inside the sky sphere (1000) from anywhere in the world. */
export const RAINBOW_DOME_RADIUS = 900;

/** Below this strength the dome is hidden and costs nothing. */
const MIN_VISIBLE_STRENGTH = 1e-3;

const LUT_WIDTH = Math.round(RAINBOW_LUT_MAX_DEG / RAINBOW_LUT_STEP_DEG) + 1;

// Half-float so the table is filterable on WebGPU and WebGL2 (r32float is not;
// see biome-uniforms.ts). 1801 texels stays under WebGL2's 2048 minimum. The
// texels stay zero until a bow is first needed: most sessions never see one.
const lutHalf = new Uint16Array(LUT_WIDTH * 4);
const lutTexture = new THREE.DataTexture(
    lutHalf,
    LUT_WIDTH,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType
);
lutTexture.minFilter = THREE.LinearFilter;
lutTexture.magFilter = THREE.LinearFilter;
lutTexture.wrapS = THREE.ClampToEdgeWrapping;
lutTexture.wrapT = THREE.ClampToEdgeWrapping;
lutTexture.generateMipmaps = false;
lutTexture.needsUpdate = true;
let lutBuilt = false;

/** Fill the scattering table (once, ~20 ms). Called the first time a bow shows. */
export function ensureRainbowLut(): void {
    if (lutBuilt) return;
    lutBuilt = true;
    const lut = buildRainbowLut({ stepDeg: RAINBOW_LUT_STEP_DEG, maxDeg: RAINBOW_LUT_MAX_DEG });
    const n = Math.min(lut.data.length, lutHalf.length);
    for (let i = 0; i < n; i++) lutHalf[i] = THREE.DataUtils.toHalfFloat(lut.data[i]);
    lutTexture.needsUpdate = true;
}

export function isRainbowLutBuilt(): boolean {
    return lutBuilt;
}

export function createRainbow(): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(RAINBOW_DOME_RADIUS, 48, 24);

    // θ = angle between the view ray and the antisolar point (-sunDir).
    const viewDir = positionWorld.sub(cameraPosition).normalize();
    const cosTheta = dot(viewDir, uRainbowSunDir.negate()).clamp(-1.0, 1.0);
    const thetaDeg = acos(cosTheta).mul(180.0 / Math.PI);
    // Texel i holds θ = i · step; sample at texel centres.
    const lutU = thetaDeg.div(RAINBOW_LUT_STEP_DEG).add(0.5).div(LUT_WIDTH);
    const scattered = texture(lutTexture, vec2(lutU, 0.5)).rgb;

    // Below the horizon the terrain is in front; fade out where it is not
    // (past the world edge) instead of drawing a bow into the void.
    const aboveHorizon = smoothstep(-0.1, 0.0, viewDir.y);
    const strength = uRainbowIntensity.mul(aboveHorizon);

    const material = new MeshBasicNodeMaterial();
    material.colorNode = scattered.mul(uRainbowBrightness).mul(strength);
    material.opacityNode = strength.mul(uRainbowExtinction);
    // dst' = src + dst · (1 - α): scattered light added on top of the
    // background the drops partly block.
    material.transparent = true;
    material.blending = THREE.CustomBlending;
    material.blendEquation = THREE.AddEquation;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.side = THREE.BackSide;
    material.depthWrite = false;
    material.fog = false;

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'Rainbow';
    mesh.userData.type = 'rainbow';
    mesh.frustumCulled = false;
    // First among transparent objects, so nearer clouds and particles blend over it.
    mesh.renderOrder = -1;
    mesh.visible = false;
    return mesh;
}

const _conditions: RainbowConditions = { sunElevationRad: 0, dropletDensity: 0, cloudCover: 0 };

export interface RainbowWeatherInput {
    /** WeatherState value ('clear' | 'rain' | 'storm'). */
    state: string;
    intensity: number;
    /** Seconds left of the post-storm clearing window (WeatherSystem.rainbowTimer). */
    clearingTimer: number;
}

/**
 * Per-frame drive: sun direction (unit, toward the sun) and weather in, uniform
 * values and dome visibility out. Allocation-free.
 */
export function updateRainbowSky(
    mesh: THREE.Object3D | null,
    sunDir: Readonly<THREE.Vector3>,
    weather: RainbowWeatherInput
): number {
    const elevation = Math.asin(THREE.MathUtils.clamp(sunDir.y, -1, 1));
    const c = rainbowConditionsFromWeather(
        weather.state,
        weather.intensity,
        clearingMistEnvelope(weather.clearingTimer),
        elevation,
        _conditions
    );
    const strength = rainbowStrength(c);
    (uRainbowSunDir.value as THREE.Vector3).copy(sunDir);
    uRainbowIntensity.value = strength;
    const visible = strength > MIN_VISIBLE_STRENGTH;
    if (visible) ensureRainbowLut();
    if (mesh) mesh.visible = visible;
    return strength;
}
