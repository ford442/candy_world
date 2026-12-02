/**
 * Garden figure tuner (Music Garden slice C): the dialog `src/audio/garden/tuner-ui.ts`, and the
 * session `tuner-session.ts` that opens it on a real planted instrument and saves what the player
 * chose as one undoable edit.
 *
 * Mock-DOM style of tests/grove-composer-ui.test.ts: the Candy UI Kit, the real `trapFocusInside`
 * and the real `input` singleton run against a minimal DOM, so what is checked is the actual wiring:
 *
 * - screen reader: a labelled modal dialog; every row is a named group, every control a named
 *   button or select, results land in a `role="status"` line;
 * - keyboard: arrows change the focused number row, Enter saves, Escape closes and hands focus back;
 * - touch / mouse: every control is a button or a select;
 * - gamepad: the `menu` context is held while the dialog is open;
 * - session: a real bass root placed through the command log is tuned, undone, redone; a plant
 *   that disappears (or is tuned by a peer) while the dialog is open is followed.
 *
 * Run: npx tsx --import ./tests/support/register-hooks.mjs --import ./tests/support/register-wasm-hooks.mjs tests/garden-tuner-ui.test.ts
 */

import assert from 'node:assert/strict';

// ============================================================================
// Minimal DOM
// ============================================================================

type Handler = (event: any) => void;

class FakeEl {
    tagName: string;
    id = '';
    hidden = false;
    value = '';
    style: Record<string, string> = {};
    parent: FakeEl | null = null;
    children: FakeEl[] = [];
    attrs = new Map<string, string>();
    classes = new Set<string>();
    listeners = new Map<string, Handler[]>();
    private text = '';

    constructor(tag: string) {
        this.tagName = tag.toUpperCase();
    }

    get classList() {
        return {
            add: (c: string) => void this.classes.add(c),
            remove: (c: string) => void this.classes.delete(c),
            contains: (c: string) => this.classes.has(c),
            toggle: (c: string, on?: boolean) =>
                (on ?? !this.classes.has(c))
                    ? void this.classes.add(c)
                    : void this.classes.delete(c),
        };
    }
    get textContent(): string {
        return this.text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(value: string) {
        this.text = value;
        this.children = [];
    }
    setAttribute(name: string, value: string) {
        this.attrs.set(name, String(value));
        if (name === 'id') this.id = String(value);
    }
    getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
    }
    removeAttribute(name: string) {
        this.attrs.delete(name);
    }
    hasAttribute(name: string) {
        return this.attrs.has(name);
    }
    appendChild(child: FakeEl): FakeEl {
        child.remove();
        child.parent = this;
        this.children.push(child);
        return child;
    }
    replaceChildren(...nodes: FakeEl[]) {
        for (const c of this.children) c.parent = null;
        this.children = [];
        this.text = '';
        for (const n of nodes) this.appendChild(n);
    }
    remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter((c) => c !== this);
        this.parent = null;
    }
    addEventListener(type: string, fn: Handler) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    removeEventListener(type: string, fn: Handler) {
        this.listeners.set(
            type,
            (this.listeners.get(type) ?? []).filter((f) => f !== fn)
        );
    }
    listenerCount(type: string) {
        return (this.listeners.get(type) ?? []).length;
    }
    dispatch(type: string, event: any = {}) {
        for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
    click() {
        this.dispatch('click', {});
    }
    focus() {
        doc.activeElement = this;
        this.dispatch('focus', {});
    }
    get isConnected(): boolean {
        for (let n: FakeEl | null = this; n; n = n.parent) if (n === doc.body) return true;
        return false;
    }
    get offsetParent(): object | null {
        for (let n: FakeEl | null = this; n; n = n.parent) if (n.hidden) return null;
        return {};
    }
    contains(node: FakeEl | null): boolean {
        for (let n = node; n; n = n.parent) if (n === this) return true;
        return false;
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    all(): FakeEl[] {
        return this.children.flatMap((c) => [c, ...c.all()]);
    }
    querySelectorAll(selector: string): FakeEl[] {
        if (selector.startsWith('.'))
            return this.all().filter((n) => n.classes.has(selector.slice(1)));
        if (selector.startsWith('#')) return this.all().filter((n) => n.id === selector.slice(1));
        return this.all().filter((n) => {
            if (n.tagName === 'A') return n.hasAttribute('href');
            if (n.tagName === 'BUTTON' || n.tagName === 'SELECT')
                return !n.hasAttribute('disabled');
            const tab = n.getAttribute('tabindex');
            return tab !== null && tab !== '-1';
        });
    }
    querySelector(selector: string): FakeEl | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }
}

