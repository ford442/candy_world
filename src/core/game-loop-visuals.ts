import * as THREE from 'three';
import { updateCircadianDebug, isCircadianDebugEnabled } from '../debug/tools-stub.ts';
import { uAuroraIntensity, uAuroraColor } from '../foliage/aurora.ts';
import { uChromaticIntensity } from '../foliage/chromatic-nodes.ts';
import { uAudioLow, uAudioHigh, uGlitchIntensity, uTime } from '../foliage/index.ts';
import { nightMarketBatcher } from '../foliage/night-market-batcher.ts';
import { updateRainbowSky, type RainbowWeatherInput } from '../foliage/rainbow.ts';
import {
    NIGHT_DIM,
    uSkyTopColor,
    uSkyBottomColor,
    uHorizonColor,
    uFogColor,
    uSkyDarkness,
    uAtmosphereIntensity,
} from '../foliage/sky.ts';
import { uStarOpacity } from '../foliage/stars.ts';
import { globalClusteredLighting } from '../rendering/clustered-lighting.ts';
import { updateIrradianceProbes } from '../rendering/irradiance-probes.ts';
import { updateLocalLightHelpers } from '../rendering/lights.ts';
import { BiomeUniforms } from '../systems/biome-uniforms.ts';
import { circadianController } from '../systems/environment/circadian-controller.ts';
import { getSeasonState, seasonController } from '../systems/environment/season-controller.ts';
import { blendSeasonScalar } from '../systems/environment/season-core.ts';
import { WeatherState } from '../systems/weather/weather-types.ts';
import { updateWindDebug } from '../systems/wind-debug.ts';
import { updateWind, type WindUpdateInput } from '../systems/wind-uniforms.ts';
import { profiler } from '../utils/profiler.ts';
import { CONFIG } from './config.ts';
import { applyWeatherTint, createCycleLighting, resolveCycleLighting } from './cycle-lighting.ts';
import { getCyclePos, getDayNightBias, isDeepNight, isNightCyclePos } from './cycle.ts';
import { cameraRef } from './game-loop-core.ts';
import {
    _scratchSunVector,
    _scratchNormalizedSunDir,
    _scratchMoonVector,
    _scratchAuroraColor,
    sceneRef,
    weatherSystemRef,
    sunLightRef,
    ambientLightRef,
    sunGlowRef,
    sunCoronaRef,
    sunGlowMatRef,
    coronaMatRef,
    moonRef,
    timeOffsetRef,
    setShaftIsGoldenHour,
    setShaftIsNightMode,
    setShaftGoldenHourBase,
} from './game-loop-core.ts';
import { updateSunShadowFollow } from './game-loop-postfx.ts';
import { updateTheme, getLastIsNight, setLastIsNight, setIsNight } from './hud.ts';

// Reused every frame — the wind update must not allocate (see WIND_OPTIMIZATION.md).
const _windInput: WindUpdateInput = {
    weatherWind: 0,
    direction: null,
    bpm: 120,
    audioLow: 0,
    stormIntensity: 0,
    seasonGustScale: 1,
};

/** This frame's sky and light, resolved in place: the cycle first, then the weather's tint. */
const _cycle = createCycleLighting();
/** How much of the weather's tint is a storm's rather than a shower's, 0–1. */
let _stormShare = 0;
/** How fast one becomes the other, per second. */
const STORM_SHARE_RATE = 0.7;

const _rainbowWeather: RainbowWeatherInput = {
    state: WeatherState.CLEAR,
    intensity: 0,
    clearingTimer: 0,
    cloudDensity: 1,
};

