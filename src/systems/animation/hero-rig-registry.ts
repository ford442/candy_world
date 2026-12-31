/**
 * The registered hero rigs and their per-frame update: the only part of the
 * hero clip player the game loop needs at boot. The player itself
 * (`clip-player.ts`) loads with whatever registers the first rig.
 */

import type { HeroRig } from './clip-player.ts';

/** By rig name. Module-level so any system can reach a rig without init-order plumbing. */
export const heroRigs = new Map<string, HeroRig>();

/**
 * Advance every registered rig. One call per frame from the game loop; this is
 * the *only* animation hook the loop needs to know about.
 */
export function updateHeroAnimations(dt: number): void {
    if (heroRigs.size === 0) return;
    for (const rig of heroRigs.values()) rig.update(dt);
}
