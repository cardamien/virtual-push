#!/bin/zsh
# Build the three compiled parts of the virtual Push: bridge/pushbridge, midihide/midihide and
# usbfake/libusb-1.0.dylib. Needs the Xcode command line tools (xcode-select --install). Stores nothing of Ableton's.
set -euo pipefail
HERE=${0:a:h}
cd "$HERE"
command -v swiftc >/dev/null || { echo "swiftc not found: install the Xcode command line tools (xcode-select --install)." >&2; exit 1; }
command -v clang >/dev/null || { echo "clang not found: install the Xcode command line tools (xcode-select --install)." >&2; exit 1; }
echo "building bridge/pushbridge..."
swiftc -O bridge/pushbridge.swift -o bridge/pushbridge
echo "building midihide/midihide..."
swiftc -O midihide/midihide.swift -o midihide/midihide
echo "building usbfake/libusb-1.0.dylib..."
(cd usbfake && clang -arch arm64 -arch x86_64 -dynamiclib -O2 -Wall -Wextra -o libusb-1.0.dylib \
  -install_name @rpath/libusb-1.0.dylib -framework CoreMIDI -framework CoreFoundation usbfake.c ../midispy/midispy.c)
echo "built: bridge/pushbridge midihide/midihide usbfake/libusb-1.0.dylib"
