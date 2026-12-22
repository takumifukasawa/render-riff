import XCTest
@testable import CaptureCore

final class SendQueueTests: XCTestCase {
    func testLatestFrameWinsWhenFull() {
        var q = SendQueue<String>(maxPendingFrames: 2, maxInFlight: 1)
        q.enqueueFrame("f1"); q.enqueueFrame("f2"); q.enqueueFrame("f3")
        XCTAssertEqual(q.framesDropped, 1)
        XCTAssertEqual(q.pendingFrames, 2)
        XCTAssertEqual(q.next(), "f2")
        q.markSent()
        XCTAssertEqual(q.next(), "f3")
    }

    func testControlIsNeverDroppedAndGoesFirst() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 1)
        q.enqueueFrame("f1")
        for i in 0..<50 { q.enqueueControl("c\(i)") }
        q.enqueueFrame("f2")
        XCTAssertEqual(q.framesDropped, 1)
        var out: [String] = []
        while let m = q.next() { out.append(m); q.markSent() }
        XCTAssertEqual(out, (0..<50).map { "c\($0)" } + ["f2"])
        XCTAssertEqual(q.depth, 0)
    }

    func testInFlightLimit() {
        var q = SendQueue<String>(maxPendingFrames: 4, maxInFlight: 1)
        q.enqueueFrame("f1"); q.enqueueFrame("f2")
        XCTAssertEqual(q.next(), "f1")
        XCTAssertNil(q.next())  // one in flight
        XCTAssertEqual(q.inFlight, 1)
        q.markSent()
        XCTAssertEqual(q.next(), "f2")
    }

    func testResetDropsPendingFramesKeepsCounters() {
        var q = SendQueue<String>(maxPendingFrames: 4, maxInFlight: 2)
        q.enqueueFrame("f1"); q.enqueueControl("c"); _ = q.next()
        q.reset()
        XCTAssertEqual(q.depth, 0)
        XCTAssertEqual(q.inFlight, 0)
        XCTAssertNil(q.next())
    }

    func testDiscardPendingFramesKeepsControlAndCountsDrops() {
        var q = SendQueue<String>(maxPendingFrames: 2, maxInFlight: 1)
        q.enqueueFrame("f1"); q.enqueueControl("c1"); q.enqueueFrame("f2"); q.enqueueControl("c2")
        q.discardPendingFrames()
        XCTAssertEqual(q.pendingFrames, 0)
        XCTAssertEqual(q.framesDropped, 2)
        var out: [String] = []
        while let m = q.next() { out.append(m); q.markSent() }
        XCTAssertEqual(out, ["c1", "c2"])
    }

    func testDiscardDoesNotTouchInFlight() {
        var q = SendQueue<String>(maxPendingFrames: 2, maxInFlight: 1)
        q.enqueueFrame("f1"); q.enqueueFrame("f2")
        XCTAssertEqual(q.next(), "f1")
        q.discardPendingFrames()
        XCTAssertEqual(q.inFlight, 1)
        XCTAssertEqual(q.framesDropped, 1)
        q.markSent()
        XCTAssertNil(q.next())
    }

    func testStatusMessagesCoalesceToTheLatest() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 1)
        for i in 0..<1000 { q.enqueueControl("status\(i)", coalesceKey: "status") }
        XCTAssertEqual(q.pendingControl, 1)
        XCTAssertEqual(q.next(), "status999")
    }

    /// `moveToEnd` (remote writes): the newer message replaces the waiting one and goes behind everything queued since,
    /// so `seq` stays in order on the wire.
    func testCoalescingMoveToEndKeepsOrder() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 8)
        q.enqueueControl("x1", coalesceKey: "w:x", moveToEnd: true)
        q.enqueueControl("press")
        q.enqueueControl("x2", coalesceKey: "w:x", moveToEnd: true)
        XCTAssertEqual(q.pendingControl, 2)
        var out: [String] = []
        while let m = q.next() { out.append(m) }
        XCTAssertEqual(out, ["press", "x2"])
    }

    func testCoalescingKeepsOtherControlMessages() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 8)
        q.enqueueControl("s1", coalesceKey: "status")
        q.enqueueControl("pong")
        q.enqueueControl("s2", coalesceKey: "status")
        XCTAssertEqual(q.pendingControl, 2)
        var out: [String] = []
        while let m = q.next() { out.append(m) }
        XCTAssertEqual(out, ["s2", "pong"])  // latest status replaces the old slot's content
    }

    func testControlQueueIsBounded() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 1, maxPendingControl: 4)
        for i in 0..<10 { q.enqueueControl("c\(i)") }
        XCTAssertEqual(q.pendingControl, 4)
        XCTAssertEqual(q.controlDropped, 6)
        XCTAssertEqual(q.next(), "c6")  // oldest dropped first
    }

    func testBoundDropsStatusBeforeOtherControl() {
        var q = SendQueue<String>(maxPendingFrames: 1, maxInFlight: 8, maxPendingControl: 2)
        q.enqueueControl("s", coalesceKey: "status")
        q.enqueueControl("pong1")
        q.enqueueControl("pong2")
        var out: [String] = []
        while let m = q.next() { out.append(m) }
        XCTAssertEqual(out, ["pong1", "pong2"])
    }
}
