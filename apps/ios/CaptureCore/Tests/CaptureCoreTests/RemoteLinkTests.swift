import CaptureCore
import Foundation
import XCTest

/// F5-5a: routing of the remote kinds between the link and the WebView (docs/plans/active/f5-iphone-control.md).
final class RemoteLinkTests: XCTestCase {
    // MARK: WebView -> Mac

    func testRemoteOpenFromWebViewIsSentAndRemembered() throws {
        var r = RemoteLink()
        XCTAssertFalse(r.open)
        XCTAssertEqual(try r.outgoing(["kind": "remoteOpen", "open": true]), .remoteOpen(open: true))
        XCTAssertTrue(r.open)
        XCTAssertEqual(try r.outgoing(["kind": "remoteOpen", "open": false]), .remoteOpen(open: false))
        XCTAssertFalse(r.open)
    }

    func testRemoteInputFromWebViewDecodes() throws {
        var r = RemoteLink()
        let m = try r.outgoing([
            "kind": "remoteInput", "rev": 3, "seq": 7, "t": 1_700_000_000_123.5,
            "writes": [["id": "a.b", "n": 0.25]], "press": ["p.reset"],
            "action": ["op": "preset.recall", "name": "Intro"],
        ])
        XCTAssertEqual(m, .remoteInput(RemoteInput(
            rev: 3, seq: 7, t: 1_700_000_000_123.5, writes: [RemoteWrite(id: "a.b", n: 0.25)], press: ["p.reset"],
            action: RemoteAction(op: "preset.recall", name: "Intro"))))
    }

