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
- `bad_room`, `room_full` and `server_full` end the session. Four failed
  connects in a row with no `welcome` raise a non-fatal `unreachable` error
  (offline, relay down, or an origin the relay does not allow) while retries
  continue.

Tests: `npm run test:snowball` (part of `test:fast`) runs the wire format and
the transport state machine against a scripted in-memory relay.
