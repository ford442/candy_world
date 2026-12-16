// tests/rainbow-optics.test.ts
// The rainbow's optical model (src/foliage/rainbow-optics.ts) against the
// textbook numbers, the scattering table the sky dome samples, the conditions
// that let a bow form, and the per-frame drive in src/foliage/rainbow.ts.
// docs/RAINBOW_OPTICS.md describes the model.
//
// Run: npm run test:rainbow

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { getSunArcAngle } from '../src/core/cycle.ts';
import { CYCLE_DURATION } from '../src/core/config.ts';
import {
    angleFromAntisolarRad,
    buildRainbowLut,
    clearingMistEnvelope,
    deviationRad,
    primaryBowDeg,
    rainbowAngleRad,
    rainbowConditionsFromWeather,
    rainbowStrength,
    secondaryBowDeg,
    waterRefractiveIndex,
    type RainbowLut,
} from '../src/foliage/rainbow-optics.ts';
import {
    createRainbow,
    isRainbowLutBuilt,
    uRainbowIntensity,
    uRainbowSunDir,
    updateRainbowSky,
} from '../src/foliage/rainbow.ts';

const DEG = Math.PI / 180;
const lut = buildRainbowLut();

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

function maxLum(table: RainbowLut, from: number, to: number): number {
    let m = 0;
    for (let d = from; d <= to; d += table.stepDeg) m = Math.max(m, lutAt(table, d, 3));
    return m;
}

const R = 0;
const G = 1;
const B = 2;
const LUM = 3;

test('Cauchy dispersion matches measured water indices', () => {
    assert.ok(Math.abs(waterRefractiveIndex(404.7) - 1.3428) < 6e-4);
    assert.ok(Math.abs(waterRefractiveIndex(589.3) - 1.333) < 6e-4);
    assert.ok(Math.abs(waterRefractiveIndex(656.3) - 1.3311) < 6e-4);
    assert.ok(waterRefractiveIndex(400) > waterRefractiveIndex(700), 'violet bends more than red');
});

test('primary bow: ~42° for red, ~40.5° for violet', () => {
    const red = primaryBowDeg(700);
    const violet = primaryBowDeg(400);
    assert.ok(red > 42.0 && red < 42.8, `red ${red}`);
    assert.ok(violet > 40.3 && violet < 41.0, `violet ${violet}`);
    assert.ok(red > violet, 'red outside, violet inside');
});

test('secondary bow: ~51°, colours reversed', () => {
    const red = secondaryBowDeg(700);
    const violet = secondaryBowDeg(400);
    const mid = secondaryBowDeg(550);
    assert.ok(mid > 50.5 && mid < 51.6, `green ${mid}`);
    assert.ok(red < violet, 'red inside, violet outside');
});

test('bow angle is the stationary (minimum-deviation) ray', () => {
    const n = waterRefractiveIndex(589);
    const primary = rainbowAngleRad(n, 1);
    const secondary = rainbowAngleRad(n, 2);
    for (let b = 0.001; b < 1; b += 0.001) {
        // Every primary ray lands inside the bow, every secondary ray outside.
        assert.ok(angleFromAntisolarRad(deviationRad(n, 1, b)) <= primary + 1e-9);
        assert.ok(angleFromAntisolarRad(deviationRad(n, 2, b)) >= secondary - 1e-9);
    }
});

test('scattering table: primary peaks near 42° with red outside', () => {
    const r = peakDeg(lut, R, 35, 46);
    const g = peakDeg(lut, G, 35, 46);
    const b = peakDeg(lut, B, 35, 46);
    assert.ok(r > 41.5 && r < 42.8, `red peak ${r}`);
    assert.ok(b > 40.3 && b < 41.5, `blue peak ${b}`);
    assert.ok(r > g && g > b, `order ${r} > ${g} > ${b}`);
    assert.ok(Math.abs(maxLum(lut, 35, 46) - 1) < 1e-6, 'normalised to the primary peak');
});

test('scattering table: secondary peaks near 51° with colours reversed and dimmer', () => {
    const r = peakDeg(lut, R, 48, 58);
    const g = peakDeg(lut, G, 48, 58);
    const b = peakDeg(lut, B, 48, 58);
    assert.ok(r > 50 && r < 51.5, `red peak ${r}`);
    assert.ok(b > 51.5 && b < 54, `blue peak ${b}`);
    assert.ok(r < g && g < b, `order ${r} < ${g} < ${b}`);
    const secondary = maxLum(lut, 48, 58);
    assert.ok(secondary > 0.03 && secondary < 0.5, `secondary/primary ${secondary}`);
});

