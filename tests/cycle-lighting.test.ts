/**
 * The day cycle's lighting, stepped through all 960 s: every light and opacity
 * stays inside its declared range, and nothing jumps between two moments.
 *
 * Run: npm run test:cycle-lighting
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CYCLE_DURATION, PALETTE } from '../src/core/config.ts';
import {
    applyWeatherTint,
    createCycleLighting,
    CYCLE_LIGHT_RANGES,
    DIRECT_LIGHT_PEAK,
    resolveCycleLighting,
    SUN_CORONA_PEAK,
    SUN_GLOW_PEAK,
    type CycleLighting,
} from '../src/core/cycle-lighting.ts';
import { TIME_OF_DAY_PRESETS } from '../src/core/time-of-day-presets.ts';
import { AtmosphereManager } from '../src/systems/weather/weather-atmosphere.ts';

const STEP_S = 0.25;
const STEPS = CYCLE_DURATION / STEP_S;

const SCALARS = Object.keys(CYCLE_LIGHT_RANGES) as (keyof typeof CYCLE_LIGHT_RANGES)[];
const COLORS = ['skyTop', 'skyBot', 'horizon', 'fog', 'direct', 'ambient'] as const;

/** Surface normals to light: up, and the four sides a sun or moon moves across. */
const NORMALS = [
    [0, 1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
].map(([x, y, z]) => new THREE.Vector3(x, y, z));

/** Everything a frame shows of the lighting, as plain numbers. */
function sample(light: CycleLighting): Map<string, number> {
    const out = new Map<string, number>();
    for (const key of SCALARS) out.set(key, light[key]);
    for (const key of COLORS) {
        const color = light[key];
        out.set(`${key}.r`, color.r).set(`${key}.g`, color.g).set(`${key}.b`, color.b);
    }
    // The light flips from sun to moon, which is fine only while it gives none:
    // compare what it does to a surface, not where it stands.
    NORMALS.forEach((normal, i) => {
        const lambert = Math.max(0, normal.dot(light.lightDirection)) * light.directIntensity;
        out.set(`direct on normal ${i}.r`, lambert * light.direct.r);
        out.set(`direct on normal ${i}.b`, lambert * light.direct.b);
    });
    return out;
}

/** Step a whole cycle, wrap included, and check ranges and neighbouring steps. */
function walk(label: string, weather: (out: CycleLighting) => void): void {
    const light = createCycleLighting();
    const at = (i: number) => {
        resolveCycleLighting((i * STEP_S) % CYCLE_DURATION, light);
        weather(light);
        for (const key of SCALARS) {
            const [min, max] = CYCLE_LIGHT_RANGES[key];
            const value = light[key];
            assert.ok(
                value >= min && value <= max,
                `${label}: ${key} = ${value} at ${i * STEP_S} s is outside [${min}, ${max}]`
            );
        }
        return sample(light);
    };
    // The fastest ramp takes ~10 s, so a quarter second moves a value by a few
    // hundredths of its peak. A phase that snaps moves it by a large part of it.
    const limit = (key: string) => (key.startsWith('direct') ? DIRECT_LIGHT_PEAK : 1) * 0.03;
    let previous = at(0);
    for (let i = 1; i <= STEPS; i++) {
        const next = at(i);
        for (const [key, value] of next) {
            const change = Math.abs(value - previous.get(key)!);
            assert.ok(
                change <= limit(key),
                `${label}: ${key} jumps by ${change.toFixed(3)} at ${i * STEP_S} s`
            );
        }
        previous = next;
    }
}

walk('clear', () => {});
walk('rain', (light) => applyWeatherTint(light, 1, 0));
walk('storm', (light) => applyWeatherTint(light, 1, 1));
console.log(`✅ ${STEPS} steps of ${STEP_S} s, clear, rain and storm: in range, no jumps`);

// Rain turning into a storm, and clearing up, are as smooth as the cycle.
{
    const light = createCycleLighting();
    for (const pos of Object.values(TIME_OF_DAY_PRESETS)) {
        const at = (intensity: number, stormShare: number) =>
            sample(applyWeatherTint(resolveCycleLighting(pos, light), intensity, stormShare));
        for (let i = 0; i < 100; i++) {
            for (const [from, to] of [
                [at(1, i / 100), at(1, (i + 1) / 100)],
                [at(i / 100, 1), at((i + 1) / 100, 1)],
            ]) {
                for (const [key, value] of to) {
                    const change = Math.abs(value - from.get(key)!);
                    assert.ok(change < 0.05, `weather at ${pos} s: ${key} jumps by ${change}`);
                }
            }
        }
    }
    console.log('✅ weather layers fade in, out and into each other');
}

// The peaks are the chosen ones: reached at noon, not passed.
{
    const noon = resolveCycleLighting(TIME_OF_DAY_PRESETS.day, createCycleLighting());
    assert.equal(noon.directIntensity, DIRECT_LIGHT_PEAK, 'noon is the brightest moment');
    assert.equal(PALETTE.day.sunInt, DIRECT_LIGHT_PEAK, 'and the day palette says how bright');
    assert.equal(noon.glowOpacity, SUN_GLOW_PEAK);
    assert.equal(noon.coronaOpacity, SUN_CORONA_PEAK);
    assert.equal(noon.starOpacity, 0);
    console.log('✅ noon reaches the declared peaks');
}

// Night: a dim blue moon, coming from the moon, bright enough to walk by.
{
    const night = resolveCycleLighting(TIME_OF_DAY_PRESETS.night, createCycleLighting());
    assert.ok(night.directIntensity > 0.2, 'the moon lights the ground');
    assert.ok(night.directIntensity < DIRECT_LIGHT_PEAK / 4, 'dimly');
    assert.ok(night.lightDirection.y > 0, 'from above');
    assert.ok(night.sunDirection.y < 0, 'while the sun is below');
    assert.ok(night.direct.b > night.direct.r, 'in blue');
    assert.ok(night.ambient.b > night.ambient.r, 'fill light too');
    assert.ok(night.ambientIntensity * night.ambient.b > 0.05, 'the fill is not black');
    assert.equal(night.glowOpacity, 0, 'no sun glow at night, and no negative opacity');
    assert.equal(night.coronaOpacity, 0);
    assert.ok(night.starOpacity > 0.9);

    const wet = applyWeatherTint(
        resolveCycleLighting(TIME_OF_DAY_PRESETS.night, createCycleLighting()),
        1,
        0
    );
    assert.ok(wet.fog.g < 0.1, `rain at night is dark, not daytime grey (${wet.fog.g})`);
    console.log('✅ night has a dim blue moon, rain at night stays dark');
}

// The palettes are shared: resolving and tinting must not write to them.
{
    const before = JSON.stringify(PALETTE);
    walk('palette', (light) => applyWeatherTint(light, 1, 1));
    assert.equal(JSON.stringify(PALETTE), before, 'the palettes are read-only here');
}

// The flora glow follows the same rule.
{
    const atmosphere = new AtmosphereManager({ scene: {}, cloudDensity: 1 } as never);
    let previous = atmosphere.getTwilightGlowIntensity(0);
    for (let i = 1; i <= STEPS; i++) {
        const next = atmosphere.getTwilightGlowIntensity((i * STEP_S) % CYCLE_DURATION);
        assert.ok(next >= 0 && next <= 1);
        assert.ok(Math.abs(next - previous) <= 0.01, `twilight glow jumps at ${i * STEP_S} s`);
        previous = next;
    }
    console.log('✅ twilight glow is continuous');
}
