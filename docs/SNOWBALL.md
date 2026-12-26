# Snowball Fight Mode (#2209)

A multiplayer snowball fight for the 2026 holiday event. Players join a room by
code on a small self-hosted WebSocket relay, throw snowballs at each other, and
score a point for each hit they land in a 120 s round.

Shared Worlds presence (`docs/SHARED_WORLDS.md`) stays on Supabase and is not
touched by this mode.

## Relay

Source and deploy notes: `snowball-relay/` (`snowball-relay/README.md`). The relay
has no physics. It fans out poses, relays throws, accepts hits reported by the
player who was hit, keeps the score and runs the round clock.

|          |                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------- |
| URL      | `wss://storage.noahcohn.com/snow` (path exactly `/snow`)                                              |
| Override | `VITE_SNOW_RELAY_URL` at build time, e.g. `ws://127.0.0.1:8787/snow` for a local relay                |
| Origins  | `https://test.1ink.us`, `https://go.1ink.us`, `https://storage.noahcohn.com`, `http://localhost:5173` |
| Limits   | 12 players per room, poses 30/s, throws 4/s, hits 10/s per player                                     |

A new deploy domain has to be added to the relay's `ALLOWED_ORIGINS` before it
can connect; dev must run on Vite's port 5173.

## Client transport (#2212)

- `src/systems/net/room-transport.ts`: the `RoomTransport` interface the mode
  codes against, so a Supabase Broadcast fallback can slot in later.
- `src/systems/net/ws-transport.ts`: `WsRoomTransport`, the relay client.
- `src/systems/net/snowball-protocol.ts`: wire format, message validation, the
  relay clock offset and the reconnect backoff. Pure, so Node tests import it.

Wire format:

| Frame                 | Bytes | Layout                                                                                                         |
| --------------------- | ----- | -------------------------------------------------------------------------------------------------------------- |
| pose, client to relay | 19    | `0x01`, x y z `f32`, yaw pitch `i16` (radians × 32767/π), seq `u16`, little-endian                             |
| pose, relay to client | 20    | `0x81`, sender index `u8`, then the same 18 bytes                                                              |
| everything else       | JSON  | `join`, `ping`, `throw`, `hit` out; `welcome`, `joined`, `left`, `state`, `throw`, `score`, `pong`, `error` in |

Behavior worth knowing:

- Client-side caps stay below the relay's buckets (poses 25/s, throws 3/s, hits
  8/s), so jitter cannot push a burst over the limit.
- Late poses are dropped by sequence number (`seqNewer`, wraps at 65536).
- The clock offset comes from app-level `ping`/`pong` every 5 s and keeps the
  lowest-RTT sample of the last 8. `serverNow()` drives the round timer.
- A dropped link reconnects with jittered backoff (0.5 s doubling to 8 s) and
  rejoins the same room code. The relay assigns a **new player index** on every
  join, and the rejoined player's score starts at 0 until the next round.
- A link that dies without a `close` event (Wi-Fi loss, sleep) is caught by the
  same pings: three in a row with nothing heard back, 15 to 20 s, drops the
  socket and reconnects as above.
- `bad_room`, `room_full` and `server_full` end the session. Four failed
  connects in a row with no `welcome` raise a non-fatal `unreachable` error
  (offline, relay down, or an origin the relay does not allow) while retries
  continue.

Tests: `npm run test:snowball` (part of `test:fast`) runs the wire format and
the transport state machine against a scripted in-memory relay.

## The mode (#2210, #2211, #2213, #2214)

Code: `src/systems/snowball/`, in its own lazy `snowball` chunk (~51 KB). The
only part in `app` is `snowball/lazy.ts`: the start-screen button and the
`snowball` frame system, a no-op until a room is joined.

How to play:

1. On the start screen, press **⛄ Snowball Fight**, pick a name, a snowman
   emoji, a candy colour and a room code (or roll a new one), and press
   **Join room**. A `?snow=CODE` link opens the panel with the code filled in;
   **Copy invite link** makes one. If the world is still loading, the panel
   stays open as the lobby and lists who is in the room; it lists them again
   whenever it is reopened while in a room.
