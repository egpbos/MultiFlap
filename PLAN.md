# Head Flap Co-op (v2) — PLAN

## Goal

Same game as v1, but two players over LAN, each with their own photo head
and their own upgrades. Built on top of v1 (`~/code/headflap`), which keeps
running untouched.

## Architecture

- `server.py` — Python stdlib only. Serves the page on port 8890 and relays
  WebSocket frames on 8891. No dependencies, works on any machine with Python 3.
- Host-authoritative sim: the host page runs `sim2.js` (physics, pipes,
  coins, ghosts) and broadcasts state at ~30 Hz. Guests send only inputs
  (flap, buy). Guests render with light smoothing.
- Player slots: host = P1, first joiner = P2, second = P3, extra = spectator.
  Slots assigned when a guest says hello (re-sent every 2 s, so a host reload
  re-assigns cleanly).
- Wall head is chosen by the host and synced as a PNG data URL.
- Bird heads stay local per device (cut-out runs in the browser, see v1).

## Rules

- One shared pipe field. Each bird passes pipes for +1 coin of its own.
- Upgrades (shop panel, bought with coins):
  - Wings 1–3 (3/6/10c): stronger flap.
  - Light body (5c): smaller hitbox.
  - Shield (8c): blocks one hit, recharges after 8 pipes.
- Death: bird becomes a ghost that drifts toward the living partner.
  Flying into the ghost revives it (1.5 s invulnerability). Otherwise
  auto-respawn after 3 s. All birds dead: WIPEOUT banner.

## Files

- `server.py`, `index.html`, `app2.js` (connection, UI, shop),
  `sim2.js` (host sim), `render2.js` (canvas), `cutout.js` (copy of v1).

## Decisions

- 2026-12-20, agent: host-authoritative instead of P2P; LAN latency makes
  it simple and consistent, and the server is 250 lines of stdlib Python.
- 2026-12-20, agent: revive-by-touch as the co-op mechanic; upgrades are
  coin-bought per player, kept through death.

## Log

- 2026-12-20: built and tested with two browser tabs (host + guest):
  connect, slot assign, flap over the network, coins, buy upgrade,
  ghost + revive by touch, wipeout banner, shop sync. Known quirk:
  respawn point can sit inside a pipe; the 1.5 s invulnerability lets the
  bird pass through, so no soft-lock.
- 2026-12-20: host approval gate. Every new device must be allowed on the
  host screen (popup shows the device address) before it gets a slot.
  Decline keeps a device out for the session. Also: the websocket port now
  answers plain HTTP visits with a text line, and connection status shows
  inside the start overlay, not only in the side panel.
- 2026-12-21: bugfix. With 3+ players, reviving a dead bird crashed the
  sim: the revive loop kept scanning other live players and read the
  cleared ghost (`dead.ghost.x` on null). The exception also killed the
  render loop, freezing the host. Fixed with a break after revive, and the
  loop now schedules its next frame before doing work, so one bad frame
  can no longer stop the game. Verified with a three-player headless sim.
- 2026-12-21: per-player heads, synced over the network. Each device sends
  its cut-out as a PNG; the host relays it with the slot number, so every
  screen draws each bird with its own player's head. A player cannot flap
  before choosing a head (sim gate + panel hint). Added webcam capture
  (mirrored preview, capture runs the same cut-out) and a "Phone cam"
  input for mobile cameras. Join address field now pre-fills from the
  address bar. Server sends Cache-Control: no-store so updates reach all
  devices. Photos are downscaled to 768 px before cut-out: a 9-megapixel
  upload froze the device (full-res canvas work plus a multi-MB PNG over
  the websocket).