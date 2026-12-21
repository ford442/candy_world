/**
 * @file panel.ts
 * @brief Start-screen "Snowball Fight" popover (#2211): name, emoji, colour,
 * room code, invite link, join and leave, and the list of players in the room. Opened from the button `lazy.ts` adds.
 */

import { el } from '../../ui/kit/index.ts';
import { trapFocusInside } from '../../utils/focus-trap.ts';
import { SNOW_LIMITS, normalizeRoomCode, randomRoomCode } from '../net/snowball-protocol.ts';
import { SNOW_PLAYER_COLORS, colorOfPlayer } from './core.ts';
import { getSnowballSession, leaveSnowball, onSnowballChange, startSnowball } from './registry.ts';
import { installSnowballStyles } from './style.ts';

const NAME_KEY = 'candy_snow_name';
const EMOJI_KEY = 'candy_snow_emoji';
const EMOJIS = ['⛄', '🎄', '🍭', '🧁', '🦌', '🍬', '❄️', '🎁'];
const COLOR_KEY = 'candy_snow_color';
const COLOR_NAMES = [
    'Pink',
    'Sky blue',
    'Mint',
    'Orange',
    'Lilac',
    'Rose',
    'Aqua',
    'Lemon',
    'Periwinkle',
    'Peach',
    'Violet',
    'Lime',
];
const URL_PARAM = 'snow';

const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;

/** The saved scarf colour if it is still on the palette, else a random palette entry. */
function initialColor(): number {
    const saved = Number.parseInt(readStore(COLOR_KEY), 16);
    if ((SNOW_PLAYER_COLORS as readonly number[]).includes(saved)) return saved;
    return SNOW_PLAYER_COLORS[Math.floor(Math.random() * SNOW_PLAYER_COLORS.length)];
}

/** Rows for the panel's player list: best score first, as on the in-world board. */
function rosterRows(): HTMLLIElement[] {
    const s = getSnowballSession();
    if (!s || s.core.you < 0) return [];
    return s.core.scoreboard().map((p) => {
        const dot = el('span', { classes: ['sb-dot'] });
        dot.style.setProperty('--sb-color', hex(colorOfPlayer(p)));
        const me = p.i === s.core.you;
        return el('li', {
            classes: [me && 'sb-me'],
            children: [
                el('span', {
                    children: [
                        dot,
                        el('span', { text: `${p.emoji} ${p.name}${me ? ' (you)' : ''}` }),
                    ],
                }),
                el('span', { text: String(p.score), attrs: { 'aria-label': `${p.score} points` } }),
            ],
        });
    });
}

let _panel: HTMLElement | null = null;
let _releaseFocus: (() => void) | null = null;

function readStore(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch {
        return '';
    }
}
function writeStore(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* private mode */
    }
}

/** The room code a `?snow=` link carries, normalized, or ''. */
export function roomFromUrl(href: string = location.href): string {
    return normalizeRoomCode(new URL(href).searchParams.get(URL_PARAM) ?? '');
}

export function inviteLink(code: string, href: string = location.href): string {
    const u = new URL(href);
    u.searchParams.set(URL_PARAM, code);
    u.hash = '';
    return u.toString();
}

function statusText(): string {
    const s = getSnowballSession();
    if (!s) return '';
    const code = s.core.room || s.join.room;
    switch (s.transport.state) {
        case 'open':
            return `In room ${code}. Enter the world to play; rounds start with 2 players.`;
        case 'connecting':
            return `Joining ${code}…`;
        case 'reconnecting':
            return s.unreachable
                ? "Can't reach the snow server yet. Still trying."
                : 'Connection dropped, reconnecting…';
        default:
            return '';
    }
}

