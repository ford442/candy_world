import type { ChannelData } from '../audio/audio-system-core.ts';
import { AudioSystem } from '../audio/audio-system-playback.ts';
import { hasUrlFlag } from '../core/config/url-flags.ts';
import { kickDrumGeyserBatcher } from '../foliage/kick-drum-geyser-batcher.ts';
import { BiomeUniforms, LuminousPlantUniforms } from './biome-uniforms.ts';
import { nightGateFromBias } from './environment/atmosphere-reactivity-core.ts';
import { triggerFaunaImpulse } from './fauna/fauna-system.ts';
import { unlockSystem } from './unlocks.ts';
import { getWeatherSystem } from './weather/lazy.ts';

/** The garden's bar is sixteen sixteenths (`GARDEN_STEPS`, `world/document/garden-flora.ts`). */
const GARDEN_BAR_STEPS = 16;

export interface ScoreCue {
    id: string;
    biome: string;
    /** The tracker channel to match. Absent on a garden cue. */
    channel?: number;
    instrument?: number;
    note?: string;
    rowMod?: number;
    event: string;
    /** Only fires once this unlock is earned (e.g. `island_scholar`). */
    unlock?: string;
    /**
     * A garden cue (Music Garden slice C): the sixteenth of the garden's bar (0..15) on which it
     * fires, when a planted note is heard on it and the player stands in `biome`. A garden cue has
     * no tracker `channel`, `instrument`, `note` or `rowMod`, and a tracker row never fires it.
     */
    gardenStep?: number;
}

// Readonly struct arrays to avoid allocations on iteration
const cueChannels: number[] = [];
const cueBiomes: string[] = [];
const cueInstruments: number[] = [];
const cueNotes: string[] = [];
const cueRowMods: number[] = [];
const cueEvents: string[] = [];
const cueUnlocks: string[] = [];
const cueIds: string[] = [];
/** -1 for a tracker cue; a garden cue's sixteenth (0..15). */
const cueGardenSteps: number[] = [];

let _cuesLoaded = false;
let _cuesLoading = false;
let initialized = false;

// Debug tracking
const debugCues: string[] = [];
let debugCurrentOrder = 0;
let debugCurrentRow = 0;

export async function initLivingScore(): Promise<void> {
    if (_cuesLoaded || _cuesLoading) return;
    _cuesLoading = true;
    try {
        // import.meta.url so Vite emits the file and the URL holds under a sub-prefix.
        const res = await fetch(new URL('../../assets/score-cues.json', import.meta.url).href);
        if (!res.ok) return;
        const data = (await res.json()) as { cues?: ScoreCue[] };
        if (data && Array.isArray(data.cues)) {
            const cues = data.cues;
            for (const cue of cues) {
                const garden = cue.gardenStep !== undefined;
                if (
                    garden &&
                    !(
                        Number.isInteger(cue.gardenStep) &&
                        cue.gardenStep! >= 0 &&
                        cue.gardenStep! < GARDEN_BAR_STEPS
                    )
                ) {
                    console.warn(`Living Score: cue ${cue.id} has a bad gardenStep, skipped`);
                    continue;
                }
                cueIds.push(cue.id);
                cueBiomes.push(cue.biome);
                cueGardenSteps.push(garden ? cue.gardenStep! : -1);
                cueChannels.push(cue.channel ?? -1);
                cueInstruments.push(cue.instrument !== undefined ? cue.instrument : -1);
                cueNotes.push(cue.note || '');
                cueRowMods.push(cue.rowMod || 0);
                cueEvents.push(cue.event);
                cueUnlocks.push(cue.unlock || '');
            }
            _cuesLoaded = true;
        }
    } catch (e) {
        console.warn('Living Score: failed to load score-cues.json', e);
    }
}

// We process the edge queue built by onRowEdge listener
interface EdgeEvent {
    order: number;
    row: number;
    channels: ChannelData[];
}

let pendingEdge: EdgeEvent | null = null;

export function attachLivingScoreAudioListener(audioSystem: AudioSystem): void {
    if (initialized) return;
    audioSystem.onRowEdge = (order, row, channelData) => {
        pendingEdge = { order, row, channels: channelData };
        debugCurrentOrder = order;
        debugCurrentRow = row;
    };
    initialized = true;
}

let sugarCavesShimmerEnvelope = 0;
/** The bias of the last update, for cues fired from outside the tracker edge (`fireScoreCue`). */
let lastDayNightBias = 0.5;

/** The loaded cues a player can bind to a grove composer row (`systems/composer/`). */
export interface ScoreCueInfo {
    id: string;
    biome: string;
    event: string;
    unlock?: string;
}

export function listScoreCues(): ScoreCueInfo[] {
    const out: ScoreCueInfo[] = [];
    for (let i = 0; i < cueIds.length; i++) {
        const info: ScoreCueInfo = { id: cueIds[i], biome: cueBiomes[i], event: cueEvents[i] };
        if (cueUnlocks[i] !== '') info.unlock = cueUnlocks[i];
        out.push(info);
    }
    return out;
}

/**
 * Fire one cue's event by id, as a matching tracker row would: the same events, the same
 * day/night gates, the same `unlock` rule. False for an unknown cue or one still locked.
 */
export function fireScoreCue(id: string): boolean {
    const i = cueIds.indexOf(id);
    if (i < 0) return false;
    if (cueUnlocks[i] !== '' && !unlockSystem.isUnlocked(cueUnlocks[i])) return false;
    fireScoreEvent(i, nightGateFromBias(lastDayNightBias), 1.0 - lastDayNightBias);
    recordDebugCue(cueIds[i]);
    return true;
}