test("scattering table: Alexander's dark band between the bows", () => {
    const band = lutAt(lut, 46.5, LUM);
    assert.ok(band < 0.05 * lutAt(lut, 38, LUM), 'darker than the sky inside the primary');
    assert.ok(band < 0.5 * lutAt(lut, 56, LUM), 'darker than the sky outside the secondary');
    assert.ok(lutAt(lut, 30, LUM) > 0.05, 'the sky inside the primary is lit');
    for (let i = 0; i < lut.data.length; i++) {
        assert.ok(Number.isFinite(lut.data[i]) && lut.data[i] >= 0, `texel ${i} = ${lut.data[i]}`);
    }
});

test("a wider sun softens the bow's edge", () => {
    const sharp = buildRainbowLut({ sunRadiusDeg: 0.05, dropBlurDeg: 0.05 });
    const soft = buildRainbowLut({ sunRadiusDeg: 1.0, dropBlurDeg: 0.25 });
    // Just outside the primary no rays land; only blur reaches there.
    assert.ok(lutAt(soft, 43.2, LUM) > lutAt(sharp, 43.2, LUM) + 0.01);
});

// The sky dome's shader, in JS: θ from the antisolar point, then the table.
function skyRadiance(view: THREE.Vector3, sunDir: THREE.Vector3): number {
    const cos = THREE.MathUtils.clamp(-view.dot(sunDir), -1, 1);
    return lutAt(lut, Math.acos(cos) / DEG, LUM);
}

function gameSunDir(cyclePos: number, out: THREE.Vector3): THREE.Vector3 {
    const arc = getSunArcAngle(cyclePos);
    return out.set(Math.cos(arc), Math.sin(arc), 0.5).normalize();
}

test('the bow tracks the antisolar point through the day', () => {
    const sun = new THREE.Vector3();
    const view = new THREE.Vector3();
    let checked = 0;
    for (let p = 0; p < CYCLE_DURATION; p += CYCLE_DURATION / 97) {
        gameSunDir(p, sun);
        const elevation = Math.asin(sun.y) / DEG;
        if (elevation < 1 || elevation > 38) continue;
        // Scan up the vertical circle through the antisolar point's azimuth.
        const az = Math.atan2(-sun.z, -sun.x);
        let best = -1;
        let bestAlt = 0;
        for (let alt = 0; alt <= 60; alt += 0.05) {
            view.set(
                Math.cos(alt * DEG) * Math.cos(az),
                Math.sin(alt * DEG),
                Math.cos(alt * DEG) * Math.sin(az)
            );
            const v = skyRadiance(view, sun);
            if (v > best) {
                best = v;
                bestAlt = alt;
            }
        }
        // The top of the primary stands ~42° above the antisolar point, which
        // is as far below the horizon as the sun is above it.
        const expected = peakDeg(lut, LUM, 35, 46) - elevation;
        assert.ok(
            Math.abs(bestAlt - expected) < 0.2,
            `p=${p.toFixed(0)} elev ${elevation.toFixed(1)}: ${bestAlt} vs ${expected}`
        );
        checked++;
    }
    assert.ok(checked > 10, `checked ${checked} sun positions`);
});

test('conditions: no bow at night, under overcast, or without drops', () => {
    const at = (state: string, intensity: number, mist: number, elevDeg: number) =>
        rainbowStrength(rainbowConditionsFromWeather(state, intensity, mist, elevDeg * DEG));
    const shower = at('rain', 0.6, 0, 20);
    assert.ok(shower > 0.3, `sunny shower ${shower}`);
    assert.equal(at('rain', 0.6, 0, -5), 0, 'night');
    assert.equal(at('rain', 0.6, 0, -0.5), 0, 'sun disc below the horizon');
    assert.ok(at('rain', 0.6, 0, 0.5) < 0.1 * shower, 'sun on the horizon');
    assert.ok(at('storm', 1, 0, 20) < 0.02 * shower, 'heavy overcast');
    assert.ok(at('storm', 0.2, 0, 20) < 0.25 * shower, 'storm cloud');
    assert.equal(at('clear', 0, 0, 20), 0, 'no drops');
    assert.ok(at('clear', 0, 1, 20) > shower, 'storm clearing: drops and open sky');
    let last = 0;
    for (let e = -1; e <= 40; e += 0.5) {
        const s = at('rain', 0.6, 0, e);
        assert.ok(s >= last - 1e-12, `rises with sun elevation (${e}°)`);
        last = s;
    }
    let lastCover = Infinity;
    for (let i = 0; i <= 1; i += 0.05) {
        const s = rainbowStrength({ sunElevationRad: 20 * DEG, dropletDensity: 1, cloudCover: i });
        assert.ok(s <= lastCover + 1e-12, `falls with cloud cover (${i.toFixed(2)})`);
        lastCover = s;
    }
});

