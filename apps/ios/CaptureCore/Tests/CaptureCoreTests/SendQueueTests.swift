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
        for i in 0..<100 { q.enqueueControl("c\(i)") }
        q.enqueueFrame("f2")
        XCTAssertEqual(q.framesDropped, 1)
        var out: [String] = []
        while let m = q.next() { out.append(m); q.markSent() }
        XCTAssertEqual(out, (0..<100).map { "c\($0)" } + ["f2"])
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
}
