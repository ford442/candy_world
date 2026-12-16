// src/foliage/rainbow-optics.ts
//
// Geometric-optics model of the rainbow: water dispersion, Descartes minimum
// deviation, Fresnel losses, the sun's angular size, and when a bow can form.
// Renderer-free on purpose (no three.js import) so tests run it in Node and the
// numbers can be checked against the textbook. docs/RAINBOW_OPTICS.md explains
// every constant here.

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// Dispersion
// ---------------------------------------------------------------------------

/**
 * Two-term Cauchy fit for liquid water at ~20 °C, wavelength in nm:
 * n(λ) = A + B / λ². Within 0.0005 of measured values over 400-700 nm
 * (n = 1.3428 at 404.7 nm, 1.3330 at 589 nm, 1.3311 at 656.3 nm).
 */
export const WATER_CAUCHY_A = 1.324;
export const WATER_CAUCHY_B_NM2 = 3000;

export function waterRefractiveIndex(wavelengthNm: number): number {
    return WATER_CAUCHY_A + WATER_CAUCHY_B_NM2 / (wavelengthNm * wavelengthNm);
}

// ---------------------------------------------------------------------------
// Ray geometry (Descartes)
// ---------------------------------------------------------------------------

/**
 * Total deviation of a ray that hits a spherical drop with impact parameter
 * b = sin(i) (0 = head on, 1 = grazing) and leaves after k internal
 * reflections: D = 2(i - r) + k(π - 2r).
 */
export function deviationRad(n: number, k: number, impact: number): number {
    const i = Math.asin(impact);
    const r = Math.asin(impact / n);
    return 2 * (i - r) + k * (Math.PI - 2 * r);
}

/**
 * Angle between the direction a ray is seen from and the antisolar point, for
 * a total deviation D. The observer looks back along the exit ray, so a ray
 * turned by D is seen |π - D| away from the antisolar point (D reduced to
 * [0, 2π)): 138° → 42° for the primary, 231° → 51° for the secondary.
 */
export function angleFromAntisolarRad(deviation: number): number {
    const twoPi = Math.PI * 2;
    const d = ((deviation % twoPi) + twoPi) % twoPi;
    return Math.abs(Math.PI - d);
}

/**
 * Bow radius (angle from the antisolar point) for refractive index n and k
 * internal reflections. The deviation is stationary where
 * cos² i = (n² - 1) / (k² + 2k); rays pile up there (the caustic) and that is
 * the bright edge of the bow.
 */
export function rainbowAngleRad(n: number, k: number): number {
    const cos2 = (n * n - 1) / (k * k + 2 * k);
    const impact = Math.sqrt(1 - cos2);
    return angleFromAntisolarRad(deviationRad(n, k, impact));
}

/** Primary (k = 1) bow radius in degrees for a wavelength in nm. */
export function primaryBowDeg(wavelengthNm: number): number {
    return rainbowAngleRad(waterRefractiveIndex(wavelengthNm), 1) / DEG;
}

/** Secondary (k = 2) bow radius in degrees for a wavelength in nm. */
export function secondaryBowDeg(wavelengthNm: number): number {
    return rainbowAngleRad(waterRefractiveIndex(wavelengthNm), 2) / DEG;
}

/**
 * Fraction of unpolarised light that survives entry, k internal reflections and
 * exit (Fresnel, averaged over s and p). Internal reflections happen at the
 * refraction angle r, where the reflectance equals the one at entry.
 */
