import { DEBUG_STAGES, isStageGatingActive, runBootStage } from '../../debug/index.ts';
import { initFaunaDebug } from '../../debug/tools-stub.ts';
import { markWorldEntered } from '../../rendering/gpu-context.ts';
import { isWebGLLiteMode } from '../../rendering/webgl-debug.ts';
import { initFaunaSystem } from '../../systems/fauna/index.ts';
import { globalLoadingManager } from '../../systems/loading-manager.ts';
import { initPresenceFromOptIn } from '../../systems/net/lazy.ts';
import { populatePhysicsGrids } from '../../systems/physics/index.ts';
import { placePlayerAtConfiguredSpawn } from '../../systems/player-spawn.ts';
import { initWindDebug } from '../../systems/wind-debug.ts';
import { setWindQuality } from '../../systems/wind-uniforms.ts';
import { announce } from '../../ui/announcer.ts';
import {
    showDeferredIndicator,
    hideDeferredIndicator,
    setDeferredProgress,
    setDeferredFailures,
} from '../../ui/loading-screen.ts';
import { showModeBadge } from '../../ui/mode-badge-lazy.ts';
import {
    installReadinessProgress,
    showReadinessGenerating,
    markReadinessPlayable,
    markReadinessReady,
    reportReadinessProgress,
} from '../../ui/readiness-progress.ts';
import { globalBackgroundProcessor } from '../../utils/background-processor.ts';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { trapFocusInside } from '../../utils/focus-trap.ts';
import { finalizeStartupProfile, startPhase, endPhase } from '../../utils/startup-profiler.ts';
import { showToast } from '../../utils/toast.ts';
import { initCloudPlacer } from '../../world/cloud-placer-lazy.ts';
import { loadWorldDocumentAfterWorldLoad } from '../../world/document/lazy.ts';
import type { WorldMode } from '../../world/generation-utils.ts';
import { isOutdoorSetBuilt, populateWorld } from '../../world/generation.ts';
import { initSkyIslandDebug, rebuildSkyIslandDebug } from '../../world/sky-island-graph.ts';
import { getReport as getSpawnReport } from '../../world/spawn-tracker.ts';
import { entities } from '../../world/state.ts';
import { prepareWorld } from '../../world/world-preparation.ts';
import {
    applyAwakenedPersistenceAfterWorldLoad,
    initDeferredVisuals,
    runDeferredWarmup,
} from '../deferred-init.ts';
import { renderGate } from '../render-gate.ts';
import { getStartupCapabilities, refreshStartupCapabilities } from '../startup/capabilities.ts';
import {
    loadStartupProfile,
    setStartupPath,
    isBootInstant,
    profileDescription,
    enterButtonLabel,
    profileLoadHint,
    type StartupPath,
    type StartupProfile,
} from '../startup-profile.ts';
import type { MainContext } from './context.ts';
import { camera, renderer, scene } from './exports.ts';
import { holdView, warmSpawnView } from './shader-warmup.ts';

function yieldFrame(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 50));
}

function whenSceneReady(): Promise<void> {
    try {
        if ((window as any).__sceneReady === true) return Promise.resolve();
    } catch {
        /* ignore */
    }
    return new Promise((resolve) => {
        const started = performance.now();
        const tick = () => {
            try {
                if ((window as any).__sceneReady === true || performance.now() - started > 30000) {
                    resolve();
                    return;
                }
            } catch {
                resolve();
                return;
            }
            setTimeout(tick, 50);
        };
        tick();
    });
}

function pathToWorldMode(path: StartupPath): WorldMode {
    if (path === 'lobby') return 'LOBBY';
    return path === 'core' ? 'CORE' : 'FULL';
}

function pathEmoji(path: StartupPath): string {
    if (path === 'explore') return '🌸';
    if (path === 'lobby') return '🏠';
    return '🍭';
}

