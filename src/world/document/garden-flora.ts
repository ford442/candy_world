/**
 * @file src/world/document/garden-flora.ts
 * @brief The Music Garden's planted instruments: the chime tulip and drum puffball (slice B), the
 * bass root and arp vine (slice C).
 *
 * Both are ordinary map entities. What each plays rides `entity.params`, so it is saved, replayed,
 * merged and shared like any other authored entity state (`place` / `move` / `remove` in
 * `world-commands.ts`; nothing here adds a second persistence path). Every param is optional: a
 * plant that has none plays the figure rolled from its id (`resolveChimeTulip`,
 * `resolveDrumPuffball`), the same on every client, exactly as an uncomposed music stone plays its
 * seeded default (`grove-pattern.ts`).
 *
 * - **Chime tulip**: `degree` is a scale degree 0..13 (resolved in the biome key where it is
 *   heard, as the grove pattern's cells are) and `step` the 16th it chimes on. It chimes again
 *   half a bar later (`docs/MUSIC_GARDEN.md`).
 * - **Drum puffball**: `drum` is `kick`, `snare` or `hat`, and `shift` rotates its figure 0..3
 *   sixteenths.
 * - **Bass root**: `degree` is a scale degree 0..6 (the key's bass, resolved where it is heard) and
 *   `groove` is `whole`, `pulse` or `offbeat`.
 * - **Arp vine**: `degree` is the 0..6 root of its chord and `shape` is `up`, `down` or `bounce`:
 *   which way its eight eighth-notes climb the chord's root, third, fifth and octave.
 *
 * Renderer-free, with runtime imports only from valibot and `grove-pattern.ts`, so the
 * `validate-world` edge function (Deno) loads it through `schema.ts` unchanged.
 */

import * as v from 'valibot';
import { grovePatternSeed } from './grove-pattern.ts';

export const CHIME_TULIP_TYPE = 'chime_tulip';
export const DRUM_PUFFBALL_TYPE = 'drum_puffball';
export const BASS_ROOT_TYPE = 'bass_root';
export const ARP_VINE_TYPE = 'arp_vine';

/** Every garden instrument, in the order the palette lists them. */
export const GARDEN_FLORA_TYPES = [
    CHIME_TULIP_TYPE,
    DRUM_PUFFBALL_TYPE,
    BASS_ROOT_TYPE,
    ARP_VINE_TYPE,
] as const;
export type GardenFloraType = (typeof GARDEN_FLORA_TYPES)[number];

/** The garden's grid: sixteenth notes, one bar. The same grid as the grove pattern. */
export const GARDEN_STEPS = 16;
/** Two octaves of a seven-note scale, 0-based (`GROVE_MAX_DEGREE`). */
export const GARDEN_MAX_DEGREE = 13;
export const GARDEN_MAX_SHIFT = 3;

export const DRUM_KINDS = ['kick', 'snare', 'hat'] as const;
export type DrumKind = (typeof DRUM_KINDS)[number];

/** A bass root's rhythm: one held note a bar, a note every beat, or the off-beats. */
export const BASS_GROOVES = ['whole', 'pulse', 'offbeat'] as const;
export type BassGroove = (typeof BASS_GROOVES)[number];
/** Bass degrees stay in one octave of the key: 0..6. */
export const BASS_MAX_DEGREE = 6;

/** An arp vine's contour over its chord: climbing, falling, or up and back down. */
export const ARP_SHAPES = ['up', 'down', 'bounce'] as const;
export type ArpShape = (typeof ARP_SHAPES)[number];
export const ARP_MAX_DEGREE = 6;

const ChimeTulipParamsSchema = v.object({
    degree: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(GARDEN_MAX_DEGREE))
    ),
    step: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(GARDEN_STEPS - 1))),
});

const DrumPuffballParamsSchema = v.object({
    drum: v.optional(v.picklist(DRUM_KINDS)),
    shift: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(GARDEN_MAX_SHIFT))),
});

const BassRootParamsSchema = v.object({
    degree: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(BASS_MAX_DEGREE))),
    groove: v.optional(v.picklist(BASS_GROOVES)),
});

const ArpVineParamsSchema = v.object({
    degree: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(ARP_MAX_DEGREE))),
    shape: v.optional(v.picklist(ARP_SHAPES)),
});

export interface ChimeTulipFigure {
    degree: number;
    step: number;
}

export interface DrumPuffballFigure {
    drum: DrumKind;
    shift: number;
}

