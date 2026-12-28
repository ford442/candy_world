/**
 * @file src/world/loaded-map.ts
 * @brief The one parsed map of this page load, and the chunk index that goes with it.
 *
 * Shared by world generation and the start-screen preparation
 * (world-preparation.ts), so whichever asks first pays for the parse.
 */
import type { LoadedCandyMap, MapChunkIndex } from './map-loader.ts';
import {
    clearMapMusicContext,
    deriveMapMusicContext,
    setMapMusicContext,
} from './map-music-context.ts';
import { setMapMetadataSeed } from './world-seed.ts';

let loadedMapPromise: Promise<LoadedCandyMap> | null = null;

function invalidateLoadedMap(): void {
    loadedMapPromise = null;
    clearMapMusicContext();
}

async function loadCurrentMap(): Promise<LoadedCandyMap> {
    const { getMapSourceFromUrl, loadMap } = await import('./map-loader.ts');
    const defaultSource = new URL('../../assets/map.json', import.meta.url).href;
    const source = getMapSourceFromUrl(defaultSource);
    const loaded = await loadMap(source).catch((error) => {
        if (source === defaultSource) throw error;
        console.warn(
            `[MapLoader] Failed to load "${source}", falling back to default map.`,
            error
        );
        return loadMap(defaultSource);
    });
    setMapMetadataSeed(loaded.data.metadata?.seed, loaded.data.metadata?.version);
    setMapMusicContext(deriveMapMusicContext(loaded.data));
    return loaded;
}

export function getLoadedMap(): Promise<LoadedCandyMap> {
    if (!loadedMapPromise) {
        const loading = loadCurrentMap();
        loadedMapPromise = loading;
        // A failed fetch on the start screen must not decide what Enter gets.
        loading.catch(() => {
            if (loadedMapPromise === loading) loadedMapPromise = null;
        });
    }
    return loadedMapPromise;
}

export async function fetchChunkIndex(): Promise<MapChunkIndex | null> {
    const { loadMapChunkIndex } = await import('./map-loader.ts');
    return loadMapChunkIndex();
}

/**
 * The index if it describes `loadedMap`, else null. A stale index (map.json
 * edited without re-running generate:chunk-index) silently drops entities whose
 * ids no longer resolve, so callers use bounding-box queries instead.
 */
export function matchChunkIndex(
    chunkIndex: MapChunkIndex | null,
    loadedMap: LoadedCandyMap
): MapChunkIndex | null {
    if (!chunkIndex || chunkIndex.entityCount === loadedMap.entities.length) return chunkIndex;
    console.warn(
        `[World] Chunk index stale (index has ${chunkIndex.entityCount} entities, ` +
            `loaded map has ${loadedMap.entities.length}) — run "npm run generate:chunk-index". ` +
            'Falling back to bounding-box chunk queries for this session.'
    );
    return null;
}

if (typeof window !== 'undefined') {
    void import('./map-loader.ts').then(({ getMapSourceFromUrl, setupMapHotReload }) => {
        setupMapHotReload(getMapSourceFromUrl('./assets/map.json'), () => {
            invalidateLoadedMap();
            console.log('[MapLoader] Map asset changed, cache invalidated.');
        });
    });
}
