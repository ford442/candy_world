/**
 * @file src/audio/garden/tuner-session.ts
 * @brief Opens the figure tuner on a planted instrument and writes its edits as world commands
 * (Music Garden slice C).
 *
 * Kept apart from `index.ts` so the sequencer's import graph stays free of the DOM and the CSS
 * (the node tests import `index.ts`), and so the edit history and command classes, which ship in
 * the `save-ui` chunk, are `import()`ed when the player first saves, not when the garden loads.
 *
 * A tune is a `MoveCommand` from the plant's snapshot to the same snapshot with new `params`
 * (`tuner.ts` `tunedSnapshot`): it serialises as `move`, so undo, redo, save slots, `.candyworld`
 * export and shared-world validation handle it with no new command kind.
 */

import type * as THREE from 'three';
import { getBuildModeLock } from '../../systems/build-mode-state.ts';
import { snapshotEntity } from '../../systems/entity-snapshot/entity-snapshot-core.ts';
import { setComposerOpen } from '../../systems/music-stone-hooks.ts';
import { announce } from '../../ui/announcer.ts';
import { isGardenFloraType } from '../../world/document/garden-flora.ts';
import { entities } from '../../world/state.ts';
import { BIOME_PROFILES, getBiomeProfile } from '../generative/biome-profiles.ts';
import { SCALES } from '../generative/scales.ts';
import type { SeedPlant } from './seeds.ts';
import './tuner.css';
import { mountTunerDialog, type TunerDialog } from './tuner-ui.ts';
import { figureValues, rolledValues, tunedSnapshot, type TunerValues } from './tuner.ts';

type EditApi = typeof import('../../systems/authoring/edit-history.ts');
type CommandApi = typeof import('../../systems/authoring/world-commands.ts');

export interface TunerSessionDeps {
    /** The biome key at the plant (`getBiomeProfile(getBiomeAtPosition(x, z))`). */
    profileAt(x: number, z: number): ReturnType<typeof getBiomeProfile>;
}

let _dialog: TunerDialog | null = null;
let _id: string | null = null;
let _savedRaw: unknown = undefined;
/** Commands this tuner ran, so its undo/redo never steps over a placement or a plain move. */
const _mine = new WeakSet<object>();
let _edit: EditApi | null = null;
let _cmd: CommandApi | null = null;

export function isTunerOpen(): boolean {
    return _dialog?.isOpen() === true;
}

function liveObject(id: string): THREE.Object3D | null {
    for (const obj of entities.byKey(id)) {
        if (obj.parent !== null && obj.userData.isGardenFlora === true) return obj;
    }
    return null;
}

function scaleName(scale: readonly number[]): string {
    for (const [name, steps] of Object.entries(SCALES)) if (steps === scale) return name;
    return 'scale';
}

function figureOf(id: string): TunerValues | null {
    const obj = liveObject(id);
    const type: unknown = obj?.userData.gardenKind;
    if (!obj || !isGardenFloraType(type)) return null;
    return figureValues(type, id, obj.userData.gardenParams);
}

function isMine(cmd: unknown, id: string): boolean {
    return (
        typeof cmd === 'object' &&
        cmd !== null &&
        _mine.has(cmd) &&
        (cmd as { to?: { id?: string } }).to?.id === id
    );
}

async function loadEditing(): Promise<boolean> {
    if (_edit && _cmd) return true;
    try {
        [_edit, _cmd] = await Promise.all([
            import('../../systems/authoring/edit-history.ts'),
            import('../../systems/authoring/world-commands.ts'),
        ]);
        return true;
    } catch (err) {
        console.warn('[Garden] Could not load the editing tools for the tuner:', err);
        return false;
    }
}

