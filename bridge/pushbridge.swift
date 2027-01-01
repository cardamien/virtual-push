// pushbridge: the virtual Push 3's MIDI side.
// - Creates the three CoreMIDI ports a tethered Push 3 has ("Ableton Push 3 (Live Port|User Port|External Port)"),
//   which Live's Push helper binds like the hardware.
// - Sends Active Sensing (FE) every 270 ms on the Live and User ports, as the hardware does.
// - Everything the helper sends to those ports (LED notes and CCs, sysex, clock) goes to scripts as OSC on UDP 7476:
//     /in <port> <bytes...>        one message, port 0 Live, 1 User, 2 External
//     /bpm <float>                 once a second while MIDI clock (F8) is running
//     /transport start|continue|stop
// - A script sends what the face does as OSC on UDP 7475:
//     /midi <bytes...>             sent from the Live Port
//     /midi2 <bytes...>            sent from the User Port
// - The browser face (face/web/): HTTP on 127.0.0.1:7477 serves the page and the shared face scripts; a WebSocket on
//   127.0.0.1:7478 carries the same traffic as JSON text messages, to the page {"in":[port, bytes...]}, {"bpm":x},
//   {"transport":"start"}, from the page {"midi":[bytes...]}, {"midi2":[...]}, {"resend":1}; and the screen as binary
//   messages of 307,200 bytes (960x160 BGR565, read from $USBFAKE_DIR/frame.bin, sent only when the pixels change).
// Usage: pushbridge [log file]     (Ctrl-C or SIGTERM to stop)
// Build: swiftc -O bridge/pushbridge.swift -o bridge/pushbridge
import CoreMIDI
import Foundation
import Network

// MARK: - AsyncLogger
// The log is written from the main, MIDI, UDP and web threads: lines go to one serial queue, so no thread (above all
// CoreMIDI's) waits on the disk, and lines stay whole; a failed write is skipped. fatal() writes its line before exiting.
final class AsyncLogger: Sendable {
    private let fd: Int32
    private let q = DispatchQueue(label: "pushbridge.log")
    init(path: String) {
        let fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
        if fd < 0 { fputs("pushbridge: cannot open \(path), logging to stderr\n", stderr) }
        self.fd = fd < 0 ? STDERR_FILENO : fd
    }
    func write(_ s: String) { q.async { self.put(s) } }
    func fatal(_ s: String) -> Never { q.sync { put(s) }; exit(1) }
    func flush() { q.sync {} }
    private func put(_ s: String) {
        let d = Array((s + "\n").utf8)
        d.withUnsafeBufferPointer { b in
            var p = b.baseAddress!, n = b.count
            while n > 0 {
                let w = Darwin.write(fd, p, n)
                if w < 0 { if errno == EINTR { continue }; return }
                p += w; n -= w
            }
        }
    }
}
let logPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "pushbridge.log"
let logger = AsyncLogger(path: logPath)
func write(_ s: String) { logger.write(s) }
func fatal(_ s: String) -> Never { logger.fatal(s) }
let hexDigits = Array("0123456789ABCDEF".utf8)
func hex(_ b: [UInt8]) -> String {
    var o: [UInt8] = []; o.reserveCapacity(b.count * 3)
    for (i, x) in b.enumerated() {
        if i > 0 { o.append(32) }
        o.append(hexDigits[Int(x >> 4)]); o.append(hexDigits[Int(x & 15)])
    }
    return String(decoding: o, as: UTF8.self)
}

// MARK: - Protocol logic: OSC codec, MIDI stream parser, Push responder, LED store
// No I/O and nothing from outside this block: MIDIParserTest (tests/unit/test_pushbridge.py) compiles it on its own.
let pushSysex: [UInt8] = [0xF0, 0x00, 0x21, 0x1D, 0x01, 0x01]      // Ableton, Push 3: the head of every Push sysex

