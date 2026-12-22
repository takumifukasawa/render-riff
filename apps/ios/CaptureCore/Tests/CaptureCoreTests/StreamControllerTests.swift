import XCTest
@testable import CaptureCore

final class StreamControllerTests: XCTestCase {
    func testPingAnswersPongWithReceiveAndSendTimes() {
        var c = StreamController()
        let actions = c.handle(.ping(t0: 100), receivedAtMs: 5000, nowMs: { 5001.5 })
        XCTAssertEqual(actions, [.send(.pong(t0: 100, t1: 5000, t2: 5001.5))])
    }

    func testClockResponder() {
        XCTAssertEqual(ClockResponder.pong(t0: 1, t1: 2, t2: 3), .pong(t0: 1, t1: 2, t2: 3))
    }

    func testStartStop() {
        var c = StreamController()
        XCTAssertEqual(c.handle(.start, receivedAtMs: 0, nowMs: { 0 }), [.startCapture])
        XCTAssertEqual(c.handle(.stop, receivedAtMs: 0, nowMs: { 0 }), [.stopCapture])
    }

    func testConfigIsClampedAndApplied() {
        var c = StreamController()
        let cfg = StreamConfig(rgb: .init(width: 641, height: 481, quality: 3), fps: 200, depthEncoding: "f32", personMask: false)
        let actions = c.handle(.config(cfg), receivedAtMs: 0, nowMs: { 0 })
        let expected = StreamSettings(rgbWidth: 640, rgbHeight: 480, jpegQuality: 1, fps: 60, personMask: false)
        XCTAssertEqual(actions, [.applySettings(expected)])
        XCTAssertEqual(c.settings, expected)
    }

    func testUnsupportedDepthEncodingIsAnErrorButOtherFieldsApply() {
        var c = StreamController()
        let cfg = StreamConfig(rgb: .init(width: 960, height: 720, quality: 0.5), fps: 15, depthEncoding: "u16mm-zstd", personMask: true)
        let actions = c.handle(.config(cfg), receivedAtMs: 0, nowMs: { 0 })
        XCTAssertEqual(actions.count, 2)
        XCTAssertEqual(actions[0], .applySettings(StreamSettings(rgbWidth: 960, rgbHeight: 720, jpegQuality: 0.5, fps: 15, personMask: true)))
        guard case .send(.error(let code, _)) = actions[1] else { return XCTFail("expected error") }
        XCTAssertEqual(code, "unsupported-depth-encoding")
    }

    func testDefaults() {
        XCTAssertEqual(StreamSettings.defaults, StreamSettings(rgbWidth: 960, rgbHeight: 720, jpegQuality: 0.7, fps: 30, personMask: true))
        XCTAssertEqual(StreamPort.tcp, 47800)
        XCTAssertEqual(StreamPort.bonjourType, "_renderriff._tcp")
    }

    func testDeviceSentMessagesAreIgnored() {
        var c = StreamController()
        XCTAssertEqual(c.handle(.pong(t0: 1, t1: 2, t2: 3), receivedAtMs: 0, nowMs: { 0 }), [])
    }

    /// Remote kinds (F5) are not capture control: the plugin routes them to the WebView (F5-5a).
    func testRemoteMessagesAreNotCaptureActions() {
        var c = StreamController()
        let ms: [ControlMessage] = [
            .remoteOpen(open: true),
            .remoteSurface(RemoteSurface(rev: 1, part: 0, parts: 1, pages: [], params: [], presets: [])),
            .remoteValues(RemoteValues(rev: 1, seq: 0, values: [])),
            .remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: [], press: [])),
        ]
        for m in ms { XCTAssertEqual(c.handle(m, receivedAtMs: 0, nowMs: { 0 }), []) }
    }
}
