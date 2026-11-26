/// One ping/pong exchange (ms). t0/t3: local clock at ping send / pong receive;
/// t1/t2: remote clock at ping receive / pong send.
public struct ClockSample: Equatable, Sendable {
    public var t0, t1, t2, t3: Double
    public init(t0: Double, t1: Double, t2: Double, t3: Double) {
        self.t0 = t0; self.t1 = t1; self.t2 = t2; self.t3 = t3
    }
}

public struct ClockEstimate: Equatable, Sendable {
    /// remote - local, ms.
    public var offset: Double
    public var rtt: Double
    public var samples: Int
}

/// NTP-style: offset = ((t1 - t0) + (t2 - t3)) / 2, rtt = (t3 - t0) - (t2 - t1); picks the
/// smallest-rtt sample, ignores impossible samples. Mirrors TS `estimateClockOffset`.
public func estimateClockOffset(_ samples: [ClockSample]) -> ClockEstimate? {
    var best: (offset: Double, rtt: Double)?
    var n = 0
    for s in samples {
        guard s.t3 >= s.t0, s.t2 >= s.t1 else { continue }
        let rtt = (s.t3 - s.t0) - (s.t2 - s.t1)
        guard rtt >= 0 else { continue }
        n += 1
        if best == nil || rtt < best!.rtt { best = (((s.t1 - s.t0) + (s.t2 - s.t3)) / 2, rtt) }
    }
    return best.map { ClockEstimate(offset: $0.offset, rtt: $0.rtt, samples: n) }
}
