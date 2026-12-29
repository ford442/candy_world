/**
 * @file src/systems/dream-map/map-projection.ts
 * @brief World metres ↔ Dream Map pixels (#2248).
 *
 * North is up and is −Z; east is right and is +X. That is the sun's own frame: it rises at +X and
 * stands towards +Z at noon (`core/cycle-lighting.ts`). Renderer- and import-free.
 *
 * Functions that return a point write it to `out`, because the map projects every marker on
 * each redraw.
 */

export interface MapView {
    /** Canvas size, CSS pixels. */
    width: number;
    height: number;
    /** World half-extent the view stays inside, metres. */
    halfExtent: number;
    /** World position at the middle of the canvas. */
    centerX: number;
    centerZ: number;
    pxPerMetre: number;
}

export interface MapPoint {
    x: number;
    y: number;
}

export interface WorldPoint {
    x: number;
    z: number;
}

/** Closest zoom, as a multiple of the whole-world view. */
export const MAX_MAP_ZOOM = 8;

function fitScale(view: MapView): number {
    return Math.min(view.width, view.height) / (view.halfExtent * 2);
}

/** The whole world, centred, as large as the canvas allows. */
export function fitWorldView(width: number, height: number, halfExtent: number): MapView {
    const view = { width, height, halfExtent, centerX: 0, centerZ: 0, pxPerMetre: 1 };
    view.pxPerMetre = fitScale(view);
    return view;
}

export function worldToMap(view: MapView, x: number, z: number, out: MapPoint): MapPoint {
    out.x = view.width / 2 + (x - view.centerX) * view.pxPerMetre;
    out.y = view.height / 2 + (z - view.centerZ) * view.pxPerMetre;
    return out;
}

export function mapToWorld(view: MapView, x: number, y: number, out: WorldPoint): WorldPoint {
    out.x = view.centerX + (x - view.width / 2) / view.pxPerMetre;
    out.z = view.centerZ + (y - view.height / 2) / view.pxPerMetre;
    return out;
}

/** Keep an axis inside the world; centred when the canvas shows all of it. */
function clampCenter(center: number, sizePx: number, view: MapView): number {
    const slack = Math.max(0, view.halfExtent - sizePx / 2 / view.pxPerMetre);
    return Math.max(-slack, Math.min(slack, center));
}

/** Centre the view on a world position, without showing past the world's edge. */
export function centerViewOn(view: MapView, x: number, z: number): void {
    view.centerX = clampCenter(x, view.width, view);
    view.centerZ = clampCenter(z, view.height, view);
}

/** Zoom by `factor`, keeping the world position under canvas point (x, y) where it is. */
export function zoomViewAt(view: MapView, factor: number, x: number, y: number): void {
    const fit = fitScale(view);
    const next = Math.max(fit, Math.min(fit * MAX_MAP_ZOOM, view.pxPerMetre * factor));
    const dx = x - view.width / 2;
    const dy = y - view.height / 2;
    const worldX = view.centerX + dx / view.pxPerMetre;
    const worldZ = view.centerZ + dy / view.pxPerMetre;
    view.pxPerMetre = next;
    centerViewOn(view, worldX - dx / next, worldZ - dy / next);
}
