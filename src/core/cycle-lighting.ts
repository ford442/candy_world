/**
 * The day cycle's sky, fog and light values, from a cycle position.
 *
 * `getCycleState()` (cycle.ts) blends the authored palettes; this adds what
 * depends on where the sun and moon stand, and keeps every scalar inside
 * {@link CYCLE_LIGHT_RANGES}. Nothing here jumps between two neighbouring
 * moments, across the wrap included (`tests/cycle-lighting.test.ts` steps the
 * whole cycle). {@link applyWeatherTint} is the layer rain and storms put on top.
 *
 * Renderer-free and allocation-free once `out` exists.
 */
import * as THREE from 'three';
import type { PaletteEntry } from './config.ts';
import { getCycleState, getSunArcAngle } from './cycle.ts';

/** Brightest the directional light gets. `PALETTE.day.sunInt` is the noon value. */
export const DIRECT_LIGHT_PEAK = 3;
export const AMBIENT_LIGHT_PEAK = 1.0;
export const SUN_GLOW_PEAK = 0.8;
export const SUN_CORONA_PEAK = 0.5;

/** Inclusive [min, max] of every scalar {@link resolveCycleLighting} writes. */
export const CYCLE_LIGHT_RANGES = {
    directIntensity: [0, DIRECT_LIGHT_PEAK],
    ambientIntensity: [0, AMBIENT_LIGHT_PEAK],
    glowOpacity: [0, SUN_GLOW_PEAK],
    coronaOpacity: [0, SUN_CORONA_PEAK],
    starOpacity: [0, 1],
    atmosphereIntensity: [0, 1],
    daylight: [0, 1],
} as const;

/**
 * Sun height (sine of its elevation) at which the one directional light stops
 * being the sun and becomes the moon. Both ramps are 0 here, so the direction
 * can flip to the other side of the sky without a visible change.
 */
const HANDOVER_HEIGHT = -0.2;

export interface CycleLighting {
    skyTop: THREE.Color;
    skyBot: THREE.Color;
    horizon: THREE.Color;
    fog: THREE.Color;
    /** Colour of the directional light: sunlight by day, moonlight at night. */
    direct: THREE.Color;
    /** Colour the hemisphere light sends down. */
    ambient: THREE.Color;
    /** Unit vector to the sun. The moon stands opposite. */
    sunDirection: THREE.Vector3;
    /** Unit vector to whichever body the directional light comes from. */
    lightDirection: THREE.Vector3;
    directIntensity: number;
    ambientIntensity: number;
    glowOpacity: number;
    coronaOpacity: number;
    starOpacity: number;
    atmosphereIntensity: number;
    /** 1 while the sun is up, 0 at night: how much light clouds and rain have to show. */
    daylight: number;
}

export function createCycleLighting(): CycleLighting {
    return {
        skyTop: new THREE.Color(),
        skyBot: new THREE.Color(),
        horizon: new THREE.Color(),
        fog: new THREE.Color(),
        direct: new THREE.Color(),
        ambient: new THREE.Color(),
        sunDirection: new THREE.Vector3(0, 1, 0),
        lightDirection: new THREE.Vector3(0, 1, 0),
        directIntensity: 0,
        ambientIntensity: 0,
        glowOpacity: 0,
        coronaOpacity: 0,
        starOpacity: 0,
        atmosphereIntensity: 0,
        daylight: 0,
    };
}

/** 0 at `from`, 1 at `to`, clamped: `MathUtils.lerp` keeps climbing past the end. */
function ramp(value: number, from: number, to: number): number {
    return THREE.MathUtils.clamp((value - from) / (to - from), 0, 1);
}

/** Resolve the lighting for a cycle position (s) into `out`. */
export function resolveCycleLighting(cyclePos: number, out: CycleLighting): CycleLighting {
    // Shared scratch or a palette itself: read it, never write it.
    const palette: Readonly<PaletteEntry> = getCycleState(cyclePos);
    out.skyTop.copy(palette.skyTop);
    out.skyBot.copy(palette.skyBot);
    out.horizon.copy(palette.horizon);
    out.fog.copy(palette.fog);
    out.direct.copy(palette.sun);
    out.ambient.copy(palette.amb);
    out.atmosphereIntensity = palette.atmosphereIntensity;
    out.ambientIntensity = palette.ambInt;

    const arc = getSunArcAngle(cyclePos);
    out.sunDirection.set(Math.cos(arc), Math.sin(arc), 0.5).normalize();
    const height = out.sunDirection.y;

    const isSun = height >= HANDOVER_HEIGHT;
    out.lightDirection.copy(out.sunDirection);
    if (!isSun) out.lightDirection.negate();
    out.directIntensity =
        palette.sunInt *
        (isSun ? ramp(height, HANDOVER_HEIGHT, 0.2) : ramp(height, HANDOVER_HEIGHT, -0.4));

    out.glowOpacity = SUN_GLOW_PEAK * ramp(height, -0.1, 0.1);
    out.coronaOpacity = SUN_CORONA_PEAK * ramp(height, -0.05, 0.1);
    out.starOpacity = ramp(height, 0, -0.5);
    out.daylight = ramp(height, -0.3, 0.2);
    return out;
}

const STORM_SKY_TOP = new THREE.Color(0x1a1a2e);
const STORM_SKY_BOT = new THREE.Color(0x2e3a59);
const STORM_FOG = new THREE.Color(0x4a5568);
const RAIN = new THREE.Color(0xa0b5c8);
const RAIN_FOG = new THREE.Color(0xc0d0e0);
/** The tints are daytime colours; at night they keep this much of their light. */
const NIGHT_TINT = 0.1;

const _tint = new THREE.Color();

function layTint(
    color: THREE.Color,
    rain: THREE.Color,
    rainAmount: number,
    storm: THREE.Color,
    amount: number,
    stormShare: number,
    light: number
): void {
    _tint.copy(rain).lerp(storm, stormShare).multiplyScalar(light);
    color.lerp(_tint, amount * THREE.MathUtils.lerp(rainAmount, 1, stormShare));
}

/**
 * Lay the weather over a resolved cycle, in place.
 *
 * @param intensity 0 (clear) to 1.
 * @param stormShare 0 for rain, 1 for a storm; between while one turns into the other.
 */
export function applyWeatherTint(
    out: CycleLighting,
    intensity: number,
    stormShare: number
): CycleLighting {
    const amount = THREE.MathUtils.clamp(intensity, 0, 1);
    if (amount === 0) return out;
    const light = THREE.MathUtils.lerp(NIGHT_TINT, 1, out.daylight);
    layTint(out.skyTop, RAIN, 0.5, STORM_SKY_TOP, amount, stormShare, light);
    layTint(out.skyBot, RAIN_FOG, 0.5, STORM_SKY_BOT, amount, stormShare, light);
    layTint(out.horizon, RAIN_FOG, 0.5, STORM_FOG, amount, stormShare, light);
    layTint(out.fog, RAIN_FOG, 1, STORM_FOG, amount, stormShare, light);
    layTint(out.ambient, RAIN, 0.5, STORM_FOG, amount, stormShare, light);
    out.directIntensity *= 1 - amount * THREE.MathUtils.lerp(0.4, 0.8, stormShare);
    return out;
}
