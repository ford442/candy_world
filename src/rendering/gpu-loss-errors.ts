/**
 * Errors that only say "the GPU went away".
 *
 * Losing the device (or the whole GPU channel) rejects every GPU promise still
 * in flight: Three's `popErrorScope()` per pipeline, `mapAsync()` readbacks,
 * async pipelines, `getCompilationInfo()`. Most have no `catch`, so one loss
 * used to raise hundreds of unhandled rejections, and the first of them
 * ("Instance dropped in popErrorScope") was shown as the startup error instead
 * of the loss itself. `gpu-context.ts` reports and handles the loss; these
 * follow-ons carry no information of their own.
 *
 * Leaf module: no imports.
 */

/** Chromium's wording once the GPU channel is gone. Can arrive before `device.lost` settles. */
const GPU_CHANNEL_GONE = /Instance dropped|Instance reference no longer exists/i;

/** The real startup failure when boot dies of a loss. Never treated as a follow-on. */
export class GraphicsLostError extends Error {
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
        this.name = 'GraphicsLostError';
    }
}

/** True when `reason` is a rejection caused by a device loss. `lost`: the device is known to be gone. */
export function isGpuLossFollowOn(reason: unknown, lost: boolean): boolean {
    const { name, message } = (reason ?? {}) as { name?: unknown; message?: unknown };
    if (name === 'GraphicsLostError') return false;
    const text = typeof message === 'string' ? message : '';
    if (GPU_CHANNEL_GONE.test(text)) return true;
    if (!lost) return false;
    // An aborted fetch is an AbortError too, so that one needs the GPU wording.
    if (name === 'AbortError') return /mapAsync|GPUBuffer/.test(text);
    return name === 'OperationError' || name === 'GPUPipelineError';
}

let installed = false;

/**
 * Drop follow-on rejections before any other `unhandledrejection` handler
 * (startup error screen, runtime overlay, crash analytics) or the console sees
 * them. Must be installed before those: Chromium runs `window` listeners for
 * this event in registration order, `capture` or not.
 */
export function swallowGpuLossRejections(isLost: () => boolean, onSwallowed: () => void): void {
    if (installed || typeof window === 'undefined' || !window.addEventListener) return;
    installed = true;
    window.addEventListener('unhandledrejection', (event) => {
        if (!isGpuLossFollowOn(event.reason, isLost())) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        onSwallowed();
    });
}
