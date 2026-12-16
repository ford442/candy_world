/**
 * Touch overlay (#2027 slice 3): draws the floating joystick where the thumb
 * landed, and adds a pause button and, in build mode, a palette button. The
 * input itself is `core/input/actions/touch.ts`; this only shows it and
 * presses `ui:` sources, like the HUD D-pad.
 *
 * Shown while touch is the last device (`body.touch-input`, set by
 * `initInput()`), hidden under menus, photo mode and the gizmo.
 */

import { input } from '../core/input/actions/index.ts';
import type { TouchDevice } from '../core/input/actions/touch.ts';
import { STICK_RADIUS_PX } from '../core/input/actions/touch.ts';
import { el } from './kit/dom.ts';
import './touch-controls.css';

export interface TouchControls {
    update(): void;
    dispose(): void;
}

/** A button that holds its `ui:` source while a finger is on it. */
function holdButton(label: string, icon: string, source: string, cls: string): HTMLButtonElement {
    const btn = el('button', {
        classes: ['touch-btn', cls],
        attrs: { type: 'button', 'aria-label': label, title: label },
        text: icon,
    });
    const release = () => {
        btn.classList.remove('is-down');
        input.release(source);
    };
    btn.addEventListener('pointerdown', (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        btn.setPointerCapture(e.pointerId);
        btn.classList.add('is-down');
        input.press(source, 0, e.pointerType === 'touch' ? 'touch' : 'kbm');
    });
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    return btn;
}

export function mountTouchControls(device: TouchDevice): TouchControls {
    const knob = el('div', { classes: ['touch-stick-knob'] });
    const stick = el('div', {
        classes: ['touch-stick'],
        attrs: { 'aria-hidden': 'true' },
        style: { width: `${STICK_RADIUS_PX * 2}px`, height: `${STICK_RADIUS_PX * 2}px` },
        children: [knob],
    });
    const pause = holdButton('Pause', '⏸', 'ui:pause', 'touch-btn-pause');
    const palette = holdButton('Build palette', '🎨', 'ui:palette', 'touch-btn-palette');
    const root = el('div', {
        id: 'touch-controls',
        attrs: { role: 'group', 'aria-label': 'Touch controls' },
        children: [stick, pause, palette],
    });
    document.body.appendChild(root);

    let lastKey = '';
    const update = () => {
        const top = input.topContext();
        const blocked = top === 'menu' || top === 'photo' || top === 'gizmo';
        const side = input.getSettings().touch.joystickSide;
        const key = `${blocked}|${top === 'build'}|${side}`;
        if (key !== lastKey) {
            lastKey = key;
            root.classList.toggle('is-blocked', blocked);
            root.classList.toggle('is-build', top === 'build');
            root.dataset.side = side;
        }
        const view = device.stickView();
        if (!view || blocked) {
            stick.classList.remove('is-active');
            return;
        }
        stick.classList.add('is-active');
        stick.style.transform = `translate(${view.originX - STICK_RADIUS_PX}px, ${view.originY - STICK_RADIUS_PX}px)`;
        knob.style.transform = `translate(${view.knobX}px, ${view.knobY}px)`;
    };
    update();

    return {
        update,
        dispose: () => {
            input.release('ui:pause');
            input.release('ui:palette');
            root.remove();
        },
    };
}
