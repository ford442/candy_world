/**
 * @file src/audio/garden/tuner-ui.ts
 * @brief The figure tuner: a small accessible dialog over one planted garden instrument
 * (Music Garden slice C, docs/MUSIC_GARDEN.md).
 *
 * One row per field of the instrument (`tuner.ts`): a number is a pair of lower/raise buttons with
 * the value spoken beside them ("Note: E4 (degree 3)"), a choice is a select. Save writes the
 * working copy to the plant (one undoable edit, supplied by `index.ts` as `onSave`), Reset goes
 * back to the figure the plant's id rolled.
 *
 * Keyboard: Tab walks the controls, the arrows change the focused number row (Left/Down lower,
 * Right/Up raise), Enter saves, Escape closes. The dialog holds the `menu` input context, so a pad's
 * d-pad walks the controls and A presses one. Touch and mouse use the buttons.
 *
 * The dialog edits a draft and never touches the world itself. Plain DOM through the Candy UI Kit;
 * the look is in `tuner.css`, imported by `index.ts` so this module stays importable from Node tests.
 */

import { input } from '../../core/input/actions/index.ts';
import { createPanel, el } from '../../ui/kit/index.ts';
import { trapFocusInside } from '../../utils/focus-trap.ts';
import type { GardenFloraType } from '../../world/document/garden-flora.ts';
import type { NoteName } from '../generative/scales.ts';
import {
    TUNER_FIELDS,
    TUNER_TITLE,
    describeValue,
    sameValues,
    type TunerField,
    type TunerValue,
    type TunerValues,
} from './tuner.ts';

export const TUNER_ID = 'garden-tuner';

export interface TunerSaveResult {
    ok: boolean;
    message: string;
}

export interface TunerDialogOptions {
    type: GardenFloraType;
    /** The figure the plant plays now. */
    values: TunerValues;
    /** The figure the plant's id rolled: what Reset goes back to. */
    rolled: TunerValues;
    /** The key the garden plays in, for naming notes. */
    key: { root: NoteName; scale: readonly number[] };
    /** "G lydian", for the heading. */
    keyLabel: string;
    /** Why this world can't be edited from here (a view-only shared world), or null. */
    readOnly: string | null;
    onSave(values: TunerValues): TunerSaveResult;
    /** Undo / redo the last tune of this plant; the plant's figure after it, or null. */
    undo(): TunerValues | null;
    redo(): TunerValues | null;
    canUndo(): boolean;
    canRedo(): boolean;
    /** Called once the dialog has closed (focus is already back). */
    onClose?(): void;
    announce?(message: string): void;
}

export interface TunerDialog {
    readonly root: HTMLElement;
    open(): void;
    close(): void;
    isOpen(): boolean;
    destroy(): void;
    /** The working copy. */
    draft(): TunerValues;
    dirty(): boolean;
    /** The plant's saved figure changed (a peer's edit, an undo elsewhere): follow it if nothing is pending. */
    syncSaved(values: TunerValues): void;
    /** Set one field of the draft (the controls call this; tests and the pad can too). */
    setField(key: string, value: TunerValue): void;
    /** Move a number field by `delta` (clamped). */
    nudge(key: string, delta: number): void;
    save(): TunerSaveResult;
    /** The row's control, for tests: the select of a choice field, else its lower button. */
    control(key: string, which?: 'lower' | 'raise' | 'select'): HTMLElement;
    valueText(key: string): string;
}