export function fresnelThroughput(n: number, k: number, impact: number): number {
    const cosI = Math.sqrt(Math.max(0, 1 - impact * impact));
    const sinR = impact / n;
    const cosR = Math.sqrt(Math.max(0, 1 - sinR * sinR));
    const rs = (cosI - n * cosR) / (cosI + n * cosR);
    const rp = (n * cosI - cosR) / (n * cosI + cosR);
    const Rs = rs * rs;
    const Rp = rp * rp;
    const Ts = 1 - Rs;
    const Tp = 1 - Rp;
    return 0.5 * (Ts * Ts * Math.pow(Rs, k) + Tp * Tp * Math.pow(Rp, k));
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

function lobe(x: number, mu: number, s1: number, s2: number): number {
    const t = (x - mu) / (x < mu ? s1 : s2);
    return Math.exp(-0.5 * t * t);
}

/**
 * CIE 1931 2° colour matching functions, multi-lobe Gaussian fit from Wyman,
 * Sloan & Shirley, "Simple Analytic Approximations to the CIE XYZ Color
 * Matching Functions" (JCGT 2013). Writes X, Y, Z into `out`.
 */
export function cieXyz(
    wavelengthNm: number,
    out: [number, number, number]
): [number, number, number] {
    const l = wavelengthNm;
    out[0] =
        1.056 * lobe(l, 599.8, 37.9, 31.0) +
        0.362 * lobe(l, 442.0, 16.0, 26.7) -
        0.065 * lobe(l, 501.1, 20.4, 26.2);
    out[1] = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
    out[2] = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
    return out;
}

/** CIE XYZ to linear sRGB (D65). Components can be negative (out of gamut). */
export function xyzToLinearSrgb(
    x: number,
    y: number,
    z: number,
    out: [number, number, number]
): [number, number, number] {
    out[0] = 3.2406 * x - 1.5372 * y - 0.4986 * z;
    out[1] = -0.9689 * x + 1.8758 * y + 0.0415 * z;
    out[2] = 0.0557 * x - 0.204 * y + 1.057 * z;
    return out;
}

/** Sun photosphere temperature used for the spectral weights. */
export const SUN_TEMPERATURE_K = 5778;

/** Relative spectral radiance of a black body (Planck), wavelength in nm. */
export function planckRelative(wavelengthNm: number, temperatureK: number): number {
    const l = wavelengthNm * 1e-3; // µm keeps the numbers tame
    return 1 / (l ** 5 * (Math.exp(14388 / (l * temperatureK)) - 1));
}

// ---------------------------------------------------------------------------
// Angular profile (the LUT the sky shader samples)
// ---------------------------------------------------------------------------

/** Angular radius of the sun's disc (its diameter is ~0.53°). */
export const SUN_ANGULAR_RADIUS_DEG = 0.2665;

/**
 * Extra Gaussian blur for the spread of drop sizes (diffraction widens the bow
 * of millimetre raindrops by a few tenths of a degree, and real rain is not one
 * size). Airy supernumeraries are not modelled.
 */
export const DROP_SIZE_BLUR_DEG = 0.25;

export interface RainbowLutOptions {
    /** Angle step between texels, degrees. */
    stepDeg?: number;
    /** Largest angle from the antisolar point the table covers, degrees. */
    maxDeg?: number;
    /** Wavelength samples between 380 and 730 nm. */
    wavelengths?: number;
    /** Impact-parameter samples per wavelength and order. */
    raysPerWavelength?: number;
    /** Highest number of internal reflections traced (2 = primary + secondary). */
    maxOrder?: number;
    sunRadiusDeg?: number;
    /** Gaussian blur of the primary (and of every order without its own), degrees. */
    dropBlurDeg?: number;
    /** Gaussian blur of the secondary and higher orders, degrees. Defaults to dropBlurDeg. */
    secondaryBlurDeg?: number;
    /**
     * Art palette: the linear sRGB colour each wavelength is drawn in, instead
     * of its CIE colour. Its luminance is ignored (the CIE Y weight is kept),
     * so the bow's brightness profile and every wavelength's angle stay
     * physical; only the hue each wavelength carries changes. See
     * rainbow-candy.ts.
     */
    palette?: (wavelengthNm: number, out: [number, number, number]) => void;
}

export interface RainbowLut {
    /** RGBA per texel, linear sRGB, primary peak luminance = 1. Alpha is luminance. */
    data: Float32Array;
    width: number;
    stepDeg: number;
    maxDeg: number;
}

export const RAINBOW_LUT_STEP_DEG = 0.05;
export const RAINBOW_LUT_MAX_DEG = 90;

/**
 * Blur kernel at `stepDeg` spacing: the sun's disc projected on one axis (a
 * semicircle) convolved with a Gaussian of `blurDeg`. Normalised to sum 1.
 */
function blurKernel(sunR: number, blurDeg: number, stepDeg: number): Float64Array {
    const half = Math.ceil((sunR + 3 * blurDeg) / stepDeg);
    const kernel = new Float64Array(2 * half + 1);
    let kSum = 0;
    const sub = 16;
    for (let j = -half; j <= half; j++) {
        let v = 0;
        // Numerically convolve: integrate the semicircle against the Gaussian.
        for (let s = 0; s < sub; s++) {
            const x = -sunR + ((s + 0.5) / sub) * 2 * sunR;
            const disc = Math.sqrt(Math.max(0, 1 - (x / sunR) ** 2));
            const d = j * stepDeg - x;
            v +=
                disc *
                (blurDeg > 0
                    ? Math.exp(-0.5 * (d / blurDeg) ** 2)
                    : Math.abs(d) < stepDeg / 2
                      ? 1
                      : 0);
        }
        kernel[j + half] = v;
        kSum += v;
    }
    for (let j = 0; j < kernel.length; j++) kernel[j] /= kSum;
    return kernel;
}

/**
 * Light scattered by a field of spherical drops, as a function of the angle θ
 * from the antisolar point, in linear sRGB.
 *
 * For every wavelength and order it traces rays across the drop's face,
 * weights each by its share of the incoming beam (b db) and its Fresnel
 * throughput, and bins it at the angle it leaves; dividing by the bin's solid
 * angle gives radiance. The result carries the whole geometric-optics picture:
 * the caustic peak at the bow angle, the bright sky inside the primary, the
 * empty Alexander's band between the bows, and the dimmer secondary with its
 * colours reversed. It is then blurred by the sun's disc and the drop-size
 * spread, summed over a 5778 K spectrum into XYZ, converted to sRGB, white
 * balanced so the full spectrum is neutral, and scaled so the primary peaks at
 * luminance 1.
 */
export function buildRainbowLut(opts: RainbowLutOptions = {}): RainbowLut {
    const stepDeg = opts.stepDeg ?? RAINBOW_LUT_STEP_DEG;
    const maxDeg = opts.maxDeg ?? RAINBOW_LUT_MAX_DEG;
    const nWave = opts.wavelengths ?? 36;
    const rays = opts.raysPerWavelength ?? 3000;
    const maxOrder = opts.maxOrder ?? 2;
    const sunR = opts.sunRadiusDeg ?? SUN_ANGULAR_RADIUS_DEG;
    const blur = opts.dropBlurDeg ?? DROP_SIZE_BLUR_DEG;
    const blur2 = opts.secondaryBlurDeg ?? blur;
    const palette = opts.palette;

    const width = Math.round(maxDeg / stepDeg) + 1;

    // Channels are CIE XYZ, or linear sRGB when a palette is given.
    const sharp = new Float64Array(maxOrder * width * 3);
    const radiance = new Float64Array(width);
    const xyz = new Float64Array(width * 3);
    const cmf: [number, number, number] = [0, 0, 0];
    const pal: [number, number, number] = [0, 0, 0];
    const weight: [number, number, number] = [0, 0, 0];
    let whiteX = 0;
    let whiteY = 0;
    let whiteZ = 0;

    const lambda0 = 380;
    const lambda1 = 730;
    const minSin = Math.sin(2 * DEG);
    for (let w = 0; w < nWave; w++) {
        const lambda = lambda0 + ((w + 0.5) / nWave) * (lambda1 - lambda0);
        const n = waterRefractiveIndex(lambda);
        const power = planckRelative(lambda, SUN_TEMPERATURE_K);
        cieXyz(lambda, cmf);
        if (palette) {
            // Same luminous weight (CIE Y), carried in the palette's hue.
            palette(lambda, pal);
            const lum = 0.2126 * pal[0] + 0.7152 * pal[1] + 0.0722 * pal[2];
            const s = lum > 0 ? cmf[1] / lum : 0;
            weight[0] = pal[0] * s;
            weight[1] = pal[1] * s;
            weight[2] = pal[2] * s;
        } else {
            weight[0] = cmf[0];
            weight[1] = cmf[1];
            weight[2] = cmf[2];
        }
        whiteX += power * weight[0];
        whiteY += power * weight[1];
        whiteZ += power * weight[2];

        const db = 1 / rays;
        for (let k = 1; k <= maxOrder; k++) {
            radiance.fill(0);
            for (let s = 0; s < rays; s++) {
                const b = (s + 0.5) * db;
                const theta = angleFromAntisolarRad(deviationRad(n, k, b)) / DEG;
                const f = theta / stepDeg;
                const i0 = Math.floor(f);
                if (i0 < 0 || i0 >= width) continue;
                const t = f - i0;
                const flux = b * db * fresnelThroughput(n, k, b);
                radiance[i0] += flux * (1 - t);
                if (i0 + 1 < width) radiance[i0 + 1] += flux * t;
            }
            // Flux per bin -> radiance (per solid angle). sin θ is floored so
            // the antisolar point (θ → 0, the geometric "glory" spike) stays
            // finite.
            const base = (k - 1) * width * 3;
            for (let i = 0; i < width; i++) {
                const e = (radiance[i] * power) / Math.max(minSin, Math.sin(i * stepDeg * DEG));
                sharp[base + i * 3] += e * weight[0];
                sharp[base + i * 3 + 1] += e * weight[1];
                sharp[base + i * 3 + 2] += e * weight[2];
            }
        }
    }

    // Blur each order once: convolution is linear, so blurring the summed
    // channels equals blurring every wavelength first.
    for (let k = 1; k <= maxOrder; k++) {
        const kernel = blurKernel(sunR, k === 1 ? blur : blur2, stepDeg);
        const half = (kernel.length - 1) / 2;
        const base = (k - 1) * width * 3;
        for (let i = 0; i < width; i++) {
            let x = 0;
            let y = 0;
            let z = 0;
            for (let j = -half; j <= half; j++) {
                const idx = base + Math.min(width - 1, Math.max(0, i + j)) * 3;
                const kv = kernel[j + half];
                x += sharp[idx] * kv;
                y += sharp[idx + 1] * kv;
                z += sharp[idx + 2] * kv;
            }
            xyz[i * 3] += x;
            xyz[i * 3 + 1] += y;
            xyz[i * 3 + 2] += z;
        }
    }

    // White balance: the whole spectrum maps to neutral grey (von Kries in RGB).
    const white: [number, number, number] = [whiteX, whiteY, whiteZ];
    if (!palette) xyzToLinearSrgb(whiteX, whiteY, whiteZ, white);
    const rgb: [number, number, number] = [0, 0, 0];
    const data = new Float32Array(width * 4);
    for (let i = 0; i < width; i++) {
        if (palette) {
            rgb[0] = xyz[i * 3];
            rgb[1] = xyz[i * 3 + 1];
            rgb[2] = xyz[i * 3 + 2];
        } else {
            xyzToLinearSrgb(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2], rgb);
        }
        let r = rgb[0] / white[0];
        let g = rgb[1] / white[1];
        let bl = rgb[2] / white[2];
        // Spectral colours fall outside sRGB: desaturate toward the same
        // luminance until no channel is negative.
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        const lo = Math.min(r, g, bl);
        if (lo < 0 && lum > 0) {
            const k = lum / (lum - lo);
            r = lum + (r - lum) * k;
            g = lum + (g - lum) * k;
            bl = lum + (bl - lum) * k;
        } else if (lum <= 0) {
            r = g = bl = 0;
        }
        r = Math.max(0, r);
        g = Math.max(0, g);
        bl = Math.max(0, bl);
        data[i * 4] = r;
        data[i * 4 + 1] = g;
        data[i * 4 + 2] = bl;
        data[i * 4 + 3] = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    }

    // Normalise so the primary's peak luminance is 1.
    let peak = 0;
    const lo = Math.floor(35 / stepDeg);
    const hi = Math.min(width - 1, Math.ceil(46 / stepDeg));
    for (let i = lo; i <= hi; i++) peak = Math.max(peak, data[i * 4 + 3]);
    if (peak > 0) for (let i = 0; i < data.length; i++) data[i] /= peak;

    return { data, width, stepDeg, maxDeg: (width - 1) * stepDeg };
}