const doc: any = {
    body: new FakeEl('body'),
    activeElement: null as unknown as FakeEl,
    pointerLockElement: null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => doc.body.all().find((n: FakeEl) => n.id === id) ?? null,
    addEventListener() {},
    removeEventListener() {},
};
doc.activeElement = doc.body;
(globalThis as any).document = doc;
(globalThis as any).window = {
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1024,
    location: { search: '', href: 'http://localhost/', hostname: 'localhost' },
    setTimeout,
    clearTimeout,
};

let failures = 0;

const noopFn = () => {};
(globalThis as any).localStorage = {
    getItem: () => null,
    setItem: noopFn,
    removeItem: noopFn,
};

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
    return Promise.resolve()
        .then(fn)
        .then(
            () => console.log(`✅ ${name}`),
            (err) => {
                failures++;
                console.error(`❌ ${name}\n   ${err instanceof Error ? err.stack : String(err)}`);
            }
        );
}

const { input } = await import('../src/core/input/actions/index.ts');
const { mountTunerDialog, TUNER_ID } = await import('../src/audio/garden/tuner-ui.ts');
const tn = await import('../src/audio/garden/tuner.ts');
const gf = await import('../src/world/document/garden-flora.ts');
type TunerValues = import('../src/audio/garden/tuner.ts').TunerValues;

const KEY = { root: 'G' as const, scale: [0, 2, 4, 6, 7, 9, 11] };

function mount(
    opts: {
        type?: import('../src/world/document/garden-flora.ts').GardenFloraType;
        values?: TunerValues;
        readOnly?: string | null;
        canUndo?: boolean;
        saveResult?: { ok: boolean; message: string };
    } = {}
) {
    doc.body.replaceChildren();
    const opener = new FakeEl('canvas');
    doc.body.appendChild(opener);
    opener.focus();
    const type = opts.type ?? gf.BASS_ROOT_TYPE;
    const calls = {
        saves: [] as TunerValues[],
        undos: 0,
        redos: 0,
        announced: [] as string[],
        closed: 0,
    };
    const rolled = tn.rolledValues(type, 'dlg-1');
    const dialog = mountTunerDialog({
        type,
        values: opts.values ?? rolled,
        rolled,
        key: KEY,
        keyLabel: 'G lydian',
        readOnly: opts.readOnly ?? null,
        onSave: (v) => {
            calls.saves.push(v);
            return opts.saveResult ?? { ok: true, message: 'Saved' };
        },
        undo: () => {
            calls.undos++;
            return rolled;
        },
        redo: () => {
            calls.redos++;
            return null;
        },
        canUndo: () => opts.canUndo ?? false,
        canRedo: () => false,
        onClose: () => calls.closed++,
        announce: (m) => calls.announced.push(m),
    });
    const root = dialog.root as unknown as FakeEl;
    const byClass = (c: string) => root.all().filter((n) => n.classes.has(c));
    const button = (label: RegExp) =>
        root
            .all()
            .find((n) => n.tagName === 'BUTTON' && label.test(n.getAttribute('aria-label') ?? ''))!;
    const keydown = (key: string, target: FakeEl, on: FakeEl = root) => {
        const event = {
            key,
            keyCode: key === 'Tab' ? 9 : 0,
            target,
            shiftKey: false,
            prevented: false,
            stopped: false,
            preventDefault() {
                this.prevented = true;
            },
            stopPropagation() {
                this.stopped = true;
            },
        };
        on.dispatch('keydown', event);
        return event;
    };
    const row = (field: string) =>
        byClass('tuner-row').find((r) => r.getAttribute('aria-label') === field)!;
    const status = () => byClass('tuner-status')[0].textContent;
    const enabled = (n: FakeEl) => n.getAttribute('aria-disabled') !== 'true';
    return { dialog, root, calls, byClass, button, keydown, row, status, opener, enabled, rolled };
}
const menuOpen = () => input.isContextActive('menu');

// ============================================================================
// The dialog
// ============================================================================

