# snowball-relay

Tiny WebSocket relay for candy_world's snowball fight mode (#2209). No physics: it forwards poses, relays throws,
accepts victim-reported hits, keeps score and the round clock. Server status and client facts: #2215.

This folder is the source of truth for what runs on `storage.noahcohn.com`. It is a separate Node service, not
part of the Vite app: it is not in the pnpm workspace, and ESLint skips it.

    npm install
    npm test            # 9 checks, runs in ~2 s
    PORT=8787 HOST=127.0.0.1 npm start

Env: `PORT`, `HOST` (default 127.0.0.1), `ALLOWED_ORIGINS` (comma list; replaces the built-in defaults).
Health: `GET /health` → `{"ok":true,"rooms":N}`. Socket path: exactly `/snow` (query string OK).

## Where it runs

- Host: `storage.noahcohn.com` (Contabo storage VPS). `code.noahcohn.com` stays free for code work and is not used
  for the relay.
- Public endpoint: `wss://storage.noahcohn.com/snow`; health at `https://storage.noahcohn.com/health-snow`.
- systemd unit `snowball-relay.service` (copy in this folder), user `snowball` (unprivileged, no access to the
  deploy API's credentials), code in `/opt/snowball-relay`. Capped at 256 MB and 50% of one CPU.
- Binds `127.0.0.1:8787` only. nginx terminates TLS and uses exact-match locations, `location = /snow` and
  `location = /health-snow` (the second maps to the relay's `/health`). Those blocks live in
  `contabo_storage_manager/config/storage.noahcohn.com.conf`.
- Do not mount the relay inside the deploy API process.

## Allowed origins

The unit's `ALLOWED_ORIGINS` replaces the defaults in `server.js`. Current list:

- `https://test.1ink.us`
- `https://go.1ink.us`
- `https://storage.noahcohn.com`
- `http://localhost:5173`

`http://localhost:3000` is not allowed on the live relay. Any new deploy domain has to be added before it can
connect: edit `ALLOWED_ORIGINS` in `/etc/systemd/system/snowball-relay.service`, then
`sudo systemctl daemon-reload && sudo systemctl restart snowball-relay`.

## Updating the relay (on the box)

`/opt/snowball-relay` holds the files of this folder at its top level, not a candy_world checkout: the unit's
`WorkingDirectory` and `npm ci` both expect `server.js` and `package-lock.json` right there. To update from git, pull
a candy_world checkout somewhere else and copy this folder's files over.

```bash
# from a candy_world checkout at $CHECKOUT (e.g. after git pull):
sudo cp "$CHECKOUT"/snowball-relay/{server.js,package.json,package-lock.json} /opt/snowball-relay/
sudo chown -R snowball:snowball /opt/snowball-relay
sudo -u snowball bash -c 'cd /opt/snowball-relay && HOME=/tmp npm ci --omit=dev'
sudo systemctl restart snowball-relay
curl -s https://storage.noahcohn.com/health-snow
```

## Join

`{ t: 'join', room, name, emoji, color? }`. `color` is optional: an integer 0..0xFFFFFF, echoed on that player's
row in `welcome`, `joined`, `state` and `score`. Anything else is dropped and the row has no `color`.

## Limits

12 players per room, 50 rooms, `maxPayload` 512 B. Per player: pose 30/s, throw 4/s, hit 10/s. 120 s round,
10 s scoreboard, auto-start at 2 or more players. The server pings every 15 s and terminates sockets that miss a
pong; nginx's idle timeout is 75 s.
