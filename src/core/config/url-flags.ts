import { isAutomation } from '../platform/run-mode.ts';

// ---------------------------------------------------------------------------
// FEATURE FLAGS
//
// URL query params let you disable heavy subsystems without touching code:
//   ?no_luminous          — skip luminous plant batcher + lake-island plants
//   ?no_musical           — skip musical flora (arpeggio fern, vibrato violet, etc.)
//   ?no_procedural        — skip procedural extras (random filler objects)
//   ?no_batchers          — skip tree / mushroom / flower GPU batch systems
//   ?no_audio_react       — skip beat-sync and music-reactivity hooks
//   ?no_fireflies         — skip firefly particle system
//   ?no_grass             — skip GPU grass instancing
//   ?no_prepare           — generate the world on Enter instead of preparing it while the
//                           start screen is up (docs/WORLD_FOOTPRINT.md)
//   ?no_fauna             — skip ambient fauna boids + batchers
//   ?no_awakened          — skip durable glow for music-awakened flora (on by default;
//                           the Sugar Caves door counts awakened flora)
//   ?legacyRead=0         — stop reading the pre-WorldDocument stores (on this release)
//   ?presence=1           — show shared-presence opt-in UI (still requires explicit join)
//   ?world=<uuid>         — open a shared world and join its room (docs/SHARED_WORLDS.md)
//   ?no_generative        — opt out of the default generative soundtrack (or ?music=tracker)
//   ?no_dsp               — play it through Web Audio nodes (SynthVoice) instead of the
//                           garden DSP AudioWorklet (docs/MUSIC_GARDEN.md)
//   ?photo=1              — cinematic photo mode (or ?mode=photo)
//   ?lights=1             — show local point/spot helpers (also implied by ?debug=1)
//   ?no_clustered         — skip Forward+ clustered local lights (tiny Three.js pool only)
//   ?governor=0           — no quality governor: nothing steps quality down or up but
//                           dynamic resolution (docs/QUALITY_GOVERNOR.md)
//   ?governor=1           — run the governor in automation too, where it is off
//   ?gi=off|on|high|debug — lightweight GI probe volume: skip / force on / force
//                           on at high density / force on with probe gizmos
//                           (gizmos also implied by ?debug=1)
//   ?shadowSoft=0..1      — live-tunable sun shadow softness (also a ?debug=1 slider)
//   ?pcss=1|0             — force the cheap PCSS-style contact term on/off (high tier)
//   ?ao / ?ao=1 / ?no_ao  — WebGPU GTAO (off on low; high postfx implies on)
//   ?env=on|off           — shared dream-sky env map on candy presets
//                           (off on low / CI; force either way)
//   ?coat=on|off          — clearcoat lobe on candy presets (off on low; the
//                           coat is a whole second specular lobe)
//   ?no_gpu_compute       — force WASM/JS fallback for batch LOD + foliage scalar batches
//   ?nativeMusicAccum=0   — force TS arpeggio_grove channel accumulate (A/B vs AS)
//   ?nativeMusicAccum=1   — prefer AS accumulate when candy_physics export present (default)
//   ?debugPhysics=1       — dynamic rigid-body staging area + collider gizmos
//                           (G respawns props, B fires a radial blast)
//   ?softBody=1           — EXPERIMENTAL cloth banner prototype (H resets it).
//                           Default off; refused on the `low` graphics tier
//                           (WebGL / CI) unless forced with ?softBody=force
//   ?heroAnim=1           — hero clip animation staging area: one glTF rig on a
//                           pedestal near spawn (J cycles clips, K stop/start)
//   ?season=autumn        — pin a season (spring|summer|autumn|winter); never saved
//   ?seasonSpeed=N        — run the season calendar N× fast from page load
//                           (docs/SEASONS.md)
//
//   ?renderInAutomation=1 — under a test harness only: draw the world, spawn all of
//                           it and hold the player still (tests/frame-sanity.mjs).
//                           Does nothing in a player's browser
//
//   ?preset=minimal       — safe mode: boot=core + safe + no_batchers, no_luminous,
//                           no_musical, no_fauna, no_gpu_compute (expanded by the
//                           inline script in index.html before modules load)
//
// Combine flags to isolate regressions: ?no_luminous&no_musical
// All flags default to ENABLED (absent = feature on).
//
// Debug hooks (window.setTimeOfDay / window.setCircadianTimeOfDay) install only
// in dev builds, under automated captures (webdriver / __IS_FULL_BOOT_TEST), or
// with ?debug=1 or ?debugCircadian=1 — see areDebugHooksEnabled().
// ---------------------------------------------------------------------------