await test('mounts hidden as a labelled modal dialog with one named row per field', () => {
    for (const type of gf.GARDEN_FLORA_TYPES) {
        const { root, dialog, byClass } = mount({ type });
        assert.equal(root.id, TUNER_ID);
        assert.equal(root.getAttribute('role'), 'dialog');
        assert.equal(root.getAttribute('aria-modal'), 'true');
        assert.ok(root.getAttribute('aria-label'));
        assert.ok(root.getAttribute('aria-describedby'), 'the help is linked');
        assert.equal(root.hidden, true);
        assert.equal(dialog.isOpen(), false);
        const rows = byClass('tuner-row');
        assert.deepEqual(
            rows.map((r) => r.getAttribute('aria-label')),
            tn.TUNER_FIELDS[type].map((f) => f.label)
        );
        assert.equal(byClass('tuner-status')[0].getAttribute('role'), 'status');
        dialog.destroy();
    }
});

await test('opening holds the menu context, traps focus on a control; closing gives it all back', () => {
    const { dialog, root, calls, opener } = mount();
    dialog.open();
    assert.equal(dialog.isOpen(), true);
    assert.equal(root.hidden, false);
    assert.equal(menuOpen(), true);
    assert.ok(root.contains(doc.activeElement), 'focus is inside');
    dialog.close();
    assert.equal(dialog.isOpen(), false);
    assert.equal(root.hidden, true);
    assert.equal(menuOpen(), false);
    assert.equal(doc.activeElement, opener, 'focus is back where it was');
    assert.equal(calls.closed, 1);
    dialog.destroy();
});

await test('Escape closes and is consumed, so it never reaches the pause handler', () => {
    const { dialog, root, keydown, calls } = mount();
    dialog.open();
    const event = keydown('Escape', doc.activeElement, root);
    assert.equal(event.stopped, true);
    assert.equal(dialog.isOpen(), false, 'the focus trap closed it');
    assert.equal(calls.closed, 1);
    dialog.destroy();
});

await test('the buttons and the arrow keys change a number row, clamped at the ends', () => {
    const { dialog, row, button, keydown, byClass, status } = mount({
        values: { degree: 2, groove: 'whole' },
    });
    dialog.open();
    const noteRow = row('Note');
    assert.equal(
        dialog.valueText('degree'),
        'G2 (degree 3)'.replace('G2', dialog.valueText('degree').split(' ')[0])
    );
    button(/^Raise Note$/).click();
    assert.equal(dialog.draft().degree, 3);
    assert.match(status(), /^Note: /);
    button(/^Lower Note$/).click();
    button(/^Lower Note$/).click();
    assert.equal(dialog.draft().degree, 1);

    keydown('ArrowRight', byClass('tuner-step')[1], noteRow);
    assert.equal(dialog.draft().degree, 2);
    keydown('ArrowUp', byClass('tuner-step')[1], noteRow);
    assert.equal(dialog.draft().degree, 3);
    keydown('ArrowLeft', byClass('tuner-step')[1], noteRow);
    keydown('ArrowDown', byClass('tuner-step')[1], noteRow);
    assert.equal(dialog.draft().degree, 1);

    for (let i = 0; i < 20; i++) dialog.nudge('degree', 1);
    assert.equal(dialog.draft().degree, gf.BASS_MAX_DEGREE, 'clamped at the top');
    assert.equal(button(/^Raise Note$/).getAttribute('aria-disabled'), 'true');
    for (let i = 0; i < 20; i++) dialog.nudge('degree', -1);
    assert.equal(dialog.draft().degree, 0, 'clamped at the bottom');
    assert.equal(button(/^Lower Note$/).getAttribute('aria-disabled'), 'true');
    dialog.destroy();
});

await test('a choice row is a labelled select; only its options are accepted', () => {
    const { dialog, root } = mount({ values: { degree: 0, groove: 'whole' } });
    dialog.open();
    const select = dialog.control('groove', 'select') as unknown as FakeEl;
    assert.equal(select.tagName, 'SELECT');
    assert.equal(select.getAttribute('aria-label'), 'Groove');
    assert.equal(select.querySelectorAll('.nothing').length, 0);
    const options = select.all().filter((n) => n.tagName === 'OPTION');
    assert.deepEqual(
        options.map((o) => o.getAttribute('value')),
        [...gf.BASS_GROOVES]
    );
    select.value = 'offbeat';
    select.dispatch('change', {});
    assert.equal(dialog.draft().groove, 'offbeat');
    assert.equal(dialog.valueText('groove'), 'A note on each off-beat');
    dialog.setField('groove', 'earthquake');
    assert.equal(dialog.draft().groove, 'offbeat', 'a value that is not an option is ignored');
    assert.ok(root.contains(select));
    dialog.destroy();
});

