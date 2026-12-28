/**
 * How often the sun's shadow maps redraw.
 *
 * Three reads two flags on the `LightShadow` itself (`ShadowNode.updateBefore`):
 * `autoUpdate` (every frame) and `needsUpdate` (once, then cleared). The same
 * names on `shadow.map`, the render target, are ignored.
 *
 * Foliage sways and characters move, so a map is never frozen: it redraws every
 * Nth frame. A skipped frame keeps the map *and* its matrix (Three updates both
 * together), so a stale shadow is late rather than misplaced. The interval is 1
 * unless the quality governor raises it.
 *
 * Leaf module (no imports): it lives in the `render-runtime` chunk.
 */

export interface RefreshableShadow {
    autoUpdate: boolean;
    needsUpdate: boolean;
}

let interval = 1;
let frame = 0;

export function setShadowRefreshInterval(frames: number): void {
    interval = frames >= 1 ? Math.floor(frames) : 1;
}

export function getShadowRefreshInterval(): number {
    return interval;
}

/** Call once per frame, before setting any shadow's flags. */
export function advanceShadowFrame(): void {
    frame = (frame + 1) % 0x40000000;
}

/**
 * Flag `shadow` for this frame. `offset` staggers maps that share an interval,
 * so they do not all redraw on the same frame.
 */
export function applyShadowRefresh(shadow: RefreshableShadow, every: number, offset = 0): void {
    if (every <= 1) {
        shadow.autoUpdate = true;
        return;
    }
    shadow.autoUpdate = false;
    shadow.needsUpdate = (frame + offset) % every === 0;
}

/**
 * Cascades: the near one (index 0) follows every frame, the far ones, which
 * cover more world per texel, take turns at the current interval.
 */
export function applyCascadeRefresh(lights: ReadonlyArray<{ shadow?: RefreshableShadow }>): void {
    for (let i = 0; i < lights.length; i++) {
        const shadow = lights[i].shadow;
        if (shadow) applyShadowRefresh(shadow, i === 0 ? 1 : interval, i);
    }
}
