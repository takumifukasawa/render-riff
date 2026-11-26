import XCTest
@testable import CaptureCore

final class FrameThrottleTests: XCTestCase {
    func sentIndices(fps: Double, sourceFps: Double = 60, count: Int = 12) -> [Int] {
        var t = FrameThrottle(fps: fps)
        return (0..<count).filter { t.shouldSend(timestamp: 1000 + Double($0) / sourceFps) }
    }

    func test30FromSixtySendsEveryOtherFrame() {
        XCTAssertEqual(sentIndices(fps: 30), [0, 2, 4, 6, 8, 10])
    }

    func test60SendsAll() {
        XCTAssertEqual(sentIndices(fps: 60), Array(0..<12))
    }

    func test20SendsEveryThird() {
        XCTAssertEqual(sentIndices(fps: 20), [0, 3, 6, 9])
    }

    func testJitterDoesNotHalveTheRate() {
        var t = FrameThrottle(fps: 30)
        let ts = [0.0, 0.0167, 0.0331, 0.0500, 0.0664, 0.0834]
        XCTAssertEqual(ts.filter { t.shouldSend(timestamp: $0) }.count, 3)
    }

    func testResetStartsOver() {
        var t = FrameThrottle(fps: 30)
        XCTAssertTrue(t.shouldSend(timestamp: 5))
        t.reset()
        XCTAssertTrue(t.shouldSend(timestamp: 5.001))
    }
}
