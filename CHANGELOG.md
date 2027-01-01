# Changelog

## 0.3.0 (2027-01-01)

A redesigned browser face and a fix for light updates. Tested with Live 13 Beta and Chrome on an Apple silicon Mac. Rebuild with `./build.sh`, restart with `./run.sh` and refresh any open Virtual Push tab.

Changed (face):

- The face now looks closer to Push 3 Standalone. It has matte controls, softer pad lighting, a recessed screen and touch strip lights along the right edge.
- The event log sits below the controller. It shows the latest input first and keeps up to four previous events visible.
- The control layout, MIDI assignments and gestures stay the same.

Fixed (face):

- Chrome no longer requests a missing tab icon. The connected browser check now completes without a 404 response.

Fixed (bridge):

- A light that changes while the lights are being resent now always ends on its new state. Before, a page or script asking for the lights at the moment Live changed one could receive the old state last, and showed that light wrong until Live changed it again. The resend regression test checks that the latest value arrives last when both updates overlap.

## 0.2.5 (2026-12-16)

Documentation only: no code changed, so no rebuild is needed. Tested with the current Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Added (README):

- The messages a script needs to show a device, open its banks, choose a bank and turn an encoder.
- Four findings about Max for Live devices on the Push: which Parameter Visibility settings show, how far an encoder moves each kind of parameter, when a `live.banks` change moves the Push to another bank, and which display options have no effect yet.

## 0.2.4 (2026-12-14)

One fix for the face's drawing. No compiled part changed, so no rebuild is needed. Tested with Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Fixed (face):

- A very fast encoder or jog wheel drag now turns the drawn knob, grows its arc and logs only the steps actually sent: at most 63 right or 64 left per message. Before, the picture and the console showed the full drag (for example -100) while Live received -64.

## 0.2.3 (2026-12-14)

Select latching on the face, and fixes for the bridge, the face and the fake USB library. Rebuild with `./build.sh` after updating (the bridge and the fake library changed). Tested with Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Added (face):

- Select latches with a Shift-click, as Shift already did: the next click lets it go. One pointer can then hold Select and press a clip pad, which selects the clip without launching it.

Fixed (bridge):

- A MIDI message from Live too long for one UDP datagram to 7476 is now logged with its length and the reason it was not sent. Before, it was dropped without a trace while the browser face still got it.
- A page still receiving one screen when the next one arrived now gets that newer screen when it is free. Before, it kept the older screen until the picture changed again, which on a still screen could be indefinitely.
- The bridge now stops with exit 1, naming the failed step, when it cannot create its MIDI client or a port, set a port's manufacturer or model, or start the page's listeners. Before, it logged at most a line, reported it was up, and `run.sh` started Live with no usable Push.
- When a page's connection drops, the bridge now releases the pads and buttons that page still held, unless another page holds them too. Before, a pad released while the page was disconnected stayed held in Live.

Fixed (face):

- A page whose connection drops now forgets its held pad and its latched Shift or Select. Before, a latched Shift stayed lit on a bridge that had never seen it pressed, and a pad held across the drop sent its release into the next session.

Fixed (fake USB library):

- A transfer cancelled by another transfer's callback, while both wait in the same batch of completions, now gets one callback. Before, it got two: one in that batch and one in the next, which could reach a transfer the helper had already reused or freed.

Performance (face):

A pad or button lit with a one-shot fade-in no longer keeps the page repainting about 30 times a second after the fade ends: it stops once the light reaches full level, as a steady light does. Measured over a 10-second window once the fade had ended, with the face's scripts in Node and a stand-in canvas (the page's own JavaScript only, not the browser's drawing), 7 runs each, median:

| Case | 0.2.2 | 0.2.3 |
|---|---|---|
| Ended one-shot fade: paints | 303 | 0 |
| Ended one-shot fade: CPU time | 48.5 ms | 0.008 ms |
| Steady light: paints | 0 | 0 |
| Blinking light: paints | 303 | 303 |

## 0.2.2 (2026-12-14)

Fixes for `run.sh`, `midihide`, the face and the contribution checks. Rebuild with `./build.sh` after updating (`midihide` changed). Tested with Ableton Live 13 Beta on an Apple silicon Mac, without a real Push attached.

Fixed (`run.sh`):

- When `midihide model` fails, `run.sh` now restores what it changed and stops before Live starts. Before, Live started with a real Push still visible to the helper.
- The previous run's screen no longer shows when the rig starts again: `run.sh` deletes the old `frame.bin` before the bridge starts.
- When `midihide model-restore` fails on exit, `run.sh` now says so and exits 1, or keeps the error it already had. Before, the failure was silent and the exit status was Live's.

Fixed (`midihide`):

- `midihide rename` and `restore` now exit 1 and name the failed write when the device name, the device model or an endpoint's model cannot be set. Before, only the endpoint name was checked, so a partial rename reported success.

Fixed (face):

- A page that reconnects to the bridge now clears its screen until the bridge sends one. Before, a reused tab kept showing the previous run's screen.
- The rates the page reports to the bridge log every 10 seconds now divide by the time that really passed. A background tab, whose timers run late, reported rates that were too high.

Fixed (contribution checks):

- The syntax check in `CONTRIBUTING.md` now checks `run.sh` and `build.sh` one at a time. `zsh -n` reads only the first file it is given, so an error in `build.sh` went unnoticed.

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
