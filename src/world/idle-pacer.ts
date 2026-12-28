/**
 * @file src/world/idle-pacer.ts
 * @brief Splits main-thread work into idle-time slices, until someone is waiting for it.
 */

/** Work per slice even when the browser reports no idle time (a forced callback). */
const MIN_SLICE_MS = 4;
const MAX_SLICE_MS = 8;
/** A busy render loop may never go idle: take a slice this often regardless. */
const IDLE_TIMEOUT_MS = 200;
/** Slice length once hurried: the caller is behind a loading screen. */
const HURRIED_SLICE_MS = 16;

export class IdlePacer {
    private hurried = false;
    private sliceEnd = 0;
    private wake: (() => void) | null = null;

    /** True when the current slice is used up and the worker should `await pause()`. */
    shouldPause(): boolean {
        return performance.now() >= this.sliceEnd;
    }

    /** Resolves at the start of the next slice. */
    pause(): Promise<void> {
        return new Promise((resolve) => {
            let settled = false;
            const start = (sliceMs: number) => {
                if (settled) return;
                settled = true;
                this.wake = null;
                this.sliceEnd = performance.now() + sliceMs;
                resolve();
            };
            if (this.hurried) {
                setTimeout(() => start(HURRIED_SLICE_MS), 0);
                return;
            }
            this.wake = () => start(HURRIED_SLICE_MS);
            if (typeof requestIdleCallback === 'function') {
                requestIdleCallback(
                    (deadline) =>
                        start(
                            Math.min(
                                MAX_SLICE_MS,
                                Math.max(MIN_SLICE_MS, deadline.timeRemaining())
                            )
                        ),
                    { timeout: IDLE_TIMEOUT_MS }
                );
            } else {
                setTimeout(() => start(MIN_SLICE_MS), 16);
            }
        });
    }

    /** Stop waiting for idle time: finish as fast as short yields allow. */
    hurry(): void {
        this.hurried = true;
        this.wake?.();
    }
}
