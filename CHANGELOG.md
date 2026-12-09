# Changelog

## 0.1.0 (2026-12-08)

First public release (MIT).

- Starts Ableton Live 13 Beta from a local copy whose Push 3 helper reads its screen from a stand-in USB library, so Live treats the rig as a Push 3.
- `pushbridge` provides the Push's three MIDI ports, a UDP link for scripts (7475 in, 7476 out), and a browser face (HTTP 7477, WebSocket 7478).
- The browser face shows the screen, the pad and button lights, and plays the controls with a mouse.
- The WebSocket refuses a page whose `Origin` is not the face's own; the HTTP server refuses a `Host` other than `127.0.0.1:7477` and `localhost:7477`.
- `build.sh` builds the three compiled parts. `run.sh` moves Live's crash markers next to their origin, in `vpush-recovery-<time>`,, so a stop from outside cannot lose recovery data.
- The recorded USB replies carry a dummy serial number (1).
- `docs/live-12.md` explains how to try the rig on Live 12; it has not been tested with the current version.
