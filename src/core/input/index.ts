/**
 * Input Module Barrel Export
 * Re-exports all public APIs from the input system
 */

export { initInput } from './input/init-input.ts';
export { keyStates } from './input-types.ts';
export type { KeyStates, InitInputResult } from './input-types.ts';

// Re-export specific utilities if needed by other modules
export { formatSongTitle, filterValidMusicFiles } from './input-types.ts';

// Sub-module exports (for advanced use cases)
export { togglePlaylist } from './playlist-lazy.ts';
export { getIsPlaylistOpen } from './playlist-state.ts';

export {
    initAudioControls,
    toggleMute,
    adjustVolume,
    updateMuteUI,
    handleMuteKey,
    handleVolumeKey
} from './audio-controls.ts';
