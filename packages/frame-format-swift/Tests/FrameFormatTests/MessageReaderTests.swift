import XCTest
@testable import FrameFormat

final class MessageReaderTests: XCTestCase {
    let a = try! encodeMessage(kind: MessageKind.ping.rawValue, payload: [1, 2, 3])
    let b = try! encodeMessage(kind: MessageKind.frame.rawValue, payload: [])
    let c = try! encodeMessage(kind: 200, payload: [9])
    var all: [UInt8] { a + b + c }
    let expected = [
        RawMessage(kind: 2, payload: [1, 2, 3]), RawMessage(kind: 1, payload: []), RawMessage(kind: 200, payload: [9]),
    ]

    func testHeaderLayout() throws {
        XCTAssertEqual(a, [3, 0, 0, 0, 2, 0, 0, 0, 1, 2, 3])
        XCTAssertEqual(try decodeMessageBytes(a), expected[0])
        XCTAssertThrowsError(try decodeMessageBytes(Array(a.dropLast())))
        XCTAssertThrowsError(try decodeMessageBytes(a + [0]))
    }

    func testCoalescedChunk() throws {
        var r = MessageReader()
        XCTAssertEqual(try r.push(all), expected)
        XCTAssertEqual(r.bufferedBytes, 0)
    }

    func testEverySplitPoint() throws {
        for cut in 1..<all.count {
            var r = MessageReader()
            let out = try r.push(all[0..<cut]) + r.push(all[cut...])
            XCTAssertEqual(out, expected, "cut \(cut)")
        }
    }

    func testByteByByte() throws {
        var r = MessageReader()
        var out: [RawMessage] = []
        for byte in all { out += try r.push([byte]) }
        XCTAssertEqual(out, expected)
    }

    func testRejectsOversizedFromHeaderAndStaysFailed() throws {
        var r = MessageReader(maxPayloadBytes: 16)
        let big = try encodeMessage(kind: 1, payload: [UInt8](repeating: 0, count: 17))
        XCTAssertThrowsError(try r.push(big[0..<8])) { e in
            XCTAssertEqual((e as? FrameFormatError)?.code, .messageTooLarge)
        }
        XCTAssertThrowsError(try r.push([0])) { e in
            XCTAssertEqual((e as? FrameFormatError)?.code, .readerFailed)
        }
        var ok = MessageReader(maxPayloadBytes: 16)
        XCTAssertEqual(try ok.push(encodeMessage(kind: 1, payload: [UInt8](repeating: 0, count: 16))).count, 1)
    }

    func testSkipsOverCapRemoteMessageAndStaysUsable() throws {
        // F5-R1 (conc-8): an over-cap remote message is dropped alone; the stream goes on.
        let big = try encodeMessage(kind: MessageKind.remoteSurface.rawValue, payload: [UInt8](repeating: 7, count: 64 * 1024 + 10))
        let after = try encodeMessage(kind: MessageKind.ping.rawValue, payload: [1, 2, 3])
        let all = big + after
        for step in [1, 7, 4096, all.count] {
            var r = MessageReader()
            var out: [RawMessage] = []
            var i = 0
            while i < all.count {
                out += try r.push(all[i..<min(i + step, all.count)])
                i += step
            }
            XCTAssertEqual(out, [
                RawMessage(kind: MessageKind.remoteSurface.rawValue, payload: [], oversize: 64 * 1024 + 10),
                RawMessage(kind: MessageKind.ping.rawValue, payload: [1, 2, 3]),
            ], "step \(step)")
            XCTAssertEqual(r.bufferedBytes, 0)
        }
    }

    func testFrameMessagesOverAndUnderControlCapPassWholeAroundASkippedRemote() throws {
        // FX-SW: the over-cap skip is for remote kinds only. Frames above and below 64 KiB come out whole,
        // also right after a skipped remote message (the skip bookkeeping must not eat the next frame).
        let bigPayload = (0..<(64 * 1024 + 100)).map { UInt8($0 & 0xFF) }
        let smallPayload = (0..<1000).map { UInt8(($0 * 7) & 0xFF) }
        let bigFrame = try encodeMessage(kind: MessageKind.frame.rawValue, payload: bigPayload)
        let smallFrame = try encodeMessage(kind: MessageKind.frame.rawValue, payload: smallPayload)
        let skipped = try encodeMessage(kind: MessageKind.remoteValues.rawValue, payload: [UInt8](repeating: 3, count: 64 * 1024 + 1))
        let all = bigFrame + smallFrame + skipped + bigFrame + smallFrame
        let expected = [
            RawMessage(kind: 1, payload: bigPayload), RawMessage(kind: 1, payload: smallPayload),
            RawMessage(kind: MessageKind.remoteValues.rawValue, payload: [], oversize: 64 * 1024 + 1),
            RawMessage(kind: 1, payload: bigPayload), RawMessage(kind: 1, payload: smallPayload),
        ]
        for step in [1, 13, 4096, 70000, all.count] {
            var r = MessageReader()
            var out: [RawMessage] = []
            var i = 0
            while i < all.count {
                out += try r.push(all[i..<min(i + step, all.count)])
                i += step
            }
            XCTAssertEqual(out, expected, "step \(step)")
            XCTAssertEqual(r.bufferedBytes, 0, "step \(step)")
        }
    }

    func testControlMessagesCappedAt64KiBWhileFramesKeepLargeCap() throws {
        func header(_ kind: MessageKind, _ len: Int) -> [UInt8] {
            var h: [UInt8] = []
            appendU32LE(&h, UInt32(len))
            return h + [kind.rawValue, 0, 0, 0]
        }
        // Every known kind but frame, including the F5 remote kinds 9...12.
        let controls = MessageKind.allCases.filter { $0 != .frame }
        XCTAssertEqual(controls.map(\.rawValue), Array(2...12))
        for kind in controls {
            if kind.rawValue < MessageKind.remoteOpen.rawValue {
                var r = MessageReader()
                XCTAssertThrowsError(try r.push(header(kind, 64 * 1024 + 1))) {
                    XCTAssertEqual(($0 as? FrameFormatError)?.code, .messageTooLarge)
                }
            }
            XCTAssertThrowsError(try decodeMessageBytes(header(kind, 64 * 1024 + 1))) {
                XCTAssertEqual(($0 as? FrameFormatError)?.code, .messageTooLarge)
            }
        }
        var f = MessageReader()
        XCTAssertEqual(try f.push(header(.frame, 64 * 1024 + 1)), [])
        var s = MessageReader()
        XCTAssertEqual(try s.push(header(.status, 64 * 1024)), [])
        // An unknown kind from a newer peer keeps the large cap (it is skipped, not rejected).
        var u = MessageReader()
        var unknown: [UInt8] = []
        appendU32LE(&unknown, UInt32(64 * 1024 + 1))
        XCTAssertEqual(try u.push(unknown + [200, 0, 0, 0]), [])
    }
}
