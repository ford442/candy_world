/**
 * @file src/audio/garden/tuner.ts
 * @brief What the figure tuner can change about each garden instrument, and the pure edit that
 * turns the player's choice into a new snapshot (Music Garden slice C).
 *
 * A planted instrument's figure is its `params` (`world/document/garden-flora.ts`). Tuning writes
 * those params and nothing else, so what it produces is an ordinary entity edit: `index.ts` runs
 * it as a `MoveCommand` onto the same spot (it serialises as `move`). Undo, redo, save slots,
 * `.candyworld` export, replay and the shared-world validator all take it as they take a move;
 * `gardenFloraIssue` already refuses a forged param wherever a snapshot appears.
 *
 * No DOM, no Three.js: the dialog is `tuner-ui.ts`, the wiring `index.ts`.
 */

import type { EntitySnapshot } from '../../systems/entity-snapshot/entity-snapshot-core.ts';
import {
    ARP_MAX_DEGREE,
    ARP_SHAPES,
    ARP_VINE_TYPE,
    BASS_GROOVES,
    BASS_MAX_DEGREE,
    BASS_ROOT_TYPE,
    CHIME_TULIP_TYPE,
    DRUM_KINDS,
    DRUM_PUFFBALL_TYPE,
    GARDEN_MAX_DEGREE,
    GARDEN_MAX_SHIFT,
    GARDEN_STEPS,
    gardenFloraIssue,
    isGardenFloraType,
    resolveArpVine,
    resolveBassRoot,
    resolveChimeTulip,
    resolveDrumPuffball,
    type GardenFloraType,
} from '../../world/document/garden-flora.ts';
import { noteNameToMidi, scaleNote, type NoteName } from '../generative/scales.ts';
import { ARP_OCTAVE, BASS_OCTAVE, CHIME_OCTAVE } from './sequencer.ts';

export type TunerValue = string | number;
export type TunerValues = Readonly<Record<string, TunerValue>>;

interface FieldBase {
    key: string;
    label: string;
    /** Spoken and shown for each value, in order for a `choice`. */
    describe?: Readonly<Record<string, string>>;
}
export interface ChoiceField extends FieldBase {
    kind: 'choice';
    options: readonly string[];
}
export interface NumberField extends FieldBase {
    kind: 'number';
    min: number;
    max: number;
}
export type TunerField = ChoiceField | NumberField;

const GROOVE_TEXT: Record<string, string> = {
    whole: 'One held note a bar',
    pulse: 'A note on every beat',
    offbeat: 'A note on each off-beat',
};
const SHAPE_TEXT: Record<string, string> = {
    up: 'Climbing',
    down: 'Falling',
    bounce: 'Climbing and falling',
};
const DRUM_TEXT: Record<string, string> = { kick: 'Kick', snare: 'Snare', hat: 'Hat' };

/** The fields each instrument offers, in the order the dialog lists them. */
export const TUNER_FIELDS: Readonly<Record<GardenFloraType, readonly TunerField[]>> = {
    [CHIME_TULIP_TYPE]: [
        { key: 'degree', label: 'Note', kind: 'number', min: 0, max: GARDEN_MAX_DEGREE },
        { key: 'step', label: 'Step', kind: 'number', min: 0, max: GARDEN_STEPS - 1 },
    ],
    [DRUM_PUFFBALL_TYPE]: [
        { key: 'drum', label: 'Drum', kind: 'choice', options: DRUM_KINDS, describe: DRUM_TEXT },
        { key: 'shift', label: 'Shift', kind: 'number', min: 0, max: GARDEN_MAX_SHIFT },
    ],
    [BASS_ROOT_TYPE]: [
        { key: 'degree', label: 'Note', kind: 'number', min: 0, max: BASS_MAX_DEGREE },
        {
            key: 'groove',
            label: 'Groove',
            kind: 'choice',
            options: BASS_GROOVES,
            describe: GROOVE_TEXT,
        },
    ],
    [ARP_VINE_TYPE]: [
        { key: 'degree', label: 'Chord root', kind: 'number', min: 0, max: ARP_MAX_DEGREE },
        {
            key: 'shape',
            label: 'Shape',
            kind: 'choice',
            options: ARP_SHAPES,
            describe: SHAPE_TEXT,
        },
    ],
};