export function updateVisualsPhase(
    delta: number,
    t: number,
    gameTime: number,
    audioState: any,
    beatFlashIntensity: number,
    _exploreActive: boolean,
    _playerPos: THREE.Vector3
) {
    const cyclePos = getCyclePos(gameTime + timeOffsetRef.value);
    const dayNightBias = getDayNightBias(cyclePos);

    const isNightNow = isNightCyclePos(cyclePos);
    setIsNight(isNightNow);
    if (isNightNow !== getLastIsNight()) {
        updateTheme(isNightNow);
        setLastIsNight(isNightNow);
    }

    circadianController.setDayTarget(!isNightNow);
    circadianController.update(delta);
    nightMarketBatcher.update(circadianController.getPhase());
    seasonController.update(Date.now());

    if (isCircadianDebugEnabled()) {
        updateCircadianDebug(dayNightBias);
    }

    let weatherState = WeatherState.CLEAR;
    let weatherIntensity = 0;
    if (weatherSystemRef) {
        weatherSystemRef.setSeasonState(getSeasonState());
        weatherSystemRef.update(t, audioState, delta);
        weatherSystemRef.updateBerrySeasonalSize(cyclePos);
        weatherState = weatherSystemRef.state;
        weatherIntensity = weatherSystemRef.intensity;

        // Single wind update for the frame: foliage TSL, GPU foliage animator,
        // particles and cloth all read the uniforms this publishes.
        _windInput.weatherWind = weatherSystemRef.windSpeed;
        _windInput.direction = weatherSystemRef.windDirection;
        _windInput.bpm = audioState?.bpm || 120;
        _windInput.audioLow = audioState?.low || 0;
        _windInput.stormIntensity = weatherState === WeatherState.STORM ? weatherIntensity : 0;
        _windInput.seasonGustScale = blendSeasonScalar(
            getSeasonState(),
            CONFIG.season.windGustScale
        );
        updateWind(delta, _windInput);
        updateWindDebug();
    }

    resolveCycleLighting(cyclePos, _cycle);

    // Clearing keeps the tint it had while the intensity runs out.
    if (weatherState !== WeatherState.CLEAR) {
        const target = weatherState === WeatherState.STORM ? 1 : 0;
        _stormShare =
            weatherIntensity < 0.05
                ? target
                : THREE.MathUtils.damp(_stormShare, target, STORM_SHARE_RATE, delta);
    }
    applyWeatherTint(_cycle, weatherIntensity, _stormShare);

    (uSkyTopColor.value as unknown as THREE.Color).copy(_cycle.skyTop);
    (uSkyBottomColor.value as unknown as THREE.Color).copy(_cycle.skyBot);
    (uHorizonColor.value as unknown as THREE.Color).copy(_cycle.horizon);
    (uFogColor.value as unknown as THREE.Color).copy(_cycle.fog);

    // The TSL fog node reads the uniforms above. `scene.fog` is what CPU code
    // reads (aerial perspective), so it carries the dimming the node applies.
    const sceneFog = sceneRef?.fog;
    if (sceneFog instanceof THREE.Fog) {
        sceneFog.color
            .copy(_cycle.fog)
            .multiplyScalar(1 - (uSkyDarkness.value as number) * NIGHT_DIM);
        if (sceneRef?.background instanceof THREE.Color) {
            sceneRef.background.copy(sceneFog.color);
        }
    }

    _scratchSunVector.copy(_cycle.sunDirection);

    // Rainbow: placed by the optics around the antisolar point of this sun.
    _rainbowWeather.state = weatherState;
    _rainbowWeather.intensity = weatherIntensity;
    _rainbowWeather.clearingTimer = weatherSystemRef ? weatherSystemRef.rainbowTimer : 0;
    _rainbowWeather.cloudDensity = weatherSystemRef ? weatherSystemRef.cloudDensity : 1;
    updateRainbowSky(
        weatherSystemRef ? weatherSystemRef.rainbow : null,
        _scratchSunVector,
        _rainbowWeather
    );

    if (sunLightRef) {
        sunLightRef.color.copy(_cycle.direct);
        sunLightRef.intensity = _cycle.directIntensity;

        _scratchNormalizedSunDir.copy(_cycle.lightDirection);
        updateSunShadowFollow(sunLightRef, _playerPos, _scratchNormalizedSunDir);
    }

    if (ambientLightRef) {
        ambientLightRef.color.copy(_cycle.ambient);
        ambientLightRef.intensity = _cycle.ambientIntensity;
        if (ambientLightRef instanceof THREE.HemisphereLight) {
            ambientLightRef.groundColor.copy(_cycle.fog).multiplyScalar(0.5);
        }
    }

    // Null-safe celestial billboards (sunGlow / moon may be unset before initGameLoopDependencies).
    if (sunGlowRef) {
        sunGlowRef.position.copy(_scratchSunVector).multiplyScalar(400);
        sunGlowRef.lookAt(0, 0, 0);
        sunGlowRef.visible = _cycle.glowOpacity > 0;
        if (sunGlowMatRef) sunGlowMatRef.opacity = _cycle.glowOpacity;
    }

    if (sunCoronaRef) {
        sunCoronaRef.position.copy(_scratchSunVector).multiplyScalar(390);
        sunCoronaRef.lookAt(0, 0, 0);
        sunCoronaRef.visible = _cycle.coronaOpacity > 0;
        if (coronaMatRef) coronaMatRef.opacity = _cycle.coronaOpacity;
    }

    if (moonRef) {
        _scratchMoonVector.set(-_scratchSunVector.x, -_scratchSunVector.y, -_scratchSunVector.z);
        moonRef.position.copy(_scratchMoonVector).multiplyScalar(350);
        moonRef.lookAt(0, 0, 0);
        // Rises and sets at the horizon, not at the phase boundary.
        moonRef.visible = _scratchMoonVector.y > -0.1;
    }

    setShaftIsGoldenHour(_scratchSunVector.y > 0.0 && _scratchSunVector.y < 0.35);
    setShaftIsNightMode(isNightNow);
    let ghBase = 0;
    if (_scratchSunVector.y > 0.0 && _scratchSunVector.y < 0.35) {
        ghBase = Math.sin((_scratchSunVector.y / 0.35) * Math.PI) * 0.15;
    }
    setShaftGoldenHourBase(ghBase);

    (uTime.value as number) = t;
    (uAudioLow.value as number) = audioState?.kickTrigger || 0;
    (uAudioHigh.value as number) = audioState?.energy || 0;
    uAtmosphereIntensity.value = Math.max(_cycle.atmosphereIntensity, weatherIntensity);

    uStarOpacity.value = _cycle.starOpacity * (1.0 - weatherIntensity * 0.9);

    const baseAuroraVis =
        THREE.MathUtils.clamp(-_scratchSunVector.y, 0.0, 1.0) * (1.0 - weatherIntensity);

    if (
        BiomeUniforms &&
        (BiomeUniforms as any).glitch_woods &&
        (BiomeUniforms as any).glitch_woods.shimmer &&
        (BiomeUniforms as any).glitch_woods.shimmer.value
    ) {
        const glitchTrigger = audioState?.kickTrigger || 0;
        if (glitchTrigger > 0.5) {
            uGlitchIntensity.value = glitchTrigger * 0.5;
        } else {
            uGlitchIntensity.value *= 0.8;
            if (uGlitchIntensity.value < 0.01) uGlitchIntensity.value = 0;
        }

        if (beatFlashIntensity > 0.4) {
            uChromaticIntensity.value = (beatFlashIntensity - 0.4) * 2.0;
        } else {
            uChromaticIntensity.value *= 0.85;
            if (uChromaticIntensity.value < 0.01) uChromaticIntensity.value = 0;
        }
    }

    // uGlobalNoteColor / uGlobalShimmer were dropped in #1723 when chromatic-nodes.ts
    // was split out; nothing in the post-fx chain reads them any more, so the sync
    // that used to live here is gone with them.

    let auroraAudioBoost = 0.0;
    if (audioState && audioState.channelData && audioState.channelData.length > 4) {
        auroraAudioBoost = audioState.channelData[4].trigger || 0;
    } else if (audioState) {
        auroraAudioBoost = (audioState.energy || 0) * 2.0;
    }

    const targetAuroraInt = baseAuroraVis * (0.3 + auroraAudioBoost * 0.7);
    uAuroraIntensity.value = THREE.MathUtils.lerp(
        uAuroraIntensity.value,
        targetAuroraInt,
        delta * 2
    );

    const hue = (t * 0.05) % 1.0;
    _scratchAuroraColor.setHSL(hue, 1.0, 0.5);
    if (beatFlashIntensity > 0.2) {
        _scratchAuroraColor.setHSL(0.8 + beatFlashIntensity * 0.1, 1.0, 0.6);
    }
    (uAuroraColor.value as any).copy(_scratchAuroraColor);

    let weatherStateStr = 'clear';
    if (weatherState === WeatherState.STORM) weatherStateStr = 'storm';
    else if (weatherState === WeatherState.RAIN) weatherStateStr = 'rain';

    // Foliage materials / batcher LOD run in updateFoliagePhase (game-loop-foliage.ts).
    updateLocalLightHelpers();
    if (cameraRef) {
        profiler.measure('ClusteredLighting', () => {
            globalClusteredLighting.update(cameraRef as THREE.PerspectiveCamera);
        });
        // Lightweight GI: bake a slice of the probe volume against the sky/sun
        // state we just resolved, so the bounce tracks the day cycle. No-op
        // when the volume was never allocated (`low` tier, CI, ?gi=off).
        profiler.measure('IrradianceProbes', () => {
            updateIrradianceProbes((cameraRef as THREE.PerspectiveCamera).position, {
                sky: _cycle.skyTop,
                ground: _cycle.fog,
                sun: sunLightRef?.color,
                sunIntensity: sunLightRef?.intensity ?? 0,
                sunDirection: _scratchNormalizedSunDir,
            });
        });
    }
    return {
        cyclePos,
        isNightNow,
        isDeepNight: isDeepNight(cyclePos),
        weatherStateStr,
        weatherIntensity,
        dayNightBias,
    };
}
