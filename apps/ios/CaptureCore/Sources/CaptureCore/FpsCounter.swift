/// Frames-per-second over a sliding time window. Timestamps are seconds on any monotonic clock.
public struct FpsCounter {
    private let window: Double
    private var samples: [Double] = []

    public init(window: Double = 1.0) {
        self.window = window
    }

    public mutating func record(timestamp: Double) {
        samples.append(timestamp)
        samples.removeAll { $0 < timestamp - window }
    }

    /// Drops all samples so `fps` reads 0 (call when capture stops; otherwise the last value lingers).
    public mutating func reset() {
        samples.removeAll(keepingCapacity: true)
    }

    /// (n - 1) intervals over the span they cover; 0 until two samples are in the window.
    public var fps: Double {
        guard let first = samples.first, let last = samples.last, samples.count >= 2, last > first
        else { return 0 }
        return Double(samples.count - 1) / (last - first)
    }
}
