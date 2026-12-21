// Snowball relay: rooms, binary pose fan-out, throw relay, victim-reported hits, scoring, round clock.
// No physics here. Clients simulate throw arcs deterministically from the throw event.
import http from 'node:http';
import { WebSocketServer } from 'ws';

export const POSE_IN = 0x01; // client -> server
export const POSE_OUT = 0x81; // server -> client
const POSE_IN_LEN = 19; // type(1) x,y,z f32 (12) yaw,pitch i16 (4) seq u16 (2)

export function createRelay(opts = {}) {
    const cfg = {
        port: opts.port ?? 8787,
        host: opts.host ?? '127.0.0.1', // bind loopback; reverse proxy terminates TLS
        path: opts.path ?? '/snow',
        allowedOrigins: opts.allowedOrigins ?? [
            'https://test.1ink.us',
            'https://go.1ink.us',
            'http://localhost:5173',
            'http://localhost:3000',
        ],
        maxRoomSize: opts.maxRoomSize ?? 12,
        maxRooms: opts.maxRooms ?? 50,
        // Open sockets of any kind, joined or not. Default: every seat in every room.
        maxClients: opts.maxClients ?? (opts.maxRooms ?? 50) * (opts.maxRoomSize ?? 12),
        joinTimeoutMs: opts.joinTimeoutMs ?? 15_000, // close sockets that never join
        roundMs: opts.roundMs ?? 120_000,
        scoreboardMs: opts.scoreboardMs ?? 10_000,
        minPlayers: opts.minPlayers ?? 2,
        throwTtlMs: opts.throwTtlMs ?? 6_000,
        maxHitReach: opts.maxHitReach ?? 4, // reserved for future sanity check
        limits: opts.limits ?? { pose: 30, throw: 4, hit: 10 }, // per second
        log: opts.log ?? (() => {}),
    };

    /** @type {Map<string, Room>} */
    const rooms = new Map();

    const server = http.createServer((req, res) => {
        if (req.url === '/health') {
            res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
            res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
            return;
        }
        res.writeHead(404).end();
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 512, perMessageDeflate: false });

    server.on('upgrade', (req, socket, head) => {
        let pathname = null;
        try { pathname = new URL(req.url, 'http://x').pathname; } catch { pathname = null; }
        const origin = req.headers.origin;
        if (pathname !== cfg.path || !origin || !cfg.allowedOrigins.includes(origin)) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            return socket.destroy();
        }
        if (wss.clients.size >= cfg.maxClients) {
            socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
            return socket.destroy();
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });

    function newRoom(code) {
        return {
            code,
            players: new Map(), // idx -> Player
            nextIdx: 0,
            state: 'lobby', // lobby | round | scoreboard
            endsAt: 0,
            timer: null,
            throws: new Map(), // `${idx}:${id}` -> { ts, victimsHit:Set }
        };
    }

    // Message fields come from untrusted JSON: never coerce anything but strings and numbers.
    const str = (v, def, max) => (typeof v === 'string' ? v.slice(0, max) : def);
    const int = (v) => (typeof v === 'number' && Number.isFinite(v) ? v | 0 : null);
    function freeIndex(room) {
        for (let n = 0; n < 250; n++) {
            const idx = (room.nextIdx + n) % 250;
            if (!room.players.has(idx)) {
                room.nextIdx = idx + 1;
                return idx;
            }
        }
        return -1;
    }

    const send = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
    function broadcast(room, obj, exceptIdx = -1) {
        const s = JSON.stringify(obj);
        for (const [i, p] of room.players) if (i !== exceptIdx && p.ws.readyState === 1) p.ws.send(s);
    }
    // Optional join colour (0xRRGGBB). Left out of the row when the client sent none.
    const rgb = (v) => (Number.isInteger(v) && v >= 0 && v <= 0xffffff ? v : null);
    const publicPlayer = (i, p) => {
        const row = { i, name: p.name, emoji: p.emoji, score: p.score, hits: p.hitsTaken };
        if (p.color !== null) row.color = p.color;
        return row;
    };
    const publicPlayers = (room) => [...room.players].map(([i, p]) => publicPlayer(i, p));

    function setState(room, state, ms) {
        clearTimeout(room.timer);
        room.state = state;
        room.endsAt = ms ? Date.now() + ms : 0;
        if (state === 'round') {
            // Reset before the broadcast so every client starts the round at 0, as a late joiner does.
            for (const p of room.players.values()) { p.score = 0; p.hitsTaken = 0; }
            room.throws.clear();
        }
        broadcast(room, { t: 'state', state, endsAt: room.endsAt, now: Date.now(), players: publicPlayers(room) });
        if (state === 'round') {
            room.timer = setTimeout(() => setState(room, 'scoreboard', cfg.scoreboardMs), ms);
        } else if (state === 'scoreboard') {
            room.timer = setTimeout(() => maybeStart(room), ms);
        }
    }
    function maybeStart(room) {
        if (room.players.size >= cfg.minPlayers) setState(room, 'round', cfg.roundMs);
        else setState(room, 'lobby', 0);
    }

    function allow(p, kind) {
        const now = Date.now();
        const b = p.buckets[kind] ?? (p.buckets[kind] = { start: now, n: 0 });
        if (now - b.start >= 1000) { b.start = now; b.n = 0; }
        return ++b.n <= cfg.limits[kind];
    }

    wss.on('connection', (ws) => {
        ws.isAlive = true;
        ws.on('pong', () => (ws.isAlive = true));
        ws.on('error', () => {});
        /** @type {{room:any, idx:number}|null} */
        let me = null;
        const joinTimer = setTimeout(() => { if (!me) ws.close(4000, 'join timeout'); }, cfg.joinTimeoutMs);
        joinTimer.unref?.();

        ws.on('message', (data, isBinary) => {
            try {
                onMessage(data, isBinary);
            } catch (err) {
                cfg.log('snowball relay: dropped bad message', err);
            }
        });

        function onMessage(data, isBinary) {
            if (isBinary) {
                if (!me || data.length !== POSE_IN_LEN || data[0] !== POSE_IN) return;
                const p = me.room.players.get(me.idx);
                if (!p || !allow(p, 'pose')) return;
                const out = Buffer.allocUnsafe(POSE_IN_LEN + 1);
                out[0] = POSE_OUT;
                out[1] = me.idx;
                data.copy(out, 2, 1); // everything after the type byte
                for (const [i, q] of me.room.players) if (i !== me.idx && q.ws.readyState === 1) q.ws.send(out, { binary: true });
                return;
            }
            let m;
            try { m = JSON.parse(data.toString()); } catch { return; }
            if (!m || typeof m.t !== 'string') return;

            if (m.t === 'join') {
                if (me) return;
                const rawRoom = typeof m.room === 'number' ? String(m.room) : str(m.room, '', 64);
                const code = rawRoom.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
                if (!code) return send(ws, { t: 'error', reason: 'bad_room' });
                let room = rooms.get(code);
                if (!room) {
                    if (rooms.size >= cfg.maxRooms) return send(ws, { t: 'error', reason: 'server_full' });
                    room = newRoom(code);
                    rooms.set(code, room);
                }
                if (room.players.size >= cfg.maxRoomSize) return send(ws, { t: 'error', reason: 'room_full' });
                const idx = freeIndex(room);
                if (idx < 0) return send(ws, { t: 'error', reason: 'room_full' });
                const player = {
                    ws, idx,
                    name: str(m.name, 'Explorer', 16),
                    emoji: str(m.emoji, '⛄', 4),
                    color: rgb(m.color),
                    score: 0, hitsTaken: 0, buckets: {},
                };
                room.players.set(idx, player);
                me = { room, idx };
                clearTimeout(joinTimer);
                send(ws, { t: 'welcome', you: idx, room: code, now: Date.now(), state: room.state, endsAt: room.endsAt, players: publicPlayers(room) });
                broadcast(room, { t: 'joined', player: publicPlayer(idx, player) }, idx);
                if (room.state === 'lobby') maybeStart(room);
                return;
            }
            if (!me) return;
            const { room, idx } = me;
            const p = room.players.get(idx);
            if (!p) return;

            if (m.t === 'ping') return send(ws, { t: 'pong', c: typeof m.c === 'number' ? m.c : 0, now: Date.now() });

            if (m.t === 'throw') {
                if (room.state !== 'round' || !allow(p, 'throw')) return;
                const id = int(m.id);
                if (id === null) return;
                const ok = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
                if (!ok(m.o) || !ok(m.d)) return;
                const key = `${idx}:${id}`;
                if (room.throws.has(key)) return;
                const ts = Date.now();
                room.throws.set(key, { ts, victims: new Set() });
                broadcast(room, { t: 'throw', from: idx, id, o: m.o, d: m.d, c: typeof m.c === 'number' && Number.isFinite(m.c) ? m.c : 0, ts }, idx);
                return;
            }

            if (m.t === 'hit') {
                // Sent by the VICTIM (sender = idx). thrower = m.by, throw id = m.id
                if (room.state !== 'round' || !allow(p, 'hit')) return;
                const by = int(m.by), id = int(m.id);
                if (by === null || id === null || by === idx || !room.players.has(by)) return;
                const th = room.throws.get(`${by}:${id}`);
                if (!th || Date.now() - th.ts > cfg.throwTtlMs || th.victims.has(idx)) return;
                th.victims.add(idx);
                const thrower = room.players.get(by);
                thrower.score += 1;
                p.hitsTaken += 1;
                broadcast(room, { t: 'score', by, victim: idx, id, scores: publicPlayers(room) });
                return;
            }
        }

        ws.on('close', () => {
            clearTimeout(joinTimer);
            if (!me) return;
            const { room, idx } = me;
            room.players.delete(idx);
            broadcast(room, { t: 'left', i: idx });
            if (room.players.size === 0) { clearTimeout(room.timer); rooms.delete(room.code); }
            else if (room.state === 'round' && room.players.size < cfg.minPlayers) setState(room, 'lobby', 0);
        });
    });

    const hb = setInterval(() => {
        for (const ws of wss.clients) {
            if (!ws.isAlive) { ws.terminate(); continue; }
            ws.isAlive = false;
            ws.ping();
        }
    }, 15_000);
    hb.unref();

    return {
        cfg, rooms, server, wss,
        listen: () => new Promise((r) => server.listen(cfg.port, cfg.host, () => r(server.address().port))),
        close: () => {
            clearInterval(hb);
            for (const r of rooms.values()) clearTimeout(r.timer);
            for (const ws of wss.clients) ws.terminate();
            return new Promise((r) => server.close(r));
        },
    };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const relay = createRelay({
        port: +process.env.PORT || 8787,
        host: process.env.HOST || '127.0.0.1',
        allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',').map((s) => s.trim()),
        log: console.log,
    });
    relay.listen().then((p) => console.log(`snowball relay listening on ${relay.cfg.host}:${p}${relay.cfg.path}`));
}