function save(id: string, values: TunerValues): { ok: boolean; message: string } {
    const lock = getBuildModeLock();
    if (lock) return { ok: false, message: lock };
    if (!_edit || !_cmd) return { ok: false, message: 'The editing tools are still loading' };
    const obj = liveObject(id);
    if (!obj) return { ok: false, message: 'This plant is no longer here' };
    const from = snapshotEntity(obj, { id, includeLegacyHash: false });
    if (!from) return { ok: false, message: "This plant can't be tuned" };
    const to = tunedSnapshot(from, values);
    if (!to)
        return { ok: false, message: "Couldn't save: that isn't a figure this plant can play" };
    let command: InstanceType<CommandApi['MoveCommand']>;
    try {
        command = new _cmd.MoveCommand(from, to);
    } catch (err) {
        console.warn('[Garden] Refused a tune:', err);
        return { ok: false, message: "Couldn't save: the figure isn't valid" };
    }
    if (!_edit.editHistory.execute(command))
        return { ok: false, message: "Couldn't save the figure" };
    _mine.add(command);
    _savedRaw = liveObject(id)?.userData.gardenParams;
    return { ok: true, message: 'Saved: the plant plays its new figure from the next bar' };
}

function step(kind: 'undo' | 'redo', id: string): TunerValues | null {
    const history = _edit?.editHistory;
    if (!history) return null;
    const top = kind === 'undo' ? history.peekUndo() : history.peekRedo();
    if (!isMine(top, id)) return null;
    const ok = kind === 'undo' ? history.undo() : history.redo();
    if (!ok) return null;
    _savedRaw = liveObject(id)?.userData.gardenParams;
    return figureOf(id);
}

/** Open the tuner on the plant `id` (from its interaction). */
export async function openTuner(
    plant: SeedPlant,
    id: string,
    deps: TunerSessionDeps
): Promise<void> {
    if (_dialog?.isOpen()) return;
    const obj = plant as unknown as THREE.Object3D;
    const type = plant.userData.gardenKind;
    if (!isGardenFloraType(type)) return;
    if (!(await loadEditing())) {
        announce('The tuner could not load', 'polite');
        return;
    }
    if (_dialog?.isOpen()) return;
    _dialog?.destroy();

    const values = figureValues(type, id, plant.userData.gardenParams);
    const profile =
        deps.profileAt(obj.position?.x ?? 0, obj.position?.z ?? 0) ?? BIOME_PROFILES.global;
    _id = id;
    _savedRaw = plant.userData.gardenParams;
    _dialog = mountTunerDialog({
        type,
        values,
        rolled: rolledValues(type, id),
        key: { root: profile.root, scale: profile.scale },
        keyLabel: `${profile.root} ${scaleName(profile.scale)}`,
        readOnly: getBuildModeLock(),
        onSave: (v) => save(id, v),
        undo: () => step('undo', id),
        redo: () => step('redo', id),
        canUndo: () => isMine(_edit?.editHistory.peekUndo(), id),
        canRedo: () => isMine(_edit?.editHistory.peekRedo(), id),
        announce: (message) => announce(message, 'polite'),
        onClose: () => {
            setComposerOpen(false);
            _id = null;
        },
    });
    setComposerOpen(true);
    // The buttons need the mouse: release pointer lock. `isComposerOpen()` keeps the pause menu down.
    if (typeof document !== 'undefined' && document.pointerLockElement) document.exitPointerLock();
    _dialog.open();
    announce(
        getBuildModeLock()
            ? 'Garden tuner: view only. You can look, not save.'
            : 'Garden tuner open',
        'polite'
    );
}

/** Keep an open tuner in step with its plant: a peer's edit, an undo elsewhere, a removal. */
export function syncTuner(): void {
    const dialog = _dialog;
    const id = _id;
    if (!dialog?.isOpen() || !id) return;
    const obj = liveObject(id);
    if (!obj) {
        dialog.close();
        announce('The plant was removed', 'polite');
        return;
    }
    const raw: unknown = obj.userData.gardenParams;
    if (raw === _savedRaw) return;
    _savedRaw = raw;
    const values = figureOf(id);
    if (values) dialog.syncSaved(values);
}

/** Close and forget the dialog (the garden is being torn down). */
export function disposeTuner(): void {
    _dialog?.destroy();
    _dialog = null;
    _id = null;
}
