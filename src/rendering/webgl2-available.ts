/** Can this page create a WebGL2 context? Leaf module: no imports. */

const POLL_MS = 100;

function canCreateWebGL2(): boolean {
    try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return false;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return true;
    } catch {
        return false;
    }
}

/**
 * True once a WebGL2 context can be created, trying for up to `waitMs`.
 *
 * Right after a WebGPU loss that took the GPU channel down, Chromium refuses
 * every context until it has reconnected (a few hundred ms), so callers that
 * come from a loss pass a wait. With 0 this is a single check.
 */
export async function isWebGL2Available(waitMs = 0): Promise<boolean> {
    const deadline = performance.now() + waitMs;
    while (!canCreateWebGL2()) {
        if (performance.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    return true;
}
