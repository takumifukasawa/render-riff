/// Picks which source frames (ARKit, 60 fps) to send for a target fps.
/// A frame is sent when at least 90% of the target interval has passed since the last sent one,
/// so 60 -> 30 sends exactly every other frame even with timestamp jitter.
public struct FrameThrottle: Sendable {
    public var fps: Double
    private var last: Double?

    public init(fps: Double) {
        self.fps = fps
    }

    public mutating func shouldSend(timestamp: Double) -> Bool {
        if let last, timestamp - last < 0.9 / fps { return false }
        last = timestamp
        return true
    }

    public mutating func reset() {
        last = nil
    }
}
