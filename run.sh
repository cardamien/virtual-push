#!/bin/zsh
# Start the virtual Push 3: pushbridge (the Push's MIDI ports, the UDP link for scripts and the browser face's
# server), the face (a browser page, http://127.0.0.1:7477), and Live started from a clone of itself whose
# Push helper is ours (fake USB display), so Live runs that helper as its own.
# Stop with Ctrl-C: everything started here is stopped, Live is asked to quit.
#
# Requires: ./build.sh run once (bridge/pushbridge, midihide/midihide, usbfake/libusb-1.0.dylib). No Max needed.
# Works with or without a real Push 3 attached.
set -u
HERE=${0:a:h}
# Live: Live 13 Beta by default; VPUSH_LIVE_APP="/Applications/<other Live>.app" picks another (see docs/live-12.md).
# Face: VPUSH_FACE=web (default: the browser page; a tab opens only when no page is connected) or none.
# VPUSH_HELPER_DIR is accepted and ignored: the helper is built inside the Live clone.
if [[ ${VPUSH_FACE:-web} == max || ${VPUSH_FACE:-web} == both ]]; then
  echo "VPUSH_FACE=${VPUSH_FACE}: the Max face was retired on 2026-12-08 (in git history). Use web or none." >&2; exit 1
fi
LIVE_APP=${VPUSH_LIVE_APP:-"/Applications/Ableton Live 13 Beta.app"}
RUN=${USBFAKE_DIR:-${TMPDIR:-/tmp}/virtual-push}
# The Live copy is an APFS clone (no extra disk space) in $TMPDIR.
COPY_DIR=${VPUSH_LIVE_COPY_DIR:-${TMPDIR:-/tmp}/virtual-push-live}
LIVE_COPY="$COPY_DIR/${LIVE_APP:t}"
for f in bridge/pushbridge midihide/midihide usbfake/libusb-1.0.dylib; do
  [[ -f $HERE/$f ]] || { echo "$f is missing: run ./build.sh first." >&2; exit 1; }
