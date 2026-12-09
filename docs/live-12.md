# Using the rig with Live 12

The current version targets Live 13 Beta and has not been run on Live 12. This page says what is known and where to look when it does not work.

## What is known

- An earlier version of this rig ran on Live 12.4.15 with a tethered Push 3 on firmware 1.5.4. Live started the fake helper, the Push script initialized, the screen streamed and presses reached Live.
- The current version has not been run on Live 12. Nothing below is a test result for it.

## Try it

```bash
VPUSH_LIVE_APP="/Applications/Ableton Live 12 Suite.app" ./run.sh
```

Use the name of your own edition (Intro, Standard or Suite). Quit any running Live first.

`run.sh` handles the differences it can see:

- It clones the Live you name into `$TMPDIR/virtual-push-live/`.
- It rebuilds the fake helper from that Live. `run.sh` keeps a stamp in the clone with Live's version string and a checksum of `usbfake/libusb-1.0.dylib`; when either changes, it copies the helper again and patches it. A helper from another version of Live never stays.
- It builds the name of the preferences folder from Live's version string: `~/Library/Preferences/Ableton/Live <version>/`, where `<version>` is the first word of the app's `CFBundleShortVersionString`. That folder holds the crash markers `run.sh` moves aside and the `Push3.log` below. If your Live names its folder differently, the markers are not moved and a dialog may block the start.

## When it does not work

Check these in order.

1. `Push3.log` in the preferences folder above. A working start ends with a line containing `Push script initialized`. The helper writes it after it has received the set. A new line appears each time Live starts the helper.
2. `$TMPDIR/virtual-push/usbfake.log`. It shows `usbfake loaded`, `open`, `claim` and one line per startup command, then `frames=` counters. If the counter does not rise, the helper is not drawing. A line `UNKNOWN command, replied zeros` means the helper sent a USB command the rig does not know.
3. `$TMPDIR/virtual-push/pushbridge.log` shows the MIDI the helper sends. No `IN` lines at all means the helper did not bind the virtual ports.
4. The helper must be the one in the clone. A Live started from the Dock runs Ableton's own helper, which does not read the fake library.

## The recorded USB replies

The helper asks the USB device six startup questions and waits for answers. The rig answers with replies recorded from a real Push 3 on firmware 1.5.4. A different firmware, or a Live that asks new questions, may need the replies recorded again.

The layout of the 40-byte replies is documented in `usbfake/usbfake.c`:

- Command `0a` (system information): serial at bytes 16 to 19 (the rig uses a dummy serial, 1), uptime in seconds at 20 to 23, package version at 24 to 27.
- Command `01` with a sub-command `06`, `08`, `07`, `00` or `09`: firmware versions of the pmc, apc, xySensor, startupImage and imagery parts. Each reply is a 29-byte head plus an 11-byte tail per sub-command.

To record new replies, put a logging library in front of the real `libusb` in a copy of the helper, run Live with a real Push 3 attached, and read the 40-byte answers on the bulk IN endpoint `81`. This has not been scripted in this repository.

## Not tested

- Any run of the current version on Live 12.
- Whether Live 12's Push script asks for sysex replies that the bridge does not give (the bridge answers identity inquiry and sysex `42`, `3A` and `38`).
- Firmware other than 1.5.4.