    /// What Capacitor hands over is Foundation-typed (NSNumber for both numbers and booleans).
    func testFoundationTypedPayloadDecodes() throws {
        let data = Data(#"{"kind":"remoteInput","rev":1,"seq":1,"t":5,"writes":[{"id":"x","n":1}],"press":[]}"#.utf8)
        let obj = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        var r = RemoteLink()
        XCTAssertEqual(try r.outgoing(obj), .remoteInput(RemoteInput(rev: 1, seq: 1, t: 5, writes: [RemoteWrite(id: "x", n: 1)], press: [])))
        let open = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(#"{"kind":"remoteOpen","open":true}"#.utf8)) as? [String: Any])
        XCTAssertEqual(try r.outgoing(open), .remoteOpen(open: true))
    }

    func testNumberIsNotABoolean() {
        var r = RemoteLink()
        let one = NSNumber(value: 1)
        XCTAssertThrowsError(try r.outgoing(["kind": "remoteOpen", "open": one]))
        XCTAssertFalse(r.open)
    }

    func testMacToDeviceKindsAndOthersAreRefused() {
        var r = RemoteLink()
        for kind in ["remoteSurface", "remoteValues", "start", "config", "nope"] {
            XCTAssertThrowsError(try r.outgoing(["kind": kind])) { e in
                XCTAssertEqual(e as? RemoteLinkError, .kindNotAllowed(kind))
            }
        }
        XCTAssertThrowsError(try r.outgoing(["open": true])) { e in
            XCTAssertEqual(e as? RemoteLinkError, .kindNotAllowed(""))
        }
    }

    func testMalformedInputIsRefused() {
        var r = RemoteLink()
        XCTAssertThrowsError(try r.outgoing(["kind": "remoteInput", "rev": 1, "seq": 1, "t": 0, "writes": "x", "press": []]))
        XCTAssertThrowsError(try r.outgoing(["kind": "remoteInput", "rev": 1, "seq": 1, "t": Double.nan, "writes": [], "press": []]))
        XCTAssertThrowsError(try r.outgoing(["kind": "remoteInput", "rev": 1, "seq": 1, "t": 0, "writes": [["id": "x", "n": Date()]], "press": []]))
    }

    func testOversizedInputIsRefused() {
        var r = RemoteLink()
        let press = Array(repeating: String(repeating: "p", count: 100), count: 700)  // ~70 KiB > 64 KiB
        XCTAssertThrowsError(try r.outgoing(["kind": "remoteInput", "rev": 1, "seq": 1, "t": 0, "writes": [], "press": press])) { e in
            guard case .tooLarge = e as? RemoteLinkError else { return XCTFail("\(e)") }
        }
    }

    // MARK: connect / disconnect

    func testConnectResendsOpenOnlyWhileOpen() throws {
        var r = RemoteLink()
        XCTAssertEqual(r.onConnect(), [])
        _ = try r.outgoing(["kind": "remoteOpen", "open": true])
        XCTAssertEqual(r.onConnect(), [.remoteOpen(open: true)])
        _ = try r.outgoing(["kind": "remoteOpen", "open": false])
        XCTAssertEqual(r.onConnect(), [])
    }

    func testConnectionEventPayload() {
        var r = RemoteLink()
        let up = r.connectionEvent(connected: true, link: "usb")
        XCTAssertEqual(up["connected"] as? Bool, true)
        XCTAssertEqual(up["link"] as? String, "usb")
        XCTAssertEqual(up["remoteOpen"] as? Bool, false)
        _ = try? r.outgoing(["kind": "remoteOpen", "open": true])
        let down = r.connectionEvent(connected: false, link: nil)
        XCTAssertEqual(down["connected"] as? Bool, false)
        XCTAssertNil(down["link"])
        XCTAssertEqual(down["remoteOpen"] as? Bool, true)
    }

    // MARK: Mac -> WebView

    func testSurfaceAndValuesBecomeWebViewEvents() throws {
        let surface = RemoteSurface(
            rev: 2, part: 0, parts: 1,
            pages: [RemotePage(name: "P", controls: [RemoteControl(type: "fader", params: ["a"], disabled: nil)])],
            params: [RemoteParamInfo(id: "a", label: "A", type: "float", min: 0, max: 2, n: 0.5, held: true)],
            presets: ["One"])
        let s = try XCTUnwrap(RemoteLink.webEvent(for: .remoteSurface(surface)))
        XCTAssertEqual(s.name, "remoteSurface")
        XCTAssertEqual(s.data["kind"] as? String, "remoteSurface")
        XCTAssertEqual(s.data["rev"] as? Double, 2)
        let params = try XCTUnwrap(s.data["params"] as? [[String: Any]])
        XCTAssertEqual(params.first?["held"] as? Bool, true)
        XCTAssertEqual(params.first?["max"] as? Double, 2)
        XCTAssertNil(params.first?["options"])
        // The payload is plain JSON (Capacitor serializes it).
        XCTAssertTrue(JSONSerialization.isValidJSONObject(s.data))

        let v = try XCTUnwrap(RemoteLink.webEvent(for: .remoteValues(RemoteValues(rev: 2, seq: 9, values: [RemoteValue(id: "a", n: 1, held: false)]))))
        XCTAssertEqual(v.name, "remoteValues")
        XCTAssertEqual(v.data["kind"] as? String, "remoteValues")
        XCTAssertEqual(v.data["seq"] as? Double, 9)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(v.data))
    }

    func testOtherKindsAreNotWebViewEvents() {
        for m: ControlMessage in [.ping(t0: 1), .start, .stop, .remoteOpen(open: true),
                                  .remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: [], press: []))] {
            XCTAssertNil(RemoteLink.webEvent(for: m))
        }
    }

    // MARK: send-queue coalescing

    func testStatusCoalescesInPlace() {
        XCTAssertEqual(ControlCoalescing.of(.status(StreamStatus(
            state: "idle", fps: 0, framesSent: 0, framesDropped: 0, personMaskSupported: false))),
            ControlCoalescing(key: "status", moveToEnd: false))
    }

    func testWritesOnlyInputCoalescesPerIdSet() {
        let a = ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: [RemoteWrite(id: "x", n: 0), RemoteWrite(id: "y", n: 0)], press: [])))
        let b = ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 2, t: 0, writes: [RemoteWrite(id: "y", n: 1), RemoteWrite(id: "x", n: 1)], press: [])))
        let c = ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 3, t: 0, writes: [RemoteWrite(id: "x", n: 1)], press: [])))
        XCTAssertNotNil(a)
        XCTAssertEqual(a, b)  // same ids, any order: the newer one replaces the waiting one
        XCTAssertNotEqual(a?.key, c?.key)  // a different id set must not drop x+y's latest values
        XCTAssertEqual(a?.moveToEnd, true)  // keeps seq order on the wire
    }

    func testInputsWithPressOrActionOrNothingNeverCoalesce() {
        let w = [RemoteWrite(id: "x", n: 0)]
        XCTAssertNil(ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: w, press: ["p"]))))
        XCTAssertNil(ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: w, press: [], action: RemoteAction(op: "timeline.play")))))
        XCTAssertNil(ControlCoalescing.of(.remoteInput(RemoteInput(rev: 1, seq: 1, t: 0, writes: [], press: []))))
        XCTAssertNil(ControlCoalescing.of(.remoteOpen(open: true)))
        XCTAssertNil(ControlCoalescing.of(.pong(t0: 0, t1: 0, t2: 0)))
    }
}