await test('Save is off until the draft differs, then saves the draft once and goes quiet', () => {
    const { dialog, button, calls, enabled, status } = mount({
        values: { degree: 0, groove: 'whole' },
    });
    dialog.open();
    const save = button(/^Save this figure/);
    assert.equal(enabled(save), false);
    assert.equal(dialog.dirty(), false);
    save.click();
    assert.equal(calls.saves.length, 0, 'nothing to save');

    dialog.nudge('degree', 2);
    dialog.setField('groove', 'pulse');
    assert.equal(dialog.dirty(), true);
    assert.equal(enabled(save), true);
    assert.equal(save.textContent, 'Save •');
    save.click();
    assert.deepEqual(calls.saves, [{ degree: 2, groove: 'pulse' }]);
    assert.equal(status(), 'Saved');
    assert.equal(dialog.dirty(), false);
    assert.equal(enabled(save), false);
    dialog.destroy();
});

await test('a refused save keeps the draft pending and says why', () => {
    const { dialog, button, calls, status, enabled } = mount({
        values: { degree: 0, groove: 'whole' },
        saveResult: { ok: false, message: 'This plant is no longer here' },
    });
    dialog.open();
    dialog.nudge('degree', 1);
    button(/^Save this figure/).click();
    assert.equal(calls.saves.length, 1);
    assert.equal(status(), 'This plant is no longer here');
    assert.equal(dialog.dirty(), true, 'still unsaved');
    assert.equal(enabled(button(/^Save this figure/)), true);
    dialog.destroy();
});

await test('Reset goes back to the figure the id rolled; undo and redo follow the history', () => {
    const { dialog, button, enabled, rolled, calls } = mount({
        values: { degree: 5, groove: 'pulse' },
        canUndo: true,
    });
    dialog.open();
    const reset = button(/^Go back to the figure/);
    const undo = button(/^Undo/);
    assert.equal(enabled(reset), !tn.sameValues({ degree: 5, groove: 'pulse' }, rolled));
    assert.equal(enabled(undo), true, 'undo is offered while nothing is pending');
    reset.click();
    assert.deepEqual(dialog.draft(), rolled);
    assert.equal(enabled(reset), false, 'already there');
    assert.equal(enabled(undo), false, 'not while a draft is pending');
    dialog.syncSaved({ degree: 5, groove: 'pulse' });
    assert.deepEqual(dialog.draft(), rolled, 'a pending draft is kept when the plant changes');
    dialog.draft();
    undo.click();
    assert.equal(calls.undos, 0, 'a disabled undo does nothing');
    dialog.destroy();
});

await test('syncSaved follows the plant when nothing is pending', () => {
    const { dialog } = mount({ values: { degree: 1, groove: 'whole' } });
    dialog.open();
    dialog.syncSaved({ degree: 4, groove: 'offbeat' });
    assert.deepEqual(dialog.draft(), { degree: 4, groove: 'offbeat' });
    assert.equal(dialog.dirty(), false);
    dialog.destroy();
});

await test('a view-only world can look but not change or save', () => {
    const { dialog, button, calls, enabled, byClass } = mount({
        values: { degree: 1, groove: 'whole' },
        readOnly: 'This shared world is view-only',
    });
    dialog.open();
    dialog.nudge('degree', 1);
    dialog.setField('groove', 'pulse');
    assert.deepEqual(dialog.draft(), { degree: 1, groove: 'whole' });
    assert.equal(enabled(button(/^Save this figure/)), false);
    assert.equal(enabled(button(/^Raise Note$/)), false);
    assert.equal(dialog.save().ok, false);
    assert.equal(calls.saves.length, 0);
    assert.match(byClass('tuner-help')[0].textContent, /view-only/);
    assert.equal(dialog.control('groove', 'select').hasAttribute('disabled'), true);
    dialog.destroy();
});

await test('Enter on a row saves; Enter on a button just presses it', () => {
    const { dialog, root, keydown, calls, byClass } = mount({
        values: { degree: 0, groove: 'whole' },
    });
    dialog.open();
    dialog.nudge('degree', 1);
    keydown('Enter', byClass('tuner-step')[0], root);
    assert.equal(calls.saves.length, 0, "Enter on a button is the button's own");
    keydown('Enter', byClass('tuner-row')[0], root);
    assert.equal(calls.saves.length, 1);
    dialog.destroy();
});

// ============================================================================
// The session: a real plant, the real command log
// ============================================================================

