/**
 * @file snowmen.ts
 * @brief Remote players as candy snowmen (#2211): three glossy snow spheres,
 * a carrot nose, and a scarf and top hat in the player's candy colour, with
 * a name tag showing their emoji, name and score.
 *
 * Positions come from `SnowballCore` (sampled 100 ms behind the newest pose).
 * The pose is the remote camera, so the feet sit `eyeHeight` below it.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { color } from 'three/tsl';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { safeRemoveAndDispose } from '../../utils/dispose-utils.ts';
import { SNOW_LIMITS } from '../net/snowball-protocol.ts';
import { colorOfPlayer, type RemoteSnowman } from './core.ts';

const MAX = SNOW_LIMITS.maxRoomSize;
const LUNGE_TIME = 0.32;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _lean = new THREE.Quaternion();
const _c = new THREE.Color();
const _hide = new THREE.Matrix4().makeScale(0, 0, 0);
const _tag = new THREE.Vector3();

function bodyGeometry(): THREE.BufferGeometry {
    const parts = [
        new THREE.SphereGeometry(0.45, 18, 14).translate(0, 0.42, 0),
        new THREE.SphereGeometry(0.33, 18, 14).translate(0, 1.0, 0),
        new THREE.SphereGeometry(0.24, 16, 12).translate(0, 1.42, 0),
    ];
    return mergeGeometries(parts, false);
}

function accentGeometry(): THREE.BufferGeometry {
    const scarf = new THREE.TorusGeometry(0.27, 0.075, 8, 20)
        .rotateX(Math.PI / 2)
        .translate(0, 1.2, 0);
    const tail = new THREE.BoxGeometry(0.12, 0.3, 0.06).translate(0.16, 1.06, -0.24);
    const brim = new THREE.CylinderGeometry(0.3, 0.3, 0.035, 20).translate(0, 1.6, 0);
    const crown = new THREE.CylinderGeometry(0.19, 0.2, 0.28, 20).translate(0, 1.76, 0);
    return mergeGeometries([scarf, tail, brim, crown], false);
}

function noseGeometry(): THREE.BufferGeometry {
    // Points along -Z, the direction a yaw-0 snowman faces.
    const nose = new THREE.ConeGeometry(0.05, 0.24, 10)
        .rotateX(-Math.PI / 2)
        .translate(0, 1.43, -0.33);
    const eyeL = new THREE.SphereGeometry(0.03, 8, 6).translate(-0.08, 1.5, -0.215);
    const eyeR = new THREE.SphereGeometry(0.03, 8, 6).translate(0.08, 1.5, -0.215);
    const coal = [0.92, 1.05, 1.18].map((y) =>
        new THREE.SphereGeometry(0.035, 8, 6).translate(0, y, -0.31 - (y - 1.0) * 0.1)
    );
    for (const g of [eyeL, eyeR, ...coal]) {
        // Dark parts share the nose mesh; mark them with a vertex colour.
        g.setAttribute(
            'color',
            new THREE.Float32BufferAttribute(
                new Float32Array(g.attributes.position.count * 3).fill(0.08),
                3
            )
        );
    }
    const orange = new Float32Array(nose.attributes.position.count * 3);
    for (let i = 0; i < orange.length; i += 3) {
        orange[i] = 1;
        orange[i + 1] = 0.5;
        orange[i + 2] = 0.12;
    }
    nose.setAttribute('color', new THREE.Float32BufferAttribute(orange, 3));
    return mergeGeometries([nose, eyeL, eyeR, ...coal], false);
}

function instanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    name: string
): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geo, mat, MAX);
    m.name = name;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX; i++) _hide.toArray(m.instanceMatrix.array, i * 16);
    m.count = 0;
    return m;
}

export class SnowmanAvatars {
    private readonly _group = new THREE.Group();
    private readonly _body: THREE.InstancedMesh;
    private readonly _accent: THREE.InstancedMesh;
    private readonly _face: THREE.InstancedMesh;
    private readonly _tagRoot: HTMLDivElement;
    private readonly _tags: HTMLDivElement[] = [];
    private readonly _tagText: string[] = [];
    private readonly _tagTint: number[] = [];
    /** Hit wobble per relay index: seconds left. */
    private readonly _wobble = new Map<number, number>();
    /** Throw lunge per relay index: seconds left. */
    private readonly _lunge = new Map<number, number>();

    constructor(
        private readonly _parent: THREE.Object3D,
        private readonly _eyeHeight: number
    ) {
        this._group.name = 'snowball-snowmen';
        const snow = new MeshPhysicalNodeMaterial({
            roughness: 0.4,
            clearcoat: 0.9,
            clearcoatRoughness: 0.2,
            sheen: 1,
            sheenRoughness: 0.5,
        });
        snow.colorNode = color(0xf6fbff);
        const accent = new MeshPhysicalNodeMaterial({
            roughness: 0.3,
            clearcoat: 0.85,
            clearcoatRoughness: 0.15,
        });
        accent.colorNode = color(0xffffff); // × instanceColor
        const face = new MeshStandardNodeMaterial({ roughness: 0.5, vertexColors: true });

        this._body = instanced(bodyGeometry(), snow, 'snowman-body');
        this._accent = instanced(accentGeometry(), accent, 'snowman-accent');
        this._accent.instanceColor = new THREE.InstancedBufferAttribute(
            new Float32Array(MAX * 3).fill(1),
            3
        );
        this._face = instanced(noseGeometry(), face, 'snowman-face');
        this._group.add(this._body, this._accent, this._face);
        _parent.add(this._group);

        this._tagRoot = document.createElement('div');
        this._tagRoot.className = 'snowball-tags';
        this._tagRoot.setAttribute('aria-hidden', 'true');
        document.body.appendChild(this._tagRoot);
        for (let i = 0; i < MAX; i++) {
            const t = document.createElement('div');
            t.className = 'snowball-tag';
            t.hidden = true;
            this._tagRoot.appendChild(t);
            this._tags.push(t);
            this._tagText.push('');
        }
    }

    /** A short squash-and-wobble when a snowman is splatted. */
    wobble(idx: number): void {
        this._wobble.set(idx, 0.45);
    }

    /** Lean into a throw, so you can see who it came from. */
    lunge(idx: number): void {
        this._lunge.set(idx, LUNGE_TIME);
    }

    sync(
        players: ReadonlyMap<number, RemoteSnowman>,
        camera: THREE.PerspectiveCamera,
        dt: number,
        canvas: HTMLElement
    ): void {
        let n = 0;
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        const ic = this._accent.instanceColor!.array as Float32Array;
        for (const [idx, s] of players) {
            if (n >= MAX) break;
            if (!s.view.ok) continue;
            const v = s.view;
            let wob = this._wobble.get(idx) ?? 0;
            if (wob > 0) {
                wob = Math.max(0, wob - dt);
                this._wobble.set(idx, wob);
            }
            const k = wob > 0 ? Math.sin((0.45 - wob) * 28) * wob * 0.5 : 0;
            _p.set(v.x, v.y - this._eyeHeight, v.z);
            _q.setFromAxisAngle(_yAxis, v.yaw + k * 0.6);
            const lunge = this._lunge.get(idx) ?? 0;
            if (lunge > 0) {
                this._lunge.set(idx, lunge - dt);
                // Forward is -Z, so leaning into the throw is a negative turn about X.
                const lean = -0.35 * Math.sin((lunge / LUNGE_TIME) * Math.PI);
                _q.multiply(_lean.setFromAxisAngle(_xAxis, lean));
            }
            _s.set(1 + k * 0.4, 1 - k * 0.5, 1 + k * 0.4);
            _m.compose(_p, _q, _s);
            _m.toArray(this._body.instanceMatrix.array, n * 16);
            _m.toArray(this._accent.instanceMatrix.array, n * 16);
            _m.toArray(this._face.instanceMatrix.array, n * 16);
            _c.setHex(colorOfPlayer(s.info));
            ic[n * 3] = _c.r;
            ic[n * 3 + 1] = _c.g;
            ic[n * 3 + 2] = _c.b;

            // Name tag above the hat.
            const tag = this._tags[n];
            const text = `${s.info.emoji} ${s.info.name} · ${s.info.score}`;
            const tint = _c.getHex();
            if (this._tagText[n] !== text || this._tagTint[n] !== tint) {
                this._tagText[n] = text;
                this._tagTint[n] = tint;
                tag.textContent = text;
                tag.style.setProperty('--tag-color', `#${_c.getHexString()}`);
            }
            // Standing inside a snowman (everyone spawns at one spot) has no usable projection.
            const inside = _tag.set(v.x, v.y, v.z).distanceToSquared(camera.position) < 0.36;
            _tag.set(v.x, v.y + 0.25, v.z).project(camera);
            if (inside || _tag.z > 1 || w === 0) {
                tag.hidden = true;
            } else {
                tag.hidden = false;
                tag.style.transform = `translate(${((_tag.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-_tag.y * 0.5 + 0.5) * h).toFixed(1)}px) translate(-50%, -100%)`;
            }
            n++;
        }
        for (let i = n; i < MAX; i++) this._tags[i].hidden = true;
        for (const m of [this._body, this._accent, this._face]) {
            m.count = n;
            m.instanceMatrix.needsUpdate = true;
        }
        this._accent.instanceColor!.needsUpdate = true;
    }

    dispose(): void {
        safeRemoveAndDispose(this._parent, this._group);
        this._tagRoot.remove();
    }
}
