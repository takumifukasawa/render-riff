/// Bounded outgoing queue for one connection.
/// - Control messages are never dropped and go out before frames.
/// - Frames: at most `maxPendingFrames` wait; when full, the oldest waiting frame is dropped (latest wins).
/// - At most `maxInFlight` messages are handed to the socket without a completion.
public struct SendQueue<Item> {
    public let maxPendingFrames: Int
    public let maxInFlight: Int
    private var control: [Item] = []
    private var frames: [Item] = []
    public private(set) var inFlight = 0
    public private(set) var framesDropped = 0

    public init(maxPendingFrames: Int = 2, maxInFlight: Int = 1) {
        precondition(maxPendingFrames >= 1 && maxInFlight >= 1)
        self.maxPendingFrames = maxPendingFrames
        self.maxInFlight = maxInFlight
    }

    public var pendingFrames: Int { frames.count }
    public var pendingControl: Int { control.count }
    /// Waiting messages (not counting in-flight ones).
    public var depth: Int { frames.count + control.count }

    public mutating func enqueueControl(_ item: Item) {
        control.append(item)
    }

    public mutating func enqueueFrame(_ item: Item) {
        if frames.count >= maxPendingFrames {
            frames.removeFirst()
            framesDropped += 1
        }
        frames.append(item)
    }

    /// Next message to write, or nil when nothing waits or the in-flight limit is reached.
    public mutating func next() -> Item? {
        guard inFlight < maxInFlight else { return nil }
        let item: Item
        if !control.isEmpty { item = control.removeFirst() } else if !frames.isEmpty { item = frames.removeFirst() } else { return nil }
        inFlight += 1
        return item
    }

    /// The socket finished with one in-flight message.
    public mutating func markSent() {
        if inFlight > 0 { inFlight -= 1 }
    }

    /// Drop waiting frames (counted as dropped); control messages and in-flight writes are kept.
    /// Use on stop / settings change / capture failure so no stale frame goes out afterwards.
    public mutating func discardPendingFrames() {
        framesDropped += frames.count
        frames.removeAll()
    }

    /// Connection gone: forget waiting and in-flight messages (counters are kept).
    public mutating func reset() {
        control.removeAll()
        frames.removeAll()
        inFlight = 0
    }
}
