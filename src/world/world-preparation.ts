/**
 * @file src/world/world-preparation.ts
 * @brief Builds the world in idle time while the start screen is up.
 *
 * `prepareWorld(path)` loads the map (and, on the Play path, spawns the ring
 * around the spawn point) before the player presses Enter. `generateMap()` then
 * adopts the result, finished or not. A path change cancels it, which despawns
 * whatever it spawned. Everything that means "the player is in the world"
 * (discovery, chunk streaming, decorators, colliders) waits for adoption.
 * See docs/WORLD_FOOTPRINT.md ("Preparing on the start screen").
 */
import { hasUrlFlag } from '../core/config/url-flags.ts';
import { getLoadMemoryTier, type LoadMemoryTier } from '../core/config.ts';
import type { StartupPath } from '../core/startup-profile.ts';
import { endPhase, startPhase } from '../utils/startup-profiler.ts';
import { ChunkStreamer, getActiveChunkStreamer, setActiveChunkStreamer } from './chunk-streamer.ts';
import type { WeatherSystem } from './generation-utils.ts';
import { IdlePacer } from './idle-pacer.ts';
import { fetchChunkIndex, getLoadedMap, matchChunkIndex } from './loaded-map.ts';
import type { LoadedCandyMap } from './map-loader.ts';
import { reset as resetSpawnTracker } from './spawn-tracker.ts';

/** `entities`: map + spawn ring. `map`: parsed map only. */
export type PreparationScope = 'entities' | 'map' | 'none';

export interface WorldPreparation {
    readonly path: StartupPath;
    readonly scope: PreparationScope;
    /** Never rejects. False when it was cancelled or failed: generate from scratch. */
    readonly ready: Promise<boolean>;
    /** Stop, and despawn anything already spawned. */
    cancel(): void;
}

export interface PreparedWorld {
    loadedMap: LoadedCandyMap;
    /** Holds a complete spawn ring; not streaming until `startStreaming()`. */
    streamer: ChunkStreamer;
    /** Ring entities that existed before Enter asked for the world. */
    preparedCount: number;
}

/** Live report for devtools and tests (`window.__worldPreparation`). */
export interface WorldPreparationReport {
    path: StartupPath;
    scope: PreparationScope;
    status: 'preparing' | 'ready' | 'adopted' | 'cancelled' | 'failed';
}

export function preparationScopeFor(
    path: StartupPath,
    options: { memoryTier: LoadMemoryTier; disabled?: boolean; outdoorSetBuilt?: boolean }
): PreparationScope {
    if (options.disabled) return 'none';
    if (options.memoryTier === 'low' || options.memoryTier === 'critical') return 'none';
    if (path === 'explore') return 'map';
    if (path !== 'play') return 'none';
    // Booted as Lobby, switched to Play: Enter rebuilds the grass meshes with the
    // outdoor set, which would drop grass planted before that.
    return options.outdoorSetBuilt === false ? 'map' : 'entities';
}

class Preparation implements WorldPreparation {
    readonly ready: Promise<boolean>;
    private loadedMap: LoadedCandyMap | null = null;
    private streamer: ChunkStreamer | null = null;
    private readonly pacer = new IdlePacer();
    private over = false;
    private readonly report: WorldPreparationReport;

    constructor(
        readonly path: StartupPath,
        readonly scope: PreparationScope,
        weatherSystem: WeatherSystem
    ) {
        this.report = { path, scope, status: 'preparing' };
        if (typeof window !== 'undefined') window.__worldPreparation = this.report;
        this.ready = this.run(weatherSystem).catch((error) => {
            // A failure after cancel() is the cancellation, not news.
            if (!this.over) {
                console.warn('[World] Preparation failed; Enter will generate instead:', error);
                this.stop('failed');
            }
            return false;
        });
    }

    private async run(weatherSystem: WeatherSystem): Promise<boolean> {
        startPhase('World Prepare');
        try {
            await this.pacer.pause();
            if (this.over) return false;
            const wantsRing = this.scope === 'entities';
            const indexPromise = wantsRing ? fetchChunkIndex() : null;
            const loadedMap = await getLoadedMap();
            const chunkIndex = indexPromise && matchChunkIndex(await indexPromise, loadedMap);
            if (this.over) return false;

            if (wantsRing) {
                resetSpawnTracker();
                const streamer = new ChunkStreamer(loadedMap, weatherSystem, chunkIndex);
                this.streamer = streamer;
                // Active from the start, so every route that replaces the world disposes it.
                setActiveChunkStreamer(streamer);
                await streamer.prepareSpawnRing(this.pacer);
                if (this.over) return false;
                this.loadedMap = loadedMap;
            }
            this.report.status = 'ready';
            return true;
        } finally {
            endPhase('World Prepare');
        }
    }

    /** Finish now and hand the ring over; null when there is none to hand over. */
    async adopt(): Promise<PreparedWorld | null> {
        const preparedCount = this.streamer?.spawnedCount ?? 0;
        this.pacer.hurry();
        const ok = await this.ready;
        if (!ok || this.over) return null;
        this.over = true;
        this.report.status = 'adopted';
        if (!this.streamer || !this.loadedMap) return null; // map only: already cached
        return { loadedMap: this.loadedMap, streamer: this.streamer, preparedCount };
    }

    cancel(): void {
        if (!this.over) this.stop('cancelled');
    }

    private stop(status: 'cancelled' | 'failed'): void {
        this.over = true;
        this.report.status = status;
        if (current === this) current = null;
        if (this.streamer) {
            if (getActiveChunkStreamer() === this.streamer) setActiveChunkStreamer(null);
            else this.streamer.dispose();
            resetSpawnTracker();
        }
        this.pacer.hurry();
    }
}

let current: Preparation | null = null;

/**
 * Start preparing `path`, or return the preparation already under way for it.
 * One for another path is cancelled first. Null when nothing is to be prepared.
 */
export function prepareWorld(
    path: StartupPath,
    weatherSystem: WeatherSystem,
    options: { outdoorSetBuilt?: boolean } = {}
): WorldPreparation | null {
    const scope = preparationScopeFor(path, {
        ...options,
        memoryTier: getLoadMemoryTier(),
        disabled: hasUrlFlag('no_prepare'),
    });
    if (current && current.path === path && current.scope === scope) return current;
    cancelWorldPreparation();
    if (scope !== 'none') current = new Preparation(path, scope, weatherSystem);
    return current;
}

export function cancelWorldPreparation(): void {
    current?.cancel();
}

/**
 * Take over the spawn ring prepared for `path`, waiting for it if it is still
 * being built. Null (with any other preparation cancelled) means generate.
 */
export async function adoptWorldPreparation(path: StartupPath): Promise<PreparedWorld | null> {
    const preparation = current;
    if (!preparation) return null;
    if (preparation.path !== path) {
        preparation.cancel();
        return null;
    }
    const prepared = await preparation.adopt();
    if (current === preparation) current = null;
    return prepared;
}