test('conditions: a thinned cloud deck lets the sun through to the rain', () => {
    const at = (state: string, intensity: number, deck: number) =>
        rainbowStrength(rainbowConditionsFromWeather(state, intensity, 0, 20 * DEG, deck));
    // A full deck (the default) is the weather's own cover.
    assert.equal(
        at('storm', 0.6, 1),
        rainbowStrength(rainbowConditionsFromWeather('storm', 0.6, 0, 20 * DEG))
    );
    assert.ok(at('storm', 0.6, 1) < 0.02, 'overcast storm, full deck');
    assert.ok(at('storm', 0.6, 0.3) > 0.4, 'storm under a shot-up deck');
    let last = -Infinity;
    for (let d = 1; d >= 0; d -= 0.05) {
        const s = at('rain', 0.8, d);
        assert.ok(s >= last - 1e-12, `rises as the deck thins (${d.toFixed(2)})`);
        last = s;
    }
    assert.equal(at('clear', 0, 0.2), 0, 'thin cloud alone makes no bow');
    const c = rainbowConditionsFromWeather('rain', 0.5, 0, 20 * DEG, 2);
    assert.equal(c.cloudCover, 0.3 + 0.45 * 0.5, 'deck clamped to 1');
});

test('clearing mist envelope rises, holds and fades', () => {
    assert.equal(clearingMistEnvelope(0), 0);
    assert.ok(Math.abs(clearingMistEnvelope(42.5) - 0.5) < 1e-9);
    assert.equal(clearingMistEnvelope(20), 1);
    assert.ok(Math.abs(clearingMistEnvelope(2.5) - 0.5) < 1e-9);
});

test('updateRainbowSky drives the dome uniforms and visibility', () => {
    const mesh = createRainbow();
    assert.equal(mesh.visible, false, 'hidden until conditions allow');
    const sun = new THREE.Vector3();

    gameSunDir(CYCLE_DURATION * 0.95, sun); // deep night
    assert.ok(sun.y < 0);
    updateRainbowSky(mesh, sun, {
        state: 'rain',
        intensity: 0.8,
        clearingTimer: 0,
        cloudDensity: 1,
    });
    assert.equal(mesh.visible, false, 'night');
    assert.equal(uRainbowIntensity.value, 0);
    assert.equal(isRainbowLutBuilt(), false, 'table not built while no bow is needed');

    sun.set(Math.cos(20 * DEG), Math.sin(20 * DEG), 0).normalize();
    updateRainbowSky(mesh, sun, {
        state: 'storm',
        intensity: 1,
        clearingTimer: 0,
        cloudDensity: 1,
    });
    assert.equal(mesh.visible, false, 'heavy overcast');
    updateRainbowSky(mesh, sun, {
        state: 'storm',
        intensity: 0.6,
        clearingTimer: 0,
        cloudDensity: 0.3,
    });
    assert.equal(mesh.visible, true, 'storm under a shot-up cloud deck');

    const strength = updateRainbowSky(mesh, sun, {
        state: 'clear',
        intensity: 0,
        clearingTimer: 20,
        cloudDensity: 1,
    });
    assert.ok(strength > 0.3 && mesh.visible, 'after the storm');
    assert.equal(isRainbowLutBuilt(), true, 'table built on first bow');
    assert.ok(
        (uRainbowSunDir.value as THREE.Vector3).distanceTo(sun) < 1e-9,
        'sun direction uploaded'
    );
    assert.equal(uRainbowIntensity.value, strength);

    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
});
