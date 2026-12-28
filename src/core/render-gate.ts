/**
 * @file src/core/render-gate.ts
 * @brief Throttles the frame loop's `render` system while a loading screen covers the canvas.
 *
 * World generation yields between chunks, and every yield used to let the loop
 * draw another full frame nobody could see. Only drawing is throttled: input,
 * audio and simulation systems run every frame as usual.
 */

/** About two frames per second while covered. */
const COVERED_FRAME_INTERVAL_MS = 500;
/** On slow GPUs one frame outlasts that interval: keep drawing to a fifth of the time. */
const COVERED_COST_FACTOR = 5;
/** A tab in the background gets no frames at all; do not hold Enter up for one. */
const NEXT_FRAME_TIMEOUT_MS = 1000;

export class RenderGate {
    private covered: (() => boolean) | null = null;
    private lastDrawAt = Number.NEGATIVE_INFINITY;
    /** Last drawn frame to the one after it: includes GPU time draw() does not wait for. */
    private lastDrawCost = 0;
    private measuring = false;
    private loopSeen = false;
    private waiters: Array<() => void> = [];

    /**
     * Throttle while `isCovered()` holds, until release(). Asked every frame, so
     * a loading screen the player dismisses early uncovers a live canvas.
     */
    throttle(isCovered: () => boolean): void {
        this.covered = isCovered;
    }

    /** Draw every frame again. Safe to call when not throttled. */
    release(): void {
        this.covered = null;
    }

    /** The `render` system: runs `draw` unless this frame is to be skipped. */
    frame(now: number, draw: () => void): void {
        this.loopSeen = true;
        if (this.measuring) {
            this.measuring = false;
            this.lastDrawCost = now - this.lastDrawAt;
        }
        const interval = Math.max(
            COVERED_FRAME_INTERVAL_MS,
            this.lastDrawCost * COVERED_COST_FACTOR
        );
        if (this.covered?.() && now - this.lastDrawAt < interval) return;
        this.lastDrawAt = now;
        this.measuring = true;
        try {
            draw();
        } finally {
            if (this.waiters.length > 0) {
                const waiters = this.waiters;
                this.waiters = [];
                for (const done of waiters) done();
            }
        }
    }

    /**
     * Resolves once the loop has drawn another frame. Resolves at once if the
     * loop never ran (`?freezeLoop=1`), and after a timeout if it is stalled.
     */
    nextFrame(): Promise<void> {
        if (!this.loopSeen) return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(resolve, NEXT_FRAME_TIMEOUT_MS);
            this.waiters.push(() => {
                clearTimeout(timer);
                resolve();
            });
        });
    }
}

export const renderGate = new RenderGate();