export function hasUrlFlag(key: string): boolean {
    try {
        return new URLSearchParams(window.location.search).has(key);
    } catch {
        return false; // non-browser (test) environment — all features on
    }
}

/** Read a *valued* URL flag, e.g. ?postfx=low → 'low'. Returns null when absent. */
export function getUrlFlag(key: string): string | null {
    try {
        return new URLSearchParams(window.location.search).get(key);
    } catch {
        return null; // non-browser (test) environment
    }
}

/**
 * Whether window-level debug hooks (time of day, later season) may be installed.
 * Visual regression qualifies through `__IS_FULL_BOOT_TEST`, which is why the
 * hooks cannot sit behind `?debugCircadian` alone: the capture tool never passes it.
 */
export function areDebugHooksEnabled(): boolean {
    return (
        import.meta.env?.DEV === true ||
        isAutomation() ||
        getUrlFlag('debug') === '1' ||
        getUrlFlag('debugCircadian') === '1'
    );
}

/** @internal postfx resolution */
export const _hasFlag = hasUrlFlag;
/** @internal postfx resolution */
export const _getFlag = getUrlFlag;

export function isPresenceFeatureEnabled(): boolean {
    if (hasUrlFlag('presence')) return true;
    // A shared world link (#1975) joins that world's room.
    if (hasUrlFlag('world')) return true;
    const flag = getUrlFlag('presence');
    if (flag === '1' || flag === '') return true;
    try {
        if (
            typeof localStorage !== 'undefined' &&
            localStorage.getItem('candy_presence_opt_in') === '1'
        ) {
            return true;
        }
    } catch {
        /* private mode */
    }
    return false;
}

export const FEATURE_FLAGS = {
    luminousPlants: !hasUrlFlag('no_luminous'),
    myceliumRealm: !hasUrlFlag('no_mycelium'),
    musicalFlora: !hasUrlFlag('no_musical'),
    proceduralExtras: !hasUrlFlag('no_procedural'),
    batchers: !hasUrlFlag('no_batchers'),
    audioReactivity: !hasUrlFlag('no_audio_react'),
    fireflies: !hasUrlFlag('no_fireflies'),
    grass: !hasUrlFlag('no_grass'),
    fauna: !hasUrlFlag('no_fauna'),
    /**
     * Persist soft glow for music-awakened flora across reloads. On by default
     * (#1974): the Sugar Caves door is gated on the awakened count. `?no_awakened`
     * turns it off.
     */
    awakenedPersistence: !hasUrlFlag('no_awakened'),
    /**
     * Keep reading (and importing from) the six pre-WorldDocument stores. On for
     * one release so a rollback loses nothing; `?legacyRead=0` turns it off.
     */
    legacyRead: getUrlFlag('legacyRead') !== '0',
    /** Shared multiplayer presence UI + networking (opt-in join; no traffic until joined). */
    get presence(): boolean {
        return isPresenceFeatureEnabled();
    },
    /**
     * In-browser generative soundtrack. On by default (#1976): it plays until the
     * player loads a tracker file, which takes over. `?no_generative` or
     * `?music=tracker` opt out; `?generative=1` / `?music=generative` still force it.
     * Drives music-reactivity from sequencer events instead of FFT/VU analysis.
     */
    generativeMusic:
        hasUrlFlag('generative') ||
        getUrlFlag('music') === 'generative' ||
        (!hasUrlFlag('no_generative') && getUrlFlag('music') !== 'tracker'),
    /**
     * Garden DSP engine (candy_dsp.wasm in an AudioWorklet) for the generative
     * soundtrack. On by default when the module was built; `?no_dsp` keeps the
     * Web Audio node voices (SynthVoice), which are also the automatic fallback.
     */
    gardenDsp: !hasUrlFlag('no_dsp'),
    /** Cinematic photo mode (?photo=1 or ?mode=photo). */
    photoMode:
        !hasUrlFlag('no_photo') ||
        hasUrlFlag('photo') ||
        getUrlFlag('mode') === 'photo',
    /** Forward+ clustered local lights. Off via `?no_clustered` or graphics `low`. */
    clusteredLights: !hasUrlFlag('no_clustered'),
} as const;

// Log active overrides once at startup so the console makes the state obvious.
if (typeof window !== 'undefined') {
    const disabled = Object.entries(FEATURE_FLAGS)
        .filter(([, v]) => !v)
        .map(([k]) => k);
    if (disabled.length > 0) {
        console.warn(`[FeatureFlags] Disabled via URL: ${disabled.join(', ')}`);
    }
}
