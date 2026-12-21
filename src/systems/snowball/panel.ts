/**
 * @file panel.ts
 * @brief Start-screen "Snowball Fight" popover (#2211): name, emoji, room
 * code, invite link, join and leave. Opened from the button `lazy.ts` adds.
 */

import { el } from '../../ui/kit/index.ts';
import { trapFocusInside } from '../../utils/focus-trap.ts';
import { SNOW_LIMITS, normalizeRoomCode, randomRoomCode } from '../net/snowball-protocol.ts';
import { getSnowballSession, leaveSnowball, onSnowballChange, startSnowball } from './registry.ts';
import { installSnowballStyles } from './style.ts';

const NAME_KEY = 'candy_snow_name';
const EMOJI_KEY = 'candy_snow_emoji';
const EMOJIS = ['⛄', '🎄', '🍭', '🧁', '🦌', '🍬', '❄️', '🎁'];
const URL_PARAM = 'snow';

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
        history.replaceState(history.state, '', inviteLink(code));
        startSnowball({ room: code, name, emoji: emojiSel.value });
        close(anchor);
        // Straight into the world if it has finished loading.
        const start = document.getElementById('startButton') as HTMLButtonElement | null;
        if (start && !start.disabled) start.click();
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
        status.textContent = statusText();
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
