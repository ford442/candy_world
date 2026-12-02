/**
 * @file src/audio/garden/index.ts
 * @brief Entry of the lazy `garden` chunk: the garden sequencer, wired to the real world and audio
 * system (Music Garden slice B, docs/MUSIC_GARDEN.md).
 *
 * Loaded by `audio/garden-lazy.ts` once a chime tulip or drum puffball exists; the frame system
 * `garden-sequencer` (`core/game-loop-systems.ts`) calls `updateGarden` every frame through that
 * stub. The musical core is `sequencer.ts`, timing is `clock.ts` / `player.ts`, the modes are
 * `conductor.ts`; this file only reads the world (live flora, the camera, the biome and season)
 * and animates the plants when their note is heard.
 */

import type * as THREE from 'three';
import { CONFIG } from '../../core/config.ts';
import { audioSystemRef, beatSyncRef, cameraRef } from '../../core/game-loop-core.ts';
import { getSeasonState } from '../../systems/environment/season-controller.ts';
import {
    blendSeasonMusicModifier,
    createSeasonMusicModifier,
} from '../../systems/environment/season-core.ts';
import { fireGardenStepCues } from '../../systems/living-score.ts';
import { getBiomeAtPosition } from '../../systems/net/biome-at-position.ts';
import { unlockSystem } from '../../systems/unlocks.ts';
import { announce } from '../../ui/announcer.ts';
import { isAuthoredEntity } from '../../world/authored-entities.ts';
import { isGardenFloraType } from '../../world/document/garden-flora.ts';
import { animatedFoliage } from '../../world/state.ts';
import { getBiomeProfile } from '../generative/biome-profiles.ts';
import { GardenConductor, type GardenFrame, type GardenPlantView } from './conductor.ts';
import { GardenPulses } from './pulses.ts';
import { GardenSeeds, seedSiteId, type SeedFamily, type SeedPlant } from './seeds.ts';

const _season = createSeasonMusicModifier();
const _pulses = new GardenPulses();
const _right = { x: 1, z: 0 };

function isLiveGardenPlant(obj: THREE.Object3D): boolean {
    return obj.userData.isGardenFlora === true && obj.parent !== null;
}

export function* livePlants(): Iterable<GardenPlantView> {
    for (let i = 0; i < animatedFoliage.length; i++) {
        const obj = animatedFoliage[i] as THREE.Object3D;
        if (!isLiveGardenPlant(obj)) continue;
        const ud = obj.userData as Record<string, unknown>;
        const id = ud.mapEntityId;
        const type = ud.gardenKind;
        if (typeof id !== 'string') continue;
        if (!isGardenFloraType(type)) continue;
        yield {
            id,
            type,
            x: obj.position.x,
            z: obj.position.z,
            params: ud.gardenParams,
            object: obj,
        };
    }
}

/**
 * Seed packets (docs/MUSIC_GARDEN.md): a plant heard long enough ripens and can be gathered; with
 * Garden Tuning an unripe plant opens the figure tuner. The `harvest` calls stay literal here so
 * the progression reachability test can see which items a world source grants.
 */
function gatherSeed(family: SeedFamily): void {
    if (family === 'melodic') unlockSystem.harvest('vine_seed', 1, 'Vine seed');
    else unlockSystem.harvest('root_seed', 1, 'Root seed');
}

/**
 * The tuner dialog and its editing tools load on first use: `tuner-session.ts` pulls in the DOM,
 * the CSS and (through `import()`) the edit history, none of which a garden that is only heard needs.
 */
let _tuner: typeof import('./tuner-session.ts') | null = null;

async function openTunerOn(plant: SeedPlant, id: string): Promise<void> {
    _tuner ??= await import('./tuner-session.ts');
    await _tuner.openTuner(plant, id, {
        profileAt: (x, z) => getBiomeProfile(getBiomeAtPosition(x, z)),
    });
}

export const seeds = new GardenSeeds({
    isAuthored: isAuthoredEntity,
    isGathered: (id) => unlockSystem.isSiteHarvested(seedSiteId(id)),
    markGathered: (id) => unlockSystem.markSiteHarvested(seedSiteId(id)),
    gather: gatherSeed,
    canTune: () => unlockSystem.isUnlocked('garden_tuning'),
    openTuner: (plant, id) =>
        void openTunerOn(plant, id).catch((err: unknown) =>
            console.warn('[Garden] Could not open the tuner:', err)
        ),
    announce: (message) => announce(message, 'polite'),
});

export const conductor = new GardenConductor({
    audio: () => audioSystemRef,
    beats: () => beatSyncRef,
    plants: livePlants,
    biomeKey: (x, z) => getBiomeProfile(getBiomeAtPosition(x, z)),
    seasonTempoScale: () =>
        blendSeasonMusicModifier(getSeasonState(), CONFIG.season.music, _season).tempoScale,
    onHeard: (plants) => {
        for (const p of plants) {
            _pulses.hit(p.object as THREE.Object3D, p.velocity);
            seeds.heard(p.object as SeedPlant, p.id);
        }
    },
    onStepHeard: (step) => void heardStep(step),
});

/** The camera's right-hand direction on the ground, unit length (east if there is no camera). */
function cameraRight(): { x: number; z: number } {
    const cam = cameraRef;
    if (!cam) return _right;
    const e = cam.matrixWorld.elements;
    const len = Math.hypot(e[0], e[2]);
    if (len < 1e-4) return _right;
    _right.x = e[0] / len;
    _right.z = e[2] / len;
    return _right;
}

const _frame: GardenFrame = { dt: 0, x: 0, z: 0, rightX: 1, rightZ: 0 };

/**
 * A planted note was heard on `step`: fire the Living Score cues addressed to that step in the
 * biome the player stands in (`gardenStep` in `assets/score-cues.json`). Returns how many fired.
 */
export function heardStep(step: number): number {
    return fireGardenStepCues(step, getBiomeAtPosition(_frame.x, _frame.z));
}

/** How often (s) live plants get their seed hooks refreshed and the open tuner is synced. */
const REFRESH_INTERVAL = 0.5;
let _refreshAcc = REFRESH_INTERVAL;

/**
 * Plants that were placed, re-placed by a tune or loaded since the last pass have no hooks yet; an
 * unlock earned meanwhile changes what a plant offers. Cheap: a handful of plants.
 */
export function refreshSeeds(): void {
    for (const plant of livePlants()) seeds.refresh(plant.object as SeedPlant, plant.id);
    _tuner?.syncTuner();
}

/** One frame of the `garden-sequencer` system. */
export function updateGarden(dt: number, playerX: number, playerZ: number): void {
    const right = cameraRight();
    _frame.dt = dt;
    _frame.x = playerX;
    _frame.z = playerZ;
    _frame.rightX = right.x;
    _frame.rightZ = right.z;
    conductor.update(_frame);
    _pulses.settle(dt);
    _refreshAcc += dt;
    if (_refreshAcc >= REFRESH_INTERVAL) {
        _refreshAcc = 0;
        refreshSeeds();
    }
}

if (typeof window !== 'undefined') {
    (window as unknown as { __gardenStats?: () => unknown }).__gardenStats = () =>
        conductor.stats();
}

export function disposeGarden(): void {
    conductor.dispose();
    _pulses.clear();
    seeds.clear();
    _tuner?.disposeTuner();
}