// ---------------------------------------------------------------------------
// When a bow forms
// ---------------------------------------------------------------------------

export interface RainbowConditions {
    /** Sun elevation above the horizon, radians (negative below). */
    sunElevationRad: number;
    /** How much of the view is filled with drops, 0..1 (rain, mist, spray). */
    dropletDensity: number;
    /** Fraction of the sky covered by cloud, 0..1. */
    cloudCover: number;
}

/** Broadband optical depth of the clear atmosphere at the zenith (visible). */
export const ATMOSPHERE_OPTICAL_DEPTH = 0.1;

/** Kasten & Young (1989) relative air mass for an elevation in radians. */
export function airMass(elevationRad: number): number {
    const eDeg = Math.max(-0.5, elevationRad / DEG);
    return 1 / (Math.sin(Math.max(0, eDeg) * DEG) + 0.50572 * Math.pow(eDeg + 6.07995, -1.6364));
}

/**
 * Overall rainbow strength, 0..1, before the geometry: sunlight that reaches
 * the drops (air mass toward the horizon, the sun's disc setting, cloud in the
 * way) times how many drops there are to scatter it. Whether the bow is above
 * the horizon at all is geometry and is left to the shader: a sun higher than
 * ~42° puts the whole primary below the horizon on its own.
 */
