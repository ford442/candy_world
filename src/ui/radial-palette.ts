/**
 * Radial build palette (#2027 slice 3): the DOM for `RadialModel`
 * (`core/input/actions/radial.ts`). Build mode opens it on `build.palette`:
 * LB on a pad, a still long press or the 🎨 button on touch.
 *
 * It is a dialog that pushes the `menu` context, so the game underneath gets
 * nothing while it is open, and a pad drives it with the menu actions it
 * already has (`input/gamepad-menu.ts`): the d-pad walks the slices, A
 * confirms, B goes back. The left stick aims (`menu.aim`). A finger or a
 * mouse taps a slice; a tap outside the ring goes back. Escape goes back too.
 */

import { input } from '../core/input/actions/index.ts';
import { RadialModel, slicePosition, type RadialNode } from '../core/input/actions/radial.ts';
import { trapFocusInside } from '../utils/focus-trap.ts';
import { announce } from './announcer.ts';
import { el } from './kit/dom.ts';
import './radial-palette.css';

export interface RadialPaletteOptions {
    /** Categories, each with its pieces as children. */
    nodes: readonly RadialNode[];
    /** The category and piece selected now, focused when the palette opens. */
    categoryId?: string;
    pieceId?: string;
    onPick: (id: string) => void;
    onClose?: () => void;
}

export interface RadialPalette {
    close(): void;
}

let _open: RadialPalette | null = null;

export function isRadialPaletteOpen(): boolean {
    return _open !== null;
}

/** Open the palette (closing one already open). */
export function openRadialPalette(opts: RadialPaletteOptions): RadialPalette {
    _open?.close();
    const model = new RadialModel(opts.nodes, opts.categoryId);
    const title = el('div', { classes: ['radial-title'], attrs: { id: 'radial-palette-title' } });
    const ring = el('div', { classes: ['radial-ring'] });
    const root = el('div', {
        id: 'radial-palette',
        attrs: {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'radial-palette-title',
        },
        children: [ring, title],
    });
    document.body.appendChild(root);
    const popMenu = input.pushContext('menu');
    let buttons: HTMLButtonElement[] = [];
    let raf = 0;
    let closed = false;

    const render = () => {
        ring.replaceChildren();
        const nodes = model.nodes();
        title.textContent = model.parent()?.label ?? 'Build palette';
        buttons = nodes.map((node, i) => {
            const p = slicePosition(i, nodes.length);
            const btn = el('button', {
                classes: ['radial-slice', node.children ? 'is-category' : 'is-piece'],
                attrs: {
                    type: 'button',
                    'aria-label': node.label,
                    title: node.label,
                    'data-id': node.id,
                },
                style: {
                    transform: `translate(calc(${p.x} * var(--radial-r)), calc(${p.y} * var(--radial-r)))`,
                },
                children: [
                    el('span', {
                        classes: ['radial-icon'],
                        attrs: { 'aria-hidden': 'true' },
                        text: node.icon,
                    }),
                    el('span', { classes: ['radial-label'], text: node.label }),
                ],
            });
            btn.addEventListener('focus', () => model.setFocus(i));
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                act(model.confirm(i, opts.pieceId));
            });
            ring.appendChild(btn);
            return btn;
        });
        focusCurrent();
        announce(`${title.textContent}: ${nodes[model.focus()]?.label ?? 'empty'}`, 'polite');
    };

    const focusCurrent = () => buttons[model.focus()]?.focus({ preventScroll: true });

    const act = (r: ReturnType<RadialModel['confirm']>) => {
        if (r.kind === 'picked') {
            close();
            opts.onPick(r.id);
        } else if (r.kind === 'closed') close();
        else render();
    };

    const releaseTrap = trapFocusInside(root, {
        skipAutoFocus: true,
        onEscape: () => act(model.back()),
    });
    // Outside the ring goes back, but only for a press that started there: the
    // finger whose long press opened the palette lifts over the backdrop too.
    let downOnBackdrop = false;
    root.addEventListener('pointerdown', (e) => {
        downOnBackdrop = e.target === root;
    });
    root.addEventListener('click', (e) => {
        if (e.target === root && downOnBackdrop) act(model.back());
        downOnBackdrop = false;
    });

    // The stick aims while it is pushed; the d-pad and Tab move DOM focus instead.
    const tick = () => {
        if (closed) return;
        const aim = input.get('menu.aim');
        if (aim.pressed && model.aim(aim.axis.x, aim.axis.y)) focusCurrent();
        raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const close = () => {
        if (closed) return;
        closed = true;
        cancelAnimationFrame(raf);
        releaseTrap();
        popMenu();
        root.remove();
        if (_open === handle) _open = null;
        opts.onClose?.();
    };
    const handle: RadialPalette = { close };
    _open = handle;
    render();
    return handle;
}
