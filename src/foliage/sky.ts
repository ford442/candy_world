// src/foliage/sky.ts

import * as THREE from 'three';
import {
    cameraWorldMatrix,
    color,
    mix,
    positionView,
    float,
    uniform,
    smoothstep,
    fog,
    rangeFogFactor,
    vec4,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import { SkyUniforms, skyNoteColorNode } from '../systems/biome-uniforms.ts';
import { uAudioLow, uAudioHigh } from './material-core.ts';

// Export uniforms so main.js and weather.js can drive them
export const uSkyTopColor = uniform(color(0x7ec8e3));
export const uSkyBottomColor = uniform(color(0xffc5d3));
export const uHorizonColor = uniform(color(0xffe5cc));
/** What distant ground fades into, and the sky at and below the horizon. */
export const uFogColor = uniform(color(0xffc5d3));
export const uAtmosphereIntensity = uniform(0.3);

export const uSkyDarkness = uniform(0.0); // 0.0 = Normal, 1.0 = moonless night

/**
 * How much of the sky and fog a full `uSkyDarkness` takes away. The palette is
 * already dark at night, so this only separates a moonless night from a bright
 * one; it used to be 1, which multiplied the night palette down to black.
 */
export const NIGHT_DIM = 0.35;

// --- NEW: Twilight Uniform for Plant Bioluminescence ---
// 0.0 = Day (No Glow), 1.0 = Night/Twilight (Full Glow)
export const uTwilight = uniform(0.0);
// -------------------------------------------------------

// --- Crescendo Fog (Audio Reactive Volumetric Fog) ---
export const uCrescendoFogDensity = uniform(0.0); // 0.0 = clear, 1.0 = dense
/** Base fog near — synced from atmosphere-fog + weather each frame. */
export const uFogNear = uniform(20.0);
/** Base fog far — synced from atmosphere-fog + weather each frame. */
export const uFogFar = uniform(100.0);

/** Up component of the direction from the camera to this fragment: 0 at the horizon. */
const viewHeight = (): Node<'float'> =>
    cameraWorldMatrix.mul(vec4(positionView, 0)).xyz.normalize().y as Node<'float'>;

/**
 * The cycle's sky towards `height`: fog at the horizon and below, then the
 * horizon band, the lower sky and the zenith.
 */
function skyGradient(height: Node<'float'>): Node<'vec3'> {
    const band = mix(uFogColor, uHorizonColor, smoothstep(0.0, 0.24, height));
    const low = mix(band, uSkyBottomColor, smoothstep(0.12, 0.45, height));
    const gradient = mix(low, uSkyTopColor, smoothstep(0.3, 0.85, height));
    // Atmosphere: the horizon colour spreads up the sky at dawn, at dusk and in
    // rain, and breathes with the kick.
    const haze = smoothstep(0.0, 0.22, height)
        .mul(float(1.0).sub(smoothstep(0.22, 0.55, height)))
        .mul(uAtmosphereIntensity)
        .mul(uAudioLow.mul(0.3).add(1.0));
    return mix(gradient, uHorizonColor, haze.clamp(0.0, 1.0).mul(0.6)) as Node<'vec3'>;
}

const nightDim = () => float(1.0).sub(uSkyDarkness.mul(NIGHT_DIM));

/**
 * Fog that takes the sky's colour behind each fragment, so what is out of sight
 * melts into the sky dome instead of standing against it as a cut-out.
 */
export function createCrescendoFogNode() {
    // Dense fog parameters (computed dynamically from the base uniform values)
    const denseNear = uFogNear.mul(0.2);
    const denseFar = uFogFar.mul(0.3);

    // Interpolate near and far distances based on audio-driven density
    const currentNear = mix(uFogNear, denseNear, uCrescendoFogDensity);
    const currentFar = mix(uFogFar, denseFar, uCrescendoFogDensity);

    return fog(skyGradient(viewHeight()).mul(nightDim()), rangeFogFactor(currentNear, currentFar));
}
// -------------------------------------------------------

export function createSky(): THREE.Mesh {
    const skyGeo = new THREE.SphereGeometry(1000, 32, 24); 

    const height = viewHeight();
    const heightFactor = height.max(0.0).pow(0.6);
    const skyColor = skyGradient(height);

    // 🎨 PALETTE: Color Shift (Neon/Magic) on High Energy
    // Shift sky colors towards neon magenta/cyan on high hats / cymbals
    const colorCyan = color(0x00FFFF);
    const colorMagenta = color(0xFF00FF);

    // Mix magic color based on height: lower is magenta, higher is cyan
    const magicMix = mix(colorMagenta, colorCyan, heightFactor);

    // Apply shift based on high frequency energy
    const colorShiftFactor = smoothstep(0.3, 1.0, uAudioHigh).pow(float(1.5)).mul(0.4);
    const reactiveSkyColor = mix(skyColor, magicMix, colorShiftFactor);

    const finalColor = reactiveSkyColor.mul(nightDim());

    // Moon Dance: blend in note colour at night (SkyUniforms.intensity = 0 during day)
    const skyWithNote = mix(finalColor, skyNoteColorNode, SkyUniforms.intensity);

    const skyMat = new MeshBasicNodeMaterial();
    skyMat.colorNode = skyWithNote;
    skyMat.side = THREE.BackSide;
    // The dome is far past the fog's end; fogged, it is one flat colour. It already
    // is the fog colour at the horizon (skyGradient).
    skyMat.fog = false;

    const sky = new THREE.Mesh(skyGeo, skyMat);
    return sky;
}