export function setupStartScreen(ctx: MainContext): void {
    const { loadingScreen } = ctx;
    const startButton = document.getElementById('startButton') as HTMLButtonElement | null;
    const statusEl = document.getElementById('world-status');

    if (!startButton) return;

    installReadinessProgress();

    startButton.disabled = false;
    startButton.setAttribute('aria-disabled', 'false');
    startButton.removeAttribute('aria-busy');
    startButton.removeAttribute('title');

    loadingScreen.onComplete(() => {
        if (!startButton.disabled) {
            startButton.focus();
        }

        const instructions = document.getElementById('instructions');
        if (
            instructions &&
            instructions.style.display !== 'none' &&
            ctx.inputSystem &&
            ctx.inputSystem.session
        ) {
            if (!ctx.inputSystem.session.focus.releasePauseMenuFocus) {
                ctx.inputSystem.session.focus.releasePauseMenuFocus = trapFocusInside(
                    instructions,
                    { skipAutoFocus: true }
                );
                const title = instructions.querySelector(
                    '#instructions-title'
                ) as HTMLElement | null;
                if (title) {
                    title.focus({ preventScroll: true });
                }
            }
        }
    });

    announce('World loaded. Press Enter to enter the world.', 'assertive');

    let profile: StartupProfile = loadStartupProfile();

    const modeDescription = document.getElementById('mode-description');
    const fullWorldToggle = document.getElementById('toggleFullWorld') as HTMLButtonElement | null;
    const lobbyToggle = document.getElementById('toggleLobby') as HTMLButtonElement | null;

    const syncProfileUi = () => {
        if (fullWorldToggle) {
            const explore = profile.path === 'explore';
            fullWorldToggle.setAttribute('aria-checked', String(explore));
        }
        if (lobbyToggle) {
            lobbyToggle.setAttribute('aria-checked', String(profile.path === 'lobby'));
        }

        if (modeDescription) {
            modeDescription.textContent = profileDescription(profile);
        }

        startButton.innerHTML = `${enterButtonLabel(profile.path)} <span aria-hidden="true">${pathEmoji(profile.path)}</span> <span class="key-badge" aria-hidden="true">Enter</span>`;

        console.log(
            `[Startup] Profile: path=${profile.path} graphics=${profile.graphics} (${profileLoadHint(profile)})`
        );
    };

    let worldGenerated = false;
    let isGenerating = false;

    /** Build what Enter will need while the player is still on this screen. */
    const prepareSelectedWorld = () => {
        if (isGenerating || worldGenerated || !ctx.weatherSystem) return;
        if (window.__sceneReady !== true) return;
        // ?preset= boots that never generate the world must not prepare one.
        if (isStageGatingActive() && !DEBUG_STAGES.worldGeneration) return;
        prepareWorld(profile.path, ctx.weatherSystem, { outdoorSetBuilt: isOutdoorSetBuilt() });
    };

    const applyPath = (path: StartupPath) => {
        // Keep the in-memory session path even when URL would re-force it on load.
        profile = { ...profile, path };
        if (path === 'play' || path === 'explore' || path === 'lobby') {
            setStartupPath(path);
        }
        try {
            // An explicit start-screen pick beats a `?boot=` / `?map=` URL flag for this session.
            refreshStartupCapabilities({ profile, url: { boot: path } });
        } catch {
            /* capabilities cache is optional at this point */
        }
        (window as any).__startupProfile = profile;
        syncProfileUi();
        prepareSelectedWorld();
    };

    if (fullWorldToggle) {
        fullWorldToggle.addEventListener('click', () => {
            const next = profile.path === 'explore' ? 'play' : 'explore';
            applyPath(next);
        });
        fullWorldToggle.addEventListener('keydown', (e) => {
            if (e.repeat) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fullWorldToggle.click();
            }
        });
    }

    if (lobbyToggle) {
        lobbyToggle.addEventListener('click', () => {
            const next = profile.path === 'lobby' ? 'play' : 'lobby';
            applyPath(next);
        });
        lobbyToggle.addEventListener('keydown', (e) => {
            if (e.repeat) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                lobbyToggle.click();
            }
        });
    }

    (window as any).__startupProfile = profile;
    syncProfileUi();

    if (ctx.mode === 'webgl' && isWebGLLiteMode()) {
        console.warn('[Startup] WebGL lite mode — Play path (spawn chunk) recommended');
    }

    const getGenerationLabel = (path: StartupPath) => {
        if (path === 'core') return 'Generating core world...';
        if (path === 'lobby') return 'Building lobby room...';
        if (path === 'explore') return 'Generating full world (nearby + streaming)...';
        return 'Generating spawn area...';
    };

    async function enterWorld() {
        if (isGenerating || !startButton || worldGenerated) return;

        profile = { ...profile, graphics: loadStartupProfile().graphics };
        syncProfileUi();

        isGenerating = true;
        ctx.worldGenerationActive = true;
        console.log('[Startup] Entering world...', profile);
        markWorldEntered();

        startButton.disabled = true;
        startButton.setAttribute('aria-busy', 'true');
        startButton.setAttribute('aria-disabled', 'true');
        startButton.setAttribute('title', 'Generating world...');
        const textContent = startButton.textContent?.trim() || 'Generating';
        startButton.innerHTML =
            '<span class="spinner" aria-hidden="true" style="margin-right: 6px;"></span>';
        startButton.appendChild(document.createTextNode(textContent + '... '));
        const candyEmoji = document.createElement('span');
        candyEmoji.setAttribute('aria-hidden', 'true');
        candyEmoji.textContent = '🍭';
        startButton.appendChild(candyEmoji);

        showReadinessGenerating(profileLoadHint(profile));

        await yieldFrame();
        const requestedMode: WorldMode = pathToWorldMode(profile.path);
        const bootPath = profile.path === 'explore' ? ('explore' as const) : ('play' as const);

        let activeWorldMode: WorldMode = requestedMode;

        const releaseView = holdView(ctx);
        const worldGenResult = await runBootStage('worldGeneration', async () => {
            const previewMushroom = (window as any).previewMushroom;
            if (typeof previewMushroom !== 'undefined' && previewMushroom) {
                safeRemoveAndDispose(scene, previewMushroom);
                entities.despawn(previewMushroom.uuid);
            }

            console.log(
                `[Startup] Enter world: graphics=${profile.graphics} path=${profile.path} → ${requestedMode}` +
                    (profile.path !== 'core' ? ` (bootPath=${bootPath})` : '') +
                    ''
            );

            if (fullWorldToggle) fullWorldToggle.style.display = 'none';
            if (lobbyToggle) lobbyToggle.style.display = 'none';
            if (modeDescription) modeDescription.style.display = 'none';
            showModeBadge(requestedMode, profile);

            loadingScreen.show();
            renderGate.throttle(() => loadingScreen.isCovering());
            loadingScreen.startPhase('map-generation');
            loadingScreen.updateProgress(0, getGenerationLabel(profile.path));

            let lastAnnounced = -1;
            startPhase('Map Generation');

            activeWorldMode = await populateWorld(
                scene,
                ctx.weatherSystem!,
                requestedMode,
                (current: number, total: number, label?: string, entityType?: string) => {
                    const percent = Math.floor((current / total) * 100);
                    const baseLabel = label ?? getGenerationLabel(profile.path);
                    const progressLabel = entityType ? `${baseLabel} · ${entityType}` : baseLabel;
                    loadingScreen.updateProgress(percent, progressLabel);
                    reportReadinessProgress(percent, progressLabel);

                    if (statusEl) {
                        statusEl.textContent = progressLabel;
                    }

                    const accent = profile.path === 'explore' ? '#A5D6A7' : '#FF9ECD';
                    const soft = profile.path === 'explore' ? '#C8E6C9' : '#FFD4E3';
                    startButton.style.background = `linear-gradient(90deg, ${accent} ${percent}%, ${soft} ${percent}%)`;

                    if (percent - lastAnnounced >= 10 || percent === 100) {
                        startButton.innerHTML =
                            '<span class="spinner" aria-hidden="true" style="margin-right: 6px;"></span>';
                        startButton.appendChild(
                            document.createTextNode(`Generating ${percent}%... `)
                        );
                        const candyEmoji = document.createElement('span');
                        candyEmoji.setAttribute('aria-hidden', 'true');
                        candyEmoji.textContent = '🍭';
                        startButton.appendChild(candyEmoji);
                        lastAnnounced = percent;
                    }
                },
                requestedMode === 'FULL'
                    ? { bootPath }
                    : profile.path === 'lobby'
                      ? { lobby: true }
                      : undefined
            );

            if (activeWorldMode !== requestedMode) {
                console.warn(
                    `[Startup] Map fallback: booted in ${activeWorldMode} instead of ${requestedMode}`
                );
                showModeBadge(activeWorldMode, profile);
            }

            endPhase('Map Generation');

            delete (window as any).__fastPopulationOverride;

            populatePhysicsGrids();
            // Platforms (caves / clouds) register during populate — snap again on solid shore.
            placePlayerAtConfiguredSpawn(camera);

            // Lobby is one room — fauna would scatter across the whole map outside it.
            if (getStartupCapabilities().world.fauna) {
                initFaunaSystem();
                initFaunaDebug(scene);
            }

            initCloudPlacer({ scene, camera, weatherSystem: ctx.weatherSystem ?? null });

            // Wind quality + debug arrow: one shared wind for foliage, GPU
            // animator and particles (docs/WIND_OPTIMIZATION.md).
            try {
                setWindQuality(getStartupCapabilities().graphics);
                initWindDebug(scene, camera);
            } catch (e) {
                console.warn('[Startup] Wind debug init skipped:', e);
            }

            try {
                initSkyIslandDebug(scene);
                rebuildSkyIslandDebug();
            } catch (e) {
                console.warn('[Startup] Sky island debug init skipped:', e);
            }

            applyAwakenedPersistenceAfterWorldLoad();
            loadWorldDocumentAfterWorldLoad();

            initPresenceFromOptIn(scene, camera, renderer);

            await warmSpawnView(ctx);
            // A held view skips drawing, so let go before asking for the frame below.
            releaseView();

            loadingScreen.updateProgress(100, 'World generation complete!');
            // The canvas still shows a throttled frame: draw the finished world first.
            renderGate.release();
            await renderGate.nextFrame();
            loadingScreen.completePhase('map-generation');
            loadingScreen.hide();

            if (statusEl) {
                statusEl.textContent = 'World generated. Welcome to Candy World.';
            }

            announce('World generated. Welcome to Candy World.', 'assertive');
        }).finally(() => {
            releaseView();
            renderGate.release();
        });

        try {
            if (!worldGenResult.success) {
                throw new Error(worldGenResult.error || 'World generation failed');
            }

            if (
                ctx.inputSystem &&
                ctx.inputSystem.session &&
                ctx.inputSystem.session.focus.releasePauseMenuFocus
            ) {
                ctx.inputSystem.session.focus.releasePauseMenuFocus();
                ctx.inputSystem.session.focus.releasePauseMenuFocus = null;
            }

            const instructions = document.getElementById('instructions');
            if (instructions) {
                instructions.style.display = 'none';
                window.dispatchEvent(new CustomEvent('candy:start-screen-hidden'));
            }

            showToast('Click to explore! Press [ESC] for Controls', '🎮', 4000);

            markReadinessPlayable();

            showDeferredIndicator();
            setDeferredFailures(0);
            globalBackgroundProcessor.onProgress((completed, total) => {
                setDeferredProgress(completed, total);
                setDeferredFailures(getSpawnReport().failed);
            });
            globalBackgroundProcessor.resetCounters();
            showDeferredIndicator();

            globalBackgroundProcessor.onProgress((completed, total) => {
                const failedSoFar = globalBackgroundProcessor.getFailedCount();
                const etaMs = globalBackgroundProcessor.getEstimatedTimeRemainingMs();
                globalLoadingManager.reportDeferredProgress(completed, total, failedSoFar, etaMs);
            });

            globalBackgroundProcessor.onComplete((completed, total, bgFailed) => {
                hideDeferredIndicator();

                populatePhysicsGrids();
                finalizeStartupProfile();
                console.log('[Startup] All deferred background tasks completed.');
                markReadinessReady();

                try {
                    const r = getSpawnReport();
                    const report = { ...r, backgroundFailed: bgFailed };
                    (window as any).__worldPopulationReport = report;
                    if (r.failed > 0) {
                        console.warn(
                            `[Startup] Population complete with ${r.failed} spawn failures out of ${r.attempted}. See spawn tracker report.`
                        );
                        showToast(
                            `Some objects failed to load (${r.failed}). Click the ⚠ badge or check console.`,
                            '⚠️',
                            5000
                        );
                    } else if (r.attempted > 0) {
                        console.log(
                            `[Startup] Population complete: ${r.succeeded}/${r.attempted} objects spawned cleanly.`
                        );
                    }
                } catch {
                    void 0;
                }

                document.dispatchEvent(new CustomEvent('worldFullyPopulated'));

                try {
                    void import('../../world/world-health.ts').then(
                        ({ validateWorldPopulation }) => {
                            const health = validateWorldPopulation(activeWorldMode ?? 'UNKNOWN');
                            if (!health.healthy) {
                                const summary =
                                    health.warnings.length === 1
                                        ? health.warnings[0]
                                        : `${health.warnings.length} world health warnings — see console`;
                                showToast(summary, '⚠️', 7000);
                            }
                        }
                    );
                } catch (e) {
                    console.warn('[WorldHealth] Validation threw:', e);
                }
            });

            globalBackgroundProcessor.enqueue({
                id: 'deferred_visuals',
                priority: 100,
                execute: () => {
                    void runBootStage('deferredVisuals', () => {
                        console.log('[Deferred] Loading celestial bodies and aurora...');
                        startPhase('Deferred Visuals Init');
                        void initDeferredVisuals();
                        endPhase('Deferred Visuals Init');
                    });
                },
            });

            globalBackgroundProcessor.enqueue({
                id: 'shader_warmup',
                priority: 90,
                execute: () => {
                    runDeferredWarmup(scene, camera, renderer, ctx.postProcessing);
                },
            });

            await globalBackgroundProcessor.start();

            worldGenerated = true;
            startButton.style.background = '';
            startButton.innerHTML = `${enterButtonLabel(profile.path, true)} <span aria-hidden="true">${pathEmoji(profile.path)}</span> <span class="key-badge" aria-hidden="true">Enter</span>`;
        } catch (err) {
            console.error('[Init] World generation failed:', err);
            loadingScreen.hide();
            startButton.style.background = '';
            startButton.innerHTML = 'Retry';
            if (fullWorldToggle) fullWorldToggle.style.display = '';
            if (lobbyToggle) lobbyToggle.style.display = '';
            if (modeDescription) modeDescription.style.display = '';
            announce('World generation failed. Please try again.', 'assertive');
        } finally {
            ctx.worldGenerationActive = false;
            isGenerating = false;
            startButton.disabled = false;
            startButton.setAttribute('aria-disabled', 'false');
            startButton.removeAttribute('aria-busy');
            startButton.removeAttribute('title');

            announce('World loaded. Press Enter to enter the world.', 'assertive');
        }
    }

    startButton.addEventListener('click', () => {
        if (!isGenerating) {
            void enterWorld();
        }
    });

    if (isBootInstant()) {
        try {
            (window as any).__bootInstant = true;
        } catch {
            /* ignore */
        }
        console.log('[Startup] ?boot=instant — auto-entering Play path after scene ready');
        void whenSceneReady().then(() => {
            if (!isGenerating && !worldGenerated) void enterWorld();
        });
    } else {
        void whenSceneReady().then(prepareSelectedWorld);
    }
}
