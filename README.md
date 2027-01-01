# virtual-push

**0.3.0** · [Release notes](CHANGELOG.md). After updating, rebuild with `./build.sh`, run `./run.sh` and refresh the browser tab.

A virtual Push 3 for Ableton Live 13 Beta on macOS. Live sees a Push 3 and sends it the set, the screen and the lights; a browser page draws the Push and sends back what you press, with no hardware connected. Scripts can press controls and read the screen over UDP and a file.

Not affiliated with or endorsed by Ableton. See [Legal](#legal).

![The virtual Push 3 in a browser: Wavetable on the screen, the playing clip on the pads](media/standalone-face.png)

The updated browser face with a saved Wavetable screen from Live and simulated pad and button lights.

![Wavetable's Position, Frequency and Resonance moving on the Push screen while the clip plays](media/wavetable-demo.gif)

A script moves three Wavetable parameters (oscillator position, filter frequency, filter resonance) while the clip loops. The screen follows each change and the pads follow the notes.

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Driving it from scripts](#driving-it-from-scripts)
- [Environment variables](#environment-variables)
- [Stopping](#stopping)
- [What it changes on your Mac](#what-it-changes-on-your-mac)
- [Findings](#findings)
- [Live 12, limits, security](#live-12-limits-security)
- [Legal](#legal)

## Requirements

- A Mac, Apple silicon or Intel, with macOS. The rig was tested on Apple silicon with macOS 27 only.
- The Xcode command line tools (`xcode-select --install`): `swiftc`, `clang` and `codesign`.
- Ableton Live 13 Beta installed as `/Applications/Ableton Live 13 Beta.app`, and a licence that lets you run it.
- A browser.
- Live must not be running when you start the rig.

## Quick start

```bash
git clone https://github.com/cardamien/virtual-push.git
cd virtual-push
./build.sh
./run.sh
```

`./build.sh` builds three files. `./run.sh` starts the rig, opens the face in your browser and starts Live. Wait about a minute before the first presses: Live starts its Push helper roughly 20 seconds after launch and needs a while longer to send the set. The face is at http://127.0.0.1:7477. Press Ctrl-C in the terminal to stop.

The first run clones Live (see below) and takes longer. `face/README.md` explains how to play the face with the mouse.

## How it works

Live does not draw the Push 3's screen itself. A separate helper program inside Live's app bundle does. It keeps a copy of your set, draws every 960 x 160 frame and drives the hardware. Live starts the helper itself, as its own child process. The helper talks to the hardware in two ways: pads, buttons, encoders and lights go through CoreMIDI ports named `Ableton Push 3`, and the screen goes through USB, using a `libusb` library bundled with the helper.

The rig supplies both and keeps the real helper:

1. **The clone.** `run.sh` makes an APFS clone of your installed Live in `$TMPDIR/virtual-push-live/`. A clone takes no extra disk space. The installed application is never changed.
2. **The fake USB library.** `usbfake/usbfake.c` builds a `libusb-1.0.dylib` that pretends to be one Push 3 display. It answers the helper's six startup queries with replies recorded from a real Push 3 (the serial number is a dummy), and writes each screen frame to `frame.bin`. `run.sh` copies the helper into the clone, puts this library in place of the real one, and signs the result ad hoc. Live then starts that helper itself, as it does with real hardware.
3. **The bridge.** `bridge/pushbridge.swift` creates the three MIDI ports of a Push 3 (`Live Port`, `User Port`, `External Port`), sends Active Sensing like the hardware, and answers the identity and sysex queries Live's Push script repeats until it gets an answer. It forwards everything the helper sends (lights, sysex, clock) to scripts, sends what a script or the face plays, and keeps the last state of every light so a page that loads late can ask for it. If it cannot create a port, set a port's name or model, or start the page's listeners, it logs the failed step and exits 1 before it reports it is up; `run.sh` then stops before Live starts.
4. **The page.** The bridge serves `face/web/` on HTTP 7477 and carries lights, presses and the screen on a WebSocket on 7478. A page still receiving one screen when a newer one arrives gets the newest as soon as it is free; screens in between are skipped. When a page's connection drops, the bridge releases the pads and buttons that page still held (unless another page holds them too), and the page forgets its presses and a latched Shift or Select. `face/draw.js` draws the Push; `face/web/face.js` turns mouse gestures into MIDI.
5. **midihide.** If a real Push 3 is attached, the helper would bind it first, because it looks for a MIDI model property containing "Push". `midihide/midihide model` sets that property to "Hardware" on the real endpoints while the rig runs. `run.sh` restores it on exit. If `midihide` cannot set it, `run.sh` restores what it changed and stops before Live starts.

`midispy/midispy.c` is compiled into the fake library. While the file `$USBFAKE_DIR/midispy.on` exists, it logs the helper's CoreMIDI connections to `midispy.log`.

## Driving it from scripts

| Port or file | What it does |
|---|---|
| UDP 7475, in | OSC `/midi <bytes>` sends from the Live Port; `/midi2 <bytes>` sends from the User Port; `/resend` replays the last state of every light on 7476. Arguments are OSC integers, one per MIDI byte. |
| UDP 7476, out | OSC `/in <port> <bytes>` for each message the helper sends (port 0 Live, 1 User, 2 External); `/bpm <float>` once a second while MIDI clock runs; `/transport start`, `continue` or `stop`. One message per datagram: a message too long for one (a sysex of more than about 1,800 bytes, with macOS's default UDP limit) is not sent, and the bridge log says so with its length. The browser face still gets it. |
| `$TMPDIR/virtual-push/frame.bin` | The current screen: 960 x 160 pixels, 16 bits each, BGR565 little-endian (blue in the high five bits), 307,200 bytes, no header. Written only when the pixels change, by writing `frame.<pid>.tmp` and renaming it, so a reader never sees half a frame. `run.sh` deletes the previous run's file when it starts. |
| `$TMPDIR/virtual-push/usbfake.log` | One line per USB command and a frame counter every 500 frames. |
| `$TMPDIR/virtual-push/pushbridge.log` | The bridge's log, including every MIDI message in both directions. |

To show and play a device from a script, use these control changes on channel 1 (press 127, then release 0):

| Control | Message |
|---|---|
| Device button: show the selected device | CC 110 |
| First button above the screen: open the banks of the first device | CC 102 |
| Buttons below the screen: choose a bank, once the banks are open | CC 20 to 27 |
| Encoders above the screen | touch with note 0 to 7, turn with CC 71 to 78 (1 is a step right, 127 a step left), release the note |

A script that listens on 7476 binds the port itself; send `/resend` after it starts. Control numbers are those of the Push 3 (Play is control change 85 on channel 1; `face/layout.js` lists every control).

This example presses Play and saves the screen as a PNG. It uses only the Python standard library.

```python
import os, socket, struct, time, zlib

def osc(address, *ints):  # one OSC message with integer arguments
    pad = lambda b: b + b"\0" * (4 - len(b) % 4)
    return pad(address.encode()) + pad(("," + "i" * len(ints)).encode()) + b"".join(struct.pack(">i", i) for i in ints)

udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
for value in (127, 0):  # Play is control change 85: press, then release
    udp.sendto(osc("/midi", 0xB0, 85, value), ("127.0.0.1", 7475))
    time.sleep(0.05)
time.sleep(1)  # let Live answer and the screen change
folder = os.environ.get("USBFAKE_DIR") or os.path.join(os.environ.get("TMPDIR", "/tmp"), "virtual-push")
raw = open(os.path.join(folder, "frame.bin"), "rb").read()  # 960 x 160, 16-bit BGR565, little-endian
rows = []
for y in range(160):
    row = bytearray(b"\0")  # PNG filter byte: none
    for (p,) in struct.iter_unpack("<H", raw[y * 1920:(y + 1) * 1920]):
        row += bytes(((p & 31) * 255 // 31, (p >> 5 & 63) * 255 // 63, (p >> 11) * 255 // 31))  # R, G, B
    rows.append(bytes(row))
chunk = lambda tag, data: struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 960, 160, 8, 2, 0, 0, 0)) \
    + chunk(b"IDAT", zlib.compress(b"".join(rows))) + chunk(b"IEND", b"")
open("push-screen.png", "wb").write(png)
```

The UDP port has no authentication: any program on your Mac can send MIDI as the Push, including buttons that change your set. See `SECURITY.md`.

## Environment variables

| Variable | Default | Effect |
|---|---|---|
| `VPUSH_LIVE_APP` | `/Applications/Ableton Live 13 Beta.app` | The Live to clone and start. See `docs/live-12.md`. |
| `VPUSH_FACE` | `web` | `web` opens the face in your browser unless a page reconnects within 2 seconds; `none` opens nothing (scripted runs). |
| `USBFAKE_DIR` | `$TMPDIR/virtual-push` | The folder for logs and `frame.bin`. Created with mode 700. |
| `VPUSH_LIVE_COPY_DIR` | `$TMPDIR/virtual-push-live` | Where the Live clone goes. `run.sh` refuses a folder that would put the clone over the Live it clones, and a folder that already holds an app of that name it did not put there. |
| `PUSHBRIDGE_NO_3A38` | unset | When set, the bridge does not answer Push sysex `3A` and `38`. |
| `MIDISPY_LOG` | unset | A log file for the MIDI spy when you load it into a helper by hand with `DYLD_INSERT_LIBRARIES`. |

## Stopping

Press Ctrl-C in the terminal that runs `./run.sh`. The script stops the bridge, asks Live to quit, restores a real Push's MIDI model property and prints where the logs are. If that restore fails, `run.sh` says so and exits 1 (or with the error it already had). If Live asks "This action will stop audio. Proceed?", the quit waits for that dialog. If the set changed, Live asks whether to save it; `run.sh` exits after 20 seconds and Live keeps running until you answer. If the `run.sh` job is killed from outside, Live is killed too. If a real Push 3 was attached, run `midihide/midihide model-restore` to give its ports their model property back.

## What it changes on your Mac

| Change | Where | How to undo |
|---|---|---|
| A clone of Live, with its Push helper replaced | `$TMPDIR/virtual-push-live/` | Delete the folder. macOS may also clear it after a restart; `run.sh` then makes it again. |
| Logs and the current screen | `$TMPDIR/virtual-push/` | Delete the folder. |
| Live's crash markers (`CrashDetection.cfg`, `CrashRecoveryInfo.cfg`, `Undo`, `Undo.lock`) are moved before Live starts, because a rig stopped from outside leaves them and the next start would show a "recover your work?" dialog nobody can click | `~/Library/Preferences/Ableton/Live <version>/vpush-recovery-<time>/` | Move the four items back into the folder above it. `run.sh` prints this folder when it moves anything. |
| The MIDI model property of a real Push 3's endpoints, set to "Hardware" while the rig runs | CoreMIDI, in memory | `run.sh` restores it on exit; `midihide/midihide model-restore` restores it by hand. |
| Three built files | `bridge/pushbridge`, `midihide/midihide`, `usbfake/libusb-1.0.dylib` | Delete them; `./build.sh` makes them again. |

The rig opens three virtual MIDI ports named `Ableton Push 3 (...)` while it runs.

## Findings

What was learned while building the rig. These are observations on Live and its helper at the time; they may change in any release.

- Live and the helper talk over three unix sockets in `$TMPDIR`: `push-flip-api-ipc-channel` (set sync), `live-to-push-midi-ipc-channel` and `push-to-live-midi-ipc-channel`. No TCP.
- Fake MIDI ports alone are not enough: Live lists them but does not start the helper. Its trigger is probably the USB device.
- The fake USB device gates everything, not only the screen. With real hardware the helper opens the USB display and queries system information (serial, uptime, firmware) before it starts its main loop. Without answers it stops after its greeting.
- Live must start the helper itself. A helper started by hand connects and reads buttons, but pads never light, and after loading a device from the Push browser the screen stays on "Loading <device>...". Pad presses did reach Live (a spy library showed them forwarded in scale over `push-to-live-midi-ipc-channel`), but Live never sent note feedback, the echo that lights a pressed pad; only MIDI clock came back. Live did not accept the hand-started helper as its own: it kept trying to start its own at a growing rate (21, 24, 27 and 30 failed starts a minute in its log) and re-created the set-sync socket about every 20 seconds. Started from a clone that holds the fake helper, Live supervises it normally and pads light as on the hardware.
- Screen protocol, recorded from a real Push 3 (firmware 1.5.4) and the same as the public Push 2 display protocol: USB vendor `2982`, product `1969`, interface 0, bulk OUT endpoint `01`, bulk IN endpoint `81`. A frame is a 16-byte header `ff cc aa 88 00 ...` and then 327,680 bytes: 160 lines of 2,048 bytes (960 pixels of 16-bit BGR565 little-endian, then 128 padding bytes), the whole buffer XOR-ed with `e7 f3 e7 ff` repeating. The helper sends about 48 frames a second whether or not anything changed. The 128 padding bytes alternate between two values on a static screen, so compare pixels only.
- Startup: six commands of 16 bytes `f8 f8 13 13 <cmd> 00 00 00 <sub> 00 ...`, each answered by 40 bytes on the IN endpoint: `0a` system information (serial at bytes 16 to 19, uptime in seconds at 20 to 23, package version at 24 to 27), then `01` with sub `06 08 07 00 09` for the pmc, apc, xySensor, startupImage and imagery firmware versions. Nothing else crosses USB; the rest is MIDI. The replies are embedded in `usbfake/usbfake.c`.
- A `live.push` picture changes at most about 30 times a second.
- A Max for Live parameter with the Parameter Visibility Visible or Visible (Not Stored) shows on the Push and follows the encoder, but Live's parameter list leaves it out, so it cannot be automated. One with Stored Only or Hidden leaves its bank slot empty.
- The same eight encoder steps moved a Visible parameter twice as far as an automatable one with the same range (7.94 against 3.97 of 127).
- Adding or renaming a `live.banks` bank while the device's banks are open on the Push moves the Push to the last bank. With the banks closed, it stays where it was. Deleting the bank on show froze the device view.
- The `live.banks` options for an encoder's label, value and dial style, and the `display` attribute of `live.push`, change nothing on the Push yet. `request_view_state_change` through the Live API does change them.
- The helper's Python traceback `version_info ... ValueError: not enough values to unpack (expected 3, got 2)` also appears with a real Push. Ignore it.
- `docs/layouts-and-generators.md` explains how Push layouts and generators work inside the helper's script, and three ways to add one.
- `data/push3-palette.json` holds Live's LED palette and the hardware's settings, read from a Push 3.

## Live 12, limits, security

- `docs/live-12.md`: using the rig with Live 12.
- `KNOWN-LIMITATIONS.md`: what does not work yet.
- `SECURITY.md`: what listens where, and how to report a problem.
- `CONTRIBUTING.md`: how to help.

## Legal

virtual-push is not affiliated with or endorsed by Ableton. Ableton, Live and Push are trademarks of Ableton AG. This repository contains no Ableton file. The rig copies and modifies your own installed copy of Live locally, on your Mac, and never changes the installed application. You are responsible for following the terms of your Ableton licence. The rig was built for interoperability, by studying the software as installed on the author's Mac: its behaviour, its traffic with a Push 3, and the files of the installed copy. `face/layout.js` and `docs/layouts-and-generators.md` say where each part comes from.

MIT licence: see `LICENSE`. Third-party notices: `THIRD_PARTY_NOTICES.md`.
