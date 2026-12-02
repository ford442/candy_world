// src/systems/unlocks.ts

import { announceQuest } from '../ui/announcer.ts';
import { showToast } from '../utils/toast.ts';

export interface UnlockRequirement {
    itemId: string;
    count: number;
}

export interface UnlockDefinition {
    id: string;
    name: string;
    description: string;
    requirements: UnlockRequirement[];
    icon: string;
}

export const UNLOCK_DEFINITIONS: Record<string, UnlockDefinition> = {
    arpeggio_shield: {
        id: 'arpeggio_shield',
        name: 'Arpeggio Shield',
        description: 'A crystalline barrier powered by harmonic resonance.',
        requirements: [{ itemId: 'fern_core', count: 3 }],
        icon: '🛡️',
    },
    jitter_mines: {
        id: 'jitter_mines',
        name: 'Jitter Mines',
        description: 'Proximity mines crafted from unstable vibrato nectar.',
        requirements: [{ itemId: 'vibrato_nectar', count: 5 }],
        icon: '💣',
    },
    shrine_master: {
        id: 'shrine_master',
        name: 'Shrine Master',
        description: 'Unlock the secrets of the ancients.',
        requirements: [{ itemId: 'shrine_token', count: 3 }],
        icon: '🏛️',
    },
    chord_strike: {
        id: 'chord_strike',
        name: 'Chord Strike',
        description: 'A devastating blast powered by pure melody. (Press V)',
        requirements: [{ itemId: 'harmony_orb', count: 3 }],
        icon: '🎶',
    },
    resonance_tuner: {
        id: 'resonance_tuner',
        name: 'Resonance Tuner',
        description: 'Fine-tune your frequency perception to detect hidden harmonics.',
        requirements: [{ itemId: 'chime_shard', count: 10 }],
        icon: '🎵',
    },
    snap_core: {
        id: 'snap_core',
        name: 'Snap Core',
        description: 'A rhythmic core that reflects incoming projectiles.',
        requirements: [{ itemId: 'snap_shard', count: 3 }],
        icon: '💥',
    },
    island_scholar: {
        id: 'island_scholar',
        name: 'Island Scholar',
        description: 'Discovered the hidden core of Melody Lake Island.',
        requirements: [{ itemId: 'lake_core', count: 1 }],
        icon: '🏝️',
    },
    groove_boots: {
        id: 'groove_boots',
        name: 'Groove Boots',
        description: 'Magic boots that let you move faster when the beat swings.',
        requirements: [{ itemId: 'bounce_shroom', count: 5 }],
        icon: '🥾',
    },
    wind_anchor: {
        id: 'wind_anchor',
        name: 'Wind Anchor',
        description: 'Grants immunity to the pushing forces of the BPM Wind.',
        requirements: [{ itemId: 'heavy_stone', count: 3 }],
        icon: '⚓',
    },
    // Music Garden seed packets (slice C): gathered from ripe garden plants and the First Bloom
    // Melody. Rhythm plants (drum puffball, bass root) grow root seeds, melodic ones (chime
    // tulip, arp vine) grow vine seeds.
    bass_roots: {
        id: 'bass_roots',
        name: 'Bass Roots',
        description: 'A packet of root seeds: plant bass roots in build mode.',
        requirements: [{ itemId: 'root_seed', count: 1 }],
        icon: '🥕',
    },
    arp_vines: {
        id: 'arp_vines',
        name: 'Arp Vines',
        description: 'A packet of vine seeds: plant arp vines in build mode.',
        requirements: [{ itemId: 'vine_seed', count: 1 }],
        icon: '🌀',
    },
    garden_tuning: {
        id: 'garden_tuning',
        name: 'Garden Tuning',
        description:
            'Two of each seed packet: look at a planted instrument and tune what it plays.',
        requirements: [
            { itemId: 'root_seed', count: 2 },
            { itemId: 'vine_seed', count: 2 },
        ],
        icon: '🎚️',
    },
};

/**
 * Called at the end of every `harvest`, after the inventory holds the new
 * count. `amount` is what this harvest added (`chime_shard` adds 3 at a time),
 * `total` is the count afterwards.
 */
export type HarvestListener = (itemId: string, amount: number, total: number) => void;

class UnlockSystem {
    private inventory: Record<string, number>;
    private unlocks: Set<string>;
    /** One-shot sources already harvested (`heavy_stone:island:0`, `bounce_shroom:12,-40`). */
    private harvestedSites: Set<string>;
    private storageKey: string;
    private harvestListeners: HarvestListener[] = [];

    constructor() {
        this.inventory = {};
        this.unlocks = new Set();
        this.harvestedSites = new Set();
        this.storageKey = 'candy_world_unlocks';
        this.load();
    }

    private load(): void {
        try {
            if (typeof localStorage === 'undefined') return;
            const data = localStorage.getItem(this.storageKey);
            if (data) {
                const parsed = JSON.parse(data) as {
                    inventory?: Record<string, number>;
                    unlocks?: unknown;
                    sites?: unknown;
                };
                this.inventory = parsed.inventory || {};
                if (Array.isArray(parsed.unlocks)) {
                    parsed.unlocks.forEach((u: string) => this.unlocks.add(u));
                }
                if (Array.isArray(parsed.sites)) {
                    parsed.sites.forEach((s: string) => this.harvestedSites.add(s));
                }
            }
        } catch (e) {
            console.warn('UnlockSystem: Failed to load', e);
        }
    }

