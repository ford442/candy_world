/**
 * @file snow-material.ts
 * @brief Glossy candy snow (#2214): white clearcoat, a cool rim so it reads
 * against the night, and fine sugar glints that shift as the ball turns.
 */

import {
    cameraPosition,
    color,
    mx_noise_float,
    normalWorld,
    normalize,
    positionGeometry,
    positionWorld,
    smoothstep,
} from 'three/tsl';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';

/** Tinted per instance through `instanceColor`. `sparkle` adds the glints. */
export function createCandySnowMaterial(sparkle: boolean): MeshPhysicalNodeMaterial {
    const mat = new MeshPhysicalNodeMaterial({
        roughness: 0.35,
        metalness: 0,
        clearcoat: 1,
        clearcoatRoughness: 0.12,
        sheen: 1,
        sheenRoughness: 0.4,
    });
    mat.colorNode = color(0xffffff);
    const view = normalize(cameraPosition.sub(positionWorld));
    const rim = normalWorld.dot(view).clamp(0, 1).oneMinus().pow(3);
    const glow = color(0xb8d8ff).mul(rim.mul(0.45).add(0.1));
    if (sparkle) {
        // On the ball's own surface, nudged by the view: glints travel, not swim.
        const grain = mx_noise_float(positionGeometry.mul(62).add(view.mul(2.5)));
        mat.emissiveNode = glow.add(color(0xfff4fb).mul(smoothstep(0.5, 0.75, grain).mul(0.9)));
    } else {
        mat.emissiveNode = glow;
    }
    return mat;
}
