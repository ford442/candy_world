/**
 * Touch device (#2027 slice 3): pointer events with `pointerType === 'touch'`
 * → raw sources on the layer, the same way `gamepad.ts` feeds it.
 *
 * - The joystick side of the screen (`settings.touch.joystickSide`, left by
 *   default) holds a **floating joystick**: it is centered where the finger
 *   lands and writes `stick:touch` every frame while held, after the same
 *   radial deadzone and response curve as a pad stick.
 * - Any other touch is **drag-look**: its motion becomes `touch:look`
 *   radians. Stick and look work at once; each finger is tracked by its
 *   pointer id, and only the first finger on each role counts.
 * - A short, still touch on the look side is a **tap** (`touch:tap`), and one
 *   held still is a **hold** (`touch:hold`): gameplay binds tap to interact,
 *   build mode binds tap to place and hold to the radial palette.
 *
 * A touch starts only where the layer would route it: while a blocking
 * context (menu, photo, gizmo) is on top, touches are left to the DOM, so
 * menus get their taps exactly as they get their keys.
 *
 * DOM-free core (`TouchDevice`) so tests drive it with plain numbers;
 * `attachTouch()` is the browser wrapper.
 */

import type { ActionLayer } from './action-layer.ts';
import { applyLookCurve, radialDeadzone } from './gamepad.ts';

/** Joystick travel in CSS pixels at full deflection. */
export const STICK_RADIUS_PX = 60;
/** The joystick's own deadzone: a resting thumb wobbles a few pixels. */
export const STICK_DEADZONE = 0.12;
/** Walking response: magnitude^curve, gentler than look (the pad's look curve is 2). */
export const STICK_CURVE = 1.3;
/** Drag-look in radians per CSS pixel at sensitivity 1 (a phone-wide swipe is ~2 rad). */
export const TOUCH_LOOK_RAD_PER_PX = 0.005;
/** A touch that moves less than this and lifts within TAP_MS is a tap. */
export const TAP_SLOP_PX = 12;
export const TAP_MS = 300;
/** A touch held still this long is a hold. */
export const HOLD_MS = 500;

export type TouchRole = 'stick' | 'look';

interface Finger {
    role: TouchRole;
    startX: number;
    startY: number;
    x: number;
    y: number;
    t0: number;
    moved: boolean;
    held: boolean;
}

export interface StickView {
    originX: number;
    originY: number;
    /** Knob offset from the origin in pixels, clamped to the radius. */
    knobX: number;
    knobY: number;
}

export interface TouchDeviceOptions {
    /** Viewport width in CSS pixels, to split the joystick side from the look side. */
    width: () => number;
    now?: () => number;
}

export class TouchDevice {
    private readonly fingers = new Map<number, Finger>();
    private stickId: number | null = null;
    private lookId: number | null = null;
    private readonly width: () => number;
    private readonly now: () => number;
    private readonly _v = { x: 0, y: 0 };

    constructor(
        private readonly layer: ActionLayer,
        opts: TouchDeviceOptions
    ) {
        this.width = opts.width;
        this.now = opts.now ?? (() => globalThis.performance?.now() ?? Date.now());
    }

    /** Would a touch reach the game now? False under a menu, photo mode or the gizmo. */
    accepts(): boolean {
        return this.layer.routes('touch:look', 0) || this.layer.routes('stick:touch', 0);
    }

    /** Any touch at all (a menu tap too): button prompts and the overlay follow it. */
    touched(): void {
        this.layer.setDevice('touch');
    }

    /** A finger landed on the game surface. Returns its role, or null when the game doesn't take it. */
    down(id: number, x: number, y: number, t = this.now()): TouchRole | null {
        this.touched();
        if (this.fingers.has(id) || !this.accepts()) return null;
        const side = this.layer.getSettings().touch.joystickSide;
        const onStickSide = side === 'left' ? x < this.width() / 2 : x >= this.width() / 2;
        let role: TouchRole;
        if (onStickSide && this.stickId === null && this.layer.routes('stick:touch', 0)) {
            role = 'stick';
            this.stickId = id;
        } else {
            role = 'look';
            if (this.lookId === null) this.lookId = id;
        }
        this.fingers.set(id, {
            role,
            startX: x,
            startY: y,
            x,
            y,
            t0: t,
            moved: false,
            held: false,
        });
        return role;
    }

    move(id: number, x: number, y: number): void {
        const f = this.fingers.get(id);
        if (!f) return;
        const dx = x - f.x;
        const dy = y - f.y;
        f.x = x;
        f.y = y;
        if (!f.moved && Math.hypot(x - f.startX, y - f.startY) > TAP_SLOP_PX) f.moved = true;
        if (f.role === 'look' && id === this.lookId && (dx !== 0 || dy !== 0)) {
            // Look axis: +x turns right, +y looks up. The layer applies sensitivity and invert Y.
            this.layer.addAnalog(
                'touch:look',
                dx * TOUCH_LOOK_RAD_PER_PX,
                -dy * TOUCH_LOOK_RAD_PER_PX,
                'touch'
            );
        }
    }

    up(id: number, t = this.now()): void {
        const f = this.fingers.get(id);
        if (!f) return;
        this.end(id, f);
        if (f.role === 'look' && !f.moved && !f.held && t - f.t0 <= TAP_MS) {
            // Down and up before the sample: the layer's tap flag still delivers one frame.
            this.layer.press('touch:tap', 0, 'touch');
            this.layer.release('touch:tap');
        }
    }

