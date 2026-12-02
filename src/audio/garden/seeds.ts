/**
 * @file src/audio/garden/seeds.ts
 * @brief Seed packets (Music Garden slice C): a plant that has been heard long enough ripens, and
 * a ripe plant can be gathered for a seed. A gatherable-or-tunable plant is also how the player
 * reaches the figure tuner.
 *
 * - **Ripening.** An authored plant that sounds `RIPEN_NOTES` times (heard, in earshot, while the
 *   page runs) is ripe. The count lives here, by entity id, not on the object: tuning or moving a
 *   plant re-places it as a new object, and it must not start again. It is not saved: a reload
 *   starts the count over, as a bounce mushroom's bounces do (`systems/bounce-shrooms.ts`).
 * - **Gathering.** A ripe plant shows "Gather seeds" (the interaction prompt); interacting yields
 *   one seed and marks the plant as spent (`garden_seed:<id>`, a one-shot site, saved with the
 *   unlocks). Melodic plants (chime tulip, arp vine) yield a vine seed, rhythm plants (drum
 *   puffball, bass root) a root seed.
 * - **Tuning.** With the `garden_tuning` unlock a plant that is not ripe shows "Tune": interacting
 *   opens the figure tuner (`tuner-ui.ts`).
 *
 * Pure of Three.js and the DOM: the world and the unlock system are injected (`SeedDeps`), so the
 * tests drive it with plain objects. The plant's own interaction hooks (`userData.interactionText`
 * and `userData.onInteract`, what `systems/interaction.ts` reads) are written once per state, not
 * once per note.
 */

import {
    ARP_VINE_TYPE,
    BASS_ROOT_TYPE,
    CHIME_TULIP_TYPE,
    DRUM_PUFFBALL_TYPE,
} from '../../world/document/garden-flora.ts';

/** Heard notes before a plant ripens: about a minute of a kick, half that of a hat. */
export const RIPEN_NOTES = 24;

export type SeedFamily = 'melodic' | 'rhythm';

/** Melodic plants grow vine seeds, rhythm plants root seeds; null for anything else. */
export function seedFamily(type: unknown): SeedFamily | null {
    switch (type) {
        case CHIME_TULIP_TYPE:
        case ARP_VINE_TYPE:
            return 'melodic';
        case DRUM_PUFFBALL_TYPE:
        case BASS_ROOT_TYPE:
            return 'rhythm';
        default:
            return null;
    }
}

/** The one-shot site id a gathered plant is remembered by (`UnlockSystem.markSiteHarvested`). */
export function seedSiteId(entityId: string): string {
    return `garden_seed:${entityId}`;
}

export const GATHER_TEXT = '🌱 Gather seeds';
export const TUNE_TEXT = '🎚️ Tune this plant';

/** What a plant's interaction does right now. */
export type SeedState = 'growing' | 'ripe' | 'tunable';

/** The slice of a plant object the seeds write to (a `THREE.Object3D`'s `userData`). */
export interface SeedPlant {
    userData: Record<string, unknown>;
}

export interface SeedDeps {
    /** The player placed this plant (`isAuthoredEntity`). */
    isAuthored(id: string): boolean;
    /** This plant's seed was already gathered (`isSiteHarvested`), in this or an earlier session. */
    isGathered(id: string): boolean;
    markGathered(id: string): void;
    /** Add one seed of `family` to the inventory (`unlockSystem.harvest`). */
    gather(family: SeedFamily): void;
    /** The Garden Tuning unlock is earned. */
    canTune(): boolean;
    openTuner(plant: SeedPlant, id: string): void;
    announce(message: string): void;
}

interface Tracked {
    notes: number;
    announcedRipe: boolean;
}

export class GardenSeeds {
    private readonly tracked = new Map<string, Tracked>();

    constructor(private readonly deps: SeedDeps) {}

    /** Heard notes counted for `id` (0 if unknown, gathered or never authored). */
    notesHeard(id: string): number {
        return this.tracked.get(id)?.notes ?? 0;
    }

    isRipe(id: string): boolean {
        const t = this.tracked.get(id);
        return !!t && t.notes >= RIPEN_NOTES && !this.deps.isGathered(id);
    }

    /** What interacting with `id` does now. */
    stateOf(id: string): SeedState {
        if (this.isRipe(id)) return 'ripe';
        return this.deps.canTune() ? 'tunable' : 'growing';
    }

    /**
     * A planted note of `plant` (entity `id`) was just heard. Counts it towards ripeness, and
     * brings the plant's interaction hooks in line with its state.
     */
    heard(plant: SeedPlant, id: string): void {
        const type = plant.userData.gardenKind;
        if (seedFamily(type) === null || !this.deps.isAuthored(id)) return;
        if (this.deps.isGathered(id)) {
            this.tracked.delete(id);
        } else {
            let t = this.tracked.get(id);
            if (!t) {
                t = { notes: 0, announcedRipe: false };
                this.tracked.set(id, t);
            }
            if (t.notes < RIPEN_NOTES) t.notes++;
            if (t.notes >= RIPEN_NOTES && !t.announcedRipe) {
                t.announcedRipe = true;
                this.deps.announce(
                    'A plant has ripened. Look at it and interact to gather its seeds.'
                );
            }
        }
        this.apply(plant, id);
    }

    /** Write the hooks for the plant's current state, only when the state changed. */
    apply(plant: SeedPlant, id: string): void {
        const ud = plant.userData;
        const state = this.stateOf(id);
        if (ud.gardenSeedState === state) return;
        ud.gardenSeedState = state;
        if (state === 'ripe') {
            ud.interactionText = GATHER_TEXT;
            ud.onInteract = () => this.gatherFrom(plant, id);
        } else if (state === 'tunable') {
            ud.interactionText = TUNE_TEXT;
            ud.onInteract = () => this.deps.openTuner(plant, id);
        } else {
            ud.interactionText = undefined;
            ud.onInteract = undefined;
        }
    }

    /**
     * Bring a live plant's hooks in line with its state without a note having been heard: a
     * freshly placed or re-placed plant (a tune re-places it), or a unlock earned meanwhile.
     */
    refresh(plant: SeedPlant, id: string): void {
        if (seedFamily(plant.userData.gardenKind) === null || !this.deps.isAuthored(id)) return;
        this.apply(plant, id);
    }

    /** Gather a ripe plant's seed. False (and nothing happens) if it is not ripe. */
    gatherFrom(plant: SeedPlant, id: string): boolean {
        const family = seedFamily(plant.userData.gardenKind);
        if (!family || !this.isRipe(id)) return false;
        this.deps.markGathered(id);
        this.tracked.delete(id);
        this.deps.gather(family);
        this.deps.announce(
            family === 'melodic' ? 'Gathered a vine seed.' : 'Gathered a root seed.'
        );
        this.apply(plant, id);
        return true;
    }

    /** Forget the counts (the garden is being torn down). */
    clear(): void {
        this.tracked.clear();
    }
}