export function mountTunerDialog(options: TunerDialogOptions): TunerDialog {
    const { type, readOnly } = options;
    const fields = TUNER_FIELDS[type];
    let saved: TunerValues = { ...options.values };
    let draft: TunerValues = { ...options.values };
    let opened = false;
    let popMenuContext: (() => void) | null = null;
    let releaseTrap: (() => void) | null = null;

    const panel = createPanel({
        id: TUNER_ID,
        label: 'Garden tuner',
        role: 'dialog',
        layer: 'overlay',
        column: true,
        // It holds controls; `[role="dialog"]` keeps a click here from re-acquiring pointer lock.
        inert: false,
        title: TUNER_TITLE[type],
        classes: ['tuner-panel'],
    });
    panel.root.setAttribute('aria-modal', 'true');
    panel.root.setAttribute('aria-describedby', `${TUNER_ID}-help`);

    const help = el('p', {
        id: `${TUNER_ID}-help`,
        classes: ['tuner-help'],
        text:
            readOnly ??
            `Plays in ${options.keyLabel}. Use the buttons or the arrow keys to change what this plant plays; Enter saves it, Escape closes.`,
    });
    const status = el('p', {
        classes: ['tuner-status'],
        attrs: { role: 'status', 'aria-live': 'polite' },
    });

    const button = (text: string, label: string, classes: string[] = []): HTMLButtonElement =>
        el('button', {
            classes: ['tuner-button', 'ck-focusable', ...classes],
            attrs: { type: 'button', 'aria-label': label },
            text,
        });

    const closeButton = button('✕', 'Close tuner', ['tuner-close']);
    const resetButton = button('Reset', 'Go back to the figure this plant was planted with');
    const undoButton = button('↶ Undo', 'Undo the last saved tune');
    const redoButton = button('↷ Redo', 'Redo');
    const saveButton = button('Save', 'Save this figure to the plant', ['tuner-save']);

    const rows = new Map<
        string,
        {
            value: HTMLElement;
            lower?: HTMLButtonElement;
            raise?: HTMLButtonElement;
            select?: HTMLSelectElement;
        }
    >();

    const fieldRows = fields.map((field) => buildRow(field));
    const toolbar = el('div', {
        classes: ['tuner-toolbar'],
        attrs: { role: 'toolbar', 'aria-label': 'Tuner tools' },
        children: [resetButton, undoButton, redoButton, saveButton],
    });
    panel.add(closeButton, help, ...fieldRows, toolbar, status);
    panel.hide();

    function buildRow(field: TunerField): HTMLElement {
        const value = el('span', {
            classes: ['tuner-value'],
            attrs: { 'aria-live': 'polite' },
        });
        const label = el('span', { classes: ['tuner-label'], text: field.label });
        const record: {
            value: HTMLElement;
            lower?: HTMLButtonElement;
            raise?: HTMLButtonElement;
            select?: HTMLSelectElement;
        } = { value };
        rows.set(field.key, record);

        if (field.kind === 'choice') {
            const select = el('select', {
                classes: ['tuner-select', 'ck-focusable'],
                attrs: { 'aria-label': field.label },
            });
            for (const option of field.options) {
                select.appendChild(
                    el('option', {
                        attrs: { value: option },
                        text: field.describe?.[option] ?? option,
                    })
                );
            }
            if (readOnly !== null) select.setAttribute('disabled', 'true');
            select.addEventListener('change', () => setField(field.key, select.value));
            record.select = select;
            return el('div', {
                classes: ['tuner-row'],
                attrs: { role: 'group', 'aria-label': field.label },
                children: [label, select],
            });
        }

        const lower = button('−', `Lower ${field.label}`, ['tuner-step']);
        const raise = button('+', `Raise ${field.label}`, ['tuner-step']);
        lower.addEventListener('click', () => nudge(field.key, -1));
        raise.addEventListener('click', () => nudge(field.key, 1));
        record.lower = lower;
        record.raise = raise;
        const row = el('div', {
            classes: ['tuner-row'],
            attrs: { role: 'group', 'aria-label': field.label, 'data-field': field.key },
            children: [label, lower, value, raise],
        });
        row.addEventListener('keydown', (event: KeyboardEvent) => {
            const dir =
                event.key === 'ArrowRight' || event.key === 'ArrowUp'
                    ? 1
                    : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
                      ? -1
                      : 0;
            if (dir === 0) return;
            event.preventDefault();
            nudge(field.key, dir);
        });
        return row;
    }

    function say(message: string): void {
        status.textContent = message;
        options.announce?.(message);
    }

    function describeField(field: TunerField): string {
        return describeValue(type, field, draft[field.key], options.key);
    }

    function render(): void {
        for (const field of fields) {
            const row = rows.get(field.key)!;
            row.value.textContent = describeField(field);
            if (field.kind === 'choice') {
                if (row.select) row.select.value = String(draft[field.key]);
            } else {
                const n = Number(draft[field.key]);
                setEnabled(row.lower!, readOnly === null && n > field.min);
                setEnabled(row.raise!, readOnly === null && n < field.max);
            }
        }
        renderToolbar();
    }

    function renderToolbar(): void {
        const writable = readOnly === null;
        const dirty = !sameValues(draft, saved);
        setEnabled(saveButton, writable && dirty);
        setEnabled(resetButton, writable && !sameValues(draft, options.rolled));
        setEnabled(undoButton, writable && !dirty && options.canUndo());
        setEnabled(redoButton, writable && !dirty && options.canRedo());
        saveButton.textContent = dirty ? 'Save •' : 'Save';
    }

    /** `aria-disabled`, not `disabled`: the control stays focusable, so the pad can still reach it. */
    function setEnabled(control: HTMLButtonElement, on: boolean): void {
        if (on) control.removeAttribute('aria-disabled');
        else control.setAttribute('aria-disabled', 'true');
    }

    function enabled(control: HTMLButtonElement): boolean {
        return control.getAttribute('aria-disabled') !== 'true';
    }

    function setField(key: string, value: TunerValue): void {
        if (readOnly !== null) return say(readOnly);
        const field = fields.find((f) => f.key === key);
        if (!field) return;
        if (field.kind === 'choice') {
            if (!field.options.includes(String(value))) return;
            draft = { ...draft, [key]: String(value) };
        } else {
            const n = Math.min(field.max, Math.max(field.min, Math.round(Number(value))));
            if (!Number.isFinite(n)) return;
            draft = { ...draft, [key]: n };
        }
        render();
        say(`${field.label}: ${describeField(field)}`);
    }

    function nudge(key: string, delta: number): void {
        const field = fields.find((f) => f.key === key);
        if (!field || field.kind !== 'number') return;
        setField(key, Number(draft[key]) + delta);
    }

    function save(): TunerSaveResult {
        if (readOnly !== null) {
            say(readOnly);
            return { ok: false, message: readOnly };
        }
        if (sameValues(draft, saved)) return { ok: true, message: 'Nothing to save' };
        const result = options.onSave({ ...draft });
        if (result.ok) saved = { ...draft };
        render();
        say(result.message);
        return result;
    }

    function takeSaved(values: TunerValues | null, what: 'undo' | 'redo'): void {
        if (!values) return say(`Couldn't ${what}`);
        saved = { ...values };
        draft = { ...values };
        render();
        say(what === 'undo' ? 'Undone' : 'Redone');
    }

    closeButton.addEventListener('click', () => close());
    resetButton.addEventListener('click', () => {
        if (!enabled(resetButton)) return;
        draft = { ...options.rolled };
        render();
        say('Back to the figure this plant was planted with; save to keep it');
    });
    undoButton.addEventListener('click', () => {
        if (enabled(undoButton)) takeSaved(options.undo(), 'undo');
    });
    redoButton.addEventListener('click', () => {
        if (enabled(redoButton)) takeSaved(options.redo(), 'redo');
    });
    saveButton.addEventListener('click', () => {
        if (enabled(saveButton)) save();
    });
    panel.root.addEventListener('keydown', (event: KeyboardEvent) => {
        // Escape is consumed here: left to bubble, the global handler would also re-lock the
        // pointer or raise the pause overlay over the dialog.
        if (event.key === 'Escape') event.stopPropagation();
        else if (
            event.key === 'Enter' &&
            (event.target as HTMLElement | null)?.tagName !== 'BUTTON'
        ) {
            event.preventDefault();
            if (enabled(saveButton)) save();
        }
    });

    function open(): void {
        if (opened) return;
        opened = true;
        render();
        panel.show();
        popMenuContext = input.pushContext('menu');
        releaseTrap = trapFocusInside(panel.root, { onEscape: close, skipAutoFocus: true });
        const first = rows.get(fields[0].key);
        (first?.raise ?? first?.select)?.focus?.();
    }

    function close(): void {
        if (!opened) return;
        opened = false;
        // Release the trap first: its cleanup puts focus back where it was.
        releaseTrap?.();
        releaseTrap = null;
        popMenuContext?.();
        popMenuContext = null;
        panel.hide();
        options.onClose?.();
    }

    document.body.appendChild(panel.root);

    return {
        root: panel.root,
        open,
        close,
        isOpen: () => opened,
        destroy() {
            close();
            panel.destroy();
        },
        draft: () => ({ ...draft }),
        dirty: () => !sameValues(draft, saved),
        syncSaved(values) {
            const pending = !sameValues(draft, saved);
            saved = { ...values };
            if (!pending) draft = { ...values };
            render();
        },
        setField,
        nudge,
        save,
        control(key, which) {
            const row = rows.get(key);
            if (!row) throw new Error(`No tuner row "${key}"`);
            const found =
                which === 'raise'
                    ? row.raise
                    : which === 'select'
                      ? row.select
                      : (row.lower ?? row.select);
            if (!found) throw new Error(`Tuner row "${key}" has no ${which ?? 'lower'} control`);
            return found;
        },
        valueText: (key) => rows.get(key)?.value.textContent ?? '',
    };
}
