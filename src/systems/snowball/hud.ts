/**
 * @file hud.ts
 * @brief In-world snowball HUD (#2211, #2213): room code, round timer,
 * scoreboard, connection banner, throw charge meter, hit frost and toasts.
 */

import { input } from '../../core/input/actions/index.ts';
import { announce } from '../../ui/announcer.ts';
import { el } from '../../ui/kit/index.ts';
import type { RoomConnectionState } from '../net/room-transport.ts';
import type { SnowPlayer, SnowRoundState } from '../net/snowball-protocol.ts';
import { colorOfPlayer } from './core.ts';
import { installSnowballStyles } from './style.ts';

export interface HudState {
    room: string;
    you: number;
    round: SnowRoundState;
    secondsLeft: number;
    connection: RoomConnectionState;
    /** Set while the relay has been unreachable for several tries. */
    unreachable: boolean;
    board: SnowPlayer[];
    /** 0..1 while the throw button is held, else -1. */
    charge: number;
}

export function formatClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Banner text for the current state, or '' for none. Exported for tests. */
export function bannerFor(s: HudState): { text: string; warn: boolean } {
    if (s.connection === 'reconnecting' || s.connection === 'connecting') {
        if (s.unreachable)
            return { text: "Can't reach the snow server, still trying…", warn: true };
        return {
            text: s.connection === 'connecting' ? 'Connecting…' : 'Reconnecting…',
            warn: true,
        };
    }
    if (s.connection === 'closed') return { text: 'Disconnected', warn: true };
    if (s.round === 'lobby') {
        const n = s.board.length;
        return {
            text: n < 2 ? 'Waiting for another player to join' : 'Next round starting…',
            warn: false,
        };
    }
    if (s.round === 'scoreboard') {
        const top = s.board[0];
        if (!top) return { text: 'Round over', warn: false };
        const tied = s.board.length > 1 && s.board[1].score === top.score;
        const who = top.i === s.you ? 'You win' : `${top.emoji} ${top.name} wins`;
        return {
            text: tied
                ? `Round over: a tie at ${top.score}`
                : `Round over: ${who} with ${top.score}!`,
            warn: false,
        };
    }
    return { text: '', warn: false };
}

