/**
 * Playing on touch without pointer lock (#2027 slice 3). Phones and tablets
 * have no pointer lock, yet the game treats "locked" as "playing": the pause
 * menu opens on `unlock`, closes on `lock`, and `frame.ts` turns the camera
 * only while `isLocked`. When the last device is touch, `controls.lock()` and
 * `unlock()` therefore switch a virtual lock that raises the same events, and
 * `isPlayLocked()` answers "is the player in the game" for either kind.
 *
 * The real lock is requested here too: three's own `lock()` drops the promise,
 * so a refusal (no user gesture, or the document lost focus) surfaced as an
 * unhandled rejection and raised the "Something went wrong" notice.
 */

import type { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { announce } from '../../../ui/announcer.ts';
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

/** Request real pointer lock; on refusal, say how to get back in. */
function requestLock(controls: PointerLockControls, unadjustedMovement = false): void {
    const refused = () => announce('Click or press Enter to resume', 'assertive');
    try {
        // Older browsers return nothing instead of a promise.
        const p: Promise<void> | undefined = controls.domElement?.requestPointerLock({
            unadjustedMovement,
        });
        p?.catch(refused);
    } catch {
        refused();
    }
}

/** Wrap the controls' lock/unlock; returns the function that restores them. */
export function installTouchLock(controls: PointerLockControls): () => void {
    const originalLock = controls.lock;
    const realUnlock = controls.unlock.bind(controls);
    const setVirtual = (on: boolean) => {
        if (_virtual === on) return;
        _virtual = on;
        controls.isLocked = on;
        controls.dispatchEvent({ type: on ? 'lock' : 'unlock' });
    };
    controls.lock = (unadjustedMovement?: boolean) => {
        if (input.lastDevice() === 'touch' && !document.pointerLockElement) setVirtual(true);
        else requestLock(controls, unadjustedMovement);
    };
    controls.unlock = () => {
        if (_virtual) setVirtual(false);
        else realUnlock();
    };
    return () => {
        setVirtual(false);
        controls.lock = originalLock;
        controls.unlock = realUnlock;
    };
}
