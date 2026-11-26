import XCTest
@testable import CaptureCore

final class ClientGateTests: XCTestCase {
    func testFirstConnectionIsAccepted() {
        var g = ClientGate()
        let e = g.retireListeners()
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 0), .accept)
        XCTAssertEqual(g.rejectedCount, 0)
    }

    func testNewConnectionCannotReplaceActiveClient() {
        var g = ClientGate(silenceTimeout: 3)
        let e = g.retireListeners()
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 0), .accept)
        g.heard(now: 1)
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 2), .reject)
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 3.5), .reject)  // 2.5 s since last heard: still alive
        XCTAssertEqual(g.rejectedCount, 2)
    }

    func testSilentClientIsReplaced() {
        var g = ClientGate(silenceTimeout: 3)
        let e = g.retireListeners()
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 0), .accept)
        g.heard(now: 1)
        XCTAssertFalse(g.isSilent(now: 4))
        XCTAssertTrue(g.isSilent(now: 4.01))
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 4.5), .replace)
        XCTAssertEqual(g.rejectedCount, 0)
        // The replacement is now the active one.
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 5), .reject)
    }

    func testClientThatNeverSpeaksIsReplacedAfterTimeout() {
        var g = ClientGate(silenceTimeout: 3)
        let e = g.retireListeners()
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 10), .accept)
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 12), .reject)
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 13.5), .replace)
    }

    func testEndedClientFreesTheSlot() {
        var g = ClientGate()
        let e = g.retireListeners()
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 0), .accept)
        g.clientEnded()
        XCTAssertFalse(g.isSilent(now: 100))
        XCTAssertEqual(g.decide(listenerEpoch: e, now: 1), .accept)
    }

    func testConnectionFromCancelledListenerIsIgnored() {
        var g = ClientGate()
        let old = g.retireListeners()
        let new = g.retireListeners()  // Wi-Fi switched: listener replaced
        XCTAssertNotEqual(old, new)
        XCTAssertEqual(g.decide(listenerEpoch: old, now: 0), .ignore)
        XCTAssertEqual(g.rejectedCount, 0)
        XCTAssertEqual(g.decide(listenerEpoch: new, now: 0), .accept)
    }
}

final class ClientLossPolicyTests: XCTestCase {
    func testClientStartedCaptureStopsAfterGrace() {
        var p = ClientLossPolicy(grace: 2)
        p.captureStarted(by: .client)
        p.clientLost(now: 10)
        XCTAssertFalse(p.shouldStopCapture(now: 11.9))
        XCTAssertTrue(p.shouldStopCapture(now: 12))
    }

    func testReconnectWithinGraceKeepsCapturing() {
        var p = ClientLossPolicy(grace: 2)
        p.captureStarted(by: .client)
        p.clientLost(now: 10)
        p.clientConnected()
        XCTAssertFalse(p.shouldStopCapture(now: 20))
    }

    func testUiStartedCaptureSurvivesClientLoss() {
        var p = ClientLossPolicy(grace: 2)
        p.captureStarted(by: .ui)
        p.clientLost(now: 10)
        XCTAssertFalse(p.shouldStopCapture(now: 100))
    }

    func testUiTakesOwnershipFromClientButNotTheOtherWayRound() {
        var p = ClientLossPolicy(grace: 2)
        p.captureStarted(by: .client)
        p.captureStarted(by: .ui)
        XCTAssertEqual(p.owner, .ui)
        p.captureStarted(by: .client)  // a later Mac `start` does not steal it back
        XCTAssertEqual(p.owner, .ui)
    }

    func testStoppedCaptureNeverAsksToStop() {
        var p = ClientLossPolicy(grace: 2)
        p.captureStarted(by: .client)
        p.clientLost(now: 0)
        p.captureStopped()
        XCTAssertNil(p.owner)
        XCTAssertFalse(p.shouldStopCapture(now: 50))
    }

    func testLossWithoutCaptureIsIgnored() {
        var p = ClientLossPolicy(grace: 2)
        p.clientLost(now: 0)
        p.captureStarted(by: .client)  // started later by a new client: the old loss must not count
        XCTAssertFalse(p.shouldStopCapture(now: 50))
    }
}
