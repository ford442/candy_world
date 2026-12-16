// src/foliage/rainbow-candy.ts
//
// The candy grade over the rainbow's optics (rainbow-optics.ts). The optics
// decide where every wavelength lands; this file decides what colour each one
// is drawn in, how soft the bands are, and how the bow's mood follows the
// weather and the sun. Nothing here moves a band: the palette keeps each
// wavelength's angle and luminous weight, the softening is a symmetric blur,
// and every per-frame value scales brightness or saturation, never θ.
// Renderer-free (no three.js) so tests run it in Node. docs/RAINBOW_OPTICS.md
// ("The candy grade") describes each step.

import {
    airMass,
    buildRainbowLut,
    DROP_SIZE_BLUR_DEG,
    RAINBOW_LUT_MAX_DEG,
    RAINBOW_LUT_STEP_DEG,
    type RainbowLut,
} from './rainbow-optics.ts';

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

export interface CandyRainbowStop {
    /** Wavelength this colour is pinned to, nm. */
    nm: number;
    /** sRGB colour (display-encoded hex). */
    hex: number;
    name: string;
}

/**
 * The candy palette, violet end first. Each wavelength is drawn in the colour
 * interpolated between its neighbours here (in linear light), so the bow keeps
 * its physical order (pink outside the primary, lavender inside) in the
 * pastels used by the clouds and flora.
 */
export const CANDY_RAINBOW_STOPS: readonly CandyRainbowStop[] = [
    { nm: 452, hex: 0xb46cff, name: 'lavender' },
    { nm: 488, hex: 0x7e9cff, name: 'periwinkle' },
    { nm: 524, hex: 0x3ee6b0, name: 'mint' },
    { nm: 560, hex: 0xffe066, name: 'lemon gold' },
    { nm: 588, hex: 0xffa384, name: 'peach' },
    { nm: 615, hex: 0xff63aa, name: 'candy pink' },
];

