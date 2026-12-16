// tests/rainbow-candy.test.ts
// The candy grade over the rainbow optics (src/foliage/rainbow-candy.ts) and
// its per-frame drive in src/foliage/rainbow.ts. The grade may change colour,
// softness, saturation and brightness, never where a band sits: every test
// here that touches the table checks it against the physical one.
// docs/RAINBOW_OPTICS.md ("The candy grade") describes the model.
//
// Run: npm run test:rainbow

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import {
    buildCandyRainbowLut,
    CANDY_CHROMA,
    CANDY_SECONDARY_CHROMA,
    candyChromaGain,
    candyPaletteLinear,
    curtainPatchiness,
    lowSunTint,
    rainbowMood,
} from '../src/foliage/rainbow-candy.ts';
import { buildRainbowLut, type RainbowLut } from '../src/foliage/rainbow-optics.ts';
import {
    createRainbow,
    isPhysicalRainbowLutBuilt,
    isRainbowLutBuilt,
    uRainbowCandy,
    uRainbowGlow,
    uRainbowPatchiness,
    uRainbowTint,
    uRainbowVividness,
    updateRainbowSky,
} from '../src/foliage/rainbow.ts';

const DEG = Math.PI / 180;
const physical = buildRainbowLut();
const candy = buildCandyRainbowLut();

const R = 0;
const G = 1;
const B = 2;
const LUM = 3;

function lutAt(table: RainbowLut, deg: number, channel: number): number {
    const f = Math.min(table.width - 1, Math.max(0, deg / table.stepDeg));
    const i = Math.floor(f);
    const t = f - i;
    const a = table.data[i * 4 + channel];
    const b = table.data[Math.min(table.width - 1, i + 1) * 4 + channel];
    return a + (b - a) * t;
}

function peakDeg(table: RainbowLut, channel: number, from: number, to: number): number {
    let best = -Infinity;
    let at = from;
    for (let d = from; d <= to; d += table.stepDeg) {
        const v = lutAt(table, d, channel);
        if (v > best) {
            best = v;
            at = d;
        }
    }
    return at;
}

function maxOf(table: RainbowLut, channel: number, from: number, to: number): number {
    let m = 0;
    for (let d = from; d <= to; d += table.stepDeg) m = Math.max(m, lutAt(table, d, channel));
    return m;
}

/** Largest (max - min) / luminance across a range: how colourful a band gets. */
function maxChroma(table: RainbowLut, from: number, to: number): number {
    let m = 0;
    for (let d = from; d <= to; d += table.stepDeg) {
        const r = lutAt(table, d, R);
        const g = lutAt(table, d, G);
        const b = lutAt(table, d, B);
        const l = lutAt(table, d, LUM);
        if (l > 0.02) m = Math.max(m, (Math.max(r, g, b) - Math.min(r, g, b)) / l);
    }
    return m;
}

const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

test('palette: pink at the red end, mint in the green, lavender at the violet end', () => {
    const c: [number, number, number] = [0, 0, 0];
    candyPaletteLinear(660, c);
    assert.ok(c[R] > c[B] && c[B] > c[G], `pink ${c}`);
    candyPaletteLinear(524, c);
    assert.ok(c[G] > c[B] && c[B] > c[R], `mint ${c}`);
    candyPaletteLinear(440, c);
    assert.ok(c[B] > c[R] && c[R] > c[G], `lavender ${c}`);
    for (let nm = 380; nm <= 730; nm += 5) {
        candyPaletteLinear(nm, c);
        assert.ok(
            c.every((v) => v >= 0 && v <= 1),
            `in gamut at ${nm} nm`
        );
    }
});

test('palette keeps every wavelength at its physical luminous weight', () => {
    const recoloured = buildRainbowLut({ palette: candyPaletteLinear });
    let worst = 0;
    for (let i = 0; i < physical.width; i++) {
        const a = physical.data[i * 4 + LUM];
        if (a > 0.02) worst = Math.max(worst, Math.abs(recoloured.data[i * 4 + LUM] - a) / a);
    }
    assert.ok(worst < 0.02, `luminance profile within 2% of the physical one (worst ${worst})`);
});

test('candy table: the primary stays at its physical angle, red (pink) outside', () => {
    const r = peakDeg(candy, R, 35, 46);
    const g = peakDeg(candy, G, 35, 46);
    const b = peakDeg(candy, B, 35, 46);
    assert.ok(r > g && g > b, `order ${r} > ${g} > ${b}`);
    for (const ch of [R, G, B, LUM]) {
        const d = peakDeg(candy, ch, 35, 46) - peakDeg(physical, ch, 35, 46);
        assert.ok(Math.abs(d) < 0.5, `channel ${ch} peak moved ${d.toFixed(2)}°`);
    }
    assert.ok(Math.abs(maxOf(candy, LUM, 35, 46) - 1) < 1e-6, 'normalised to the primary peak');
});

test('candy table: the secondary stays put with its colours reversed, softer and paler', () => {
    const r = peakDeg(candy, R, 48, 58);
    const b = peakDeg(candy, B, 48, 58);
    assert.ok(r < b, `reversed: red ${r} inside blue ${b}`);
    const d = peakDeg(candy, LUM, 48, 58) - peakDeg(physical, LUM, 48, 58);
    assert.ok(Math.abs(d) < 1.0, `secondary peak moved ${d.toFixed(2)}°`);
    assert.ok(
        maxOf(candy, LUM, 48, 58) <= maxOf(physical, LUM, 48, 58) + 1e-6,
        'secondary no brighter than physics'
    );
    assert.ok(CANDY_SECONDARY_CHROMA < CANDY_CHROMA);
});