const { EditHistory } = await import('../src/systems/authoring/edit-history.ts');
const { editHistory } = await import('../src/systems/authoring/edit-history.ts');
const { PlaceCommand, MoveCommand, RemoveCommand } =
    await import('../src/systems/authoring/world-commands.ts');
const { snapshotEntity, CURRENT_SNAPSHOT_VERSION } =
    await import('../src/systems/entity-snapshot/entity-snapshot-core.ts');
const { registerBuiltinWorldObjectTypes } = await import('../src/world/foliage-registry.ts');
const { entities } = await import('../src/world/state.ts');
const session = await import('../src/audio/garden/tuner-session.ts');
const { isComposerOpen } = await import('../src/systems/music-stone-hooks.ts');
const { setBuildModeLock } = await import('../src/systems/build-mode-state.ts');
void EditHistory;

registerBuiltinWorldObjectTypes();
const ID = 'ui-bass-1';
const liveBass = () => entities.byKey(ID).find((o) => o.userData.isGardenFlora === true)!;
const place = (id: string, params: Record<string, unknown>) =>
    ({
        schemaVersion: CURRENT_SNAPSHOT_VERSION,
        id,
        entity: {
            type: gf.BASS_ROOT_TYPE,
            position: [6, 0.5, -2],
            rotation: { quat: [0, 0, 0, 1] },
            scale: 1,
            placement: 'ground',
            params,
        },
    }) as import('../src/systems/entity-snapshot/entity-snapshot-core.ts').EntitySnapshot;
const profileAt = () => ({ root: 'G', scale: [0, 2, 4, 6, 7, 9, 11] }) as never;
const dlg = () => doc.body.all().find((n: FakeEl) => n.id === TUNER_ID) as FakeEl | undefined;
const btn = (re: RegExp) =>
    dlg()!
        .all()
        .find((n) => n.tagName === 'BUTTON' && re.test(n.getAttribute('aria-label') ?? ''))!;

await test('tuning a real plant: open, change, save: one undoable edit, the plant plays the new figure', async () => {
    doc.body.replaceChildren();
    assert.ok(editHistory.execute(new PlaceCommand(place(ID, { degree: 0, groove: 'whole' }))));
    const depth = editHistory.peekUndo();
    await session.openTuner(liveBass() as never, ID, { profileAt });
    assert.equal(session.isTunerOpen(), true);
    assert.equal(menuOpen(), true);
    assert.equal(isComposerOpen(), true, 'the pause menu stays down while the dialog is open');
    assert.ok(dlg() && !dlg()!.hidden);

    btn(/^Raise Note$/).click();
    btn(/^Raise Note$/).click();
    const select = dlg()!
        .all()
        .find((n) => n.tagName === 'SELECT')!;
    select.value = 'pulse';
    select.dispatch('change', {});
    btn(/^Save this figure/).click();

    assert.deepEqual(gf.resolveBassRoot(ID, liveBass().userData.gardenParams), {
        degree: 2,
        groove: 'pulse',
    });
    assert.notEqual(editHistory.peekUndo(), depth, 'one new step on the history');
    assert.ok(editHistory.peekUndo() instanceof MoveCommand, 'a tune is a move');
    assert.equal(entities.byKey(ID).filter((o) => o.userData.isGardenFlora).length, 1);

    // The dialog's own undo and redo walk the history.
    btn(/^Undo/).click();
    assert.deepEqual(gf.resolveBassRoot(ID, liveBass().userData.gardenParams), {
        degree: 0,
        groove: 'whole',
    });
    assert.equal(dlg()!.querySelector('.tuner-value')!.textContent.includes('degree 1'), true);
    btn(/^Redo/).click();
    assert.deepEqual(gf.resolveBassRoot(ID, liveBass().userData.gardenParams), {
        degree: 2,
        groove: 'pulse',
    });

    // Escape: everything is given back.
    const root = dlg()!;
    root.dispatch('keydown', {
        key: 'Escape',
        target: root,
        stopPropagation() {},
        preventDefault() {},
    });
    assert.equal(session.isTunerOpen(), false);
    assert.equal(menuOpen(), false);
    assert.equal(isComposerOpen(), false);
    assert.ok(editHistory.undo());
    assert.ok(editHistory.undo());
    assert.equal(entities.byKey(ID).filter((o) => o.userData.isGardenFlora).length, 0);
});