export function rainbowStrength(c: RainbowConditions): number {
    const elevDeg = c.sunElevationRad / DEG;
    // Fraction of the sun's disc above the horizon.
    const discT = Math.min(
        1,
        Math.max(0, (elevDeg + SUN_ANGULAR_RADIUS_DEG) / (2 * SUN_ANGULAR_RADIUS_DEG))
    );
    const disc = discT * discT * (3 - 2 * discT);
    if (disc <= 0) return 0;
    const transmittance = Math.exp(-ATMOSPHERE_OPTICAL_DEPTH * airMass(c.sunElevationRad));
    // Direct sunlight survives scattered cloud but not an overcast deck.
    const coverT = Math.min(1, Math.max(0, (c.cloudCover - 0.4) / 0.55));
    const direct = 1 - coverT * coverT * (3 - 2 * coverT);
    // Optical depth of the drop field saturates: more rain, brighter bow, up to a point.
    const drops = 1 - Math.exp(-3 * Math.max(0, c.dropletDensity));
    return disc * transmittance * direct * drops;
}

/**
 * Cloud cover and drop density for the game's weather states (string values of
 * WeatherState). A clear sky after a storm still holds the storm's drops, given
 * as `clearingMist` (0..1). `cloudDeck` (0..1, WeatherSystem.cloudDensity) is
 * the share of the cloud deck still standing: shooting clouds thins it, which
 * scales the weather's cover down and lets the sun through to the rain.
 * Writes into `out` when given (no allocation).
 */