export interface BassRootFigure {
    degree: number;
    groove: BassGroove;
}

export interface ArpVineFigure {
    degree: number;
    shape: ArpShape;
}

/** Whether `type` is one of the garden instruments. */
export function isGardenFloraType(type: unknown): type is GardenFloraType {
    return (GARDEN_FLORA_TYPES as readonly unknown[]).includes(type);
}

/** mulberry32, as `grove-pattern.ts` (copied: that one is private). */
function rng(seed: number): () => number {
    let state = seed >>> 0 || 0x6d2b79f5;
    return () => {
        let t = (state += 0x6d2b79f5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Consonant degrees a rolled chime picks from: root, third, fifth, sixth and octaves of them. */
const CHIME_DEGREES = [0, 2, 4, 5, 7, 9, 11, 12] as const;

/** The figure a chime tulip with no params of its own plays: rolled from its id. */
export function defaultChimeTulip(id: string): ChimeTulipFigure {
    const next = rng(grovePatternSeed(`${id}:chime`));
    const degree = CHIME_DEGREES[Math.floor(next() * CHIME_DEGREES.length)];
    // Mostly on the eighth-note grid, sometimes syncopated.
    const step = Math.floor(next() * 8) * 2 + (next() < 0.25 ? 1 : 0);
    return { degree, step };
}

/** The figure a drum puffball with no params of its own plays: rolled from its id. */
export function defaultDrumPuffball(id: string): DrumPuffballFigure {
    const next = rng(grovePatternSeed(`${id}:drum`));
    const roll = next();
    const drum: DrumKind = roll < 0.4 ? 'kick' : roll < 0.7 ? 'snare' : 'hat';
    return { drum, shift: next() < 0.8 ? 0 : 1 };
}

/** Bass degrees a rolled root picks from: the root twice, the fourth and the fifth. */
const BASS_DEGREES = [0, 0, 3, 4] as const;
/** Chord roots a rolled vine picks from: the tonic, the sixth, the fourth and the fifth chords. */
const ARP_DEGREES = [0, 0, 5, 3, 4] as const;

/** The figure a bass root with no params of its own plays: rolled from its id. */
export function defaultBassRoot(id: string): BassRootFigure {
    const next = rng(grovePatternSeed(`${id}:bass`));
    const degree = BASS_DEGREES[Math.floor(next() * BASS_DEGREES.length)];
    const roll = next();
    const groove: BassGroove = roll < 0.45 ? 'pulse' : roll < 0.75 ? 'whole' : 'offbeat';
    return { degree, groove };
}

/** The figure an arp vine with no params of its own plays: rolled from its id. */
export function defaultArpVine(id: string): ArpVineFigure {
    const next = rng(grovePatternSeed(`${id}:arp`));
    const degree = ARP_DEGREES[Math.floor(next() * ARP_DEGREES.length)];
    const roll = next();
    const shape: ArpShape = roll < 0.5 ? 'up' : roll < 0.75 ? 'down' : 'bounce';
    return { degree, shape };
}

function paramsOf(raw: unknown): Record<string, unknown> | undefined {
    return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : undefined;
}

/** What a chime tulip plays: its own `degree` / `step`, the id's roll for any it lacks or has wrong. */
export function resolveChimeTulip(id: string, rawParams: unknown): ChimeTulipFigure {
    const base = defaultChimeTulip(id);
    const parsed = v.safeParse(ChimeTulipParamsSchema, paramsOf(rawParams) ?? {});
    if (!parsed.success) return base;
    return {
        degree: parsed.output.degree ?? base.degree,
        step: parsed.output.step ?? base.step,
    };
}

/** What a drum puffball plays: its own `drum` / `shift`, the id's roll for any it lacks or has wrong. */
export function resolveDrumPuffball(id: string, rawParams: unknown): DrumPuffballFigure {
    const base = defaultDrumPuffball(id);
    const parsed = v.safeParse(DrumPuffballParamsSchema, paramsOf(rawParams) ?? {});
    if (!parsed.success) return base;
    return {
        drum: parsed.output.drum ?? base.drum,
        shift: parsed.output.shift ?? base.shift,
    };
}

/** What a bass root plays: its own `degree` / `groove`, the id's roll for any it lacks or has wrong. */
export function resolveBassRoot(id: string, rawParams: unknown): BassRootFigure {
    const base = defaultBassRoot(id);
    const parsed = v.safeParse(BassRootParamsSchema, paramsOf(rawParams) ?? {});
    if (!parsed.success) return base;
    return {
        degree: parsed.output.degree ?? base.degree,
        groove: parsed.output.groove ?? base.groove,
    };
}

/** What an arp vine plays: its own `degree` / `shape`, the id's roll for any it lacks or has wrong. */
export function resolveArpVine(id: string, rawParams: unknown): ArpVineFigure {
    const base = defaultArpVine(id);
    const parsed = v.safeParse(ArpVineParamsSchema, paramsOf(rawParams) ?? {});
    if (!parsed.success) return base;
    return {
        degree: parsed.output.degree ?? base.degree,
        shape: parsed.output.shape ?? base.shape,
    };
}

interface SnapshotLike {
    entity?: { type?: unknown; params?: unknown };
}

const PARAMS_SCHEMA = {
    [CHIME_TULIP_TYPE]: ChimeTulipParamsSchema,
    [DRUM_PUFFBALL_TYPE]: DrumPuffballParamsSchema,
    [BASS_ROOT_TYPE]: BassRootParamsSchema,
    [ARP_VINE_TYPE]: ArpVineParamsSchema,
} as const;

/** Why `snapshot`'s garden params are invalid, or null (also null for any other entity). */
export function gardenFloraIssue(snapshot: unknown): string | null {
    const s = snapshot as SnapshotLike | null;
    const type = s?.entity?.type;
    if (!isGardenFloraType(type)) return null;
    const raw = s?.entity?.params;
    if (raw === undefined) return null;
    const params = paramsOf(raw);
    if (!params) return `${type} params must be an object`;
    const schema = PARAMS_SCHEMA[type];
    const result = v.safeParse(schema, params);
    if (result.success) return null;
    const issue = result.issues[0];
    const path = v.getDotPath(issue);
    return `${type} ${path ? `${path}: ` : ''}${issue.message}`;
}

/** True unless `snapshot` is a garden instrument whose present params are invalid. */
export function gardenFloraSnapshotOk(snapshot: unknown): boolean {
    return gardenFloraIssue(snapshot) === null;
}

// ---------------------------------------------------------------------------
// When a plant plays
// ---------------------------------------------------------------------------

/** A tulip chimes on `step` and half a bar later. */
export function chimeHitsOn(figure: ChimeTulipFigure, step: number): boolean {
    return step === figure.step || step === (figure.step + GARDEN_STEPS / 2) % GARDEN_STEPS;
}

/** A puffball's figure: kick on the one and the three, snare on the two and the four, hat on the off-beats. */
export function drumHitsOn(figure: DrumPuffballFigure, step: number): boolean {
    const s = (((step - figure.shift) % GARDEN_STEPS) + GARDEN_STEPS) % GARDEN_STEPS;
    switch (figure.drum) {
        case 'kick':
            return s % 8 === 0;
        case 'snare':
            return s % 8 === 4;
        case 'hat':
            return s % 4 === 2;
    }
}

/** What one bass-root hit is: how many sixteenths it is held. */
export interface BassHit {
    steps: number;
}

/**
 * A bass root's figure. `whole`: one note on the one, held the bar. `pulse`: a short note every
 * beat. `offbeat`: a short note on each off-beat (the "and" of every beat).
 */
export function bassHitOn(figure: BassRootFigure, step: number): BassHit | null {
    switch (figure.groove) {
        case 'whole':
            return step === 0 ? { steps: GARDEN_STEPS } : null;
        case 'pulse':
            return step % 4 === 0 ? { steps: 3 } : null;
        case 'offbeat':
            return step % 4 === 2 ? { steps: 2 } : null;
    }
}

/** The chord an arp vine climbs, as scale-degree offsets from its root: root, third, fifth, octave. */
export const ARP_CHORD = [0, 2, 4, 7] as const;

/** Which chord tone each of an arp vine's eight eighth-notes plays, per shape. */
const ARP_ORDER: Record<ArpShape, readonly number[]> = {
    up: [0, 1, 2, 3, 0, 1, 2, 3],
    down: [3, 2, 1, 0, 3, 2, 1, 0],
    bounce: [0, 1, 2, 3, 3, 2, 1, 0],
};

/**
 * The scale degree an arp vine plays on `step` (its `degree` plus a chord offset), or null: it
 * plays on the even sixteenths, eight notes a bar.
 */
export function arpDegreeOn(figure: ArpVineFigure, step: number): number | null {
    if (step % 2 !== 0) return null;
    return figure.degree + ARP_CHORD[ARP_ORDER[figure.shape][step / 2]];
}
