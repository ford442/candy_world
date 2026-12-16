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
//
// The table is drawn in the candy palette (rainbow-candy.ts); the physical
// table is a second row, mixed in by uRainbowCandy. The clouds sample the same
// table and palette (rainbowCloudGlow, candyIris), so their sheen and the bow
// share one colour language and one set of conditions.

import * as THREE from 'three';
import {
    acos,
    cameraPosition,
    dot,
    float,
    mix,
    mx_noise_float,
    positionWorld,
    smoothstep,
    texture,
    uniform,
    vec2,
    vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { uAudioHigh, uAudioLow, uTime } from './material-core/shared-resources.ts';
import {
    buildCandyRainbowLut,
    CANDY_RAINBOW_STOPS,
    curtainPatchiness,
    hexToLinear,
    lowSunTint,
    rainbowMood,
    type RainbowMood,
} from './rainbow-candy.ts';
import {
    buildRainbowLut,
    clearingMistEnvelope,
    rainbowConditionsFromWeather,
    rainbowStrength,
    RAINBOW_LUT_MAX_DEG,
    RAINBOW_LUT_STEP_DEG,
    type RainbowConditions,
} from './rainbow-optics.ts';

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;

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

// --- Candy grade (rainbow-candy.ts; docs/RAINBOW_OPTICS.md "The candy grade") ---

/** 0 = the physical table, 1 = the candy table. Both put every band at the same angle. */
export const uRainbowCandy = uniform(1.0);
/** Saturation from the weather (rainbowMood): pale in drizzle, vivid after a storm. */
export const uRainbowVividness = uniform(1.0);
/** Brightness from the weather (rainbowMood): the post-storm glow. */
export const uRainbowGlow = uniform(1.0);
/** Colour of the sunlight on the drops (lowSunTint): warm near sunrise and sunset. */
export const uRainbowTint = uniform(new THREE.Vector3(1, 1, 1));
/** How broken the arc is into rain shafts (curtainPatchiness), 0..1. */
export const uRainbowPatchiness = uniform(0.0);
/**
 * How much of the bow's own light replaces the sky behind it instead of adding
 * to it (a screen-like blend). Keeps a bright bow on a pale pastel sky from
 * blowing out to white, so its colours survive.
 */
export const uRainbowScreen = uniform(0.75);
/** Dusky lavender the drop curtain is tinted toward where it scatters nothing. */
export const uRainbowVeilColor = uniform(new THREE.Color(0x9a88c8));
/**
 * Strength of that tint. Alexander's band then reads as a soft lavender dusk,
 * like the fog, rather than a grey void.
 */
export const uRainbowVeil = uniform(0.45);
/** Music breathing: 0 = none, 1 = the default (about ±10% brightness, never the angles). */
export const uRainbowMusic = uniform(1.0);
/** How much a visible bow glazes the clouds at its angle (fogbow-pale). */
export const uRainbowCloudGlow = uniform(0.35);
/** How much a visible bow adds to the clouds' iridescent Fresnel sheen. */
export const uRainbowCloudSheen = uniform(0.4);

/** Radius of the rainbow dome; inside the sky sphere (1000) from anywhere in the world. */
export const RAINBOW_DOME_RADIUS = 900;

/** Below this strength the dome is hidden and costs nothing. */
const MIN_VISIBLE_STRENGTH = 1e-3;

const LUT_WIDTH = Math.round(RAINBOW_LUT_MAX_DEG / RAINBOW_LUT_STEP_DEG) + 1;
/** Texture row 0 is the candy table, row 1 the physical one. */
const LUT_ROWS = 2;
const CANDY_ROW_V = 0.25;
const PHYSICAL_ROW_V = 0.75;

// Half-float so the table is filterable on WebGPU and WebGL2 (r32float is not;
// see biome-uniforms.ts). 1801 texels stays under WebGL2's 2048 minimum. The
// texels stay zero until a bow is first needed: most sessions never see one.
const lutHalf = new Uint16Array(LUT_WIDTH * LUT_ROWS * 4);
const lutTexture = new THREE.DataTexture(
    lutHalf,
    LUT_WIDTH,
    LUT_ROWS,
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
let physicalLutBuilt = false;

function uploadRow(data: Float32Array, row: number): void {
    const offset = row * LUT_WIDTH * 4;
    const n = Math.min(data.length, LUT_WIDTH * 4);
    for (let i = 0; i < n; i++) lutHalf[offset + i] = THREE.DataUtils.toHalfFloat(data[i]);
    lutTexture.needsUpdate = true;
}

const LUT_OPTS = { stepDeg: RAINBOW_LUT_STEP_DEG, maxDeg: RAINBOW_LUT_MAX_DEG };

/** Fill the candy scattering table (once, ~40 ms). Called the first time a bow shows. */
export function ensureRainbowLut(): void {
    if (lutBuilt) return;
    lutBuilt = true;
    uploadRow(buildCandyRainbowLut(LUT_OPTS).data, 0);
}

/** Fill the physical table, only once something asks for it (uRainbowCandy < 1). */
export function ensurePhysicalRainbowLut(): void {
    if (physicalLutBuilt) return;
    physicalLutBuilt = true;
    uploadRow(buildRainbowLut(LUT_OPTS).data, 1);
}

export function isRainbowLutBuilt(): boolean {
    return lutBuilt;
}

export function isPhysicalRainbowLutBuilt(): boolean {
    return physicalLutBuilt;
}

// --- Candy palette strip (the clouds' iridescent sheen) ---

// Cyclic: pink, peach, gold, mint, periwinkle, lavender, back to pink. Tiny,
// so it is filled at load.
const PALETTE_WIDTH = CANDY_RAINBOW_STOPS.length;
const paletteHalf = new Uint16Array(PALETTE_WIDTH * 4);
{
    const rgb: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < PALETTE_WIDTH; i++) {
        hexToLinear(CANDY_RAINBOW_STOPS[PALETTE_WIDTH - 1 - i].hex, rgb);
        paletteHalf[i * 4] = THREE.DataUtils.toHalfFloat(rgb[0]);
        paletteHalf[i * 4 + 1] = THREE.DataUtils.toHalfFloat(rgb[1]);
        paletteHalf[i * 4 + 2] = THREE.DataUtils.toHalfFloat(rgb[2]);
        paletteHalf[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1);
    }
}
const paletteTexture = new THREE.DataTexture(
    paletteHalf,
    PALETTE_WIDTH,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType
);
paletteTexture.minFilter = THREE.LinearFilter;
paletteTexture.magFilter = THREE.LinearFilter;
paletteTexture.wrapS = THREE.RepeatWrapping;
paletteTexture.wrapT = THREE.ClampToEdgeWrapping;
paletteTexture.generateMipmaps = false;
paletteTexture.needsUpdate = true;

// --- Shared TSL pieces ---

const LUMA = vec3(0.2126, 0.7152, 0.0722);

/** Angle in degrees between a (unit) view direction and the antisolar point. */
function antisolarThetaDeg(viewDir: Vec3Node): FloatNode {
    const cosTheta = dot(viewDir, uRainbowSunDir.negate()).clamp(-1.0, 1.0);
    return acos(cosTheta).mul(180.0 / Math.PI);
}

/** The scattering table at θ (degrees): candy and physical rows mixed by uRainbowCandy. */
export function sampleRainbowLut(thetaDeg: FloatNode): Vec3Node {
    // Texel i holds θ = i · step; sample at texel centres.
    const u = thetaDeg.div(RAINBOW_LUT_STEP_DEG).add(0.5).div(LUT_WIDTH);
    const candy = texture(lutTexture, vec2(u, CANDY_ROW_V)).rgb;
    const physical = texture(lutTexture, vec2(u, PHYSICAL_ROW_V)).rgb;
    return mix(physical, candy, uRainbowCandy);
}

/** Saturation scaled about its own luminance, then the sunlight's colour. */
function gradeBow(rgb: Vec3Node, vividness: FloatNode): Vec3Node {
    const lum = dot(rgb, LUMA);
    return mix(vec3(lum), rgb, vividness).mul(uRainbowTint);
}

/** Candy palette colour, cyclic in t (pink at 0, lavender near 5/6). */
export function candyIris(t: FloatNode): Vec3Node {
    return texture(paletteTexture, vec2(t, 0.5)).rgb;
}

/**
 * Bow light on a cloud surface (emissive). Cloud droplets are ~100 times
 * smaller than raindrops, so diffraction turns their bow into a broad, nearly
 * white fogbow at about the same angle: the clouds at the bow's angle take the
 * bow's hue, paled, strongest at their thin, grazing edges.
 */
export function rainbowCloudGlow(fresnel: FloatNode): Vec3Node {
    const viewDir = positionWorld.sub(cameraPosition).normalize();
    const bow = gradeBow(sampleRainbowLut(antisolarThetaDeg(viewDir)), uRainbowVividness.mul(0.5));
    return bow
        .mul(uRainbowIntensity.mul(uRainbowGlow).mul(uRainbowCloudGlow))
        .mul(fresnel.mul(0.6).add(0.4));
}

/** Weight the clouds' Fresnel sheen gains while a bow is out. */
export function rainbowCloudSheenBoost(): FloatNode {
    return uRainbowIntensity.mul(uRainbowCloudSheen);
}

export function createRainbow(): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(RAINBOW_DOME_RADIUS, 48, 24);

    // θ = angle between the view ray and the antisolar point (-sunDir).
    const viewDir = positionWorld.sub(cameraPosition).normalize();
    const bow = gradeBow(sampleRainbowLut(antisolarThetaDeg(viewDir)), uRainbowVividness);

    // Below the horizon the terrain is in front; fade out where it is not
    // (past the world edge) instead of drawing a bow into the void.
    const aboveHorizon = smoothstep(-0.1, 0.0, viewDir.y);
    // Aerial perspective: the bow's feet are seen through the most haze.
    const horizonHaze = mix(float(0.55), float(1.0), smoothstep(0.0, 0.2, viewDir.y));

    // Rain shafts: mostly vertical (low frequency in y), drifting slowly.
    // Where there are no drops there is no bow and nothing blocked.
    const drift = vec3(uTime.mul(0.012), 0.0, uTime.mul(0.007));
    const shaftNoise = mx_noise_float(
        vec3(viewDir.x.mul(2.4), viewDir.y.mul(0.7), viewDir.z.mul(2.4)).add(drift)
    );
    const curtain = mix(float(1.0), smoothstep(-0.45, 0.35, shaftNoise), uRainbowPatchiness);
    const strength = uRainbowIntensity.mul(aboveHorizon).mul(curtain);

    // Music: brightness only, so the bow never leaves its angle.
    const pulse = uAudioHigh
        .clamp(0.0, 1.0)
        .mul(0.1)
        .add(uAudioLow.clamp(0.0, 1.0).mul(0.04))
        .mul(uRainbowMusic)
        .add(1.0);

    const light = bow
        .mul(uRainbowBrightness.mul(uRainbowGlow).mul(pulse))
        .mul(strength.mul(horizonHaze));
    const blocked = strength.mul(uRainbowExtinction);

    const material = new MeshBasicNodeMaterial();
    material.colorNode = light.add(uRainbowVeilColor.mul(blocked.mul(uRainbowVeil)));
    material.opacityNode = blocked.add(dot(light, LUMA).mul(uRainbowScreen)).min(1.0);
    // dst' = src + dst · (1 - α): scattered light added on top of the
    // background the drops partly block, and partly replacing it where the
    // bow is bright (uRainbowScreen).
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
const _mood: RainbowMood = { vividness: 1, glow: 1 };
const _tint: [number, number, number] = [1, 1, 1];

export interface RainbowWeatherInput {
    /** WeatherState value ('clear' | 'rain' | 'storm'). */
    state: string;
    intensity: number;
    /** Seconds left of the post-storm clearing window (WeatherSystem.rainbowTimer). */
    clearingTimer: number;
    /** Share of the cloud deck still standing, 0..1 (WeatherSystem.cloudDensity). */
    cloudDensity: number;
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
    const mist = clearingMistEnvelope(weather.clearingTimer);
    const c = rainbowConditionsFromWeather(
        weather.state,
        weather.intensity,
        mist,
        elevation,
        weather.cloudDensity,
        _conditions
    );
    const strength = rainbowStrength(c);
    (uRainbowSunDir.value as THREE.Vector3).copy(sunDir);
    uRainbowIntensity.value = strength;
    const visible = strength > MIN_VISIBLE_STRENGTH;
    if (visible) {
        rainbowMood(weather.state, weather.intensity, mist, _mood);
        uRainbowVividness.value = _mood.vividness;
        uRainbowGlow.value = _mood.glow;
        lowSunTint(elevation, _tint);
        uRainbowTint.value.set(_tint[0], _tint[1], _tint[2]);
        uRainbowPatchiness.value = curtainPatchiness(c.dropletDensity);
        ensureRainbowLut();
        if (uRainbowCandy.value < 1) ensurePhysicalRainbowLut();
    }
    if (mesh) mesh.visible = visible;
    return strength;
}