export function rainbowConditionsFromWeather(
    state: string,
    intensity: number,
    clearingMist: number,
    sunElevationRad: number,
    cloudDeck: number = 1,
    out: RainbowConditions = { sunElevationRad: 0, dropletDensity: 0, cloudCover: 0 }
): RainbowConditions {
    const i = Math.min(1, Math.max(0, intensity));
    let cloudCover: number;
    let dropletDensity: number;
    if (state === 'storm') {
        cloudCover = 0.85 + 0.15 * i;
        dropletDensity = i;
    } else if (state === 'rain') {
        // A shower with the sun breaking through: broken cloud.
        cloudCover = 0.3 + 0.45 * i;
        dropletDensity = i;
    } else {
        cloudCover = 0.15;
        dropletDensity = 0;
    }
    out.sunElevationRad = sunElevationRad;
    out.dropletDensity = Math.max(dropletDensity, Math.min(1, Math.max(0, clearingMist)));
    out.cloudCover = cloudCover * Math.min(1, Math.max(0, cloudDeck));
    return out;
}

/**
 * Drops left in the air after a storm clears: a 45 s window that rises over
 * 5 s and falls over the last 5 s (`timer` counts down from 45).
 */
export const CLEARING_MIST_SECONDS = 45;

export function clearingMistEnvelope(timer: number): number {
    if (timer <= 0) return 0;
    if (timer > CLEARING_MIST_SECONDS - 5) return Math.max(0, (CLEARING_MIST_SECONDS - timer) / 5);
    if (timer < 5) return timer / 5;
    return 1;
}