enum OSC {
    static func pad(_ d: inout [UInt8]) { while d.count % 4 != 0 { d.append(0) } }
    static func word(_ v: UInt32) -> [UInt8] { [UInt8(v >> 24), UInt8((v >> 16) & 255), UInt8((v >> 8) & 255), UInt8(v & 255)] }
    // address and type tags, each zero-terminated and padded to 4 bytes
    static func head(_ address: String, _ tags: String) -> [UInt8] {
        var d = Array(address.utf8); d.append(0); pad(&d)
        var t = Array(("," + tags).utf8); t.append(0); pad(&t)
        return d + t
    }
    static func ints(_ address: String, _ args: [Int32]) -> [UInt8] {
        var d = head(address, String(repeating: "i", count: args.count))
        for a in args { d += word(UInt32(bitPattern: a)) }
        return d
    }
    static func float(_ address: String, _ f: Float) -> [UInt8] { head(address, "f") + word(f.bitPattern) }
    static func string(_ address: String, _ s: String) -> [UInt8] {
        var a = Array(s.utf8); a.append(0); pad(&a)
        return head(address, "s") + a
    }
    // "/in <port> <bytes...>": one MIDI message from Live, as scripts receive it
    static func inMessage(_ port: Int, _ m: [UInt8]) -> [UInt8] { ints("/in", [Int32(port)] + m.map { Int32($0) }) }
    // parse one OSC message with int (or float) arguments: returns (address, ints). Other argument types are skipped by
    // their real size; a float that is not finite or does not fit an Int32 is dropped; an unknown tag ends the arguments.
    static func parse(_ d: [UInt8]) -> (String, [Int32])? {
        guard let z = d.firstIndex(of: 0) else { return nil }
        let address = String(decoding: d[0..<z], as: UTF8.self)
        var i = (z / 4 + 1) * 4; guard i < d.count, d[i] == UInt8(ascii: ",") else { return nil }
        guard let tz = d[i...].firstIndex(of: 0) else { return nil }
        let tags = Array(d[(i + 1)..<tz]); i = (tz / 4 + 1) * 4; var out: [Int32] = []
        func word(_ i: Int) -> UInt32 { UInt32(d[i]) << 24 | UInt32(d[i + 1]) << 16 | UInt32(d[i + 2]) << 8 | UInt32(d[i + 3]) }
        for t in tags {
            switch t {
            case UInt8(ascii: "i"), UInt8(ascii: "f"), UInt8(ascii: "c"), UInt8(ascii: "r"), UInt8(ascii: "m"):
                guard i + 4 <= d.count else { return (address, out) }
                let v = word(i); i += 4
                if t == UInt8(ascii: "i") { out.append(Int32(bitPattern: v)) }
                else if t == UInt8(ascii: "f") {
                    let f = Float(bitPattern: v)
                    if f.isFinite, let n = Int32(exactly: f.rounded(.towardZero)) { out.append(n) }
                }
            case UInt8(ascii: "h"), UInt8(ascii: "t"), UInt8(ascii: "d"): i += 8
            case UInt8(ascii: "s"), UInt8(ascii: "S"):
                guard i < d.count, let e = d[i...].firstIndex(of: 0) else { return (address, out) }
                i = (e / 4 + 1) * 4
            case UInt8(ascii: "b"):
                guard i + 4 <= d.count else { return (address, out) }
                let n = Int(Int32(bitPattern: word(i))); guard n >= 0 else { return (address, out) }
                i += 4 + (n + 3) / 4 * 4
            case UInt8(ascii: "T"), UInt8(ascii: "F"), UInt8(ascii: "N"), UInt8(ascii: "I"): break   // no data bytes
            default: return (address, out)
            }
        }
        return (address, out)
    }
}

// Splits one port's incoming bytes into whole messages, packet after packet. Real-time bytes count anywhere, even
// inside a sysex or a channel message: F8 adds to `clocks`, FA/FB/FC come out as one-byte messages, FE and the rest are
// ignored. A sysex cut by another status byte, or longer than maxSysex, is dropped; so is a message missing data
// bytes. What was dropped goes to `notes` for the caller to log; the caller also takes `clocks`.
struct MIDIStreamParser {
    static let maxSysex = 65536                                       // longer is dropped, never buffered without end
    let port: Int
    var sysex: [UInt8] = []                                           // a sysex still open, maybe begun in an earlier packet
    var clocks = 0
    var notes: [String] = []
    init(port: Int) { self.port = port }
    // bytes of a MIDI message, status byte included (sysex and real-time are handled before this is asked)
    static func length(_ s: UInt8) -> Int {
        switch s {
        case 0xF1, 0xF3: return 2
        case 0xF2: return 3
        case 0xF4...0xF7: return 1
        default: return (s & 0xF0) == 0xC0 || (s & 0xF0) == 0xD0 ? 2 : 3
        }
    }
    mutating func parse(_ bytes: UnsafeBufferPointer<UInt8>, into out: inout [[UInt8]]) {
        func realtime(_ b: UInt8) { if b == 0xF8 { clocks += 1 } else if b == 0xFA || b == 0xFB || b == 0xFC { out.append([b]) } }
        var i = 0
        while i < bytes.count {
            let b = bytes[i]
            if b >= 0xF8 { realtime(b); i += 1; continue }
            if !sysex.isEmpty {
                if b == 0xF7 { sysex.append(b); out.append(sysex); sysex = []; i += 1; continue }
                if b >= 0x80 {                                        // cut: drop it, then read this status byte again
                    notes.append("sysex on port \(port) cut by \(String(b, radix: 16, uppercase: true)), dropped")
                    sysex = []; continue
                }
                var j = i; while j < bytes.count && bytes[j] < 0x80 { j += 1 }
                sysex += bytes[i..<j]; i = j
                if sysex.count > Self.maxSysex { notes.append("sysex on port \(port) over \(Self.maxSysex) bytes, dropped"); sysex = [] }
                continue
            }
            if b == 0xF0 { sysex = [0xF0]; i += 1; continue }
            if b < 0x80 || b == 0xF7 { i += 1; continue }             // stray data byte or sysex end
            let n = Self.length(b); var m = [b], j = i + 1
            while m.count < n && j < bytes.count {
                let x = bytes[j]
                if x >= 0xF8 { realtime(x); j += 1; continue }
                if x >= 0x80 { break }
                m.append(x); j += 1
            }
            if m.count == n { out.append(m) }
            i = j
        }
    }
}