    /** The browser took the touch (a scroll, a system gesture): no tap. */
    cancel(id: number): void {
        const f = this.fingers.get(id);
        if (f) this.end(id, f);
    }

    private end(id: number, f: Finger): void {
        this.fingers.delete(id);
        if (f.held) this.layer.release('touch:hold');
        if (id === this.stickId) this.stickId = null;
        if (id === this.lookId) {
            this.lookId = null;
            // A second look finger takes over, so lifting the first doesn't stop the look.
            for (const [other, g] of this.fingers) {
                if (g.role === 'look') {
                    this.lookId = other;
                    break;
                }
            }
        }
    }

    /** Every frame, before the sample: the held joystick and long presses. */
    poll(now = this.now()): void {
        const stick = this.stickVector();
        if (stick && (stick.x !== 0 || stick.y !== 0)) {
            this.layer.addAnalog('stick:touch', stick.x, stick.y, 'touch');
        }
        for (const f of this.fingers.values()) {
            if (f.role !== 'look' || f.moved || f.held || now - f.t0 < HOLD_MS) continue;
            if (!this.layer.routes('touch:hold', 0)) continue;
            f.held = true;
            this.layer.press('touch:hold', 0, 'touch');
        }
    }

    /** The joystick's value this frame (up is +y), or null when no finger holds it. */
    stickVector(): { x: number; y: number } | null {
        const f = this.stickId === null ? undefined : this.fingers.get(this.stickId);
        if (!f) return null;
        const v = radialDeadzone(
            (f.x - f.startX) / STICK_RADIUS_PX,
            -(f.y - f.startY) / STICK_RADIUS_PX,
            STICK_DEADZONE,
            this._v
        );
        return applyLookCurve(v, STICK_CURVE);
    }

    /** Where to draw the joystick, or null when it isn't held. */
    stickView(): StickView | null {
        const f = this.stickId === null ? undefined : this.fingers.get(this.stickId);
        if (!f) return null;
        let kx = f.x - f.startX;
        let ky = f.y - f.startY;
        const len = Math.hypot(kx, ky);
        if (len > STICK_RADIUS_PX) {
            kx = (kx / len) * STICK_RADIUS_PX;
            ky = (ky / len) * STICK_RADIUS_PX;
        }
        return { originX: f.startX, originY: f.startY, knobX: kx, knobY: ky };
    }

    /** Fingers on the game surface. */
    activeCount(): number {
        return this.fingers.size;
    }

    /** Blur, a hidden tab, a context that blocks: every finger lets go, with no tap. */
    releaseAll(): void {
        for (const id of [...this.fingers.keys()]) this.cancel(id);
    }
}

/** What the browser wrapper treats as the game surface (the canvas, the body, the overlay's look pad). */
export type SurfaceTest = (target: EventTarget | null) => boolean;

/**
 * The browser's touch device: listens on the document for touch pointers that
 * land on the game surface. Returns the device; call `detach` on teardown.
 */
export function attachTouch(
    layer: ActionLayer,
    isSurface: SurfaceTest,
    doc: Document = document
): { device: TouchDevice; detach: () => void } {
    const win = doc.defaultView ?? window;
    const device = new TouchDevice(layer, { width: () => win.innerWidth });
    const canvas = doc.querySelector('canvas');
    // The browser must not scroll or zoom the page under a drag.
    if (canvas) canvas.style.touchAction = 'none';

    const isTouch = (e: PointerEvent) => e.pointerType === 'touch';
    const onAnyDown = (e: PointerEvent) => {
        // Capture phase: a tap on the start button is still a touch (virtual lock, prompts).
        if (isTouch(e)) device.touched();
    };
    const onDown = (e: PointerEvent) => {
        if (!isTouch(e) || !isSurface(e.target)) return;
        if (device.down(e.pointerId, e.clientX, e.clientY) === null) return;
        e.preventDefault();
        const el = e.target as Element | null;
        try {
            el?.setPointerCapture?.(e.pointerId);
        } catch {
            // Not capturable (the pointer already lifted): moves still arrive on the document.
        }
    };
    const onMove = (e: PointerEvent) => {
        if (isTouch(e)) device.move(e.pointerId, e.clientX, e.clientY);
    };
    const onUp = (e: PointerEvent) => {
        if (isTouch(e)) device.up(e.pointerId);
    };
    const onCancel = (e: PointerEvent) => {
        if (isTouch(e)) device.cancel(e.pointerId);
    };
    const onBlur = () => device.releaseAll();
    const onVisibility = () => {
        if (doc.hidden) device.releaseAll();
    };

    doc.addEventListener('pointerdown', onAnyDown, { capture: true });
    doc.addEventListener('pointerdown', onDown, { passive: false });
    doc.addEventListener('pointermove', onMove);
    doc.addEventListener('pointerup', onUp);
    doc.addEventListener('pointercancel', onCancel);
    win.addEventListener('blur', onBlur);
    doc.addEventListener('visibilitychange', onVisibility);

    return {
        device,
        detach: () => {
            doc.removeEventListener('pointerdown', onAnyDown, { capture: true });
            doc.removeEventListener('pointerdown', onDown);
            doc.removeEventListener('pointermove', onMove);
            doc.removeEventListener('pointerup', onUp);
            doc.removeEventListener('pointercancel', onCancel);
            win.removeEventListener('blur', onBlur);
            doc.removeEventListener('visibilitychange', onVisibility);
            device.releaseAll();
        },
    };
}
