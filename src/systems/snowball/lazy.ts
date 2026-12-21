/**
 * @file lazy.ts
 * @brief The only snowball code in `app` (#2209): the start-screen button and
 * the per-frame hook. Everything else loads into the `snowball` chunk on the
 * first press of the button, or when the page opens with a `?snow=` link.
 */

import type * as THREE from 'three';

type SnowballModule = typeof import('./index.ts');

let _mod: SnowballModule | null = null;
let _load: Promise<SnowballModule> | null = null;

function load(): Promise<SnowballModule> {
    if (!_load) {
        _load = import('./index.ts').then((m) => (_mod = m));
        _load.catch((err) => {
            console.warn('[snowball] failed to load', err);
            _load = null;
        });
    }
    return _load;
}

/** Adds "⛄ Snowball Fight" under the start screen's mode buttons. */
export function installSnowballEntry(): void {
    const modeSelect = document.getElementById('mode-select');
    if (!modeSelect || document.getElementById('snowball-entry')) return;
    const wrap = document.createElement('div');
    wrap.id = 'snowball-entry';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toggle-button';
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = '⛄ Snowball Fight';
    btn.addEventListener('click', () => void load().then((m) => m.toggleSnowballPanel(btn)));
    wrap.appendChild(btn);
    modeSelect.appendChild(wrap);
    // An invite link opens the panel with its room code filled in.
    if (new URLSearchParams(location.search).has('snow')) {
        void load().then((m) => m.toggleSnowballPanel(btn, true));
    }
}

/** True while a snowball room owns the fire button (throws instead of the blaster). */
export function isSnowballActive(): boolean {
    return _mod?.isSnowballActive() ?? false;
}

/** The `snowball` frame system. A no-op until a room is joined. */
export function updateSnowballSystem(
    dt: number,
    camera: THREE.PerspectiveCamera,
    scene: THREE.Scene | undefined,
    canvas: HTMLElement | undefined
): void {
    if (_mod && scene && canvas) _mod.updateSnowball(dt, camera, scene, canvas);
}
