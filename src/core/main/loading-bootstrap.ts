import { initDebugPanelIfNeeded } from '../../debug/index.ts';
import {
    describeGraphicsLoss,
    getGpuContext,
    onGpuDeviceLost,
    whenGraphicsRecovered,
} from '../../rendering/gpu-context.ts';
import { initializeSaveSystemIntegration } from '../../systems/save-integration-lazy.ts';
import { installSnowballEntry } from '../../systems/snowball/lazy.ts';
import { initAnalyticsDebugIfNeeded } from '../../ui/analytics-debug-lazy.ts';
import { markBootFatal } from '../../ui/boot-fatal.ts';
import {
    initLoadingScreen,
    installLegacyAPI,
    setWasmError,
    setWasmPhase,
    updateProgress,
} from '../../ui/loading-screen.ts';
import { installPresenceStartScreenUI } from '../../ui/presence-lazy.ts';
import { installRuntimeErrorOverlay } from '../../ui/runtime-error-overlay.ts';
import { installSaveMenuGlobals } from '../../ui/save-menu/lazy.ts';
import { installWorldsStartScreenUI } from '../../ui/worlds-panel-lazy.ts';
import { setBootProgressReporter } from '../../utils/boot-progress.ts';
import {
    enableStartupProfiler,
    setProfilerGpuContextSource,
} from '../../utils/startup-profiler.ts';
import { getDeviceMemoryGB, CONFIG } from '../config.ts';
import { isAutomation } from '../platform/run-mode.ts';
import {
    applyStartupCapabilities,
    formatStartupLogLine,
    gatherStartupCapabilityInputs,
    resolveStartupCapabilities,
} from '../startup/capabilities.ts';
import { loadStartupProfile } from '../startup-profile.ts';
import type { LoadingScreen } from './context.ts';

// The WASM loader and world generation report through utils/boot-progress.ts so
// they never import the UI (#1827 Part C.2). Installed at evaluation, not in
// runLoadingBootstrap(), so no report made before boot starts is dropped.
setBootProgressReporter({ updateProgress, setWasmPhase, setWasmError });

export interface LoadingBootstrapResult {
    loadingScreen: LoadingScreen;
}

export function runLoadingBootstrap(): LoadingBootstrapResult {
    if (CONFIG.safeMode || isAutomation()) {
        console.warn(
            CONFIG.safeMode
                ? '[Startup] safeMode active (?safe=1) — shader warmup and compute disabled'
                : '[Startup] automation run — shader warmup and compute disabled'
        );
        (window as any).__computeDisabled = true;
    }

    const profile = loadStartupProfile();
    (window as any).__startupProfile = profile;
    const caps = applyStartupCapabilities(
        resolveStartupCapabilities(gatherStartupCapabilityInputs())
    );

    const loadingScreen = initLoadingScreen({ theme: 'candy', showEstimatedTime: true });
    loadingScreen.show();
    installLegacyAPI();

    installPresenceStartScreenUI();
    installWorldsStartScreenUI();
    installSnowballEntry();

    installRuntimeErrorOverlay();
    const showStartupFailure = (msg: string): void => {
        // A fatal screen (WebGPU hard-fail or an earlier error) already
        // explains the fault; don't stack a second message on it.
        if (!markBootFatal()) return;
        try {
            loadingScreen.showFatalError(
                `Startup failed: ${msg}\n\nRefresh the page to try again.`
            );
        } catch {
            const fallback =
                document.getElementById('loading-overlay') ??
                document.getElementById('loading-container');
            if (fallback) {
                const p = document.createElement('p');
                p.style.cssText = 'color:red;padding:1rem';
                p.textContent = `Error: ${msg}`;
                const btn = document.createElement('button');
                btn.textContent = 'Reload';
                btn.addEventListener('click', () => window.location.reload());
                p.appendChild(document.createElement('br'));
                p.appendChild(btn);
                fallback.appendChild(p);
            }
        }
    };
    window.addEventListener('unhandledrejection', (event) => {
        // After boot, runtime-error-overlay.ts owns uncaught errors: the world
        // is running, so a late rejection must not claim "Startup failed".
        if ((window as { __sceneReady?: boolean }).__sceneReady === true) return;
        const err = event.reason;
        const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
        console.error('[Bootstrap] Unhandled rejection during startup:', err);
        showStartupFailure(msg);
    });
    // A loss that recovery could not fix leaves boot with nothing to draw on.
    onGpuDeviceLost(() => {
        void whenGraphicsRecovered().then((ok) => {
            if (ok || (window as { __sceneReady?: boolean }).__sceneReady === true) return;
            showStartupFailure(describeGraphicsLoss());
        });
    });

    setProfilerGpuContextSource(getGpuContext);
    enableStartupProfiler({
        slowPhaseThreshold: 100,
        enableOverlay: false,
        enableConsole: true,
        saveToFile: false,
    });

    {
        const ctx = gatherStartupCapabilityInputs();
        console.log(
            formatStartupLogLine(caps, {
                deviceTier: ctx.deviceTier,
                deviceMemoryGB: getDeviceMemoryGB(),
                fallbackAdapter: ctx.isFallbackAdapter,
            })
        );
    }

    initDebugPanelIfNeeded();
    void import('../../foliage/batcher-telemetry.ts').then((m) => m.installBatcherTelemetry());
    installSaveMenuGlobals();
    void initAnalyticsDebugIfNeeded();
    initializeSaveSystemIntegration();

    return { loadingScreen };
}
