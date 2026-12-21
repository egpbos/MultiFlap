# MultiFlap

Flap a head. The bird is a photo of your head, cut out automatically in your
browser, with wings. The pipes carry heads too. Play solo, or with up to two
friends over your LAN.

## Play

Open the page and press **Play solo**. Choose your head with a photo, your
phone camera, or the webcam button (webcam needs localhost or https). You
must choose a head before you can flap.

- Click, tap or Space to flap.
- Every pipe you pass gives your bird one coin.
- Spend coins on upgrades: Wings (stronger flap), Light body (smaller
  hitbox), Shield (blocks one hit, recharges every 8 pipes).
- Die and you become a ghost. Fly into your partner's ghost to revive it,
  or wait three seconds for an auto respawn.

## Multiplayer

Four ways, same game:

1. **Room code (works from GitHub Pages).** One player presses
   "Create room" and gets a five-character code plus a QR of the join link.
   Others type the code or scan the QR with a phone camera. Signaling rides
   on the free PeerJS cloud; game data stays peer-to-peer. The host allows
   each joiner in a popup.
2. **LAN with the relay.** One machine runs `python3 server.py` (Python 3,
   no dependencies). Everyone opens `http://<host>:8890`, scans the QR code
   on the host screen or types the IP or hostname, presses Join, and the
   host allows each device in a popup.
3. **WebRTC direct.** With the relay running, the game tries a peer-to-peer
   data channel first and falls back to the relay if it is blocked.
4. **No server at all.** Press "No server? Use manual codes" and exchange
   the two text codes between host and guest. This is what makes the game
   playable from GitHub Pages, where no server can run.

The host machine simulates the world and broadcasts it. Guests send only
inputs. All image processing stays on your device.

## Deploy to GitHub Pages

Push this folder as the repository root and enable Pages. Solo play and the
manual-code multiplayer work from any static host. The `server.py` relay is
optional and only needed for the one-click LAN flow.

## Privacy and dependencies

- Photos never leave the device. The head cut-out model (MediaPipe,
  Apache-2.0) and the WASM runtime load from a CDN on first use.
- The QR code library is `qrcode-generator` (MIT), also from a CDN.
- All game code, art and sounds in this repository are original. No assets
  from any existing Flappy Bird release are used.