await test("the dialog undo only walks this plant's own tunes, never a placement or a move", async () => {
    doc.body.replaceChildren();
    assert.ok(editHistory.execute(new PlaceCommand(place(ID, { degree: 1, groove: 'whole' }))));
    await session.openTuner(liveBass() as never, ID, { profileAt });
    assert.equal(
        btn(/^Undo/).getAttribute('aria-disabled'),
        'true',
        'only the placement is behind'
    );
    // A plain move of the plant (not a tune) is not the tuner's to undo.
    const from = snapshotEntity(liveBass(), { id: ID, includeLegacyHash: false })!;
    const to = { ...from, entity: { ...from.entity, position: [8, 0.5, 8] } } as typeof from;
    assert.ok(editHistory.execute(new MoveCommand(from, to)));
    btn(/^Raise Note$/).click();
    btn(/^Save this figure/).click();
    assert.equal(
        btn(/^Undo/).getAttribute('aria-disabled') !== 'true',
        true,
        'its own tune: offered'
    );
    btn(/^Undo/).click();
    assert.equal(Math.round(liveBass().position.x), 8, 'the move before it is still there');
    assert.equal(btn(/^Undo/).getAttribute('aria-disabled'), 'true', 'the move is not its own');
    session.disposeTuner();
    while (editHistory.undo()) {
        /* clean up */
    }
});

await test('the open dialog follows its plant: removed, or changed by someone else', async () => {
    doc.body.replaceChildren();
    assert.ok(editHistory.execute(new PlaceCommand(place(ID, { degree: 1, groove: 'whole' }))));
    await session.openTuner(liveBass() as never, ID, { profileAt });
    const from = snapshotEntity(liveBass(), { id: ID, includeLegacyHash: false })!;
    const to = {
        ...from,
        entity: { ...from.entity, params: { degree: 5, groove: 'offbeat' } },
    } as typeof from;
    assert.ok(editHistory.execute(new MoveCommand(from, to)), 'a peer tunes it');
    session.syncTuner();
    assert.equal(session.isTunerOpen(), true);
    assert.match(dlg()!.querySelector('.tuner-value')!.textContent, /degree 6/);

    const snap = snapshotEntity(liveBass(), { id: ID, includeLegacyHash: false })!;
    assert.ok(editHistory.execute(new RemoveCommand(snap)));
    session.syncTuner();
    assert.equal(session.isTunerOpen(), false, 'the plant is gone: the dialog closes');
    assert.equal(menuOpen(), false);
    assert.equal(isComposerOpen(), false);
    while (editHistory.undo()) {
        /* clean up */
    }
    session.disposeTuner();
});

await test('a world that turns view-only while the dialog is open refuses the save', async () => {
    doc.body.replaceChildren();
    assert.ok(editHistory.execute(new PlaceCommand(place(ID, { degree: 1, groove: 'whole' }))));
    await session.openTuner(liveBass() as never, ID, { profileAt });
    btn(/^Raise Note$/).click();
    setBuildModeLock('This shared world is view-only');
    const top = editHistory.peekUndo();
    btn(/^Save this figure/).click();
    assert.equal(editHistory.peekUndo(), top, 'nothing was written');
    assert.match(dlg()!.querySelector('.tuner-status')!.textContent, /view-only/);
    assert.equal(
        btn(/^Save this figure/).getAttribute('aria-disabled') !== 'true',
        true,
        'the draft stays pending'
    );
    session.disposeTuner();
    setBuildModeLock(null);
    while (editHistory.undo()) {
        /* clean up */
    }
});

await test('in a view-only shared world the session opens read-only and never writes', async () => {
    doc.body.replaceChildren();
    assert.ok(editHistory.execute(new PlaceCommand(place(ID, { degree: 1, groove: 'whole' }))));
    setBuildModeLock('This shared world is view-only');
    const top = editHistory.peekUndo();
    await session.openTuner(liveBass() as never, ID, { profileAt });
    assert.equal(btn(/^Save this figure/).getAttribute('aria-disabled'), 'true');
    btn(/^Raise Note$/).click();
    btn(/^Save this figure/).click();
    assert.equal(editHistory.peekUndo(), top, 'nothing was written');
    assert.deepEqual(gf.resolveBassRoot(ID, liveBass().userData.gardenParams), {
        degree: 1,
        groove: 'whole',
    });
    session.disposeTuner();
    setBuildModeLock(null);
    while (editHistory.undo()) {
        /* clean up */
    }
});

if (failures > 0) {
    console.error(`\n${failures} garden tuner UI test(s) failed`);
    process.exit(1);
}
console.log('\nAll garden tuner UI tests passed');
process.exit(0);