export const TUNER_TITLE: Readonly<Record<GardenFloraType, string>> = {
    [CHIME_TULIP_TYPE]: '🔔 Chime tulip',
    [DRUM_PUFFBALL_TYPE]: '🥁 Drum puffball',
    [BASS_ROOT_TYPE]: '🥕 Bass root',
    [ARP_VINE_TYPE]: '🌀 Arp vine',
};

/** The figure a plant plays now, as the dialog's values: its own params, else the id's roll. */
export function figureValues(type: string, id: string, rawParams: unknown): TunerValues {
    switch (type) {
        case CHIME_TULIP_TYPE:
            return { ...resolveChimeTulip(id, rawParams) };
        case DRUM_PUFFBALL_TYPE:
            return { ...resolveDrumPuffball(id, rawParams) };
        case BASS_ROOT_TYPE:
            return { ...resolveBassRoot(id, rawParams) };
        case ARP_VINE_TYPE:
            return { ...resolveArpVine(id, rawParams) };
        default:
            return {};
    }
}

/** The figure rolled from the plant's id: what "Reset" goes back to. */
export function rolledValues(type: string, id: string): TunerValues {
    return figureValues(type, id, undefined);
}

/** Whether two sets of values name the same figure. */
export function sameValues(a: TunerValues, b: TunerValues): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (a[k] !== b[k]) return false;
    return true;
}

/** What a value is called: a note in the key for a degree, "Step 3" for a step, else its text. */
export function describeValue(
    type: string,
    field: TunerField,
    value: TunerValue,
    key: { root: NoteName; scale: readonly number[] }
): string {
    if (field.kind === 'choice') return field.describe?.[String(value)] ?? String(value);
    const n = Number(value);
    if (field.key === 'degree') {
        const octave =
            type === CHIME_TULIP_TYPE
                ? CHIME_OCTAVE
                : type === BASS_ROOT_TYPE
                  ? BASS_OCTAVE
                  : ARP_OCTAVE;
        const name = scaleNote(key.root, key.scale, n, octave);
        return `${name} (degree ${n + 1})`;
    }
    if (field.key === 'step') return `Step ${n + 1} of ${GARDEN_STEPS}`;
    if (field.key === 'shift')
        return n === 0 ? 'On the beat' : `${n} sixteenth${n === 1 ? '' : 's'} late`;
    return String(n);
}

/** The MIDI note a degree plays, in the key, for a preview or a test. */
export function degreeMidi(
    type: string,
    degree: number,
    key: { root: NoteName; scale: readonly number[] }
): number {
    const octave =
        type === CHIME_TULIP_TYPE
            ? CHIME_OCTAVE
            : type === BASS_ROOT_TYPE
              ? BASS_OCTAVE
              : ARP_OCTAVE;
    return noteNameToMidi(scaleNote(key.root, key.scale, degree, octave));
}

/**
 * `from` with the tuned figure in its params, or null when the values are not a figure this
 * instrument can hold. Other params (`provenance`, `color`, ...) and the transform are untouched.
 */
export function tunedSnapshot(from: EntitySnapshot, values: TunerValues): EntitySnapshot | null {
    const type = from.entity.type;
    if (!isGardenFloraType(type)) return null;
    const known = new Set(TUNER_FIELDS[type].map((f) => f.key));
    const params: Record<string, unknown> = {
        ...(from.entity.params ?? {}),
    };
    for (const k of Object.keys(values)) {
        if (!known.has(k)) return null;
        params[k] = values[k];
    }
    const to = { ...from, entity: { ...from.entity, params } } as EntitySnapshot;
    return gardenFloraIssue(to) === null ? to : null;
}
