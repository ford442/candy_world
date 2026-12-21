/**
 * @file session.ts
 * @brief One snowball room, wired into the world: transport, rules, the ball
 * and snowman renderers, the HUD and the arena theme (#2209).
 */

import * as THREE from 'three';
import { addCameraShake } from '../../core/camera-shake.ts';
import { CONFIG } from '../../core/config.ts';
import { input } from '../../core/input/actions/index.ts';
import { isPlayLocked } from '../../core/input/input/touch-session.ts';
import { spawnImpact } from '../../foliage/impacts.ts';
import { getGroundHeight } from '../ground-system.ts';
import { WsRoomTransport } from '../net/ws-transport.ts';
import { chargeFromHold, type Vec3 } from './ballistics.ts';
import { SnowballCore, SNOW_WHITE } from './core.ts';
import { SnowballHud } from './hud.ts';
import { SnowballProjectiles } from './projectiles.ts';
import { SnowmanAvatars } from './snowmen.ts';
import { WinterNightTheme } from './theme.ts';

const HUD_INTERVAL = 0.1;
const _dir = new THREE.Vector3();
const _eye: Vec3 = [0, 0, 0];
const _aim: Vec3 = [0, 0, 0];
const _splat = new THREE.Vector3();

export interface SnowballJoin {
    room: string;
    name: string;
    emoji: string;
    /** Candy colour for the scarf, hat and snowballs (0xRRGGBB); the relay index picks one if absent. */
    color?: number;
}

export class SnowballSession {
    readonly transport: WsRoomTransport;
    readonly core: SnowballCore;
    private _hud: SnowballHud | null = null;
    private _balls: SnowballProjectiles | null = null;
    private _snowmen: SnowmanAvatars | null = null;
    private readonly _theme = new WinterNightTheme();
    private _scene: THREE.Scene | null = null;
    private _holdS = -1;
    private _hudT = 0;
    private _unreachable = false;
    private readonly _pose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, seq: 0 };
    private readonly _listeners = new Set<() => void>();
    private _offs: (() => void)[] = [];

    constructor(readonly join: SnowballJoin) {
        this.transport = new WsRoomTransport();
        this.core = new SnowballCore(this.transport, {
            groundHeight: (x, z) => getGroundHeight(x, z),
            eyeHeight: CONFIG.player.eyeHeight,
            now: () => performance.now(),
        });
        this._offs.push(
            this.transport.on('error', (e) => {
                if (e.reason === 'unreachable') this._unreachable = true;
                this._notify();
            }),
            this.transport.on('welcome', () => {
                this._unreachable = false;
                this._notify();
            }),
            this.transport.on('status', () => this._notify()),
            // Roster changes, for the panel's player list.
            this.transport.on('joined', () => this._notify()),
            this.transport.on('left', () => this._notify()),
            this.transport.on('state', () => this._notify()),
            this.transport.on('score', () => this._notify())
        );
        this.transport.join(join.room, join.name, join.emoji, join.color);
    }

    /** Start panel subscribes here for status text. */
    onChange(fn: () => void): () => void {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    get unreachable(): boolean {
        return this._unreachable;
    }

    /** Per frame, from the `snowball` system. Builds the scene parts on first call. */
    update(
        dt: number,
        camera: THREE.PerspectiveCamera,
        scene: THREE.Scene,
        canvas: HTMLElement
    ): void {
        if (!this._scene) this._attach(scene);

        camera.getWorldDirection(_dir);
        _eye[0] = camera.position.x;
        _eye[1] = camera.position.y;
        _eye[2] = camera.position.z;

        // Pose out (the transport caps the rate).
        const p = this._pose;
        p.x = _eye[0];
        p.y = _eye[1];
        p.z = _eye[2];
        p.yaw = Math.atan2(-_dir.x, -_dir.z);
        p.pitch = Math.asin(THREE.MathUtils.clamp(_dir.y, -1, 1));
        this.transport.sendPose(p);

        // Hold to charge, release to throw (#2214).
        const fire = input.get('fire');
        if (isPlayLocked() && fire.pressed) {
            this._holdS = this._holdS < 0 ? 0 : this._holdS + dt;
        } else if (this._holdS >= 0) {
            if (fire.justReleased && isPlayLocked()) {
                _aim[0] = _dir.x;
                _aim[1] = _dir.y;
                _aim[2] = _dir.z;
                this.core.throwSnowball(_eye, _aim, chargeFromHold(this._holdS));
            }
            this._holdS = -1;
        }

        this.core.update(_eye);
        this._drainEffects();

        this._balls!.sync(this.core.balls);
        this._snowmen!.sync(this.core.players, camera, dt, canvas);
        this._theme.update(dt, camera.position);

        this._hudT -= dt;
        if (this._hudT <= 0 || this._holdS >= 0) {
            this._hudT = HUD_INTERVAL;
            this._hud!.render({
                room: this.core.room || this.join.room,
                you: this.core.you,
                round: this.core.round,
                secondsLeft: this.core.secondsLeft(),
                connection: this.transport.state,
                unreachable: this._unreachable,
                board: this.core.scoreboard(),
                charge: this._holdS >= 0 && this.core.canThrow() ? chargeFromHold(this._holdS) : -1,
            });
        }
    }

    /** True while the fire button belongs to snowballs (in a room and in the world). */
    get ownsFire(): boolean {
        return this.transport.state !== 'closed';
    }

    dispose(): void {
        for (const off of this._offs) off();
        this._offs = [];
        this.transport.close();
        this.core.dispose();
        this._balls?.dispose();
        this._snowmen?.dispose();
        this._hud?.dispose();
        this._theme.restore();
        this._balls = null;
        this._snowmen = null;
        this._hud = null;
        this._scene = null;
        this._notify();
        this._listeners.clear();
    }

    private _attach(scene: THREE.Scene): void {
        this._scene = scene;
        this._balls = new SnowballProjectiles(scene);
        this._snowmen = new SnowmanAvatars(scene, CONFIG.player.eyeHeight);
        this._hud = new SnowballHud();
        this._theme.apply(scene);
    }

    private _drainEffects(): void {
        const fx = this.core.effects;
        for (const e of fx) {
            switch (e.kind) {
                case 'splat':
                    _splat.set(e.x, e.y, e.z);
                    spawnImpact(_splat, 'splash', SNOW_WHITE);
                    if (e.big) spawnImpact(_splat, 'mist', e.color);
                    if (e.victim !== undefined) this._snowmen?.wobble(e.victim);
                    break;
                case 'hit-me':
                    this._hud?.frost();
                    addCameraShake(0.35);
                    this._hud?.toast('Splat!', `Hit by ${this.core.nameOf(e.by)}`);
                    break;
                case 'scored':
                    this._hud?.toast(
                        `+1 ⛄ ${this.core.nameOf(e.victim)}`,
                        `You hit ${this.core.nameOf(e.victim)}`
                    );
                    break;
                case 'throw':
                    addCameraShake(0.04 + 0.08 * e.charge);
                    break;
            }
        }
        fx.length = 0;
    }

    private _notify(): void {
        for (const fn of this._listeners) fn();
    }
}
