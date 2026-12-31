/**
 * @file src/world/document/reveal-grid.ts
 * @brief Which ground the player has explored: the Dream Map's mist, and how it is stored (#2248).
 *
 * One bit per 4 m cell over the 400 m Explore footprint, so 1250 bytes per world. The grid always
 * covers that footprint, whichever boot path is running: Play, Core and Explore open the same
 * document and use the same coordinates, so ground cleared in one is clear in the others.
 *
 * It belongs to the world, not to `progress`: progress is unioned into the live game whenever any
 * world opens, which would clear world B's mist with world A's walks. `WorldDocumentSession.mist`
 * is the live grid. Renderer- and import-free: `schema.ts` pulls it into Deno.
 */

/**
 * Part of the stored format: changing the cell size or the extent needs a new
 * `DREAM_MAP_VERSION`. A test holds the extent equal to `EXPLORE_WORLD_SIZE`.
 */
export const REVEAL_CELL_M = 4;
export const REVEAL_GRID_CELLS = 100;
export const REVEAL_HALF_EXTENT_M = (REVEAL_GRID_CELLS * REVEAL_CELL_M) / 2;
const REVEAL_BYTES = Math.ceil((REVEAL_GRID_CELLS * REVEAL_GRID_CELLS) / 8);

/** How far around the player the mist clears. */
export const REVEAL_RADIUS_M = 25;

export const DREAM_MAP_VERSION = 1;

/** `WorldDocument.dreamMap`. */
export interface DreamMapRecord {
    version: typeof DREAM_MAP_VERSION;
    /** The grid's bits, base64: row by row from (-x, -z), lowest bit first. */
    mist: string;
}

function decodeMist(mist: unknown): Uint8Array | null {
    if (typeof mist !== 'string' || mist.length !== Math.ceil(REVEAL_BYTES / 3) * 4) return null;
    try {
        const binary = atob(mist);
        if (binary.length !== REVEAL_BYTES) return null;
        return Uint8Array.from(binary, (c) => c.charCodeAt(0));
    } catch {
        return null;
    }
}

/**
 * A stored record, or undefined when this build cannot read it (damaged, or a newer version).
 * Never throws: mist is not worth refusing the player's whole world over.
 */
export function readDreamMapRecord(raw: unknown): DreamMapRecord | undefined {
    if (raw === undefined || raw === null) return undefined;
    const record = raw as { version?: unknown; mist?: unknown };
    if (record.version === DREAM_MAP_VERSION && decodeMist(record.mist)) {
        return { version: DREAM_MAP_VERSION, mist: record.mist as string };
    }
    console.warn('[DreamMap] Ignoring an unreadable map; the mist starts over.');
    return undefined;
}

export class RevealGrid {
    private readonly bits = new Uint8Array(REVEAL_BYTES);
    private _revision = 0;

    /** Goes up whenever the grid changes, so a drawn map knows when it is stale. */
    get revision(): number {
        return this._revision;
    }

    /** Column `cx` runs west to east (+x), row `cz` north to south (+z). */
    isCellRevealed(cx: number, cz: number): boolean {
        if (cx < 0 || cz < 0 || cx >= REVEAL_GRID_CELLS || cz >= REVEAL_GRID_CELLS) return false;
        const i = cz * REVEAL_GRID_CELLS + cx;
        return (this.bits[i >> 3] & (1 << (i & 7))) !== 0;
    }

    isRevealed(x: number, z: number): boolean {
        return this.isCellRevealed(
            Math.floor((x + REVEAL_HALF_EXTENT_M) / REVEAL_CELL_M),
            Math.floor((z + REVEAL_HALF_EXTENT_M) / REVEAL_CELL_M)
        );
    }

    /**
     * Clear every cell whose centre is within `radius` of (x, z). True when that changed anything.
     * Allocation-free, so it may run from the frame loop.
     */
    revealAround(x: number, z: number, radius = REVEAL_RADIUS_M): boolean {
        if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
        // Work in cells, with cell centres on whole numbers.
        const px = (x + REVEAL_HALF_EXTENT_M) / REVEAL_CELL_M - 0.5;
        const pz = (z + REVEAL_HALF_EXTENT_M) / REVEAL_CELL_M - 0.5;
        const r = radius / REVEAL_CELL_M;
        const minX = Math.max(0, Math.ceil(px - r));
        const maxX = Math.min(REVEAL_GRID_CELLS - 1, Math.floor(px + r));
        const minZ = Math.max(0, Math.ceil(pz - r));
        const maxZ = Math.min(REVEAL_GRID_CELLS - 1, Math.floor(pz + r));
        let changed = false;
        for (let cz = minZ; cz <= maxZ; cz++) {
            for (let cx = minX; cx <= maxX; cx++) {
                const dx = cx - px;
                const dz = cz - pz;
                if (dx * dx + dz * dz > r * r) continue;
                const i = cz * REVEAL_GRID_CELLS + cx;
                const mask = 1 << (i & 7);
                if (this.bits[i >> 3] & mask) continue;
                this.bits[i >> 3] |= mask;
                changed = true;
            }
        }
        if (changed) this._revision++;
        return changed;
    }

    /** Share of the grid that is clear, 0 to 1. */
    revealedFraction(): number {
        let count = 0;
        for (let byte of this.bits) {
            for (; byte; byte &= byte - 1) count++;
        }
        return count / (REVEAL_GRID_CELLS * REVEAL_GRID_CELLS);
    }

    /** Add a stored record's cleared ground to this grid. */
    merge(record: DreamMapRecord | undefined): void {
        const other = decodeMist(record?.mist);
        if (!other) return;
        let changed = false;
        for (let i = 0; i < REVEAL_BYTES; i++) {
            const next = this.bits[i] | other[i];
            if (next === this.bits[i]) continue;
            this.bits[i] = next;
            changed = true;
        }
        if (changed) this._revision++;
    }

    /** Mist everywhere again (another world opened). */
    reset(): void {
        this.bits.fill(0);
        this._revision++;
    }

    /** What to store; undefined while nothing is clear, so an unexplored world stores nothing. */
    toRecord(): DreamMapRecord | undefined {
        if (this.bits.every((b) => b === 0)) return undefined;
        return { version: DREAM_MAP_VERSION, mist: btoa(String.fromCharCode(...this.bits)) };
    }
}
