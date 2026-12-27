/**
 * @file runtime-error-overlay.ts
 * @description Recoverable overlay for errors that happen after boot.
 *
 * Boot failures go through `boot-fatal.ts` and the loading screen. Once the
 * scene is ready, an uncaught `error` or `unhandledrejection` must not take the
 * start button down or claim "Startup failed": the world is still running and
 * most faults (a lazy chunk that failed to load, a feature that threw) only
 * break one feature. This shows a small, dismissible notice with links to
 * reload and to safe mode, and keeps the world interactive behind it.
 */

const OVERLAY_ID = 'candy-runtime-error';
/** Messages that are noise, not faults (browser quirks, aborted fetches). */
const IGNORED = [/ResizeObserver loop/i, /AbortError/i, /The user aborted a request/i];

let installed = false;
let shownCount = 0;

/** Turns an `error`/`unhandledrejection` payload into one line of text. */
export function describeRuntimeError(reason: unknown): string {
    if (reason instanceof Error) return reason.message || reason.name;
    if (typeof reason === 'string') return reason;
    try {
        return JSON.stringify(reason) ?? String(reason);
    } catch {
        return String(reason);
    }
}

/** True when the message should not raise the overlay. */
export function isIgnorableRuntimeError(message: string): boolean {
    return IGNORED.some((re) => re.test(message));
}

/** Show (or update) the overlay. Exported for tests and manual failure injection. */
export function showRuntimeErrorOverlay(message: string): void {
    if (typeof document === 'undefined' || !document.body) return;
    shownCount++;
    let el = document.getElementById(OVERLAY_ID);
    if (!el) {
        el = document.createElement('div');
        el.id = OVERLAY_ID;
        el.setAttribute('role', 'alert');
        el.style.cssText =
            // bottom: above the ability HUD, so its icons stay visible and clickable.
            'position:fixed;right:16px;bottom:88px;max-width:min(420px,calc(100vw - 32px));' +
            'z-index:100000;padding:12px 14px;border-radius:12px;font:14px/1.4 system-ui,sans-serif;' +
            'background:#fff0f6;color:#5a1035;border:2px solid #ff8fbf;box-shadow:0 6px 24px rgba(0,0,0,.25)';
        document.body.appendChild(el);
    }
    el.replaceChildren();

    const title = document.createElement('strong');
    title.textContent = 'Something went wrong';
    const msg = document.createElement('div');
    msg.style.cssText = 'margin:4px 0 8px;word-break:break-word';
    msg.textContent = shownCount > 1 ? `${message} (+${shownCount - 1} more)` : message;

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:12px;flex-wrap:wrap;align-items:center';
    const reload = document.createElement('a');
    reload.href = window.location.href;
    reload.textContent = 'Reload';
    const safe = document.createElement('a');
    const safeUrl = new URL(window.location.href);
    safeUrl.searchParams.set('preset', 'minimal');
    safe.href = safeUrl.href;
    safe.textContent = 'Safe mode';
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = 'Keep playing';
    dismiss.addEventListener('click', () => el?.remove());
    actions.append(reload, safe, dismiss);

    el.append(title, msg, actions);
}

/**
 * Install the post-boot handlers once. They act only after `__sceneReady`;
 * before that, the boot handler in `loading-bootstrap.ts` owns the error.
 */
export function installRuntimeErrorOverlay(): void {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const handle = (reason: unknown) => {
        if ((window as { __sceneReady?: boolean }).__sceneReady !== true) return;
        const message = describeRuntimeError(reason);
        if (isIgnorableRuntimeError(message)) return;
        console.error('[Runtime] Uncaught error after boot:', reason);
        showRuntimeErrorOverlay(message);
    };
    window.addEventListener('error', (e) => handle(e.error ?? e.message));
    window.addEventListener('unhandledrejection', (e) => handle(e.reason));
}
