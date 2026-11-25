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
}