function srgbToLinear(c: number): number {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Display-encoded sRGB hex to linear sRGB, written into `out`. */
export function hexToLinear(hex: number, out: [number, number, number]): [number, number, number] {
    out[0] = srgbToLinear(((hex >> 16) & 0xff) / 255);
    out[1] = srgbToLinear(((hex >> 8) & 0xff) / 255);
    out[2] = srgbToLinear((hex & 0xff) / 255);
    return out;
}

const STOP_LINEAR: Array<[number, number, number]> = CANDY_RAINBOW_STOPS.map((s) =>
    hexToLinear(s.hex, [0, 0, 0])
);

/** Linear sRGB candy colour for a wavelength (clamped to the end stops). */
export function candyPaletteLinear(
    wavelengthNm: number,
    out: [number, number, number]
): [number, number, number] {
    const stops = CANDY_RAINBOW_STOPS;
    const last = stops.length - 1;
    let i = 0;
    while (i < last && wavelengthNm > stops[i + 1].nm) i++;
    let t = 0;
    if (i < last) {
        t = (wavelengthNm - stops[i].nm) / (stops[i + 1].nm - stops[i].nm);
        t = Math.min(1, Math.max(0, t));
    }
    const a = STOP_LINEAR[i];
    const b = STOP_LINEAR[Math.min(last, i + 1)];
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
    return out;
}

// ---------------------------------------------------------------------------
// The candy table
// ---------------------------------------------------------------------------

/**
 * Extra softening of the primary, degrees (Gaussian, added in quadrature to
 * the drop-size blur). Wider than physics so the bands melt into each other
 * like a glaze; the peak stays within a few tenths of a degree of 42°.
 */
export const CANDY_SOFTEN_DEG = 0.25;
/** Extra softening of the secondary, degrees: it reads as a fainter, hazier echo. */
export const CANDY_SECONDARY_SOFTEN_DEG = 0.6;
/**
 * Chroma gain in the primary. Every primary ray lands inside its caustic, so
 * at any angle the bow is its own peak colour sitting on the white tails of
 * the other wavelengths; the geometric table is therefore paler than the bow
 * people remember. The gain pushes each texel's colour away from its own grey
 * (luminance unchanged), so the candy hues read at a glance. Its hue direction
 * comes from the optics, so the colour order cannot change.
 */
export const CANDY_CHROMA = 7;
/** Chroma gain in the secondary and the sky outside it: a softer, paler echo. */
export const CANDY_SECONDARY_CHROMA = 5;

const smooth = (e0: number, e1: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
};

/**
 * Chroma gain at an angle from the antisolar point: CANDY_CHROMA across the
 * primary, CANDY_SECONDARY_CHROMA across the secondary, and 1 (the optics'
 * own colour) in the white sky well inside the primary and far outside the
 * secondary, where a gain would only magnify the table's sampling noise.
 */
export function candyChromaGain(thetaDeg: number): number {
    const primary = smooth(35, 39.5, thetaDeg) * (1 - smooth(45, 47, thetaDeg));
    const secondary = smooth(47, 49, thetaDeg) * (1 - smooth(56, 62, thetaDeg));
    return 1 + (CANDY_CHROMA - 1) * primary + (CANDY_SECONDARY_CHROMA - 1) * secondary;
}

/**
 * The scattering table drawn in the candy palette: the same rays and angles
 * as buildRainbowLut(), each wavelength carrying its candy colour with its
 * physical luminous weight, the bands softened a little past physics, and the
 * colour gain set by CANDY_CHROMA (lower in the secondary). The luminance
 * profile differs from the physical table only by that softening. Primary
 * peak luminance = 1.
 */
export function buildCandyRainbowLut(opts: { stepDeg?: number; maxDeg?: number } = {}): RainbowLut {
    const lut = buildRainbowLut({
        stepDeg: opts.stepDeg ?? RAINBOW_LUT_STEP_DEG,
        maxDeg: opts.maxDeg ?? RAINBOW_LUT_MAX_DEG,
        palette: candyPaletteLinear,
        dropBlurDeg: Math.hypot(DROP_SIZE_BLUR_DEG, CANDY_SOFTEN_DEG),
        secondaryBlurDeg: Math.hypot(DROP_SIZE_BLUR_DEG, CANDY_SECONDARY_SOFTEN_DEG),
    });
    const { data, width, stepDeg } = lut;
    for (let i = 0; i < width; i++) {
        const gain = candyChromaGain(i * stepDeg);
        const o = i * 4;
        const lum = data[o + 3];
        let r = lum + (data[o] - lum) * gain;
        let g = lum + (data[o + 1] - lum) * gain;
        let b = lum + (data[o + 2] - lum) * gain;
        // Keep it in gamut: pull back toward the grey until no channel is negative.
        const lo = Math.min(r, g, b);
        if (lo < 0 && lum > 0) {
            const k = lum / (lum - lo);
            r = lum + (r - lum) * k;
            g = lum + (g - lum) * k;
            b = lum + (b - lum) * k;
        }
        data[o] = Math.max(0, r);
        data[o + 1] = Math.max(0, g);
        data[o + 2] = Math.max(0, b);
    }
    return lut;
}

// ---------------------------------------------------------------------------
// Mood: per-frame saturation and glow from the weather
// ---------------------------------------------------------------------------

export interface RainbowMood {
    /** Saturation: 0 = grey of equal luminance, 1 = the table's colours. */
    vividness: number;
    /** Brightness multiplier on top of rainbowStrength(). */
    glow: number;
}

/**
 * How vivid and how bright the bow reads in this weather. Grounded in drop
 * size: drizzle has small drops, whose diffraction widens and pales the bow
 * (toward a white fogbow); a shower or the big drops left after a storm give a
 * saturated one, and the clearing sky behind a departing storm is where a bow
 * looks brightest. Only saturation and brightness change, never the angles.
 */
export function rainbowMood(
    state: string,
    intensity: number,
    clearingMist: number,
    out: RainbowMood = { vividness: 1, glow: 1 }
): RainbowMood {
    const i = Math.min(1, Math.max(0, intensity));
    const mist = Math.min(1, Math.max(0, clearingMist));
    let vividness: number;
    if (state === 'storm') vividness = 0.8;
    else if (state === 'rain') vividness = 0.5 + 0.45 * i;
    else vividness = 0.6;
    // Post-storm light: big drops and a washed-clean sky.
    out.vividness = vividness + (1 - vividness) * mist;
    out.glow = 1 + 0.2 * mist;
    return out;
}

// ---------------------------------------------------------------------------
// Low sun: golden-hour warmth
// ---------------------------------------------------------------------------

/**
 * Rayleigh optical depth at the zenith for the red, green and blue channels
 * (650, 550, 450 nm; Bucholtz 1995 fit). The broadband loss is already in
 * rainbowStrength(); only the difference from green tints the light.
 */
export const RAYLEIGH_DEPTH_RGB: readonly [number, number, number] = [0.048, 0.094, 0.209];
/**
 * Share of the physical reddening kept. Below 1 the low-sun bow goes gold and
 * peach rather than deep red, which fits the palette.
 */
export const CANDY_SUNSET_WARMTH = 0.6;

/**
 * Colour of the sunlight reaching the drops relative to a sun at the zenith,
 * as a luminance-1 linear RGB multiplier. A low sun shines through more air, which
 * scatters blue out of the beam, so a bow near sunrise or sunset is warmer.
 */
export function lowSunTint(
    sunElevationRad: number,
    out: [number, number, number]
): [number, number, number] {
    // Extra air relative to a sun at the zenith (air mass 1).
    const extra = Math.max(0, airMass(sunElevationRad) - 1);
    const g = RAYLEIGH_DEPTH_RGB[1];
    let r = Math.exp(-(RAYLEIGH_DEPTH_RGB[0] - g) * extra);
    let b = Math.exp(-(RAYLEIGH_DEPTH_RGB[2] - g) * extra);
    let gg = 1;
    const lum0 = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    r /= lum0;
    gg /= lum0;
    b /= lum0;
    const w = CANDY_SUNSET_WARMTH;
    r = 1 + (r - 1) * w;
    gg = 1 + (gg - 1) * w;
    b = 1 + (b - 1) * w;
    const lum = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    out[0] = r / lum;
    out[1] = gg / lum;
    out[2] = b / lum;
    return out;
}

// ---------------------------------------------------------------------------
// Rain curtains
// ---------------------------------------------------------------------------

/**
 * How patchy the bow is along its arc, 0..1. A bow only shows where there are
 * drops, and light rain falls in shafts under separate clouds, so a thin field
 * breaks the arc into brighter and fainter stretches; a full curtain fills it.
 */
export function curtainPatchiness(dropletDensity: number): number {
    const d = Math.min(1, Math.max(0, dropletDensity));
    return 0.15 + 0.55 * (1 - d);
}