test("candy table: Alexander's band stays dark, edges softer than physics", () => {
    const band = lutAt(candy, 46.5, LUM);
    assert.ok(band < 0.05 * lutAt(candy, 38, LUM), 'darker than the sky inside the primary');
    assert.ok(band < 0.5 * lutAt(candy, 56, LUM), 'darker than the sky outside the secondary');
    // Just outside the primary no rays land; only blur reaches there.
    assert.ok(lutAt(candy, 42.8, LUM) > lutAt(physical, 42.8, LUM), 'softer outer edge');
    for (let i = 0; i < candy.data.length; i++) {
        assert.ok(Number.isFinite(candy.data[i]) && candy.data[i] >= 0, `texel ${i}`);
    }
});

test('candy table: the bow reads as colour, the sky inside it stays white', () => {
    assert.ok(maxChroma(candy, 40.5, 43) > 0.9, `primary chroma ${maxChroma(candy, 40.5, 43)}`);
    // Deep inside the primary every wavelength overlaps: near-neutral.
    assert.ok(maxChroma(candy, 20, 33) < 0.2, `inner sky chroma ${maxChroma(candy, 20, 33)}`);
    assert.equal(candyChromaGain(25), 1);
    assert.equal(candyChromaGain(75), 1);
    assert.ok(Math.abs(candyChromaGain(42) - CANDY_CHROMA) < 1e-9);
    assert.ok(Math.abs(candyChromaGain(52) - CANDY_SECONDARY_CHROMA) < 1e-9);
});

test('mood: drizzle paler than a shower, the clearing storm most vivid and brightest', () => {
    const drizzle = rainbowMood('rain', 0.1, 0);
    const shower = rainbowMood('rain', 0.9, 0);
    const clearing = rainbowMood('clear', 0, 1);
    assert.ok(drizzle.vividness < shower.vividness, 'small drops pale the bow');
    assert.ok(shower.vividness < clearing.vividness, 'post-storm light is the most saturated');
    assert.equal(clearing.vividness, 1);
    assert.ok(clearing.glow > shower.glow && shower.glow === 1, 'post-storm glow');
    for (const m of [drizzle, shower, clearing, rainbowMood('storm', 1, 0)]) {
        assert.ok(m.vividness >= 0 && m.vividness <= 1);
    }
});

test('low sun: the bow warms toward sunset, neutral when the sun is high', () => {
    const t: [number, number, number] = [0, 0, 0];
    lowSunTint(90 * DEG, t);
    assert.ok(
        t.every((v) => Math.abs(v - 1) < 1e-9),
        `zenith ${t}`
    );
    lowSunTint(5 * DEG, t);
    assert.ok(t[R] > t[G] && t[G] > t[B], `warm at 5° ${t}`);
    let lastBlue = 0;
    for (let e = 1; e <= 60; e += 1) {
        lowSunTint(e * DEG, t);
        assert.ok(Math.abs(lum(t) - 1) < 1e-9, 'luminance-neutral');
        assert.ok(t[B] >= lastBlue - 1e-12, `less blue lost as the sun climbs (${e}°)`);
        lastBlue = t[B];
    }
});

test('rain curtains: a thin drop field breaks the arc, a full one fills it', () => {
    assert.ok(curtainPatchiness(0.1) > curtainPatchiness(0.9));
    assert.ok(curtainPatchiness(1) > 0 && curtainPatchiness(0) < 1);
});

test('updateRainbowSky drives the grade; the physical table is built only on request', () => {
    const mesh = createRainbow();
    const sun = new THREE.Vector3(Math.cos(8 * DEG), Math.sin(8 * DEG), 0).normalize();

    updateRainbowSky(mesh, sun, {
        state: 'clear',
        intensity: 0,
        clearingTimer: 20,
        cloudDensity: 1,
    });
    assert.ok(mesh.visible);
    assert.equal(isRainbowLutBuilt(), true, 'candy table built on first bow');
    assert.equal(isPhysicalRainbowLutBuilt(), false, 'physical table not built while unused');
    assert.equal(uRainbowVividness.value, 1, 'post-storm: vivid');
    assert.ok((uRainbowGlow.value as number) > 1, 'post-storm: glowing');
    const tint = uRainbowTint.value as THREE.Vector3;
    assert.ok(tint.x > tint.y && tint.y > tint.z, 'low sun: warm');

    updateRainbowSky(mesh, sun, {
        state: 'rain',
        intensity: 0.15,
        clearingTimer: 0,
        cloudDensity: 1,
    });
    assert.ok((uRainbowVividness.value as number) < 1, 'drizzle: paler');
    assert.ok((uRainbowPatchiness.value as number) > 0.5, 'drizzle: patchy');

    uRainbowCandy.value = 0.5;
    updateRainbowSky(mesh, sun, {
        state: 'rain',
        intensity: 0.6,
        clearingTimer: 0,
        cloudDensity: 1,
    });
    assert.equal(isPhysicalRainbowLutBuilt(), true, 'physical table built once mixed in');
    uRainbowCandy.value = 1;

    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
});
