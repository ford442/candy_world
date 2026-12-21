/**
 * @file registry.ts
 * @brief The one live snowball session, and who wants to hear when it changes.
 */

import type * as THREE from 'three';
import { SnowballSession, type SnowballJoin } from './session.ts';

let _session: SnowballSession | null = null;
const _listeners = new Set<() => void>();

export function getSnowballSession(): SnowballSession | null {
    return _session;
}

/** Join a room (leaving any current one). */
export function startSnowball(join: SnowballJoin): SnowballSession {
    _session?.dispose();
    _session = new SnowballSession(join);
    _session.onChange(() => emit());
    emit();
    return _session;
}

export function leaveSnowball(): void {
    if (!_session) return;
    const s = _session;
    _session = null;
    s.dispose();
    emit();
}

/** Panel subscribes to session changes (join, leave, connection state). */
export function onSnowballChange(fn: () => void): () => void {
    _listeners.add(fn);
    return () => _listeners.delete(fn);
}

function emit(): void {
    for (const fn of _listeners) fn();
}

export function isSnowballActive(): boolean {
    return _session?.ownsFire ?? false;
}

export function updateSnowball(
    dt: number,
    camera: THREE.PerspectiveCamera,
    scene: THREE.Scene,
    canvas: HTMLElement
): void {
    _session?.update(dt, camera, scene, canvas);
}