/**
 * The garden heard a planted note on `step` (0..15) while the player stands in `biome`: fire every
 * garden cue addressed to that step and biome, as a tracker row would (same event, same day/night
 * gates, same `unlock` rule). Returns how many fired. Allocation-free; called once per heard step.
 */
export function fireGardenStepCues(step: number, biome: string): number {
    let fired = 0;
    for (let i = 0; i < cueIds.length; i++) {
        if (cueGardenSteps[i] !== step || cueBiomes[i] !== biome) continue;
        if (fireScoreCue(cueIds[i])) fired++;
    }
    return fired;
}

export function updateLivingScore(
    audioSystem: AudioSystem,
    dayNightBias: number,
    dt: number
): void {
    lastDayNightBias = dayNightBias;
    if (!_cuesLoaded) return;
    if (!initialized) attachLivingScoreAudioListener(audioSystem);

    // Apply envelope decays for luminous plants and cave shimmer
    const luminous = LuminousPlantUniforms.intensity;
    if (luminous) {
        luminous.value = Math.max(0.1, luminous.value - dt * 1.5);
    }

    // We maintain our own envelope for sugar cave shimmer since bindings overwrite it
    sugarCavesShimmerEnvelope = Math.max(0, sugarCavesShimmerEnvelope - dt * 2.0);
    if (sugarCavesShimmerEnvelope > 0) {
        const caves = BiomeUniforms.sugarCaves.shimmer;
        caves.value = Math.max(caves.value, sugarCavesShimmerEnvelope);
    }

    if (!pendingEdge) return;
    const { row, channels } = pendingEdge;
    pendingEdge = null; // Consume

    const nightGate = nightGateFromBias(dayNightBias);
    const marketGate = 1.0 - dayNightBias;

    for (let i = 0; i < cueChannels.length; i++) {
        if (cueGardenSteps[i] >= 0) continue; // a garden cue: only a heard garden step fires it
        const channel = cueChannels[i];
        const src = channels[channel];
        if (!src) continue;
        if (cueUnlocks[i] !== '' && !unlockSystem.isUnlocked(cueUnlocks[i])) continue;

        const inst = src.instrument;
        const noteStr = src.note || '';

        let match = true;

        if (cueInstruments[i] !== -1 && inst !== cueInstruments[i]) {
            match = false;
        }
        if (match && cueNotes[i] !== '' && noteStr !== cueNotes[i]) {
            match = false;
        }
        if (match && cueRowMods[i] > 0 && row % cueRowMods[i] !== 0) {
            match = false;
        }

        if (match && (inst > 0 || noteStr !== '')) {
            fireScoreEvent(i, nightGate, marketGate);
            recordDebugCue(cueIds[i]);
        }
    }

    if (hasUrlFlag('debugScore')) {
        updateScoreDebugUI();
    }
}

function fireScoreEvent(cueIndex: number, nightGate: number, marketGate: number) {
    const event = cueEvents[cueIndex];

    switch (event) {
        case 'lanternPhrase': {
            const lanterns = BiomeUniforms.nightMarket.shimmer;
            lanterns.value = Math.max(lanterns.value, 1.0 * marketGate);
            break;
        }

        case 'geyserBurst':
            if (
                kickDrumGeyserBatcher &&
                typeof (kickDrumGeyserBatcher as any).triggerErupt === 'function'
            ) {
                (kickDrumGeyserBatcher as any).triggerErupt();
            }
            break;

        case 'cavePulse':
            sugarCavesShimmerEnvelope = 1.0 * nightGate;
            break;

        case 'islandGlow': {
            const luminous = LuminousPlantUniforms.intensity;
            if (luminous) luminous.value = Math.max(luminous.value, 1.0 * nightGate);
            break;
        }

        case 'faunaImpulse':
            triggerFaunaImpulse(5);
            break;

        case 'weatherBump': {
            const ws = getWeatherSystem();
            if (ws) {
                ws.intensity = Math.min(1.0, ws.intensity + 0.1);
            }
            break;
        }
    }
}

function recordDebugCue(id: string) {
    debugCues.unshift(id);
    if (debugCues.length > 8) {
        debugCues.pop();
    }
}

export function getLivingScoreDebugState() {
    return {
        order: debugCurrentOrder,
        row: debugCurrentRow,
        lastFiredCues: debugCues,
    };
}

// Minimal overlay for ?debugScore=1
let scoreDebugOverlay: HTMLElement | null = null;

function updateScoreDebugUI() {
    if (!scoreDebugOverlay) {
        if (!hasUrlFlag('debugScore')) return;
        scoreDebugOverlay = document.createElement('div');
        Object.assign(scoreDebugOverlay.style, {
            position: 'fixed',
            bottom: '10px',
            right: '10px',
            background: 'rgba(0,0,0,0.8)',
            color: '#0f0',
            padding: '10px',
            fontFamily: 'monospace',
            fontSize: '12px',
            zIndex: '9999',
            pointerEvents: 'none',
        });
        document.body.appendChild(scoreDebugOverlay);
    }

    const state = getLivingScoreDebugState();
    scoreDebugOverlay.innerHTML = `
        <strong>Living Score</strong><br>
        Order: ${state.order}<br>
        Row: ${state.row}<br>
        Cues:<br>
        ${state.lastFiredCues.map((c) => `- ${c}`).join('<br>')}
    `;
}
