// midihide: hides (or shows again) the real Push 3's CoreMIDI endpoints by setting
// kMIDIPropertyPrivate, so the Push helper binds the virtual ports instead.
// Build: swiftc -O midihide/midihide.swift -o midihide/midihide
// Usage: midihide list | model | model-restore | hide | show | rename | restore | offline | online | manuf | manuf-restore
// (only endpoints that belong to a device, never virtual ones; no mode = list)
// model / model-restore set the endpoints' model to "Hardware" / back to "Ableton Push 3" (the helper keys on the model).
// rename turns the hardware endpoint names "Live Port" into "HW Live" (no "Port"), so the helper's name search skips them
// while Live still sees the device; restore puts the names back. hide/show toggle kMIDIPropertyPrivate (hides from Live too).
// offline / online set kMIDIPropertyOffline; manuf / manuf-restore set the manufacturer to "Hardware" / "Ableton".
// list (and every mode) ends with the visible Push sources. Exit status: 0, 1 when a CoreMIDI call failed, 2 for an
// unknown mode.
import CoreMIDI
import Foundation
let modes = ["list", "model", "model-restore", "hide", "show", "rename", "restore", "offline", "online", "manuf", "manuf-restore"]
let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "list"
guard modes.contains(mode) else { fputs("midihide: unknown mode \(mode); modes: \(modes.joined(separator: " "))\n", stderr); exit(2) }
var failed = false
func check(_ rc: OSStatus, _ what: String) { if rc != noErr { failed = true; fputs("midihide: \(what) failed (OSStatus \(rc))\n", stderr) } }
var client = MIDIClientRef()
let clientRC = MIDIClientCreateWithBlock("midihide" as CFString, &client) { _ in }
guard clientRC == noErr else { fputs("midihide: cannot reach CoreMIDI (OSStatus \(clientRC))\n", stderr); exit(1) }
func getString(_ o: MIDIObjectRef, _ key: CFString) -> String? {
    var cf: Unmanaged<CFString>?
    guard MIDIObjectGetStringProperty(o, key, &cf) == noErr else { return nil }
    return cf?.takeRetainedValue() as String?
}
@discardableResult func setString(_ o: MIDIObjectRef, _ key: CFString, _ v: String) -> OSStatus { MIDIObjectSetStringProperty(o, key, v as CFString) }
func getInt(_ o: MIDIObjectRef, _ key: CFString, _ fallback: Int32) -> Int32 { var v = fallback; MIDIObjectGetIntegerProperty(o, key, &v); return v }
func name(_ e: MIDIEndpointRef) -> String { getString(e, kMIDIPropertyDisplayName) ?? "" }
func rawName(_ e: MIDIEndpointRef) -> String { getString(e, kMIDIPropertyName) ?? "" }
func isHardware(_ e: MIDIEndpointRef) -> Bool { var ent = MIDIEntityRef(); return MIDIEndpointGetEntity(e, &ent) == noErr && ent != 0 }
var eps: [MIDIEndpointRef] = []
// walk devices so private (hidden) endpoints are found too
for d in 0..<MIDIGetNumberOfDevices() {
    let dev = MIDIGetDevice(d)
    for e in 0..<MIDIDeviceGetNumberOfEntities(dev) {
        let ent = MIDIDeviceGetEntity(dev, e)
        for s in 0..<MIDIEntityGetNumberOfSources(ent) { eps.append(MIDIEntityGetSource(ent, s)) }
        for s in 0..<MIDIEntityGetNumberOfDestinations(ent) { eps.append(MIDIEntityGetDestination(ent, s)) }
    }
}
// model / manuf: a string property set to `on`, or back to `off` by the "-restore" mode, then read back
let stringModes: [String: (key: CFString, label: String, on: String, off: String)] = [
    "model": (kMIDIPropertyModel, "model", "Hardware", "Ableton Push 3"),
    "manuf": (kMIDIPropertyManufacturer, "manufacturer", "Hardware", "Ableton"),
]
for e in eps where (name(e).contains("Push 3") || rawName(e).contains("Push 3") || name(e).contains("Hardware controller")) && isHardware(e) {
    switch mode {
    case "model", "model-restore", "manuf", "manuf-restore":
        let m = stringModes[mode.replacingOccurrences(of: "-restore", with: "")]!
        let rc = setString(e, m.key, mode.hasSuffix("-restore") ? m.off : m.on); check(rc, "set \(m.label)")
        print("\(name(e)): \(m.label) now \(getString(e, m.key) ?? "?") (rc \(rc))")
    case "offline", "online":
        let rc = MIDIObjectSetIntegerProperty(e, kMIDIPropertyOffline, mode == "offline" ? 1 : 0); check(rc, "set offline")
        print("\(name(e)): offline now \(getInt(e, kMIDIPropertyOffline, -1)) (rc \(rc))")
    case "rename", "restore":
        let rename = mode == "rename", n = rawName(e)
        let new = rename ? (n.hasPrefix("HW ") ? n : "HW " + n.replacingOccurrences(of: " Port", with: "")) : (n.hasPrefix("HW ") ? String(n.dropFirst(3)) + " Port" : n)
        // the device too: the helper matches "Push 3" anywhere in the display name (device name + endpoint name) or the model
        var ent = MIDIEntityRef(); MIDIEndpointGetEntity(e, &ent); var dev = MIDIDeviceRef(); if ent != 0 { MIDIEntityGetDevice(ent, &dev) }
        if dev != 0 {
            check(setString(dev, kMIDIPropertyName, rename ? "Hardware controller" : "Ableton Push 3"), "set device name")
            check(setString(dev, kMIDIPropertyModel, rename ? "Hardware" : "Ableton Push 3"), "set device model")
        }
        check(setString(e, kMIDIPropertyModel, rename ? "Hardware" : "Ableton Push 3"), "set model")
        let rc = setString(e, kMIDIPropertyName, new); check(rc, "rename")
        print("\(n) -> \(rawName(e)) (rc \(rc)) display: \(name(e))")
    default: // list, hide, show
        let priv = getInt(e, kMIDIPropertyPrivate, 0)
        if mode == "hide" || mode == "show" { check(MIDIObjectSetIntegerProperty(e, kMIDIPropertyPrivate, mode == "hide" ? 1 : 0), mode) }
        print("\(name(e)): private \(priv) -> \(getInt(e, kMIDIPropertyPrivate, 0))")
    }
}
print("visible sources now: " + (0..<MIDIGetNumberOfSources()).map { name(MIDIGetSource($0)) }.filter { $0.contains("Push") }.joined(separator: " | "))
exit(failed ? 1 : 0)
