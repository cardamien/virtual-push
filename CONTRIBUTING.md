# Contributing

Issues and pull requests are welcome. For a larger change, open an issue first and describe what you want to do.

## Set up

Follow the README's Quick start. The rig starts Live on your set, so use a throwaway set and do not press buttons that edit it while you test.

## Layout

| Path | Holds |
|---|---|
| `run.sh`, `build.sh` | Start the rig; build the three compiled parts |
| `bridge/pushbridge.swift` | The MIDI ports, the UDP link, the HTTP and WebSocket server |
| `usbfake/usbfake.c`, `midispy/midispy.c` | The stand-in USB library (and the MIDI spy compiled into it) |
| `midihide/midihide.swift` | Sets a real Push 3's MIDI model property |
| `face/` | The face: `layout.js`, `draw.js`, `icons.js`, `palette.js` and the page in `web/` |
| `docs/` | Layouts and generators; Live 12 |

## Rules

- Do not add anything from Ableton's software: no copied code, no files from an app bundle, no dumps of Live's logs or API. Recordings of the USB protocol are fine when they carry no serial number.
- Keep the services on `127.0.0.1` and keep the origin and host checks in `pushbridge.swift`.
- Keep changes small and tied to one purpose. Do not reformat code you do not change.
- Update `README.md` and add a `CHANGELOG.md` line for anything a user can notice.

## Checks before a pull request

```bash
zsh -n run.sh && zsh -n build.sh
./build.sh
for f in face/*.js face/web/*.js; do node --check "$f"; done
python3 -c "import json; json.load(open('data/push3-palette.json'))"
```

If you change the bridge, the library or `run.sh`, also run the rig on a throwaway set and say which Live version you tested with.

## Security reports

Not in a public issue: see [SECURITY.md](SECURITY.md).

## Licence

By contributing you agree that your contribution is released under the MIT licence of this repository.
