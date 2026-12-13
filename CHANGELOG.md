# Changelog

## 0.2.1 (2026-12-13)

Fixes for `run.sh` and the face. No compiled part changed, so no rebuild is needed. Tested with Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Fixed (`run.sh`):

- `VPUSH_LIVE_COPY_DIR` set to the folder that holds Live (or to a folder inside Live) is now refused. Before, `run.sh` deleted the Push helper of the Live it was cloning.
- A copy folder that already holds an app with Live's name, not put there by `run.sh`, is now refused. Before, that app was deleted and replaced when its version differed. `run.sh` knows its own clone by the `.metadata_never_index` file it leaves beside it.
- The face tab now opens when no page is connected. Before, `run.sh` could read the previous run's log before the bridge replaced it, report "face tab reused" and open nothing.

Fixed (face):

- Lit pads and buttons whose colours differ only slightly now each get their own picture. Two different dim colours could be drawn as one (a green and a yellow-green from the palette, or a dim red and a dim blue).

## 0.2.0 (2026-12-09)

Rebuild with `./build.sh` after updating. Tested with Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Fixed (bridge, `pushbridge`):

- An 8-byte Push sysex `F0 00 21 1D 01 01 38 F7` stopped the bridge; it is now ignored.
- A NaN, infinite or out-of-range OSC float, or an OSC tag of type `s`, `S`, `b`, `h`, `t`, `d`, `T`, `F`, `N` or `I`, no longer stops the bridge: bad floats are dropped and each tag is skipped by its real size.
- MIDI from the helper is parsed per port: real-time bytes inside a message or a sysex are handled, a sysex cut by a status byte or longer than 64 KB is dropped and logged, System Common messages get their exact lengths, truncated messages are dropped.
- Messages over 256 bytes sent with `/midi` (long sysex) now reach Live; they were dropped.
- The HTTP server reads until the end of the headers, answers `431` above 64 KB, drops a client silent for 5 s, and stays quiet when a client closes early.
- A web face port already in use is now reported in the log, and the bridge exits 1.
- The log is safe to write from several threads; a stop by signal writes the last lines before exiting.

Fixed (stand-in USB library):

- Frame state has its own lock; the reply queue is bounded; cancelling a queued transfer, or cancelling twice, completes it once; 100 completions queued at once are all delivered.
- Null or negative-length arguments are refused with `LIBUSB_ERROR_INVALID_PARAM`; failed writes of `frame.bin` are reported and leave no temporary file.
- With `USBFAKE_DIR` unset, files go to `$TMPDIR/virtual-push` (created with mode 700).
- `libusb_handle_events_timeout` waits up to the caller's timeout instead of returning after 1 ms.

Fixed (MIDI spy): its socket wrappers keep the caller's `errno`, log from several threads without mixing lines, and NUL-terminate socket paths.

Fixed (face):

- A turn of zero steps (possible with some mouse wheels) no longer sends an invalid MIDI byte.
- A reconnect clears the old lights before the bridge resends them; malformed messages from the bridge are ignored.
- Leaving the window releases the control held by the mouse; Shift-click latch releases the pointer.
- The stats line counts every tick and keeps running while disconnected.

Fixed (scripts):

- `run.sh` checks the Live app and the copy folder before it starts anything, runs its cleanup once, asks Live to quit only when it started it, and restores a real Push's model property only after changing it.
- `midihide` prints its modes and exits 2 on an unknown mode, and exits 1 when a CoreMIDI call fails.

Performance (measured on an Apple silicon Mac; a whole rig session gains less):

| Case | 0.1.0 | 0.2.0 |
|---|---|---|
| Push screen rate seen by Live's helper, same Mac | 35-37 fps | 43 fps |
| Stand-in USB library, unchanged frame | 0.13 ms | 0.012 ms |
| MIDI spy cost per socket call while off | about 1,200 ns | about 40 ns |
| Bridge, log line for a 17-byte sysex | 17.2 µs | 0.15 µs |
| Face, images drawn for the first frame | 144 | 70 |
| Face, images cached after 300 screen updates | 444 | 70 |

The bridge now reads `frame.bin` only while a page is connected and sends a new page the current screen at once. The face draws pads and display buttons from shared images, reads the canvas position once per layout change, and keeps its image cache in least-recently-used order.

Changed:

- Creating or removing `$USBFAKE_DIR/midispy.on` takes effect within 500 ms.
- The temporary screen file is `frame.<pid>.tmp`.
- `build.sh` compiles the USB library with `-Wall -Wextra`.
- Inside, the bridge, `midihide`, the MIDI spy and the face share their repeated code; behaviour and output are unchanged.

## 0.1.0 (2026-12-08)

First public release (MIT).

- Starts Ableton Live 13 Beta from a local copy whose Push 3 helper reads its screen from a stand-in USB library, so Live treats the rig as a Push 3.
- `pushbridge` provides the Push's three MIDI ports, a UDP link for scripts (7475 in, 7476 out), and a browser face (HTTP 7477, WebSocket 7478).
- The browser face shows the screen, the pad and button lights, and plays the controls with a mouse.
- The WebSocket refuses a page whose `Origin` is not the face's own; the HTTP server refuses a `Host` other than `127.0.0.1:7477` and `localhost:7477`.
- `build.sh` builds the three compiled parts. `run.sh` moves Live's crash markers next to their origin, in `vpush-recovery-<time>`,, so a stop from outside cannot lose recovery data.
- The recorded USB replies carry a dummy serial number (1).
- `docs/live-12.md` explains how to try the rig on Live 12; it has not been tested with the current version.
