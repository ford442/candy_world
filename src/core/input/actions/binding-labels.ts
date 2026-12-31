/**
 * What the player reads: action names, key and button names, `formatSource()`.
 *
 * Only the rebinding UI needs these, so they ship in the lazy `accessibility-ui`
 * chunk (`vite.config.js`) and `index.ts` does not re-export them: a static import
 * from boot code would pull that whole chunk into the first download.
 */

import { splitSource, type PadStyle } from './bindings.ts';
import type { ActionId, Binding, Modifiers } from './types.ts';

/** Human labels for the rebinding UI and announcements. */
export const ACTION_LABELS: Partial<Record<ActionId, string>> = {
    jump: 'Jump',
    sprint: 'Sprint',
    sneak: 'Sneak',
    dash: 'Dash',
    dodge: 'Dodge roll',
    mine: 'Jitter mine',
    phase: 'Phase shift',
    clap: 'Clap',
    strike: 'Chord strike',
    dance: 'Dance',
    grenade: 'Glitch grenade',
    interact: 'Interact',
    fire: 'Fire / interact',
    'build.toggle': 'Build mode',
    'photo.toggle': 'Photo mode',
    jukebox: 'Jukebox',
    daynight: 'Day / night',
    mute: 'Mute',
    'volume.up': 'Volume up',
    'volume.down': 'Volume down',
    'music.upload': 'Upload music',
    log: 'Discovery log',
    'build.place': 'Build: place / use tool',
    'build.remove': 'Build: remove',
    'build.rotate': 'Build: rotate',
    'build.grab': 'Build: move piece',
    'build.gizmo': 'Build: gizmo',
    'build.snap': 'Build: grid snap',
    'build.select.add': 'Build: add to selection',
    'build.scale': 'Build: scale',
    'build.piece': 'Build: next piece',
    'build.palette': 'Build: piece palette',
    'build.category': 'Build: next category',
    'build.paint': 'Build: next paint',
    'build.recenter': 'Build: recenter cursor',
    'build.cancel': 'Build: cancel',
    'build.tool.1': 'Build: place tool',
    'build.tool.2': 'Build: select tool',
    'build.tool.3': 'Build: paint tool',
    'build.tool.4': 'Build: remove tool',
    undo: 'Undo',
    redo: 'Redo',
    'gizmo.translate': 'Gizmo: move',
    'gizmo.rotate': 'Gizmo: rotate',
    'gizmo.scale': 'Gizmo: scale',
    'gizmo.done': 'Gizmo: done',
    pause: 'Pause / resume',
    'menu.confirm': 'Menu: select',
    'menu.back': 'Menu: back',
    'menu.next': 'Menu: next',
    'menu.prev': 'Menu: previous',
    'composer.pitch': 'Composer: pitch up',
    'composer.audition': 'Composer: audition',
    'composer.save': 'Composer: save',
};

const MOVE_LABELS: Record<string, string> = {
    'y:1': 'Move forward',
    'y:-1': 'Move back',
    'x:-1': 'Move left',
    'x:1': 'Move right',
};

/** Label for one binding row: movement rows name their direction. */
export function bindingLabel(b: Binding): string {
    if (b.action === 'move' && b.axis) {
        return MOVE_LABELS[`${b.axis}:${b.scale ?? 1}`] ?? 'Move';
    }
    const base = ACTION_LABELS[b.action] ?? b.action;
    return (b.scale ?? 1) < 0 ? `${base} (reverse)` : base;
}

const KEY_NAMES: Record<string, string> = {
    Space: 'Space',
    ShiftLeft: 'Left Shift',
    ShiftRight: 'Right Shift',
    ControlLeft: 'Left Ctrl',
    ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt',
    AltRight: 'Right Alt',
    Equal: '=',
    Minus: '-',
    NumpadAdd: 'Num +',
    NumpadSubtract: 'Num -',
    BracketLeft: '[',
    BracketRight: ']',
    Backquote: '`',
    Enter: 'Enter',
    NumpadEnter: 'Num Enter',
};

const MOUSE_NAMES = ['Left click', 'Middle click', 'Right click', 'Mouse 4', 'Mouse 5'];

const PAD_NAMES: Record<PadStyle, Record<string, string>> = {
    xbox: {
        a: 'A',
        b: 'B',
        x: 'X',
        y: 'Y',
        lb: 'LB',
        rb: 'RB',
        lt: 'LT',
        rt: 'RT',
        back: 'View',
        start: 'Menu',
        ls: 'Left stick click',
        rs: 'Right stick click',
        home: 'Guide',
    },
    playstation: {
        a: 'Cross',
        b: 'Circle',
        x: 'Square',
        y: 'Triangle',
        lb: 'L1',
        rb: 'R1',
        lt: 'L2',
        rt: 'R2',
        back: 'Create',
        start: 'Options',
        ls: 'L3',
        rs: 'R3',
        home: 'PS',
    },
};

/** `Ctrl+Shift+Z`, `Left click`, `Wheel up`, `View+LB`: what a button prompt shows. */
export function formatSource(source: string, mods?: Modifiers, style: PadStyle = 'xbox'): string {
    const [kind, rest] = splitSource(source);
    if (source === 'stick:touch') return 'Touch joystick';
    if (kind === 'touch') return `Touch ${rest}`;
    if (kind === 'pad' || kind === 'stick') {
        const names = PAD_NAMES[style];
        const name =
            kind === 'stick'
                ? `${rest === 'left' ? 'Left' : 'Right'} stick`
                : (names[rest] ?? `D-pad ${rest}`);
        return mods?.ctrl ? `${names.back}+${name}` : name;
    }
    let name: string;
    if (kind === 'key') {
        name = KEY_NAMES[rest] ?? rest.replace(/^(Key|Digit|Arrow)/, '');
        if (rest.startsWith('Arrow')) name = `${name} arrow`;
    } else if (kind === 'mouse') {
        name = rest === 'move' ? 'Mouse' : (MOUSE_NAMES[Number(rest)] ?? `Mouse ${rest}`);
    } else if (kind === 'wheel') {
        name = rest === 'up' ? 'Wheel up' : 'Wheel down';
    } else {
        name = rest;
    }
    const prefix = `${mods?.ctrl ? 'Ctrl+' : ''}${mods?.alt ? 'Alt+' : ''}${mods?.shift ? 'Shift+' : ''}`;
    return prefix + name;
}
