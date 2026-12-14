# Security

## What virtual-push listens on, and who can reach it

Everything binds to `127.0.0.1`. Nothing listens on the network.

| Port | Protocol | What it does | Protection |
|---|---|---|---|
| 7475 | UDP | Accepts `/midi` and `/midi2`: MIDI sent as the Push, and `/resend` | None, by design. Any program on your Mac can send MIDI as the Push (Delete, Record, Save...). |
| 7476 | UDP | Sends what Live sends to the Push (lights, screen commands) to scripts | Local only. A listener must bind the port itself. |
| 7477 | HTTP | Serves the face page and its five scripts, read-only | `Host` must be `127.0.0.1:7477` or `localhost:7477`, which stops DNS rebinding. Responses carry `X-Content-Type-Options: nosniff`. |
| 7478 | WebSocket | Carries lights, presses and the screen | A handshake with an `Origin` header other than `http://127.0.0.1:7477` or `http://localhost:7477` is refused, so a web page on another site cannot connect. A handshake without `Origin` (a local script) is accepted. Each refusal is logged. |

Any program that runs as you can use the UDP ports and the WebSocket without an `Origin`. That is by design: scripts drive the rig this way. The origin check protects against web pages in your browser, not against local programs.

## Files and the modified helper

- `$TMPDIR/virtual-push/` (or `$USBFAKE_DIR`) holds `pushbridge.log` and `usbfake.log`. The bridge log records the MIDI traffic in both directions, and `frame.bin` holds the current screen. The folder is created with mode 700, and `run.sh` refuses a folder that belongs to another user or is a link. Delete the folder when you are done.
- `run.sh` copies Ableton Live into `$TMPDIR/virtual-push-live/` and replaces the Push helper in the copy with a version that loads a stand-in USB library, signed ad hoc. The installed Live is not changed: `run.sh` refuses a copy folder that is a link, belongs to another user, overlaps the installed Live, or already holds an app of the same name that `run.sh` did not put there. The library runs inside the helper process of the copy. Delete the folder to remove the copy.
- While the rig runs, `midihide` changes the MIDI model property of an attached real Push so the helper binds the virtual ports. `run.sh` restores it on exit and reports a restore that fails; when the change itself fails, it restores what it changed and does not start Live.

## Report a vulnerability

Use GitHub's private report form: the repository's **Security** tab, then **Report a vulnerability**. Do not open a public issue for it.

Include the version (see `CHANGELOG.md`), your macOS and Live versions, and the steps to reproduce.

Worth reporting: a web page that can reach the WebSocket or the HTTP server despite the checks above, a way to make the rig write outside its folder, another user on the Mac reaching its data.

Not a vulnerability here: an unauthenticated local UDP port (documented above), or a problem inside Live or its helper.

Only the latest release gets fixes.
