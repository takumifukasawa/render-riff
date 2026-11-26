import Foundation

/// What to do with a freshly accepted TCP connection (`ClientGate.decide`).
public enum AcceptDecision: Equatable, Sendable {
    /// No client yet: take it.
    case accept
    /// The current client has been silent past the timeout: drop it, take this one.
    case replace
    /// A live client is active: close the newcomer.
    case reject
    /// It came from a listener that has since been cancelled (Wi-Fi switched off): close it, do not count it.
    case ignore
}

/// Single-client admission policy (review conc#2 / sec#7). A new connection must not displace a working client:
/// anything on the phone can reach loopback, so "newest wins" would let it hijack the stream. The incumbent is only
/// replaced when it has sent nothing (no ping, no ack) for `silenceTimeout` seconds. All times are monotonic seconds
/// supplied by the caller (`ProcessInfo.systemUptime`).
public struct ClientGate: Sendable {
    public static let defaultSilenceTimeout = 3.0

    public var silenceTimeout: Double
    public private(set) var rejectedCount = 0
    public private(set) var listenerEpoch = 0
    private var hasClient = false
    private var lastHeard = 0.0

    public init(silenceTimeout: Double = ClientGate.defaultSilenceTimeout) {
        self.silenceTimeout = silenceTimeout
    }

    /// A new listener is about to start (or the old one is cancelled): connections tagged with an older epoch are
    /// ignored from now on. Returns the epoch to tag the new listener's connections with.
    @discardableResult
    public mutating func retireListeners() -> Int {
        listenerEpoch += 1
        return listenerEpoch
    }

    public mutating func decide(listenerEpoch epoch: Int, now: Double) -> AcceptDecision {
        guard epoch == listenerEpoch else { return .ignore }
        if hasClient {
            guard isSilent(now: now) else {
                rejectedCount += 1
                return .reject
            }
            lastHeard = now
            return .replace
        }
        hasClient = true
        lastHeard = now
        return .accept
    }

    /// The current client sent something.
    public mutating func heard(now: Double) {
        if hasClient { lastHeard = now }
    }

    /// The current client is gone.
    public mutating func clientEnded() {
        hasClient = false
    }

    public func isSilent(now: Double) -> Bool {
        hasClient && now - lastHeard > silenceTimeout
    }
}

public enum CaptureOwner: Equatable, Sendable {
    /// Started from the phone UI: survives the Mac going away.
    case ui
    /// Started by the connected Mac's `start`: stops when the Mac is gone.
    case client
}

/// When the client disappears, who keeps capture running (review conc#3). A capture the Mac started is stopped after
/// `grace` seconds without a client (a reconnect inside the grace period keeps it); one the user started on the phone
/// is left alone. Polled from the status tick with monotonic seconds.
public struct ClientLossPolicy: Sendable {
    public var grace: Double
    public private(set) var owner: CaptureOwner?
    private var lostAt: Double?

    public init(grace: Double = 2) {
        self.grace = grace
    }

    /// `ui` takes ownership from `client`, never the other way round.
    public mutating func captureStarted(by who: CaptureOwner) {
        if who == .ui || owner == nil { owner = who }
        lostAt = nil
    }

    public mutating func captureStopped() {
        owner = nil
        lostAt = nil
    }

    public mutating func clientConnected() {
        lostAt = nil
    }

    public mutating func clientLost(now: Double) {
        if owner != nil, lostAt == nil { lostAt = now }
    }

    public func shouldStopCapture(now: Double) -> Bool {
        guard owner == .client, let lostAt else { return false }
        return now - lostAt >= grace
    }
}
