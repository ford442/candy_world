import {
    color,
    float,
    fwidth,
    length,
    vec3,
    Fn,
    dot,
    max,
    mx_noise_float,
    positionWorld,
    positionLocal,
    normalWorld,
    normalLocal,
    cameraPosition,
    cameraViewMatrix,
    sin,
    mix,
    abs,
    normalize,
    smoothstep,
    transformNormalByViewMatrix,
} from 'three/tsl';
import { uTime, uAudioHigh } from './shared-resources.ts';
import type { ColorLike, FloatNode, Vec3Node } from './tsl-types.ts';

export const triplanarNoise = Fn(([pos, scale]: [Vec3Node, FloatNode]) => {
    const p = pos.mul(scale);
    const n = abs(normalWorld);

    const noiseX = mx_noise_float(vec3(p.y, p.z, 0.0));
    const noiseY = mx_noise_float(vec3(p.x, p.z, 0.0));
    const noiseZ = mx_noise_float(vec3(p.x, p.y, 0.0));

    const blend = n.div(n.x.add(n.y).add(n.z));
    return noiseX.mul(blend.x).add(noiseY.mul(blend.y)).add(noiseZ.mul(blend.z));
});

/**
 * 1 where a pixel resolves the noise at `pos * scale`, falling to 0 as a noise
 * cell shrinks below a pixel. Undersampled bump renders as flickering static:
 * a stall frosted at 60 cells/m is pure noise from 20 m away. Fragment only.
 */
export const noiseFootprintFade = Fn(([pos, scale]: [Vec3Node, FloatNode]) => {
    const cellsPerPixel = length(fwidth(pos.mul(scale)));
    return float(1.0).sub(smoothstep(0.25, 1.0, cellsPerPixel));
});

/**
 * Bump `normal` (world space) by a noise gradient. Returns a *view-space* normal,
 * which is what Three expects in `material.normalNode`: handing it a world-space
 * one turns the lighting with the camera, so faces toward the viewer go black
 * once the camera looks away from -Z. For world-space shading of the same
 * surface read `normalWorld`, which already includes the material's bump.
 */
export const perturbNormal = Fn(
    ([pos, normal, scale, strength]: [Vec3Node, Vec3Node, FloatNode, FloatNode]) => {
        const eps = float(0.01);
        const s = scale;

        const n0 = mx_noise_float(pos.mul(s));
        const nX = mx_noise_float(pos.add(vec3(eps, 0.0, 0.0)).mul(s));
        const nY = mx_noise_float(pos.add(vec3(0.0, eps, 0.0)).mul(s));
        const nZ = mx_noise_float(pos.add(vec3(0.0, 0.0, eps)).mul(s));

        const dx = nX.sub(n0).div(eps);
        const dy = nY.sub(n0).div(eps);
        const dz = nZ.sub(n0).div(eps);

        const noiseGrad = vec3(dx, dy, dz);
        const perturbed = normalize(
            normal.sub(noiseGrad.mul(strength).mul(noiseFootprintFade(pos, s)))
        );
        return transformNormalByViewMatrix(perturbed, cameraViewMatrix);
    }
);

export const createRimLight = Fn(
    ([colorNode, intensity, power, normalNode]: [
        ColorLike,
        FloatNode,
        FloatNode,
        Vec3Node | null,
    ]) => {
        const viewDir = normalize(cameraPosition.sub(positionWorld));
        const N = normalNode || normalWorld;

        const NdotV = abs(dot(N, viewDir));
        const rim = float(1.0).sub(NdotV).pow(power);
        return (colorNode as Vec3Node).mul(rim).mul(intensity);
    }
);

export const createJuicyRimLight = Fn(
    ([baseColor, intensity, power, normalNode]: [
        ColorLike,
        FloatNode,
        FloatNode,
        Vec3Node | null,
    ]) => {
        const viewDir = normalize(cameraPosition.sub(positionWorld));
        const N = normalNode || normalWorld;
        const NdotV = abs(dot(N, viewDir));
        const rim = float(1.0).sub(NdotV).pow(power);

        const pulse = sin(uTime.mul(3.0)).mul(0.2).add(0.8);
        const audioBoost = uAudioHigh.mul(2.0);

        const magicColor = color(0x00ffff);
        const colorMix = rim.mul(0.5).add(audioBoost.mul(0.2)).min(1.0);
        const finalColor = mix(baseColor as Vec3Node, magicColor, colorMix);

        const finalIntensity = intensity.mul(pulse).add(audioBoost);

        return finalColor.mul(rim).mul(finalIntensity);
    }
);

export const createSugarSparkle = Fn(
    ([normalNode, scale, density, intensity]: [
        Vec3Node | null,
        FloatNode,
        FloatNode,
        FloatNode,
    ]) => {
        const viewDir = normalize(cameraPosition.sub(positionWorld));

        const noiseCoord = positionLocal.mul(scale).add(viewDir.mul(2.0));

        const noiseVal = mx_noise_float(noiseCoord);

        const threshold = float(1.0).sub(density);

        const sparkle = smoothstep(threshold, float(1.0), noiseVal);

        const audioBoost = uAudioHigh.mul(3.0).add(1.0);

        const effectiveNormal = normalNode ?? normalLocal;
        const NdotV = abs(dot(effectiveNormal, viewDir));
        const fresnel = float(1.0).sub(NdotV).pow(2.0).add(0.5);

        return sparkle.mul(intensity).mul(audioBoost).mul(fresnel);
    }
);

export const addRimLight = Fn(([baseColorNode, normalNode]: [ColorLike, Vec3Node | null]) => {
    return (baseColorNode as Vec3Node).add(
        createRimLight(color(0xffffff), float(0.5), float(3.0), normalNode)
    );
});

export const colorFromNote = Fn(([noteIndex]: [FloatNode]) => {
    const angle = noteIndex.div(12.0).mul(6.28318);

    const r = sin(angle).mul(0.5).add(0.5);
    const g = sin(angle.add(2.0944)).mul(0.5).add(0.5);
    const b = sin(angle.add(4.1888)).mul(0.5).add(0.5);

    return vec3(r, g, b);
});
