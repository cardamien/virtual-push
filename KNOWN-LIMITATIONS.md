# Known limitations

- One pointer at a time: the face handles one mouse or touch pointer, so chords cannot be played. Dragging from one pad onto the next keeps the first pad held and turns the motion into slide and bend.
- The face pauses while its page is not on screen, because browsers stop painting hidden pages. It catches up when shown.
- Allow about a minute after Live starts before the first presses. Presses at 40 seconds were ignored, at 60 seconds they worked; the cause is not identified.
- If Live asks "This action will stop audio. Proceed?" when the rig quits it, the stop waits for that dialog.
- If the set changed (a control moved from the face or a script), Live asks "Save changes to ... before closing?" on quit. `run.sh` gives up after 20 seconds and exits, leaving Live and its helper running behind that dialog; answer it in Live (seen 2026-12-09).
- Blinking and pulsing lights run at 120 bpm whatever Live's tempo is: no MIDI clock reaches the Push ports.
- MPE: the helper passes pressure, slide and per-note pitch bend to Live unchanged on the channels tested (1 to 5). Whether an MPE instrument in Live plays them as on the hardware is untested: only an instrument without MPE was tried.
- Pitch bend across pads uses one semitone per pad width. The interval Live sends for each layout has not been identified, so layouts with larger steps bend too little.
- Pressure comes from the arrow keys, because a mouse cannot measure force.
- Buttons that can change a set (Delete, Duplicate, Convert, Double Loop, New, Capture, Record, Quantize, Fixed Length, Automate, Undo, Save, Stop, the eight scene buttons and upper display buttons 1 to 7) were checked by hit test only, not clicked.
- Live must be started by `run.sh`. A Live started from the Dock runs Ableton's own helper, which binds the set.
- The rig was tested on one Mac model family: Apple silicon, with macOS 27. The fake USB library is also built for Intel, which has not been run.
- It targets Live 13 Beta. Live 12 has not been tried with this version: see `docs/live-12.md`.
- The recorded USB replies come from one Push 3 (firmware 1.5.4). A Push firmware or Live update may need them recorded again.
- The helper in the clone is signed ad hoc, not by Ableton. That is fine for a local launch and not for Gatekeeper.
- The frame rate is a fixed 20 ms sleep in the fake library, so the screen runs below the hardware's 48 frames a second (33 to 35 measured).
- Pad lights: the face shows palette colours with Live's blink and pulse channels, free RGB colours (sysex `3B`: XYZ glow, Rhythm Generator sliders), the touch strip LEDs (`19`), and LED and display brightness (`06`, `08`). It was checked on 5 melodic and 7 drum layouts.
- With a real Push 3 attached (0.2.1 and 0.2.0, one session each, 2026-12-13): the rig starts, the screen follows the Mix and Device buttons and the real Push gets its model property back on exit, but a pad pressed over UDP got no note echo from Live on an empty MIDI track. Without a real Push attached the same press was echoed (0.2.0). Not investigated.
