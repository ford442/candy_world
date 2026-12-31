import * as THREE from 'three';
import { runBootStage } from '../../debug/index.ts';
import {
    uBloomStrength,
    uColorSaturation,
    uColorContrast,
    uVignetteStrength,
    uDofFocus,
    uDofMix,
    uShaftScatterBoost,
} from '../../foliage/post-processing-uniforms.ts';
import { ensureGameplay } from '../../gameplay/lazy.ts';
import { isBuildGizmoOpen } from '../../systems/build-mode-state.ts';
import { isComposerOpen } from '../../systems/composer-lazy.ts';
import { InteractionSystem } from '../../systems/interaction.ts';
import { setShrineTravelCamera } from '../../systems/shrine-travel.ts';
import { registerPhotoModeInit } from '../../systems/photo-mode/lazy.ts';
import { player } from '../../systems/physics/index.ts';
import { isSnowballActive } from '../../systems/snowball/lazy.ts';
import { placePlayerAtConfiguredSpawn } from '../../systems/player-spawn.ts';
import { mountAbilityHud } from '../../ui/ability-hud.ts';
import { announcePolite } from '../../ui/announcer.ts';
import { profiler } from '../../utils/profiler.ts';
import { toggleOverlay } from '../../utils/startup-profiler.ts';
import { getWorldSeed } from '../../world/world-seed.ts';
import { initExploreCamera, getExploreCamera, setExploreOrbitFlag } from '../camera-modes.ts';
import { CONFIG, CYCLE_DURATION } from '../config.ts';
import { WORLD_START_CYCLE_POS } from '../cycle.ts';
import { armGenerativeAutostart } from '../../audio/generative/autostart.ts';
import { initDeferredVisualsDependencies } from '../deferred-init.ts';
import { initGameLoopDependencies, getGameTime } from '../game-loop.ts';
import { toggleDayNight, setInputSystem } from '../hud.ts';
import { input } from '../input/actions/index.ts';
import { initInput } from '../input/index.ts';
import { isPlayLocked } from '../input/input/touch-session.ts';
import type { MainContext } from './context.ts';
import { camera, renderer, scene } from './exports.ts';

const _scratchClickDir = new THREE.Vector3();
const _scratchClickOrigin = new THREE.Vector3();

export async function runInputPipeline(ctx: MainContext): Promise<void> {
    ctx.timeOffset = { value: WORLD_START_CYCLE_POS };

    // Build the ability HUD before initInput() so the input session can bind
    // its slots (Candy UI Kit — src/ui/ability-hud.ts).
    mountAbilityHud();

    await runBootStage('input', () => {
        ctx.inputSystem = initInput(
            camera,
            ctx.audioSystem!,
            () => toggleDayNight(ctx.timeOffset, getGameTime()),
            // Dancing, the build gizmo holding the cursor for a drag, or the grove composer open.
            () => player.isDancing || isBuildGizmoOpen() || isComposerOpen()
        );
        setInputSystem(ctx.inputSystem);
        ctx.controls = ctx.inputSystem.controls;
    });

    armGenerativeAutostart(ctx.audioSystem!);
    setShrineTravelCamera(camera);

    if (!ctx.inputSystem) {
        ctx.inputSystem = {
            controls: null,
            updateReticleState: () => {},
        };
    }

    await runBootStage('interaction', () => {
        ctx.interactionSystem = new InteractionSystem(camera, ctx.inputSystem.updateReticleState);
    });

    if (!ctx.interactionSystem) {
        ctx.interactionSystem = {
            triggerClick: () => false,
            update: () => {},
            dispose: () => {},
        } as any;
    }

    initDeferredVisualsDependencies(scene, camera, renderer);

    const sceneInit = ctx.sceneInitResult!;
    await runBootStage('gameLoop', () => {
        if (!ctx.interactionSystem) {
            console.warn('[gameLoop] InteractionSystem not initialized, using dummy');
            ctx.interactionSystem = {
                triggerClick: () => false,
                update: () => {},
                dispose: () => {},
            } as any;
        }
        initGameLoopDependencies({
            scene,
            camera,
            renderer,
            postProcessing: ctx.postProcessing,
            weatherSystem: ctx.weatherSystem!,
            audioSystem: ctx.audioSystem!,
            beatSync: ctx.beatSync!,
            interactionSystem: ctx.interactionSystem!,
            moon: ctx.moon,
            controls: ctx.controls,
            sunLight: sceneInit.sunLight,
            ambientLight: sceneInit.ambientLight,
            sunGlow: sceneInit.sunGlow,
            sunCorona: sceneInit.sunCorona,
            lightShaftGroup: sceneInit.lightShaftGroup,
            sunGlowMat: sceneInit.sunGlowMat,
            coronaMat: sceneInit.coronaMat,
            uShaftOpacity: sceneInit.uShaftOpacity,
            timeOffset: ctx.timeOffset,
        });

        const canvasEl = document.getElementById('glCanvas') as HTMLCanvasElement | null;
        if (canvasEl && ctx.controls) {
            registerPhotoModeInit({
                camera,
                canvas: canvasEl,
                controls: ctx.controls,
                timeOffset: ctx.timeOffset,
                renderer,
                renderFrame: () => ctx.postProcessing.render(),
                getGameTime,
                cycleDuration: CYCLE_DURATION,
                postFx: {
                    uBloomStrength,
                    uColorSaturation,
                    uColorContrast,
                    uVignetteStrength,
                    uDofFocus,
                    uDofMix,
                    uShaftScatterBoost,
                },
                explore: {
                    getExploreCamera,
                    initExploreCamera,
                    setExploreOrbitFlag,
                },
                getWorldSeed,
                announcePolite,
            });
        }
    });

    // Actions (#2027): `fire` is mouse 0 in gameplay (build mode claims it to
    // place), the rest are keys. All need the game loop running to sample.
    input.onPress('debug.profiler', () => profiler.toggle());
    input.onPress('debug.overlay', () => toggleOverlay());
    input.onPress('grenade', () => {
        if (!isPlayLocked()) return;
        camera.getWorldDirection(_scratchClickDir);
        void ensureGameplay().then((gp) => {
            gp.glitchGrenadeSystem.throwGrenade(scene, camera.position, _scratchClickDir);
        });
    });
    input.onPress('interact', () => {
        if (isPlayLocked()) ctx.interactionSystem?.triggerClick?.();
    });
    input.onPress('fire', () => {
        if (!isPlayLocked()) return;
        // In a snowball room the button throws (hold to charge); the snowball system reads it.
        if (isSnowballActive()) return;
        // An interactable under the reticle takes the click; otherwise fire.
        if (ctx.interactionSystem?.triggerClick?.()) return;
        camera.getWorldDirection(_scratchClickDir);
        _scratchClickOrigin.copy(camera.position).addScaledVector(_scratchClickDir, 1.0);
        _scratchClickOrigin.y -= 0.2;
        void ensureGameplay().then((gp) => {
            gp.fireRainbow(scene, _scratchClickOrigin, _scratchClickDir);
        });
    });

    const spawnY = placePlayerAtConfiguredSpawn(camera);
    console.log(
        `[Startup] Camera positioned at spawn (${CONFIG.player.spawnX}, ${spawnY.toFixed(2)}, ${CONFIG.player.spawnZ})`
    );
}
