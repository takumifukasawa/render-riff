import CaptureCore
import Foundation
import Network

/// TCP listener on the fixed device port (`StreamPort.tcp`). Decision 0006: by default it binds 127.0.0.1 only (what
/// usbmux reaches) and does not advertise Bonjour; with Wi-Fi enabled (`setWifiEnabled`) it listens on all interfaces
/// and advertises `StreamPort.bonjourType`. The plan comes from `ListenerPlan` (CaptureCore, unit tested).
/// One client at a time (`ClientGate`): a new connection is rejected while the current client is alive and only
/// replaces one that has been silent for a few seconds. Loopback is reachable by every app on the phone (pairing is
/// deferred, decision 0006), so this is the only thing stopping a local app from taking over a running stream.
/// Messages are frame-format v1 (length-prefixed).
/// All state lives on `queue`.
final class StreamServer {
    enum ListenerState: String { case stopped, starting, listening, failed }

    let queue: DispatchQueue
    private var listener: NWListener?
    private var connection: NWConnection?
    private var reader = MessageReader()
    private var sendQueue = SendQueue<[UInt8]>(maxPendingFrames: 1, maxInFlight: 2)
    private var restartWork: DispatchWorkItem?
    private var gate = ClientGate()
    /// A cancelled listener whose `.cancelled` we still wait for before binding the port again (conc#6).
    private var retiring: NWListener?
    private var handoffWork: DispatchWorkItem?
    /// Set by `startListening`, cleared by `stopListening`: whether a finished handoff should bind again.
    private var wantsListening = false
    static let handoffTimeout = 2.0
    private var linkSettings: LinkSettings
    /// The spec the running listener was created with.
    private var activeSpec: ListenerSpec?

    /// Incoming control message with its device receive time (`device-unix-ms`).
    var onControl: ((ControlMessage, Double) -> Void)?
    /// A client connected (true) or went away (false).
    var onConnectionChange: ((Bool) -> Void)?

    private(set) var listenerState = ListenerState.stopped
    private(set) var listenerError: String?
    private(set) var peer: String?
    private(set) var link: String?
    private(set) var clientReady = false
    private(set) var framesSent = 0
    private(set) var connections = 0
    /// Connections closed because a live client was already active.
    var rejectedConnections: Int { gate.rejectedCount }

    var framesDropped: Int { sendQueue.framesDropped }
    var queueDepth: Int { sendQueue.depth + sendQueue.inFlight }

    /// Links the running listener can serve (`usb`, `wifi`); empty while not listening.
    var activeLinks: [String] { listener == nil ? [] : (activeSpec?.links ?? []) }
    var wifiEnabled: Bool { linkSettings.wifiEnabled }

    init(queue: DispatchQueue, settings: LinkSettings) {
        self.queue = queue
        self.linkSettings = settings
    }

    /// Apply the Wi-Fi switch: rebuild the listener when the plan changes. Turning Wi-Fi off also drops a Wi-Fi client
    /// (a USB client survives the swap: accepted connections are independent of the listener).
    func setWifiEnabled(_ enabled: Bool) {
        guard enabled != linkSettings.wifiEnabled else { return }
        linkSettings.wifiEnabled = enabled
        guard listener != nil || listenerState == .starting || retiring != nil else { return }
        replaceListener()
        if !enabled, link != "usb" { dropConnection() }
    }

    /// Cancel the running listener and bind the new plan once the old one reports `.cancelled` (or after
    /// `handoffTimeout`): binding the same port while the old socket is still closing would fail with EADDRINUSE.
    private func replaceListener() {
        restartWork?.cancel()
        restartWork = nil
        gate.retireListeners()  // connections still queued on the old listener are ignored
        let old = listener
        listener = nil
        activeSpec = nil
        listenerState = .stopped
        guard let old else {
            startListening()
            return
        }
        wantsListening = true
        retiring = old
        let work = DispatchWorkItem { [weak self] in self?.finishHandoff(old) }
        handoffWork = work
        queue.asyncAfter(deadline: .now() + Self.handoffTimeout, execute: work)
        old.cancel()
    }

