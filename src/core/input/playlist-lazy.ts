/**
 * Lazy jukebox loader: the only playlist code that ships in `app`, with playlist-state.ts.
 *
 * The rest (playlist-manager.ts, -ui.ts, -events.ts) is the `playlist` chunk
 * (`vite.config.js`). Nothing needs it before the player opens the jukebox, picks a music
 * file or drops one on the page, so each of those loads it.
 */

import type { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import type { AudioSystem } from '../../audio/audio-system';
import { showToast } from '../../utils/toast.ts';

type PlaylistModule = typeof import('./playlist-manager.ts');

let _mod: PlaylistModule | null = null;
let _load: Promise<PlaylistModule | null> | null = null;
let _opening = false;
let _init: ((mod: PlaylistModule) => void) | null = null;

/** Start (or reuse) the import. Resolves null, after telling the player, when it fails; the next call retries. */
function loadPlaylist(): Promise<PlaylistModule | null> {
    _load ??= import('./playlist-manager.ts').then(
        (mod) => {
            _init?.(mod);
            _mod = mod;
            return mod;
        },
        (err: unknown) => {
            _load = null;
            console.warn('[Playlist] Could not load the jukebox:', err);
            showToast('The jukebox could not load. Try again.', '⚠️');
            return null;
        }
    );
    return _load;
}

/** Wire the triggers that load the chunk. Called once, from `initInput()`. */
export function initPlaylist(
    audioSystem: AudioSystem,
    controls: PointerLockControls,
    instructions: HTMLElement | null
): void {
    _init = (mod) => mod.initPlaylistManager(audioSystem, controls, instructions);

    // initPlaylistManager() replaces both callbacks, so each of these runs only until the load.
    audioSystem.onPlaylistUpdate = () => {
        void loadPlaylist().then((mod) => {
            if (mod) audioSystem.onPlaylistUpdate?.(audioSystem.getPlaylist());
        });
    };
    audioSystem.onTrackChange = (index: number) => {
        void loadPlaylist().then((mod) => {
            if (mod) audioSystem.onTrackChange?.(index);
        });
    };

    document.getElementById('openJukeboxBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePlaylist();
    });

    // The start screen's upload button. The file picker needs the click itself, so it opens
    // from here, and the chunk loads behind it (the U key clicks the input directly).
    const musicUpload = document.getElementById('musicUpload') as HTMLInputElement | null;
    if (!musicUpload) return;
    document.getElementById('musicUploadBtn')?.addEventListener('click', () => musicUpload.click());
    musicUpload.addEventListener('click', () => void loadPlaylist());
    musicUpload.addEventListener('change', () => {
        void loadPlaylist().then((mod) => mod?.handleLegacyMusicUpload(audioSystem, musicUpload));
    });
}

/**
 * Open or close the jukebox. The first open waits for the chunk; every later call, and so
 * every close, runs in the caller's event, which re-locking the pointer needs.
 */
export function togglePlaylist(): void {
    if (_mod) {
        _mod.togglePlaylist();
        return;
    }
    if (_opening) return;
    _opening = true;
    void loadPlaylist().then((mod) => {
        _opening = false;
        mod?.togglePlaylist();
    });
}

/** Keys of the open jukebox. True when it used the key. */
export function handlePlaylistKeyDown(event: KeyboardEvent): boolean {
    return _mod?.handlePlaylistKeyDown(event) ?? false;
}

/** Clears the jukebox buttons' pressed look. True when the jukebox used the key. */
export function handlePlaylistKeyUp(event: KeyboardEvent): boolean {
    return _mod?.handlePlaylistKeyUp(event) ?? false;
}