export function toggleSnowballPanel(anchor: HTMLElement, open?: boolean): void {
    installSnowballStyles();
    const wantOpen = open ?? !_panel;
    if (!wantOpen) {
        close(anchor);
        return;
    }
    if (_panel) return;

    const status = el('p', {
        classes: ['sb-status'],
        attrs: { role: 'status', 'aria-live': 'polite' },
    });
    const nameIn = el('input', {
        attrs: {
            name: 'name',
            maxlength: SNOW_LIMITS.nameLength,
            autocomplete: 'nickname',
            value: readStore(NAME_KEY) || 'Explorer',
            'aria-label': 'Your name',
        },
    });
    const emojiSel = el('select', { attrs: { name: 'emoji', 'aria-label': 'Your snowman' } });
    const savedEmoji = readStore(EMOJI_KEY) || EMOJIS[0];
    for (const e of EMOJIS) {
        emojiSel.appendChild(
            el('option', { attrs: { value: e, selected: e === savedEmoji }, text: e })
        );
    }
    const startColor = initialColor();
    const colorRow = el('div', {
        classes: ['sb-row', 'sb-colors'],
        attrs: { role: 'radiogroup', 'aria-label': 'Scarf and snowball colour' },
        children: [
            el('label', { text: 'Colour', attrs: { 'aria-hidden': 'true' } }),
            ...SNOW_PLAYER_COLORS.map((c, i) => {
                const radio = el('input', {
                    attrs: {
                        type: 'radio',
                        name: 'color',
                        value: c.toString(16),
                        checked: c === startColor,
                        'aria-label': COLOR_NAMES[i],
                    },
                });
                radio.style.setProperty('--sb-color', hex(c));
                return radio;
            }),
        ],
    });
    const pickedColor = (): number => {
        const r = colorRow.querySelector<HTMLInputElement>('input:checked');
        return r ? Number.parseInt(r.value, 16) : startColor;
    };
    const rosterTitle = el('h3', { id: 'snowball-roster-title' });
    const rosterList = el('ul', {
        classes: ['sb-board'],
        attrs: { 'aria-labelledby': 'snowball-roster-title' },
    });
    const roster = el('div', { classes: ['sb-roster'], children: [rosterTitle, rosterList] });
    let rosterKey = '';

    const roomIn = el('input', {
        attrs: {
            name: 'room',
            maxlength: SNOW_LIMITS.maxRoomCodeLength,
            value: getSnowballSession()?.join.room || roomFromUrl() || randomRoomCode(),
            'aria-label': 'Room code',
            autocapitalize: 'characters',
            spellcheck: 'false',
        },
    });
    const newCode = el('button', {
        classes: ['toggle-button'],
        attrs: { type: 'button' },
        text: '🎲 New code',
    });
    newCode.addEventListener('click', () => (roomIn.value = randomRoomCode()));

    const joinBtn = el('button', {
        classes: ['toggle-button', 'cta-button'],
        attrs: { type: 'submit' },
        text: '⛄ Join room',
    });
    const copyBtn = el('button', {
        classes: ['toggle-button'],
        attrs: { type: 'button' },
        text: '🔗 Copy invite link',
    });
    const leaveBtn = el('button', {
        classes: ['toggle-button'],
        attrs: { type: 'button' },
        text: 'Leave room',
    });
    const closeBtn = el('button', {
        classes: ['toggle-button'],
        attrs: { type: 'button', 'aria-label': 'Close' },
        text: '✕',
    });

    const form = el('form', {
        children: [
            el('div', {
                classes: ['sb-row'],
                children: [el('label', { text: 'Name' }), nameIn, emojiSel],
            }),
            colorRow,
            el('div', {
                classes: ['sb-row'],
                children: [el('label', { text: 'Room' }), roomIn, newCode],
            }),
            el('div', { classes: ['sb-row'], children: [joinBtn, copyBtn, leaveBtn] }),
        ],
    });
    form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const code = normalizeRoomCode(roomIn.value);
        if (!code) {
            status.textContent = 'Room codes use letters and numbers.';
            roomIn.focus();
            return;
        }
        roomIn.value = code;
        const name = nameIn.value.trim().slice(0, SNOW_LIMITS.nameLength) || 'Explorer';
        writeStore(NAME_KEY, name);
        writeStore(EMOJI_KEY, emojiSel.value);
        const tint = pickedColor();
        writeStore(COLOR_KEY, tint.toString(16));
        history.replaceState(history.state, '', inviteLink(code));
        startSnowball({ room: code, name, emoji: emojiSel.value, color: tint });
        // Straight into the world if it has finished loading. Until then the
        // panel stays open as the lobby: connection status and who is here.
        const start = document.getElementById('startButton') as HTMLButtonElement | null;
        if (start && !start.disabled) {
            close(anchor);
            start.click();
        }
    });
    copyBtn.addEventListener('click', () => {
        const code = normalizeRoomCode(roomIn.value);
        if (!code) return;
        const link = inviteLink(code);
        navigator.clipboard?.writeText(link).then(
            () => (status.textContent = 'Invite link copied.'),
            () => window.prompt('Copy the invite link:', link)
        );
    });
    leaveBtn.addEventListener('click', () => {
        leaveSnowball();
        const u = new URL(location.href);
        u.searchParams.delete(URL_PARAM);
        history.replaceState(history.state, '', u.toString());
    });
    closeBtn.addEventListener('click', () => close(anchor));

    const refresh = () => {
        const s = getSnowballSession();
        leaveBtn.hidden = !s;
        joinBtn.textContent = s ? '⛄ Switch room' : '⛄ Join room';
        const text = statusText();
        if (status.textContent !== text) status.textContent = text;
        const rows = s ? s.core.scoreboard() : [];
        const joined = !!s && s.core.you >= 0;
        roster.hidden = !joined;
        const key = joined
            ? rows.map((p) => `${p.i}:${p.name}:${p.emoji}:${p.score}:${p.color ?? ''}`).join('|') +
              `#${s.core.you}`
            : '';
        if (key !== rosterKey) {
            rosterKey = key;
            rosterTitle.textContent = `Players in ${s?.core.room ?? ''} (${rows.length}/${SNOW_LIMITS.maxRoomSize})`;
            rosterList.replaceChildren(...rosterRows());
        }
    };
    const off = onSnowballChange(refresh);

    _panel = el('div', {
        classes: ['sb-panel'],
        attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'snowball-title' },
        children: [
            el('div', {
                classes: ['sb-row'],
                style: { justifyContent: 'space-between', margin: '0' },
                children: [el('h2', { id: 'snowball-title', text: '⛄ Snowball Fight' }), closeBtn],
            }),
            el('p', {
                text: 'Pick a room code and share it. Hits score a point; rounds last two minutes and start once two players are in.',
            }),
            form,
            status,
            roster,
        ],
    });
    (_panel as HTMLElement & { _off?: () => void })._off = off;
    anchor.parentElement?.appendChild(_panel);
    anchor.setAttribute('aria-expanded', 'true');
    refresh();
    _releaseFocus = trapFocusInside(_panel, { skipAutoFocus: true, onEscape: () => close(anchor) });
    roomIn.focus();
    roomIn.select();
}

function close(anchor: HTMLElement): void {
    if (!_panel) return;
    (_panel as HTMLElement & { _off?: () => void })._off?.();
    _releaseFocus?.();
    _releaseFocus = null;
    _panel.remove();
    _panel = null;
    anchor.setAttribute('aria-expanded', 'false');
    anchor.focus();
}
