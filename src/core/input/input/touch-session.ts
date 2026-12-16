/**
 * Playing on touch without pointer lock (#2027 slice 3). Phones and tablets
 * have no pointer lock, yet the game treats "locked" as "playing": the pause
 * menu opens on `unlock`, closes on `lock`, and `frame.ts` turns the camera
 * only while `isLocked`. When the last device is touch, `controls.lock()` and
 * `unlock()` therefore switch a virtual lock that raises the same events, and
 * `isPlayLocked()` answers "is the player in the game" for either kind.
 */

import type { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { input } from '../actions/index.ts';

let _virtual = false;

/** The player is in the game: real pointer lock, or the touch session's virtual one. */
export function isPlayLocked(): boolean {
    if (_virtual) return true;
    return typeof document !== 'undefined' && document.pointerLockElement !== null;
}

/** True while the touch session holds a virtual lock. */
export function isVirtualLock(): boolean {
    return _virtual;
}

/** Wrap the controls' lock/unlock; returns the function that restores them. */
export function installTouchLock(controls: PointerLockControls): () => void {
    const realLock = controls.lock.bind(controls);
    const realUnlock = controls.unlock.bind(controls);
    const setVirtual = (on: boolean) => {
        if (_virtual === on) return;
        _virtual = on;
        controls.isLocked = on;
        controls.dispatchEvent({ type: on ? 'lock' : 'unlock' });
    };
    controls.lock = (unadjustedMovement?: boolean) => {
        if (input.lastDevice() === 'touch' && !document.pointerLockElement) setVirtual(true);
        else realLock(unadjustedMovement);
    };
    controls.unlock = () => {
        if (_virtual) setVirtual(false);
        else realUnlock();
    };
    return () => {
        setVirtual(false);
        controls.lock = realLock;
        controls.unlock = realUnlock;
    };
}
