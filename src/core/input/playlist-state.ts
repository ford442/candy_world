/**
 * Shared playlist state. Split out of playlist-manager.ts so playlist-ui.ts and
 * playlist-events.ts can read it without importing the manager, which imports
 * both of them (#1827). Stays in `app`: the pointer-lock and keyboard handlers
 * read the open flag before (and whether or not) the `playlist` chunk loads.
 */
import type { PlaylistManagerState } from './playlist-types.ts';

// Shared State Instance
const _state: PlaylistManagerState = {
    isPlaylistOpen: false,
    wasPausedBeforePlaylist: false,
    lastFocusedElement: null,
    releaseJukeboxFocus: null,

    playlistOverlay: null,
    playlistBackdrop: null,
    playlistList: null,
    closePlaylistBtn: null,
    playlistCloseX: null,
    playlistUploadInput: null,
    addSongsBtn: null,
    openJukeboxBtn: null,
    nowPlayingContainer: null,
    nowPlayingText: null,
    nowPlayingStatusText: null,

    audioSystemRef: null,
    controlsRef: null,
    instructionsRef: null,
};

/**
 * Accessor for the shared state
 */
export function getPlaylistManagerState(): PlaylistManagerState {
    return _state;
}

let _toggle: () => void = () => {};

/** Check if the playlist is open. */
export function getIsPlaylistOpen(): boolean {
    return _state.isPlaylistOpen;
}

/** Set the open state (the pointer-lock handler forces the playlist closed). */
export function setIsPlaylistOpen(value: boolean): void {
    _state.isPlaylistOpen = value;
}

/** The focus trap's release function while the jukebox is open. */
export function getReleaseJukeboxFocus(): (() => void) | null {
    return _state.releaseJukeboxFocus;
}

export function setReleaseJukeboxFocus(fn: (() => void) | null): void {
    _state.releaseJukeboxFocus = fn;
}

/** playlist-manager.ts registers togglePlaylist() here for the keyboard handler. */
export function setPlaylistToggle(toggle: () => void): void {
    _toggle = toggle;
}

export function requestPlaylistToggle(): void {
    _toggle();
}