// The queries Live repeats until a Push 3 answers, with the hardware's replies.
enum PushResponder {
    // Universal Device Inquiry reply: identity layout recorded from the hardware, firmware 1.0 build 91; the serial
    // number is a dummy: 1, as five 7-bit bytes after 0x5B 0x00
    static let identity: [UInt8] = [0xF0, 0x7E, 0x01, 0x06, 0x02, 0x00, 0x21, 0x1D, 0x69, 0x32, 0x03, 0x00, 0x01, 0x00, 0x5B,
                                    0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x03, 0x01, 0x14, 0x04, 0xF7]
    // The reply to m and a log line naming port `e`, or nil when m is not one of these queries. answer3A38 false
    // (PUSHBRIDGE_NO_3A38 set) leaves 3A and 38 unanswered.
    static func answer(_ m: [UInt8], on e: String, answer3A38: Bool) -> (reply: [UInt8], note: String)? {
        if m == [0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7] { return (identity, "inquiry on \(e), identity sent") }
        guard m.count >= 8 && m.starts(with: pushSysex) else { return nil }
        switch m[6] {
        case 0x42 where m.count == 9:
            // firmware versions (recorded 2026-10-30)
            let tail: [UInt8] = m[7] == 0 ? [0x04, 0x01, 0x01, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x0D, 0x00, 0x01, 0x01, 0x00, 0x09, 0x00]
                                          : [0x04, 0x01, 0x01, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
            return (pushSysex + [0x42, m[7]] + tail + [0xF7], "sysex 42 \(m[7]) answered")
        case 0x3A where answer3A38:
            // a two-byte status (recorded 2026-10-30: 3A -> 21 55)
            return (pushSysex + [0x3A, 0x21, 0x55, 0xF7], "sysex 3a answered")
        case 0x38 where answer3A38 && m.count >= 9:
            // read settings for a list of ids (recorded 2026-10-30): id 00 00 for the first, then id 00 00 per further
            // non-zero id, zero-padded to 15. A query with no id (8 bytes) is not answered.
            var r: [UInt8] = [m[7], 0, 0]
            for id in m[8..<(m.count - 1)] where id != 0 { r += [id, 0, 0] }
            while r.count < 15 { r.append(0) }
            return (pushSysex + [0x38] + r + [0xF7], "sysex 38 answered")
        default: return nil
        }
    }
}

// The last state of every light, so a face that (re)loads can ask for it with /resend. Written on the MIDI thread,
// read by the UDP and web threads. A light must be remembered before it is passed on: a resend at the same moment then
// either has the new state or sees, after sending the old one, that it changed (resend below).
final class LEDStore: @unchecked Sendable {                          // states is only touched under lock
    private let lock = NSLock()
    private var states: [String: (port: Int, m: [UInt8], change: Int)] = [:], changes = 0
    func remember(_ port: Int, _ m: [UInt8]) {
        guard let k = Self.key(port, m) else { return }
        lock.lock(); changes += 1; states[k] = (port, m, changes); lock.unlock()
    }
    // Sends the state of every light and returns how many there are. A light that changed while its state was being sent
    // is sent again, so the last state sent is never an old one. Nothing is sent under the lock: Live's messages do not wait.
    func resend(_ send: (Int, [UInt8]) -> Void) -> Int {
        lock.lock(); let keys = Array(states.keys); lock.unlock()
        for k in keys {
            var sent = 0
            while true {
                lock.lock(); let s = states[k]!; lock.unlock()        // a light is never removed
                if s.change == sent { break }
                send(s.port, s.m); sent = s.change
            }
        }
        return keys.count
    }
    // the slot a message fills, or nil when it is not about a light: note and cc (on, off, value), and the light-related
    // sysex: 3B (one LED in any RGB, same key as that LED's note/cc so the latest wins), 03 (palette entry),
    // 06 (LED brightness), 08 (display brightness), 19 (touch strip LEDs)
    static func key(_ port: Int, _ m: [UInt8]) -> String? {
        if m.count == 3 {
            let st = m[0] & 0xF0
            return st == 0x90 || st == 0x80 || st == 0xB0 ? "\(port):\(st == 0xB0 ? "cc" : "note")\(m[1])" : nil
        }
        guard m.count >= 9 && m.starts(with: pushSysex) else { return nil }
        switch m[6] {
        case 0x3B where m.count >= 16: return "\(port):\(m[7] & 0x10 != 0 ? "cc" : "note")\(m[8])"
        case 0x03: return "\(port):sx03:\(m[7])"
        case 0x06, 0x08, 0x19: return "\(port):sx\(m[6])"
        default: return nil
        }
    }
}
// MARK: - End of protocol logic

let answer3A38 = ProcessInfo.processInfo.environment["PUSHBRIDGE_NO_3A38"] == nil   // read once, not per message
let web = Web()                                   // the browser face (class at the end); created before any MIDI arrives
let leds = LEDStore()

// MARK: - UDP to and from scripts
let toMax = socket(AF_INET, SOCK_DGRAM, 0)
func localhost(_ port: UInt16) -> sockaddr_in {
    var a = sockaddr_in(); a.sin_family = sa_family_t(AF_INET); a.sin_port = port.bigEndian; a.sin_addr.s_addr = inet_addr("127.0.0.1")
    return a
}
let maxAddr = localhost(7476)
// called from the MIDI, UDP, web and main threads: each send uses its own copy of the address. One OSC message per
// datagram; one the system refuses (above all a long sysex, past the UDP size limit) is logged with its length and cause.
func sendMax(_ d: [UInt8]) {
    var addr = maxAddr
    let sent = d.withUnsafeBufferPointer { p in
        withUnsafePointer(to: &addr) { a in
            a.withMemoryRebound(to: sockaddr.self, capacity: 1) { sendto(toMax, p.baseAddress, p.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
    }
    if sent < 0 { let err = errno; write("\(Date().timeIntervalSince1970) OSC to 7476: \(d.count) bytes not sent: \(String(cString: strerror(err)))") }
}

let fromMax = socket(AF_INET, SOCK_DGRAM, 0)
var inAddr = localhost(7475)
var one: Int32 = 1; setsockopt(fromMax, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
guard withUnsafePointer(to: &inAddr, { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fromMax, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }) == 0 else { fatal("cannot bind UDP 7475") }

// MARK: - CoreMIDI
let entities = ["Live Port", "User Port", "External Port"]
// a setup call that fails stops the bridge before it says it is up: Live would find no Push, or one it does not know
func checkMIDI(_ st: OSStatus, _ what: String) { if st != noErr { fatal("CoreMIDI: \(what) failed (OSStatus \(st))") } }
var client = MIDIClientRef(); let clientStatus = MIDIClientCreateWithBlock("Ableton Push 3" as CFString, &client) { _ in }
checkMIDI(clientStatus, "create client")
// MIDI input state. CoreMIDI may run the three destinations' callbacks on more than one thread: midiLock guards the
// parsers (one per port) and clockCount. All of it exists before any destination is created, and so do all three
// sources (replies leave from sources[port]).
let midiLock = NSLock()
nonisolated(unsafe) var parsers = entities.indices.map { MIDIStreamParser(port: $0) }
nonisolated(unsafe) var clockCount = 0
nonisolated(unsafe) var clockT0 = Date().timeIntervalSince1970     // main thread only
var made: [MIDIEndpointRef] = []
for e in entities { var src = MIDIEndpointRef(); checkMIDI(MIDISourceCreate(client, "Ableton Push 3 (\(e))" as CFString, &src), "create source Ableton Push 3 (\(e))"); made.append(src) }
let sources = made
for (port, e) in entities.enumerated() {
    let name = "Ableton Push 3 (\(e))"
    var dst = MIDIEndpointRef()
    let st = MIDIDestinationCreateWithBlock(client, name as CFString, &dst) { list, _ in
        // walk the packets by pointer (a packet's data may exceed the 256 inline bytes); the parser joins sysex spanning packets
        var pkt = UnsafePointer(withUnsafePointer(to: &UnsafeMutablePointer(mutating: list).pointee.packet) { $0 })
        var msgs: [[UInt8]] = []
        midiLock.lock()
        for _ in 0..<list.pointee.numPackets {
            let len = Int(pkt.pointee.length)
            let dataPtr = UnsafeRawPointer(pkt).advanced(by: MemoryLayout<MIDIPacket>.offset(of: \.data)!).assumingMemoryBound(to: UInt8.self)
            parsers[port].parse(UnsafeBufferPointer(start: dataPtr, count: len), into: &msgs)
            pkt = UnsafePointer(MIDIPacketNext(pkt))
        }
        clockCount += parsers[port].clocks; parsers[port].clocks = 0
        let notes = parsers[port].notes; parsers[port].notes = []
        midiLock.unlock()
        for n in notes { write("\(Date().timeIntervalSince1970) \(n)") }
        for m in msgs {
            if m.count == 1 && m[0] >= 0xFA {
                let t = m[0] == 0xFA ? "start" : m[0] == 0xFB ? "continue" : "stop"
                sendMax(OSC.string("/transport", t)); web.broadcast("{\"transport\":\"\(t)\"}")
            }
            else { deliver(port, e, m) }
        }
    }
    checkMIDI(st, "create destination \(name)")
    for ep in [sources[port], dst] {
        checkMIDI(MIDIObjectSetStringProperty(ep, kMIDIPropertyManufacturer, "Ableton" as CFString), "set manufacturer on \(name)")
        checkMIDI(MIDIObjectSetStringProperty(ep, kMIDIPropertyModel, "Ableton Push 3" as CFString), "set model on \(name)")
    }
    write("created \(name)")
}
// one message from Live: answer it as the hardware would, or remember its light and pass it to scripts and pages
func deliver(_ port: Int, _ e: String, _ m: [UInt8]) {
    if let (reply, note) = PushResponder.answer(m, on: e, answer3A38: answer3A38) {
        midiOut(port, reply); write("\(Date().timeIntervalSince1970) \(note)"); return
    }
    leds.remember(port, m)                                            // before it is sent: see LEDStore
    sendMax(OSC.inMessage(port, m))
    web.broadcast(inJSON(port, m))
    write("\(Date().timeIntervalSince1970) IN \(e): " + hex(m))
}
@Sendable func midiOut(_ port: Int, _ bytes: [UInt8]) {
    guard port >= 0, port < sources.count, !bytes.isEmpty else { return }
    // a packet holds at most 65,535 bytes (its length is 16-bit); each list below has room for its one packet
    guard bytes.count <= Int(UInt16.max) else { write("MIDI out: \(bytes.count) bytes do not fit one packet, dropped"); return }
    if bytes.count <= 256 {                                           // fits the packet list's inline packet
        var list = MIDIPacketList(); let pk = MIDIPacketListInit(&list)
        MIDIPacketListAdd(&list, MemoryLayout<MIDIPacketList>.size, pk, 0, bytes.count, bytes)
        MIDIReceived(sources[port], &list); return
    }
    // a longer sysex: a packet list sized for it
    let size = MemoryLayout<MIDIPacketList>.size + bytes.count
    let raw = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: MemoryLayout<MIDIPacketList>.alignment); defer { raw.deallocate() }
    let list = raw.bindMemory(to: MIDIPacketList.self, capacity: 1), pk = MIDIPacketListInit(list)
    MIDIPacketListAdd(list, size, pk, 0, bytes.count, bytes)
    MIDIReceived(sources[port], list)
}

// MARK: - Faces to MIDI
Thread {
    var buf = [UInt8](repeating: 0, count: 65536), fails = 0
    while true {
        let n = recv(fromMax, &buf, buf.count, 0)
        if n < 0 {                                                    // a socket error that persists must not spin
            let err = errno; if err == EINTR { continue }
            fails += 1; if fails == 1 { write("UDP 7475 receive failed: \(String(cString: strerror(err)))") }
            if fails >= 50 { fatal("UDP 7475 still failing after 5 s, stopping") }
            usleep(100_000); continue
        }
        fails = 0; if n == 0 { continue }
        guard let (addr, args) = OSC.parse(Array(buf[0..<n])) else { continue }
        let bytes = args.map { UInt8(truncatingIfNeeded: $0) }
        if addr == "/midi" { faceOut(0, bytes, "Max") }
        else if addr == "/midi2" { faceOut(1, bytes, "Max") }
        else if addr == "/resend" {
            let n = leds.resend { p, m in sendMax(OSC.inMessage(p, m)) }
            write("\(Date().timeIntervalSince1970) resent \(n) light states")
        }
    }
}.start()
// a face (the browser page or a script) plays the Push: its bytes leave from the Live Port (0) or the User Port (1)
@Sendable func faceOut(_ port: Int, _ bytes: [UInt8], _ from: String) {
    midiOut(port, bytes); write("\(Date().timeIntervalSince1970) OUT \(port == 0 ? "Live" : "User") Port (\(from)): " + hex(bytes))
}
@Sendable func inJSON(_ port: Int, _ m: [UInt8]) -> String { "{\"in\":[\(port)," + m.map { String($0) }.joined(separator: ",") + "]}" }

// MARK: - The browser face: HTTP for the page, WebSocket for the traffic and the screen
final class Web: @unchecked Sendable {                               // its state is only touched on q
    let q = DispatchQueue(label: "pushbridge.web")
    var http: NWListener?, wsListener: NWListener?
    var clients: [ObjectIdentifier: NWConnection] = [:]
    var framePending: Set<ObjectIdentifier> = []                     // a frame still being sent: skip the next one for that client
    var frameGen = 0, sentGen: [ObjectIdentifier: Int] = [:]          // lastFrame's number, and the one each client was last sent
    // per page, what it pressed and has not released: (port, status with channel, number) -> the release to send if it goes
    var held: [ObjectIdentifier: [[UInt8]: (Int, [UInt8])]] = [:]
    let faceDir: URL
    let frameURL: URL
    var lastFrame = Data(), lastMtime = timespec(), lastIno: ino_t = 0, framesSent = 0, framesRead = 0
    init() {
        let exe = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        faceDir = exe.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("face")
        let env = ProcessInfo.processInfo.environment
        let dir = env["USBFAKE_DIR"] ?? ((env["TMPDIR"] ?? "/tmp") + "/virtual-push")
        frameURL = URL(fileURLWithPath: dir).appendingPathComponent("frame.bin")
    }
    func local(_ port: UInt16) -> NWParameters {
        let p = NWParameters.tcp; p.allowLocalEndpointReuse = true
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!); return p
    }
    // HTTP: GET of the page and the shared face scripts only; one request per connection
    static let files: [String: (String, String)] = [
        "/": ("web/index.html", "text/html; charset=utf-8"), "/index.html": ("web/index.html", "text/html; charset=utf-8"),
        "/face.js": ("web/face.js", "text/javascript"), "/draw.js": ("draw.js", "text/javascript"),
        "/layout.js": ("layout.js", "text/javascript"), "/icons.js": ("icons.js", "text/javascript"), "/palette.js": ("palette.js", "text/javascript")]
    // a listener that cannot bind (the port is taken) fails after start(): say so and stop, never run without the face
    func watch(_ l: NWListener, _ port: Int) {
        l.stateUpdateHandler = { st in
            if case .failed(let err) = st { fatal("web face: cannot listen on 127.0.0.1:\(port): \(err)") }
        }
    }
    func startHTTP() throws {
        let l = try NWListener(using: local(7477)); http = l; watch(l, 7477)
        l.newConnectionHandler = { [unowned self] c in
            c.start(queue: q)
            q.asyncAfter(deadline: .now() + 5) { c.cancel() }       // a client that stalls is dropped
            readRequest(c, Data())
        }
        l.start(queue: q)
    }
    // read until the end of the headers, over as many TCP segments as it takes, up to 64 KB
    func readRequest(_ c: NWConnection, _ got: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [unowned self] data, _, done, err in
            var req = got; if let d = data { req += d }
            if let end = req.range(of: Data("\r\n\r\n".utf8)) { respond(c, String(decoding: req[..<end.lowerBound], as: UTF8.self)); return }
            if req.count > 65536 { reply(c, "431 Request Header Fields Too Large", "text/plain", Data("too large".utf8)); return }
            if done || err != nil { c.cancel(); return }            // closed before a whole request: nothing to answer
            readRequest(c, req)
        }
    }
    func respond(_ c: NWConnection, _ head: String) {
        let lines = head.components(separatedBy: "\r\n"), first = lines.first ?? ""
        // DNS rebinding: a page on another host name must not read the face; only our own two host names pass
        let host = lines.dropFirst().first { $0.lowercased().hasPrefix("host:") }
            .map { $0.dropFirst(5).trimmingCharacters(in: .whitespaces).lowercased() }
        let path = first.split(separator: " ").dropFirst().first.map { String($0.split(separator: "?").first ?? "") } ?? ""
        if host != "127.0.0.1:7477" && host != "localhost:7477" {
            write("\(Date().timeIntervalSince1970) HTTP refused: Host \(host ?? "(none)")")
            reply(c, "403 Forbidden", "text/plain", Data("forbidden".utf8))
        }
        else if first.hasPrefix("GET "), let (f, t) = Web.files[path], let d = try? Data(contentsOf: faceDir.appendingPathComponent(f)) { reply(c, "200 OK", t, d) }
        else { reply(c, "404 Not Found", "text/plain", Data("not found".utf8)) }
    }
    func reply(_ c: NWConnection, _ status: String, _ type: String, _ body: Data) {
        let head = "HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
        c.send(content: Data(head.utf8) + body, completion: .contentProcessed { _ in c.cancel() })
    }
    func startWS() throws {
        let p = local(7478); let ws = NWProtocolWebSocket.Options(); ws.autoReplyPing = true; ws.maximumMessageSize = 4 << 20
        // Cross-site WebSocket hijacking: any web page may open ws://127.0.0.1, so refuse a handshake whose Origin is not
        // our own page. A handshake without an Origin header (a local script) is accepted.
        ws.setClientRequestHandler(q) { _, headers in
            let origin = headers.first { $0.name.lowercased() == "origin" }?.value
            if let o = origin, o != "http://127.0.0.1:7477" && o != "http://localhost:7477" {
                write("\(Date().timeIntervalSince1970) WebSocket refused: Origin \(o)")
                return NWProtocolWebSocket.Response(status: .reject, subprotocol: nil)
            }
            return NWProtocolWebSocket.Response(status: .accept, subprotocol: nil)
        }
        p.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        let l = try NWListener(using: p); wsListener = l; watch(l, 7478)
        l.newConnectionHandler = { [unowned self] c in
            let id = ObjectIdentifier(c)
            c.stateUpdateHandler = { [unowned self] st in
                switch st {
                case .ready:
                    clients[id] = c; write("\(Date().timeIntervalSince1970) web face connected (\(clients.count))"); setPolling(true)
                    // a new page gets the current screen even when frame.bin is not rewritten: the cached one, to it alone
                    if !pollFrame() && !lastFrame.isEmpty { sendFrame(lastFrame, c, id) }
                    receive(c)
                case .failed, .cancelled:
                    if clients.removeValue(forKey: id) != nil { write("\(Date().timeIntervalSince1970) web face left (\(clients.count))") }
                    framePending.remove(id); sentGen[id] = nil; if clients.isEmpty { setPolling(false) }
                    releaseHeld(id)
                default: break
                }
            }
            c.start(queue: q)
        }
        l.start(queue: q)
        // the screen: poll frame.bin (usbfake renames a new one in after every frame) while a face is connected;
        // the timer runs only then (setPolling), so an idle bridge does not wake 100 times a second
        let t = DispatchSource.makeTimerSource(queue: q); t.schedule(deadline: .now(), repeating: .milliseconds(10)); t.setEventHandler { [unowned self] in pollFrame() }; timer = t
    }
    var timer: DispatchSourceTimer?, polling = false
    func setPolling(_ on: Bool) { guard on != polling, let t = timer else { return }; polling = on; if on { t.resume() } else { t.suspend() } }
    func receive(_ c: NWConnection) {
        c.receiveMessage { [unowned self] data, _, _, err in
            if let d = data, !d.isEmpty, let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                let id = ObjectIdentifier(c)
                if let b = o["midi"] as? [Int] { let m = b.map { UInt8(truncatingIfNeeded: $0) }; faceOut(0, m, "web"); track(id, 0, m) }
                if let b = o["midi2"] as? [Int] { let m = b.map { UInt8(truncatingIfNeeded: $0) }; faceOut(1, m, "web"); track(id, 1, m) }
                if let st = o["stats"], let j = try? JSONSerialization.data(withJSONObject: st) { write("\(Date().timeIntervalSince1970) web stats " + String(decoding: j, as: UTF8.self)) }
                if o["resend"] != nil {
                    let n = leds.resend { p, m in send(c, inJSON(p, m)) }
                    write("\(Date().timeIntervalSince1970) resent \(n) light states (web)")
                }
            }
            if err == nil { receive(c) } else { c.cancel() }
        }
    }
    // a note on, or a control change to 127 (a button down), is held until its release; anything else on it releases it
    func track(_ id: ObjectIdentifier, _ port: Int, _ m: [UInt8]) {
        guard m.count == 3 else { return }
        let st = m[0] & 0xF0, ch = m[0] & 0x0F
        guard st == 0x90 || st == 0x80 || st == 0xB0 else { return }
        let kind: UInt8 = st == 0xB0 ? 0xB0 : 0x90, key = [UInt8(port), kind | ch, m[1]]
        if st == 0x90 && m[2] > 0 { held[id, default: [:]][key] = (port, [0x80 | ch, m[1], 0]) }
        else if st == 0xB0 && m[2] == 127 { held[id, default: [:]][key] = (port, [0xB0 | ch, m[1], 0]) }
        else { held[id]?[key] = nil }
    }
    // a page that is gone releases what it held, except what another page still holds (it was pressed there too)
    func releaseHeld(_ id: ObjectIdentifier) {
        guard let mine = held.removeValue(forKey: id) else { return }
        for (key, (port, m)) in mine.sorted(by: { $0.key.lexicographicallyPrecedes($1.key) }) where !held.values.contains(where: { $0[key] != nil }) {
            faceOut(port, m, "web, page lost")
        }
    }
    func send(_ c: NWConnection, _ text: String) {
        let ctx = NWConnection.ContentContext(identifier: "t", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        c.send(content: Data(text.utf8), contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in })
    }
    func broadcast(_ text: String) { q.async { [self] in for c in clients.values { send(c, text) } } }
    // reads frame.bin when it was replaced (inode or mtime changed) and sends new pixels to every client; true if sent
    @discardableResult func pollFrame() -> Bool {
        guard !clients.isEmpty else { return false }
        var st = stat(); guard stat(frameURL.path, &st) == 0 else { return false }
        if st.st_ino == lastIno && st.st_mtimespec.tv_sec == lastMtime.tv_sec && st.st_mtimespec.tv_nsec == lastMtime.tv_nsec { return false }
        lastIno = st.st_ino; lastMtime = st.st_mtimespec
        guard let d = try? Data(contentsOf: frameURL), d.count == 960 * 160 * 2 else { return false }
        framesRead += 1
        if d == lastFrame { return false }
        lastFrame = d; frameGen += 1
        for (id, c) in clients where !framePending.contains(id) { sendFrame(d, c, id) }
        return true
    }
    func sendFrame(_ d: Data, _ c: NWConnection, _ id: ObjectIdentifier) {
        let ctx = NWConnection.ContentContext(identifier: "f", metadata: [NWProtocolWebSocket.Metadata(opcode: .binary)])
        framePending.insert(id); sentGen[id] = frameGen; framesSent += 1
        // a client that was busy when a newer frame came gets the latest one now: one frame in flight per client, no queue
        c.send(content: d, contentContext: ctx, isComplete: true, completion: .contentProcessed { [unowned self] _ in
            framePending.remove(id)
            if let c = clients[id], sentGen[id] != frameGen { sendFrame(lastFrame, c, id) }
        })
    }
}
do { try web.startHTTP(); try web.startWS() } catch { fatal("web face: cannot start listeners: \(error)") }

// Active Sensing like the hardware, and the tempo from the clock count
Timer.scheduledTimer(withTimeInterval: 0.27, repeats: true) { _ in midiOut(0, [0xFE]); midiOut(1, [0xFE]) }
Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { _ in
    let now = Date().timeIntervalSince1970, dt = now - clockT0
    midiLock.lock(); let ticks = clockCount; clockCount = 0; midiLock.unlock()
    if ticks > 0 && dt > 0 { let bpm = Double(ticks) / dt * 60 / 24; sendMax(OSC.float("/bpm", Float(bpm))); web.broadcast("{\"bpm\":\(String(format: "%.3f", bpm))}") }
    clockT0 = now
}
// once a minute while a web face is connected: frames read from frame.bin and frames sent
Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in web.q.async { if !web.clients.isEmpty { write("\(Date().timeIntervalSince1970) web frames: read \(web.framesRead), sent \(web.framesSent)") } } }
// Ctrl-C and SIGTERM end the run on the main queue (exit() is not safe inside a signal handler)
signal(SIGTERM, SIG_IGN); signal(SIGINT, SIG_IGN)
let stopSignals = [SIGTERM, SIGINT].map { s in
    let src = DispatchSource.makeSignalSource(signal: s, queue: .main); src.setEventHandler { logger.flush(); exit(0) }; src.resume(); return src }
write("pushbridge up: MIDI ports created, OSC in 7475, out 7476, web face http://127.0.0.1:7477 (WebSocket 7478)")
RunLoop.main.run()
