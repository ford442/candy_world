/**
 * Boot side of the quality governor: the player's "Adaptive quality" switch,
 * the `?governor=` flag, the display probe and the lazy load. The controller and
 * its levers are the `quality-governor` chunk, fetched once the loop is running.
 *
 * `?governor=0` keeps it out (dynamic resolution then behaves as it does without
 * one). Automation runs without it, so captures stay deterministic;
 * `?governor=1` runs it there too.
 */

import { getUrlFlag } from '../core/config/url-flags.ts';
import { isAutomation } from '../core/platform/run-mode.ts';
import type { GovernorRuntime } from './quality-governor-runtime.ts';

export const ADAPTIVE_QUALITY_KEY = 'candy.adaptiveQuality';

/** This page's choice, which holds when storage is unavailable. */
let chosen: boolean | null = null;

/** The player's switch. On unless they turned it off. */
export function isAdaptiveQualityEnabled(): boolean {
    if (chosen !== null) return chosen;
    try {
        return localStorage.getItem(ADAPTIVE_QUALITY_KEY) !== '0';
    } catch {
        return true;
    }
}

export function setAdaptiveQualityEnabled(enabled: boolean): void {
    chosen = enabled;
    try {
        localStorage.setItem(ADAPTIVE_QUALITY_KEY, enabled ? '1' : '0');
    } catch {
        /* storage is unavailable (private mode): the choice lasts for this page */
    }
    runtime?.setEnabled(enabled);
}

export function isGovernorAllowed(): boolean {
    const flag = getUrlFlag('governor');
    if (flag === '0') return false;
    return flag === '1' || !isAutomation();
}

let runtime: GovernorRuntime | null = null;
let requested = false;

// The three shortest frame intervals seen while booting, shortest first. The
// third of them is the display's refresh interval, proof against one stray.
const shortest = [Infinity, Infinity, Infinity];
let probeLast = 0;

function probe(now: number): void {
    if (runtime) return;
    const dt = now - probeLast;
    if (probeLast > 0 && dt >= 4 && dt < shortest[2]) {
        shortest[2] = dt;
        shortest.sort((a, b) => a - b);
    }
    probeLast = now;
    requestAnimationFrame(probe);
}

/** Watch frame intervals from boot, before the world is heavy enough to matter. */
export function startRefreshProbe(): void {
    if (typeof requestAnimationFrame !== 'function' || !isGovernorAllowed()) return;
    requestAnimationFrame(probe);
}

function load(): void {
    requested = true;
    if (!isGovernorAllowed()) return;
    void import('./quality-governor-runtime.ts')
        .then(({ createGovernorRuntime }) => {
            runtime = createGovernorRuntime({
                refreshMs: Number.isFinite(shortest[2]) ? shortest[2] : 0,
                enabled: isAdaptiveQualityEnabled(),
            });
        })
        .catch((err) => console.warn('[QualityGovernor] unavailable', err));
}

/** Top of every rendered frame. Any level change applies before this frame draws. */
export function governorBeginFrame(now: number): void {
    if (runtime) runtime.beginFrame(now);
    else if (!requested) load();
}

export function governorEndFrame(now: number): void {
    runtime?.endFrame(now);
}

export function governorGpuFrame(ms: number): void {
    runtime?.gpuFrame(ms);
}