    private func finishHandoff(_ old: NWListener) {
        guard retiring === old else { return }
        retiring = nil
        handoffWork?.cancel()
        handoffWork = nil
        if wantsListening { startListening() }
    }

    // MARK: listener

    func startListening() {
        wantsListening = true
        guard listener == nil, retiring == nil else { return }  // retiring: finishHandoff starts it
        restartWork?.cancel()
        listenerState = .starting
        listenerError = nil
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        if let tcp = params.defaultProtocolStack.transportProtocol as? NWProtocolTCP.Options {
            tcp.noDelay = true
        }
        let spec = ListenerPlan.plan(for: linkSettings)
        let port = NWEndpoint.Port(rawValue: StreamPort.tcp)!
        let l: NWListener
        do {
            switch spec.scope {
            case .loopback:
                // Bind 127.0.0.1 only: usbmux connections arrive on loopback; Wi-Fi / link-local cannot reach this.
                params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
                l = try NWListener(using: params)
            case .allInterfaces:
                l = try NWListener(using: params, on: port)
            }
        } catch {
            listenerState = .failed
            listenerError = "\(error)"
            scheduleRestart()
            return
        }
        if spec.advertiseBonjour { l.service = NWListener.Service(type: StreamPort.bonjourType) }
        activeSpec = spec
        l.stateUpdateHandler = { [weak self, weak l] state in
            guard let self, let l else { return }
            if case .cancelled = state { self.finishHandoff(l); return }
            guard self.listener === l else { return }
            switch state {
            case .ready:
                self.listenerState = .listening
                self.listenerError = nil
            case .waiting(let e):
                // e.g. Local Network permission not granted yet.
                self.listenerError = "\(e)"
            case .failed(let e):
                self.listenerState = .failed
                self.listenerError = "\(e)"
                l.cancel()
                self.listener = nil
                self.scheduleRestart()
            case .cancelled:
                break
            default:
                break
            }
        }
        let epoch = gate.listenerEpoch
        l.newConnectionHandler = { [weak self] c in self?.accept(c, listenerEpoch: epoch) }
        listener = l
        l.start(queue: queue)
    }

    func stopListening() {
        wantsListening = false
        gate.retireListeners()
        restartWork?.cancel()
        restartWork = nil
        listener?.cancel()
        listener = nil
        activeSpec = nil
        listenerState = .stopped
        dropConnection()
    }

    private func scheduleRestart() {
        let work = DispatchWorkItem { [weak self] in self?.startListening() }
        restartWork = work
        queue.asyncAfter(deadline: .now() + 1, execute: work)
    }

    // MARK: connection

    private func accept(_ c: NWConnection, listenerEpoch: Int) {
        switch gate.decide(listenerEpoch: listenerEpoch, now: Self.now()) {
        case .ignore, .reject:
            c.cancel()
            return
        case .replace:
            dropConnection()  // ends the old client in the gate ...
            _ = gate.decide(listenerEpoch: listenerEpoch, now: Self.now())  // ... so register the newcomer again
        case .accept:
            break
        }
        connections += 1
        connection = c
        reader = MessageReader()
        peer = Self.describe(c.endpoint)
        link = LinkClassifier.kind(isLoopback: Self.isLoopback(c.endpoint), usesWifi: true)
        c.stateUpdateHandler = { [weak self, weak c] state in
            guard let self, let c, self.connection === c else { return }
            switch state {
            case .ready:
                self.clientReady = true
                if let path = c.currentPath, !Self.isLoopback(c.endpoint) {
                    self.link = LinkClassifier.kind(isLoopback: false, usesWifi: path.usesInterfaceType(.wifi))
                }
                self.onConnectionChange?(true)
                self.pump()
            case .failed, .cancelled:
                self.dropConnection()
            default:
                break
            }
        }
        c.start(queue: queue)
        receive(on: c)
    }

