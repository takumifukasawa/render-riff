import XCTest
@testable import CaptureCore

final class FpsCounterTests: XCTestCase {
    func testEmptyCounterReportsZero() {
        XCTAssertEqual(FpsCounter().fps, 0)
    }

    func testSteady30FpsIsReported() {
        var counter = FpsCounter(window: 1.0)
        for i in 0..<31 { counter.record(timestamp: Double(i) / 30.0) }
        XCTAssertEqual(counter.fps, 30, accuracy: 0.5)
    }

    func testOldSamplesLeaveTheWindow() {
        var counter = FpsCounter(window: 1.0)
        for i in 0..<10 { counter.record(timestamp: Double(i) * 0.1) }
        counter.record(timestamp: 100.0)
        XCTAssertEqual(counter.fps, 0)  // a single sample in the window has no interval
    }
}