    private save(): void {
        try {
            if (typeof localStorage === 'undefined') return;
            const data = {
                inventory: this.inventory,
                unlocks: Array.from(this.unlocks),
                sites: Array.from(this.harvestedSites),
            };
            localStorage.setItem(this.storageKey, JSON.stringify(data));
        } catch (e) {
            console.warn('UnlockSystem: Failed to save', e);
        }
    }

    /**
     * Harvest an item from the world.
     * @param itemId The ID of the item (e.g., 'fern_core')
     * @param amount Amount to add
     * @param displayName Display name for the toast
     */
    public harvest(itemId: string, amount: number = 1, displayName: string = 'Item'): void {
        if (!this.inventory[itemId]) {
            this.inventory[itemId] = 0;
        }
        this.inventory[itemId] += amount;

        showToast(`Harvested: ${displayName} (${this.inventory[itemId]})`, '🎒', 3000);
        console.log(
            `[UnlockSystem] Harvested ${amount}x ${itemId}. Total: ${this.inventory[itemId]}`
        );

        this.checkUnlocks();
        this.save();
        this.notifyHarvest(itemId, amount);
    }

    /**
     * Listen for harvests made by this player (not `restore`, which merges a saved
     * world). Not a `ProgressKind`: harvest counts already reach other players
     * through `inventory` in the world document. Returns an unsubscribe function.
     */
    public onHarvest(listener: HarvestListener): () => void {
        this.harvestListeners.push(listener);
        return () => {
            const i = this.harvestListeners.indexOf(listener);
            if (i >= 0) this.harvestListeners.splice(i, 1);
        };
    }

    private notifyHarvest(itemId: string, amount: number): void {
        if (this.harvestListeners.length === 0) return;
        const total = this.inventory[itemId] ?? 0;
        for (const listener of this.harvestListeners.slice()) {
            try {
                listener(itemId, amount, total);
            } catch (err) {
                console.warn('[UnlockSystem] Harvest listener failed:', err);
            }
        }
    }

    /**
     * Consume an item from the inventory.
     * @param itemId The ID of the item
     * @param amount Amount to consume
     * @returns True if successful (enough items), False otherwise
     */
    public consume(itemId: string, amount: number = 1): boolean {
        if (!this.inventory[itemId] || this.inventory[itemId] < amount) {
            return false;
        }
        this.inventory[itemId] -= amount;
        this.save();
        console.log(
            `[UnlockSystem] Consumed ${amount}x ${itemId}. Remaining: ${this.inventory[itemId]}`
        );
        return true;
    }

    /**
     * Check if any new abilities should be unlocked based on current inventory.
     */
    public checkUnlocks(): void {
        for (const key in UNLOCK_DEFINITIONS) {
            if (this.unlocks.has(key)) continue;

            const def = UNLOCK_DEFINITIONS[key];
            let conditionsMet = true;

            for (const req of def.requirements) {
                const current = this.inventory[req.itemId] || 0;
                if (current < req.count) {
                    conditionsMet = false;
                    break;
                }
            }

            if (conditionsMet) {
                this.unlock(def);
            }
        }
    }

    private unlock(def: UnlockDefinition): void {
        this.unlocks.add(def.id);
        showToast(`UNLOCKED: ${def.name}!`, def.icon, 8000);
        announceQuest('unlocked', def.name);
        console.log(`[UnlockSystem] Unlocked ${def.name} (${def.id})`);

        // Trigger specific game logic if needed (e.g. enable shield)
        // For now, we just track the state.
    }

    public getUnlockedIds(): string[] {
        return Array.from(this.unlocks);
    }

    public getInventory(): Record<string, number> {
        return { ...this.inventory };
    }

    /**
     * Merge progress from a saved world without toasts: unlocks are a union,
     * item counts keep the larger value.
     */
    public restore(unlocks: readonly string[], inventory: Readonly<Record<string, number>>): void {
        for (const id of unlocks) this.unlocks.add(id);
        for (const key in inventory) {
            this.inventory[key] = Math.max(this.inventory[key] ?? 0, inventory[key]);
        }
        this.save();
    }

    public isUnlocked(unlockId: string): boolean {
        return this.unlocks.has(unlockId);
    }

    /** True once a one-shot world source (a stone, a ripe mushroom) has been harvested. */
    public isSiteHarvested(siteId: string): boolean {
        return this.harvestedSites.has(siteId);
    }

    /** Remember that a one-shot source was harvested, so it stays spent across reloads. */
    public markSiteHarvested(siteId: string): void {
        if (this.harvestedSites.has(siteId)) return;
        this.harvestedSites.add(siteId);
        this.save();
    }

    public getItemCount(itemId: string): number {
        return this.inventory[itemId] || 0;
    }

    public reset(): void {
        this.inventory = {};
        this.unlocks.clear();
        this.harvestedSites.clear();
        this.save();
        console.log('[UnlockSystem] Reset complete.');
    }
}

export const unlockSystem = new UnlockSystem();