done
[[ -d $LIVE_APP ]] || { echo "$LIVE_APP not found; set VPUSH_LIVE_APP to your Live app." >&2; exit 1; }
mkdir -p -m 700 "$RUN"
if [[ -L $RUN || ! -O $RUN ]]; then echo "$RUN is a link or belongs to another user; set USBFAKE_DIR to a folder of your own." >&2; exit 1; fi
export USBFAKE_DIR=$RUN   # inherited by the helper Live starts
# the clone is deleted and remade when Live is updated: it must never be the Live it is cloned from, nor hold it, nor
# be an app this script did not put there (.metadata_never_index beside the clone marks it as made here)
if [[ ${LIVE_APP:A}/ == ${LIVE_COPY:A}/* || ${COPY_DIR:A}/ == ${LIVE_APP:A}/* ]]; then echo "$COPY_DIR would put the clone over $LIVE_APP; set VPUSH_LIVE_COPY_DIR to another folder." >&2; exit 1; fi
mkdir -p -m 700 "$COPY_DIR"
if [[ -L $COPY_DIR || ! -O $COPY_DIR ]]; then echo "$COPY_DIR is a link or belongs to another user; set VPUSH_LIVE_COPY_DIR to a folder of your own." >&2; exit 1; fi
if [[ -L $LIVE_COPY || ( -e $LIVE_COPY && ! -e $COPY_DIR/.metadata_never_index ) ]]; then echo "$LIVE_COPY is a link or was not made by this script; move it away or set VPUSH_LIVE_COPY_DIR to another folder." >&2; exit 1; fi

# checked before the trap is set: the trap asks Live to quit, and that must never reach a Live we did not start
if pgrep -x Live >/dev/null; then echo "Live is already running; quit it first." >&2; exit 1; fi

# runs once (Ctrl-C or SIGTERM exit, and the exit runs it); quits Live only if this run started it and it still runs
cleaned=0
cleanup() {
  local rc=$?                                       # the exit status so far; a failed restore must not hide it
  (( cleaned )) && return; cleaned=1
  [[ -n ${FP:-} ]] && kill $FP 2>/dev/null
  if [[ -n ${LP:-} ]] && kill -0 $LP 2>/dev/null; then
    osascript -e 'on run argv' -e 'with timeout of 20 seconds' -e 'tell application (item 1 of argv) to quit' \
      -e 'end timeout' -e 'end run' "${LIVE_APP:t:r}" >/dev/null 2>&1
  fi
  # give a real Push its model property back
  if (( ${HID_MODEL:-0} )) && ! "$HERE/midihide/midihide" model-restore >/dev/null; then
    echo "midihide could not restore a real Push's MIDI model property; run midihide/midihide model-restore." >&2
    echo "virtual push stopped (logs in $RUN)"
    (( rc == 0 )) && exit 1; return
  fi
  echo "virtual push stopped (logs in $RUN)"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# a rig stopped from outside kills Live uncleanly; the next start would block on a "recover your work?" dialog
LIVE_VER=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$LIVE_APP/Contents/Info.plist")
PREFS="$HOME/Library/Preferences/Ableton/Live ${LIVE_VER%% *}"
if [[ -d $PREFS ]]; then
  ASIDE="$PREFS/vpush-recovery-$(date +%Y%m%d-%H%M%S)"; moved=0
  for f in CrashDetection.cfg CrashRecoveryInfo.cfg Undo Undo.lock; do
    if [[ -e $PREFS/$f ]]; then mkdir -p "$ASIDE"; mv "$PREFS/$f" "$ASIDE/" && moved=1; fi
  done
  (( moved )) && echo "moved Live's crash markers to $ASIDE; move the four items back into $PREFS to get Live's recovery prompt again."
fi

# (re)make the Live copy when it is missing or Live was updated
ver() { /usr/libexec/PlistBuddy -c "Print CFBundleVersion" "$1/Contents/Info.plist" 2>/dev/null }
if [[ ! -d $LIVE_COPY || $(ver "$LIVE_APP") != $(ver "$LIVE_COPY") ]]; then
  echo "cloning Live into $COPY_DIR..."
  rm -rf "$LIVE_COPY"; mkdir -p "$COPY_DIR"; touch "$COPY_DIR/.metadata_never_index"
  cp -cR "$LIVE_APP" "$COPY_DIR/" || { echo "clone failed" >&2; exit 1; }
fi
# put our fake helper in the clone: Live's own helper with usbfake's libusb, signed ad hoc. The stamp in the clone
# records Live's version string and the library's checksum (a helper from an older Live does not start with a
# newer one; the helper's own CFBundleVersion is "1" in every build), so a rebuilt usbfake is picked up.
HELPER="$LIVE_COPY/Contents/Helpers/Push3.app"
STAMP="$LIVE_COPY/.vpush-helper"
WANT="$LIVE_VER $(shasum "$HERE/usbfake/libusb-1.0.dylib" | cut -d' ' -f1)"
if [[ "$(cat "$STAMP" 2>/dev/null)" != "$WANT" ]]; then
  echo "building the fake helper in the clone from $LIVE_VER..."
  rm -rf "$HELPER"
  cp -cR "$LIVE_APP/Contents/Helpers/Push3.app" "$LIVE_COPY/Contents/Helpers/" || { echo "helper copy failed" >&2; exit 1; }
  cp "$HERE/usbfake/libusb-1.0.dylib" "$HELPER/Contents/Frameworks/libusb-1.0.dylib" || { echo "library copy failed" >&2; exit 1; }
  codesign --force --deep -s - "$HELPER" >/dev/null 2>&1 || { echo "codesign failed" >&2; exit 1; }
  echo "$WANT" > "$STAMP"
fi

# a real Push 3 that is attached would win the helper's port search (it keys on the MIDI model property):
# give its ports another model for the session; names stay, so Live still detects the device
HID_MODEL=1      # set first: a hide that fails halfway is restored on exit too
if ! "$HERE/midihide/midihide" model >/dev/null; then
  echo "midihide could not hide a real Push's MIDI model property; Live not started." >&2; exit 1
fi
rm -f "$RUN/pushbridge.log"      # the last run's log must not answer the "page connected?" check below
rm -f "$RUN/frame.bin"           # nor may the last run's screen show before this run's helper draws one
"$HERE/bridge/pushbridge" "$RUN/pushbridge.log" & FP=$!
# face: web (browser page served by pushbridge) or none. An old tab reconnects within about 1.3 s, so open a tab
# only when no page has connected within 2 s (the old log is removed above, so every line is from this run).
# Meanwhile a bridge that stops (a port already taken) ends the run before Live starts.
FACE=${VPUSH_FACE:-web}; connected=0; tries=5; [[ $FACE == web ]] && tries=20
for i in {1..$tries}; do
  kill -0 $FP 2>/dev/null || { echo "pushbridge stopped at start; see $RUN/pushbridge.log" >&2; exit 1; }
  [[ $FACE == web ]] && grep -q "web face connected" "$RUN/pushbridge.log" 2>/dev/null && { connected=1; break; }
  sleep 0.1
done
if [[ $FACE == web ]]; then
  if (( connected )); then echo "face tab reused (a page reconnected)"
  else echo "face tab opened"; open "http://127.0.0.1:7477/"; fi
fi

"$LIVE_COPY/Contents/MacOS/Live" > "$RUN/live_stdout.txt" 2>&1 & LP=$!
echo "virtual push running: Live pid $LP (it starts the helper itself); face: $FACE (web: http://127.0.0.1:7477). Ctrl-C to stop."
wait $LP