2. Enter the world. Everyone spawns at the same place, so the arena is the
   spawn area under a winter night sky with falling snow.
3. Hold the fire button (left click, RT on a pad, or the ❄️ button on touch)
   to charge and release to throw: a tap lobs about 11 m, a full charge
   (0.9 s) flies flat to about 22 m. A round
   starts once two players are in, lasts 120 s, and each hit is a point.

| File                         | What it does                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `core.ts`                    | `SnowballCore`: roster, round state, the ball pool, hit tests, effects. No three.js, no DOM |
| `ballistics.ts`              | Closed-form arcs `p(t) = o + d·t + ½gt²`, launch speed from charge, the swept capsule test  |
| `interp.ts`                  | `PoseBuffer`: remote poses rendered 100 ms behind, short extrapolation, shortest-way yaw    |
| `feel.ts`                    | `ThrowCharge` (hold, release, buffered click), wind-up pose, `CameraKick`, beat accent      |
| `snow-material.ts`           | Glossy candy snow: clearcoat, cool rim, sugar glints                                        |
| `projectiles.ts`             | One instanced mesh: balls in flight, the one in hand, and the squash where a ball lands     |
| `splats.ts`                  | Candy snow bursts, CPU-moved so WebGL2 shows them too; pastel sprinkles on a scored hit     |
| `snowmen.ts`                 | Remote players as candy snowmen with a scarf and hat in their colour, plus name tags        |
| `hud.ts` / `style.ts`        | Room code, timer, scoreboard, connection banner, charge meter, hit frost, toasts            |
| `theme.ts`                   | Winter season override, night, and a snowfall box around the camera; undone on leave        |
| `panel.ts`                   | The start-screen popover                                                                    |
| `session.ts` / `registry.ts` | One live room wired into the scene and the frame                                            |

Colour: the join frame carries an optional `color` (0xRRGGBB, one of the 12
palette entries in the panel). The relay validates it and puts it on that
player's row, and it tints their scarf, hat, name tag, snowballs and splats on
every client. A row without one (no pick, or a relay deployed before the
`color` field) falls back to the palette entry for the relay index, so old and
new clients and relays mix safely.

`npm run check:net-chunk` (after `vite build`) also fails if single-player boot
statically reaches the `snowball` chunk.

Rules the client follows:

- **Throws** are spawned locally at once and sent once (`o`, `d`, `c`, a numeric
  `id`). Every client draws the same arc from the throw's age; a remote throw
  is fast-forwarded by its relay age, at most 0.25 s, and its first frame is
  swept from the origin so the catch-up cannot skip a hit.
- **Hits** are reported only by the victim, only during a round, and never for
  the victim's own throws. The victim sees a splat at the point of contact, plus
  frost, a camera kick and a toast if the report was sent. Other clients despawn a ball that touches a remote
  snowman for looks; only the relay's `score` moves the board.
- **Tuning** lives in `SNOWBALL` (`ballistics.ts`). Launch speed and loft travel
  in the throw's `d`, so they can change freely. Gravity does not: changing it
  desyncs arcs with anyone still on an older build.
- **A click during the 0.3 s cooldown** is held and thrown when it ends, for up
  to 0.4 s, rather than dropped.
- **The camera kick** sits on top of the player's look. `lift()` removes it before
  aim and pose are read, so it never moves a throw, and repeated hits hold the
  view near one kick's peak (about 2°) instead of adding up. Do not use
  `addCameraShake()` here: nothing in the app reads its value.
- **Reduced motion** (the accessibility setting or the OS one) turns off the kick
  and the full-charge tremble, and dims the frost.
- **Music**: your own scored hits burst bigger and with more sprinkles while the
  audio state's `kickTrigger` is up. Nothing changes when no music plays.
- **The pool** holds 64 balls and recycles the oldest when full.
- **The fire button** throws snowballs instead of the rainbow blaster while in a
  room; the blaster comes back on leave.

Tests: `tests/snowball-mode.test.ts` (in `npm run test:snowball`).