    /// Drop a client that has sent nothing for the gate's timeout (the Mac pings every second). Poll from the tick.
    func dropIfSilent() {
        if connection != nil, gate.isSilent(now: Self.now()) { dropConnection() }
    }

    private func dropConnection() {
        guard let c = connection else { return }
        gate.clientEnded()
        connection = nil
        c.stateUpdateHandler = nil
        c.cancel()
        sendQueue.reset()
        let wasReady = clientReady
        clientReady = false
        peer = nil
        link = nil
        if wasReady { onConnectionChange?(false) }
    }

    private func receive(on c: NWConnection) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self] data, _, isComplete, error in
            guard let self, self.connection === c else { return }
            if let data, !data.isEmpty {
                self.gate.heard(now: Self.now())
                let receivedAt = FrameMetaBuilder.unixMs()
                do {
                    for raw in try self.reader.push(data) {
                        // F5-R1: an over-cap remote message was skipped by the reader: drop it, keep the link.
                        if raw.oversize != nil { continue }
                        if case .control(let m) = try decodeMessage(raw) { self.onControl?(m, receivedAt) }
                    }
                } catch {
                    // Framing error: the stream is unusable (frame-format README section 1).
                    self.sendControl(.error(code: "bad-message", message: "\(error)"))
                    self.queue.asyncAfter(deadline: .now() + 0.2) { if self.connection === c { self.dropConnection() } }
                    return
                }
            }
            if isComplete || error != nil {
                self.dropConnection()
                return
            }
            self.receive(on: c)
        }
    }

    // MARK: sending

    /// Status and writes-only remote input coalesce (`ControlCoalescing`: only the latest waits); everything else
    /// queues, bounded by the SendQueue. Returns false when there is no client (the message is dropped, not kept for
    /// the next one) or it cannot be encoded.
    @discardableResult
    func sendControl(_ m: ControlMessage) -> Bool {
        guard connection != nil, let bytes = try? encodeControlMessage(m) else { return false }
        if let c = ControlCoalescing.of(m) {
            sendQueue.enqueueControl(bytes, coalesceKey: c.key, moveToEnd: c.moveToEnd)
        } else {
            sendQueue.enqueueControl(bytes)
        }
        pump()
        return true
    }

    func sendFrame(_ bytes: [UInt8]) {
        guard clientReady else { return }
        sendQueue.enqueueFrame(bytes)
        pump()
    }

    /// Drop queued (not yet written) frames; control messages stay.
    func discardPendingFrames() {
        sendQueue.discardPendingFrames()
    }

    private func pump() {
        guard clientReady, let c = connection else { return }
        while let bytes = sendQueue.next() {
            let isFrame = bytes.count > 4 && bytes[4] == MessageKind.frame.rawValue
            c.send(content: Data(bytes), completion: .contentProcessed { [weak self] error in
                guard let self, self.connection === c else { return }
                self.sendQueue.markSent()
                if error != nil {
                    self.dropConnection()
                    return
                }
                if isFrame { self.framesSent += 1 }
                self.pump()
            })
        }
    }

    // MARK: endpoint helpers

    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    private static func describe(_ e: NWEndpoint) -> String {
        switch e {
        case .hostPort(let host, let port): return "\(host):\(port)"
        default: return "\(e)"
        }
    }

    private static func isLoopback(_ e: NWEndpoint) -> Bool {
        guard case .hostPort(let host, _) = e else { return false }
        switch host {
        case .ipv4(let a): return a.isLoopback
        case .ipv6(let a): return a.isLoopback
        case .name(let n, _): return n == "localhost"
        @unknown default: return false
        }
    }
}

/// IPv4 address of the Wi-Fi interface (en0), shown in the UI as the manual-connect fallback.
func wifiIPv4Address() -> String? {
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
    defer { freeifaddrs(ifaddr) }
    for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
        let ifa = ptr.pointee
        guard let addr = ifa.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET), String(cString: ifa.ifa_name) == "en0"
        else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
            return String(cString: host)
        }
    }
    return nil
}