export class SnowballHud {
    private readonly _root: HTMLDivElement;
    private readonly _roomEl: HTMLSpanElement;
    private readonly _phaseEl: HTMLSpanElement;
    private readonly _timerEl: HTMLSpanElement;
    private readonly _board: HTMLUListElement;
    private readonly _banner: HTMLDivElement;
    private readonly _charge: HTMLDivElement;
    private readonly _chargeFill: HTMLSpanElement;
    private readonly _frost: HTMLDivElement;
    private readonly _toast: HTMLDivElement;
    /** Touch only: hold to charge, lift to throw. Presses `ui:throw` → `fire`. */
    private readonly _throwBtn: HTMLButtonElement;
    private _throwSide = '';
    private _throwPointer: number | null = null;
    private _throwBlocked = false;
    private _boardKey = '';
    private _bannerText = '';
    private _lastRound: SnowRoundState | null = null;
    private _toastTimer: ReturnType<typeof setTimeout> | null = null;
    private _frostTimer: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        installSnowballStyles();
        this._roomEl = el('span', { classes: ['sb-room'] });
        this._phaseEl = el('span');
        this._timerEl = el('span', { classes: ['sb-timer'], attrs: { 'aria-hidden': 'true' } });
        this._board = el('ul', {
            classes: ['sb-board'],
            attrs: { 'aria-label': 'Snowball scores' },
        });
        this._banner = el('div', { classes: ['sb-banner'], attrs: { role: 'status' } });
        this._banner.hidden = true;
        const hint = el('div', { classes: ['sb-hint'] });
        hint.append(
            el('span', {
                classes: ['sb-hint-mouse'],
                text: 'Hold click to charge · release to throw',
            }),
            el('span', { classes: ['sb-hint-touch'], text: 'Hold ❄️ to charge · lift to throw' })
        );
        this._throwBtn = el('button', {
            classes: ['snowball-throw-btn'],
            attrs: { type: 'button', 'aria-label': 'Throw a snowball. Hold to charge.' },
            text: '❄️',
        });
        // One finger owns a charge: a second finger on the button neither
        // restarts it nor ends it.
        const releaseThrow = (e: PointerEvent) => {
            if (e.pointerId !== this._throwPointer) return;
            this._endThrowHold();
        };
        this._throwBtn.addEventListener('pointerdown', (e: PointerEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (this._throwPointer !== null) return;
            this._throwPointer = e.pointerId;
            this._throwBtn.setPointerCapture(e.pointerId);
            this._throwBtn.classList.add('is-down');
            input.press('ui:throw', 0, e.pointerType === 'touch' ? 'touch' : 'kbm');
        });
        this._throwBtn.addEventListener('pointerup', releaseThrow);
        this._throwBtn.addEventListener('pointercancel', releaseThrow);
        this._throwBtn.addEventListener('contextmenu', (e) => e.preventDefault());
        this._root = el('div', {
            classes: ['snowball-hud'],
            attrs: { 'aria-label': 'Snowball fight' },
            children: [
                el('div', {
                    classes: ['sb-top'],
                    children: [
                        el('span', { text: '⛄' }),
                        this._roomEl,
                        this._phaseEl,
                        this._timerEl,
                    ],
                }),
                this._banner,
                this._board,
                hint,
            ],
        });
        this._chargeFill = el('span');
        this._charge = el('div', {
            classes: ['snowball-charge'],
            attrs: { 'aria-hidden': 'true' },
            children: [this._chargeFill],
        });
        this._charge.hidden = true;
        this._frost = el('div', { classes: ['snowball-frost'], attrs: { 'aria-hidden': 'true' } });
        this._toast = el('div', { classes: ['snowball-toast'], attrs: { 'aria-hidden': 'true' } });
        document.body.append(this._frost, this._root, this._charge, this._toast, this._throwBtn);
    }

    render(s: HudState): void {
        // Hidden under menus, photo mode and the gizmo, like the touch overlay:
        // there it would sit above the pause screen and catch its taps.
        const top = input.topContext();
        const blocked = top === 'menu' || top === 'photo' || top === 'gizmo';
        if (blocked !== this._throwBlocked) {
            this._throwBlocked = blocked;
            this._throwBtn.classList.toggle('is-blocked', blocked);
            if (blocked) this._endThrowHold();
        }
        // Keep the throw button on the thumb opposite the joystick.
        const side = input.getSettings().touch.joystickSide === 'right' ? 'left' : 'right';
        if (side !== this._throwSide) {
            this._throwSide = side;
            this._throwBtn.dataset.side = side;
        }

        this._roomEl.textContent = s.room || '…';
        const phase =
            s.round === 'round' ? 'Fight!' : s.round === 'scoreboard' ? 'Results' : 'Lobby';
        if (this._phaseEl.textContent !== phase) this._phaseEl.textContent = phase;
        const clock = s.round === 'lobby' ? '' : formatClock(s.secondsLeft);
        if (this._timerEl.textContent !== clock) this._timerEl.textContent = clock;

        if (s.round !== this._lastRound) {
            if (s.round === 'round' && this._lastRound !== null)
                announce('Snowball round started. Two minutes!', 'polite');
            this._lastRound = s.round;
        }

        const b = bannerFor(s);
        if (b.text !== this._bannerText) {
            this._bannerText = b.text;
            this._banner.textContent = b.text;
            this._banner.hidden = !b.text;
            this._banner.dataset.kind = b.warn ? 'warn' : 'info';
        }

        const key =
            s.board.map((p) => `${p.i}:${p.score}:${p.name}:${p.color ?? ''}`).join('|') +
            `#${s.you}`;
        if (key !== this._boardKey) {
            this._boardKey = key;
            this._board.replaceChildren(
                ...s.board.map((p) => {
                    const dot = el('span', { classes: ['sb-dot'] });
                    dot.style.setProperty(
                        '--sb-color',
                        `#${colorOfPlayer(p).toString(16).padStart(6, '0')}`
                    );
                    return el('li', {
                        classes: [p.i === s.you && 'sb-me'],
                        children: [
                            el('span', {
                                children: [
                                    dot,
                                    el('span', {
                                        text: `${p.emoji} ${p.i === s.you ? 'You' : p.name}`,
                                    }),
                                ],
                            }),
                            el('span', { text: String(p.score) }),
                        ],
                    });
                })
            );
        }

        this._charge.hidden = s.charge < 0;
        if (s.charge >= 0) {
            this._chargeFill.style.width = `${Math.round(s.charge * 100)}%`;
            this._charge.classList.toggle('sb-full', s.charge >= 1);
        }
    }

    /** Candy frost at the screen edges for a moment; the middle stays clear. */
    frost(): void {
        this._frost.classList.add('sb-on');
        if (this._frostTimer) clearTimeout(this._frostTimer);
        this._frostTimer = setTimeout(() => this._frost.classList.remove('sb-on'), 160);
    }

    toast(text: string, spoken = text): void {
        this._toast.textContent = text;
        this._toast.classList.add('sb-on');
        if (this._toastTimer) clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => this._toast.classList.remove('sb-on'), 1100);
        announce(spoken, 'polite');
    }

    private _endThrowHold(): void {
        this._throwPointer = null;
        this._throwBtn.classList.remove('is-down');
        input.release('ui:throw');
    }

    dispose(): void {
        if (this._toastTimer) clearTimeout(this._toastTimer);
        if (this._frostTimer) clearTimeout(this._frostTimer);
        this._endThrowHold();
        for (const n of [this._root, this._charge, this._frost, this._toast, this._throwBtn]) {
            n.remove();
        }
    }
}
