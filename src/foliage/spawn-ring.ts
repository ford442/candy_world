import type * as THREE from 'three';
import { addMergedRange } from '../core/batcher/instanced-batcher.ts';

/**
 * Slots for particles whose motion is a function of `uTime` and their spawn
 * data. A burst writes that data once, into plain attributes, and the vertex
 * stage does the rest: nothing to dispatch, so the effect is the same on WebGPU
 * and WebGL2 (docs/webgl-fallback.md, "Storage buffers in materials").
 *
 * When full, a new particle takes the oldest one's slot.
 */
export class SpawnRing {
    private head = 0;

    constructor(
        readonly size: number,
        private readonly attributes: readonly THREE.BufferAttribute[]
    ) {}

    /**
     * Take `count` (at most `size`) consecutive slots and upload them with the
     * next frame. Returns the first; the i-th is `(first + i) % size`. Write
     * all of them before returning to the frame loop.
     */
    claim(count: number): number {
        const first = this.head;
        const unwrapped = Math.min(count, this.size - first);
        for (const attribute of this.attributes) {
            const { itemSize } = attribute;
            if (unwrapped > 0) addMergedRange(attribute, first * itemSize, unwrapped * itemSize);
            if (count > unwrapped) addMergedRange(attribute, 0, (count - unwrapped) * itemSize);
            attribute.needsUpdate = true;
        }
        this.head = (first + count) % this.size;
        return first;
    }
}
