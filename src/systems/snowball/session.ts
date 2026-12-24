/**
 * @file session.ts
 * @brief One snowball room, wired into the world: transport, rules, the ball
 * and snowman renderers, the HUD and the arena theme (#2209).
 */

import * as THREE from 'three';
import { CONFIG } from '../../core/config.ts';
import { getAudioState } from '../../core/game-loop-core.ts';
import { input } from '../../core/input/actions/index.ts';
import { isPlayLocked } from '../../core/input/input/touch-session.ts';
import { getGroundHeight } from '../ground-system.ts';
import { WsRoomTransport } from '../net/ws-transport.ts';
import type { Vec3 } from './ballistics.ts';
import { SnowballCore } from './core.ts';
import {
    beatAccent,
    CameraKick,
    prefersReducedMotion,
    ThrowCharge,
    windUpPose,
    type WindUp,
} from './feel.ts';
import { SnowballHud } from './hud.ts';
import { SnowballProjectiles } from './projectiles.ts';
import { SnowmanAvatars } from './snowmen.ts';
import { SnowSplats, type SplatBurst } from './splats.ts';
import { WinterNightTheme } from './theme.ts';

const HUD_INTERVAL = 0.1;
const _dir = new THREE.Vector3();
const _eye: Vec3 = [0, 0, 0];
const _aim: Vec3 = [0, 0, 0];
const _right = new THREE.Vector3();
const _windUp: WindUp = { x: 0, y: 0, z: 0, scale: 1 };
const _burst: SplatBurst = {
    x: 0,
    y: 0,
    z: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    color: 0,
    count: 0,
    speed: 0,
    size: 1,
    sprinkle: 0,
};
/** Peak view nudge on being hit (radians): about 2 degrees. */
const HIT_KICK = 0.036;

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
    private _splats: SnowSplats | null = null;
    private _snowmen: SnowmanAvatars | null = null;
    private readonly _theme = new WinterNightTheme();
    private _scene: THREE.Scene | null = null;
    private _camera: THREE.PerspectiveCamera | null = null;
    private readonly _charge = new ThrowCharge();
    private readonly _kick = new CameraKick();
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

        this._camera = camera;
        // Everything below reads the player's own look, without last frame's kick.
        this._kick.lift(camera);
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
        this._charge.step(dt, input.get('fire'), isPlayLocked(), this._throwNow);
        const charge = this.core.canCharge() ? this._charge.charge : -1;

        this.core.update(_eye);
        this._drainEffects();
        this._kick.apply(camera, dt);

        this._holdBall(camera, charge);
        this._balls!.sync(this.core.balls, dt);
        this._splats!.update(dt);
        this._snowmen!.sync(this.core.players, camera, dt, canvas);
        this._theme.update(dt, camera.position);

        this._hudT -= dt;
        if (this._hudT <= 0 || charge >= 0) {
            this._hudT = HUD_INTERVAL;
            this._hud!.render({
                room: this.core.room || this.join.room,
                you: this.core.you,
                round: this.core.round,
                secondsLeft: this.core.secondsLeft(),
                connection: this.transport.state,
                unreachable: this._unreachable,
                board: this.core.scoreboard(),
                charge,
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
        if (this._camera) this._kick.lift(this._camera);
        this._camera = null;
        this._balls?.dispose();
        this._splats?.dispose();
        this._snowmen?.dispose();
        this._hud?.dispose();
        this._theme.restore();
        this._balls = null;
        this._splats = null;
        this._snowmen = null;
        this._hud = null;
        this._scene = null;
        this._notify();
        this._listeners.clear();
    }

    private _attach(scene: THREE.Scene): void {
        this._scene = scene;
        this._balls = new SnowballProjectiles(scene);
        this._splats = new SnowSplats(scene);
        this._snowmen = new SnowmanAvatars(scene, CONFIG.player.eyeHeight);
        this._hud = new SnowballHud();
        this._theme.apply(scene);
    }

    private readonly _throwNow = (charge: number): boolean => {
        _aim[0] = _dir.x;
        _aim[1] = _dir.y;
        _aim[2] = _dir.z;
        return this.core.throwSnowball(_eye, _aim, charge);
    };

    /** The snowball in hand while the button is held, in front of the kicked view. */
    private _holdBall(camera: THREE.PerspectiveCamera, charge: number): void {
        const held = this._balls!.held;
        held.visible = charge >= 0;
        if (charge < 0) return;
        const halfW = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect;
        const w = windUpPose(this._charge.holdS, charge, halfW, prefersReducedMotion(), _windUp);
        held.pos.set(w.x, w.y, w.z).applyQuaternion(camera.quaternion).add(camera.position);
        held.scale = w.scale;
        held.color = this.core.colorOf(this.core.you);
    }

    private _drainEffects(): void {
        const fx = this.core.effects;
        for (const e of fx) {
            switch (e.kind) {
                case 'splat': {
                    // A scored hit of ours lands harder when the kick drum does.
                    const accent = e.mine
                        ? beatAccent(getAudioState() as { kickTrigger?: number } | null)
                        : 0;
                    const b = _burst;
                    b.x = e.x;
                    b.y = e.y;
                    b.z = e.z;
                    b.nx = e.nx;
                    b.ny = e.ny;
                    b.nz = e.nz;
                    b.color = e.color;
                    b.count = e.big ? 26 + Math.round(18 * accent) : e.onMe ? 7 : 16;
                    b.speed = e.big ? 4.2 + 1.6 * accent : 3.2;
                    b.size = e.onMe ? 0.4 : 1 + 0.35 * accent;
                    b.sprinkle = e.big ? 0.35 + 0.35 * accent : 0;
                    this._splats!.burst(b);
                    // Not on ourselves: half a metre from the eye it would fill the view.
                    if (!e.big && !e.onMe)
                        this._balls!.squash(e.x, e.y, e.z, e.nx, e.ny, e.nz, e.color);
                    if (e.victim !== undefined) this._snowmen!.wobble(e.victim);
                    break;
                }
                case 'hit-me': {
                    this._hud!.frost();
                    if (!prefersReducedMotion()) {
                        // Pushed the way the ball was going: back from the front, over to the side.
                        _right.set(-_dir.z, 0, _dir.x).normalize();
                        const front = -(e.dx * _dir.x + e.dz * _dir.z);
                        const side = e.dx * _right.x + e.dz * _right.z;
                        this._kick.add(
                            HIT_KICK * (front >= 0 ? 0.5 + 0.5 * front : -0.5 + 0.5 * front),
                            -HIT_KICK * side
                        );
                    }
                    this._hud!.toast('Splat!', `Hit by ${this.core.nameOf(e.by)}`);
                    break;
                }
                case 'scored':
                    this._hud!.toast(
                        `+1 ⛄ ${this.core.nameOf(e.victim)}`,
                        `You hit ${this.core.nameOf(e.victim)}`
                    );
                    break;
                case 'throw': {
                    const held = this._balls!.held;
                    const ball = this.core.balls.find(
                        (x) => x.from === this.core.you && x.id === e.id
                    );
                    // `held` still has last frame's place, if the ball was ever drawn in hand.
                    if (ball && held.visible)
                        this._balls!.release(this.core.you, e.id, held.pos, ball);
                    // A small dip with the arm, never enough to lose the target.
                    if (!prefersReducedMotion()) this._kick.add(-0.004 - 0.008 * e.charge, 0);
                    break;
                }
                case 'remote-throw':
                    this._snowmen!.lunge(e.from);
                    break;
            }
        }
        fx.length = 0;
    }

    private _notify(): void {
        for (const fn of this._listeners) fn();
    }
}
