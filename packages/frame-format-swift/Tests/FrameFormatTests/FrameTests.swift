import XCTest
@testable import FrameFormat

final class FrameTests: XCTestCase {
    let meta = FrameMetaInput(
        frameId: 7, timestamps: FrameTimestamps(arkit: 1234.5, sentAt: 1764000000000.25),
        intrinsics: Intrinsics(fx: 10, fy: 11, cx: 4, cy: 3, referenceWidth: 8, referenceHeight: 6),
        cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.5, -2, 1], trackingState: "normal")
    let depth: [Float] = [0.5, 1, 1.5, 2, 0.25, 0.75, 1.25, 1.75, 3, 3.5, 4, 0]

    func sections() -> [SectionInput] {
        [
            SectionInput(name: "rgb", format: "jpeg", width: 8, height: 6, data: [0xFF, 0xD8, 0xFF, 0xD9]),
            .f32(name: "depth", width: 4, height: 3, values: depth),
            SectionInput(name: "confidence", format: "u8", width: 4, height: 3, data: [0, 1, 2, 2, 1, 0, 2, 2, 1, 1, 0, 2]),
        ]
    }

    func testRoundTrip() throws {
        let f = try decodeFramePayload(encodeFramePayload(meta: meta, sections: sections()))
        XCTAssertEqual(f.meta.formatVersion, 1)
        XCTAssertEqual(f.meta.input, meta)
        XCTAssertEqual(try f.section(named: "depth")!.float32Values(), depth)
        XCTAssertNil(f.section(named: "personMask"))
        XCTAssertEqual(f.sections.map { $0.info.offset % 8 }, [0, 0, 0])
    }

    func testOptionalSessionIdRoundTripsAndIsOmittedWhenNil() throws {
        var m = meta
        let plain = try encodeFramePayload(meta: m, sections: sections())
        let plainMeta = String(decoding: plain[16..<(16 + Int(readU32LE(plain, 8)))], as: UTF8.self)
        XCTAssertFalse(plainMeta.contains("sessionId"))
        m.sessionId = "5B1D2C9E-0000-4000-8000-000000000001"
        let payload = try encodeFramePayload(meta: m, sections: sections())
        let text = String(decoding: payload[16..<(16 + Int(readU32LE(payload, 8)))], as: UTF8.self)
        XCTAssertTrue(text.contains("\"sessionId\":\"5B1D2C9E-0000-4000-8000-000000000001\""))
        let f = try decodeFramePayload(payload)
        XCTAssertEqual(f.meta.input.sessionId, m.sessionId)
        XCTAssertNil(try decodeFramePayload(plain).meta.input.sessionId)
    }

    func testOrientationAndDisplayTransformRoundTripAndAreOmittedWhenNil() throws {
        var m = meta
        let plain = try encodeFramePayload(meta: m, sections: sections())
        let plainMeta = String(decoding: plain[16..<(16 + Int(readU32LE(plain, 8)))], as: UTF8.self)
        XCTAssertFalse(plainMeta.contains("orientation"))
        XCTAssertFalse(plainMeta.contains("displayTransform"))
        XCTAssertNil(try decodeFramePayload(plain).meta.input.orientation)
        for o in InterfaceOrientation.allCases {
            m.orientation = o
            m.displayTransform = [0, 1, -1, 0, 1, 0]
            let f = try decodeFramePayload(encodeFramePayload(meta: m, sections: sections()))
            XCTAssertEqual(f.meta.input.orientation, o)
            XCTAssertEqual(f.meta.input.displayTransform, [0, 1, -1, 0, 1, 0])
        }
        m.displayTransform = [1, 0, 0, 1]
        XCTAssertThrowsError(try encodeFramePayload(meta: m, sections: sections()))
        m.displayTransform = [1, 0, 0, 1, .nan, 0]
        XCTAssertThrowsError(try encodeFramePayload(meta: m, sections: sections()))
    }

    func testUnknownOrientationNameIsIgnoredButWrongTypeIsRejected() throws {
        func meta(_ patch: String) throws -> FrameMeta {
            let base = try encodeFramePayload(meta: self.meta, sections: sections())
            let n = Int(readU32LE(base, 8))
            var text = String(decoding: base[16..<(16 + n)], as: UTF8.self)
            text.removeLast()  // closing brace
            return try FrameMeta(json: JSONValue.parse(text + patch + "}"))
        }
        XCTAssertNil(try meta(",\"orientation\":\"faceUp\"").input.orientation)
        XCTAssertThrowsError(try meta(",\"orientation\":3"))
        XCTAssertThrowsError(try meta(",\"displayTransform\":[1,2]"))
    }

    func testPacksStridedRows() throws {
        var padded: [Float] = []
        for y in 0..<3 { padded += depth[(y * 4)..<(y * 4 + 4)] + [-999] }
        var s = sections()
        s[1] = .f32(name: "depth", width: 4, height: 3, values: padded, rowStride: 20)
        s.append(SectionInput(
            name: "personMask", format: "u8", width: 4, height: 3,
            data: [1, 0, 1, 0, 9, 9, 0, 1, 0, 1, 9, 9, 1, 1, 0, 0, 9, 9], rowStride: 6))
        let f = try decodeFramePayload(encodeFramePayload(meta: meta, sections: s))
        XCTAssertEqual(f.section(named: "depth")!.info.rowStride, 16)
        XCTAssertEqual(try f.section(named: "depth")!.float32Values(), depth)
        XCTAssertEqual(Array(f.section(named: "personMask")!.data), [1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0])
    }

    func testUnknownSectionAndMetaKeysAreSkippable() throws {
        var s = sections()
        s.insert(SectionInput(name: "normals", format: "x-future", width: 1, height: 1, data: [5, 6, 7]), at: 2)
        let payload = try encodeFramePayload(meta: meta, sections: s)
        // Rewrite the metadata with an extra key a newer sender might add.
        let metaLen = Int(readU32LE(payload, 8))
        guard case .object(var o) = try JSONValue.parse(payload[16..<(16 + metaLen)]) else { return XCTFail() }
        o["futureKey"] = .object(["a": .number(1)])
        let json = try JSONValue.object(o).canonicalBytes()
        let oldStart = (16 + metaLen + 7) / 8 * 8
        let newStart = (16 + json.count + 7) / 8 * 8
        var rebuilt = Array(payload[0..<8])
        appendU32LE(&rebuilt, UInt32(json.count))
        appendU32LE(&rebuilt, 0)
        rebuilt += json + [UInt8](repeating: 0, count: newStart - 16 - json.count) + payload[oldStart...]
        let f = try decodeFramePayload(rebuilt)
        XCTAssertEqual(f.sections.map(\.info.name), ["rgb", "depth", "normals", "confidence"])
        XCTAssertEqual(Array(f.section(named: "normals")!.data), [5, 6, 7])
        XCTAssertEqual(Array(f.section(named: "confidence")!.data), Array(sections()[2].data))
    }

    func testRejectsInvalidFrames() throws {
        XCTAssertThrowsError(try encodeFramePayload(meta: meta, sections: Array(sections().dropFirst())))
        var m = meta
        m.frameId = 1 << 53
        XCTAssertThrowsError(try encodeFramePayload(meta: m, sections: sections()))
        var s = sections()
        s[1].data.removeLast(4)
        XCTAssertThrowsError(try encodeFramePayload(meta: meta, sections: s))
        let good = try encodeFramePayload(meta: meta, sections: sections())
        var bad = good
        bad[0] = 0x58
        XCTAssertThrowsError(try decodeFramePayload(bad)) { XCTAssertEqual(($0 as? FrameFormatError)?.code, .badMagic) }
        bad = good
        bad[4] = 2
        XCTAssertThrowsError(try decodeFramePayload(bad)) { XCTAssertEqual(($0 as? FrameFormatError)?.code, .unsupportedVersion) }
        XCTAssertThrowsError(try decodeFramePayload(Array(good.dropLast())))
    }

    func testControlRoundTripAndUnknownKind() throws {
        let all: [ControlMessage] = [
            .ping(t0: 1.5), .pong(t0: 1, t1: 2.25, t2: 3.5), .start, .stop,
            .config(StreamConfig(rgb: .init(width: 960, height: 720, quality: 0.7), fps: 30, depthEncoding: "f32", personMask: true)),
            .status(StreamStatus(state: "idle", fps: 0, framesSent: 0, framesDropped: 0, personMaskSupported: false, link: "wifi")),
            .error(code: "x", message: "y"),
        ]
        for m in all {
            guard case .control(let back) = try decodeMessage(decodeMessageBytes(encodeControlMessage(m))) else { return XCTFail() }
            XCTAssertEqual(back, m)
        }
        XCTAssertEqual(try encodeControlPayload(.pong(t0: 1, t1: 2, t2: 3)), Array(#"{"t0":1,"t1":2,"t2":3}"#.utf8))
        guard case .unknown(200, [1]) = try decodeMessage(RawMessage(kind: 200, payload: [1])) else { return XCTFail() }
        XCTAssertThrowsError(try decodeMessage(RawMessage(kind: 3, payload: Array(#"{"t0":1}"#.utf8))))
    }

    func testRemoteRoundTripOmitsAbsentOptionals() throws {
        let all: [ControlMessage] = [
            .remoteOpen(open: false),
            .remoteSurface(RemoteSurface(
                rev: 2, part: 1, parts: 2,
                pages: [RemotePage(name: "P", controls: [
                    RemoteControl(type: "xy", params: ["a.x", "a.y"]),
                    RemoteControl(type: "fader", params: ["b.z"], disabled: "not bindable"),
                ])],
                params: [
                    RemoteParamInfo(id: "a.x", label: "X", type: "float", min: -1, max: 1, n: 0.5, held: true),
                    RemoteParamInfo(id: "a.y", label: "Y", type: "enum", options: ["p", "q"], n: 1, held: false),
                ],
                presets: [])),
            .remoteValues(RemoteValues(rev: 2, seq: 0, values: [RemoteValue(id: "a.x", n: 0.25, held: false)])),
            .remoteInput(RemoteInput(rev: 2, seq: 9, t: 12.5, writes: [RemoteWrite(id: "a.x", n: 1)], press: ["c"],
                                     action: RemoteAction(op: "timeline.stop"))),
        ]
        for m in all {
            guard case .control(let back) = try decodeMessage(decodeMessageBytes(encodeControlMessage(m))) else { return XCTFail() }
            XCTAssertEqual(back, m)
        }
        XCTAssertEqual(
            try encodeControlPayload(.remoteInput(RemoteInput(rev: 1, seq: 2, t: 3, writes: [], press: []))),
            Array(#"{"press":[],"rev":1,"seq":2,"t":3,"writes":[]}"#.utf8))
    }

    func testRemoteRejectsMistypedNestedFields() {
        let bad: [(MessageKind, String)] = [
            (.remoteOpen, #"{}"#),
            (.remoteInput, #"{"rev":1,"seq":1,"t":0,"writes":[{"id":"a","n":"x"}],"press":[]}"#),
            (.remoteInput, #"{"rev":1,"seq":1,"t":0,"writes":[],"press":[3]}"#),
            (.remoteInput, #"{"rev":-1,"seq":1,"t":0,"writes":[],"press":[]}"#),
            (.remoteValues, #"{"rev":1,"seq":0,"values":[{"id":"a","n":1}]}"#),
            (.remoteSurface,
             #"{"rev":1,"part":0,"parts":1,"pages":[{"name":"p","controls":[{"type":"fader","params":"a"}]}],"params":[],"presets":[]}"#),
        ]
        for (kind, json) in bad {
            XCTAssertThrowsError(try decodeMessage(RawMessage(kind: kind.rawValue, payload: Array(json.utf8))), json) {
                XCTAssertEqual(($0 as? FrameFormatError)?.code, .badControl, json)
            }
        }
    }

    func testClockOffset() {
        XCTAssertNil(estimateClockOffset([]))
        XCTAssertEqual(
            estimateClockOffset([ClockSample(t0: 100, t1: 1105, t2: 1107, t3: 112)]),
            ClockEstimate(offset: 1000, rtt: 10, samples: 1))
        let best = estimateClockOffset([
            ClockSample(t0: 0, t1: 1040, t2: 1040, t3: 50), ClockSample(t0: 0, t1: 1001, t2: 1001, t3: 2),
        ])
        XCTAssertEqual(best, ClockEstimate(offset: 1000, rtt: 2, samples: 2))
    }

    // MARK: section dimension bounds (mirrors TS "section dimension bounds (decode)")

    private func decodeCode(_ sec: SectionInput) -> FrameFormatError.Code? {
        let others = sections().filter { $0.name != sec.name }
        do {
            _ = try decodeFramePayload(encodeFramePayload(meta: meta, sections: others + [sec]))
        } catch let e as FrameFormatError {
            return e.code
        } catch {
            return nil
        }
        return nil
    }

    func testRejectsRawSectionWiderOrTallerThanCap() {
        XCTAssertEqual(decodeCode(SectionInput(name: "confidence", format: "u8", width: 8193, height: 1, data: [UInt8](repeating: 0, count: 8193))), .badSection)
        XCTAssertEqual(decodeCode(SectionInput(name: "confidence", format: "u8", width: 1, height: 8193, data: [UInt8](repeating: 0, count: 8193))), .badSection)
    }

    func testAcceptsRawSectionExactlyAtCap() {
        XCTAssertNil(decodeCode(SectionInput(name: "confidence", format: "u8", width: 8192, height: 1, data: [UInt8](repeating: 0, count: 8192))))
    }

    func testRejectsZeroByHugeRawSections() {
        XCTAssertEqual(decodeCode(.f32(name: "depth", width: 0, height: 4000, values: [])), .badSection)
        XCTAssertEqual(decodeCode(.f32(name: "depth", width: 4000, height: 0, values: [])), .badSection)
    }

    func testRejectsTinyJpegWithHugeCanvasAndZeroDimensions() {
        let jpeg: [UInt8] = [0xFF, 0xD8, 0xFF, 0xD9]
        XCTAssertEqual(decodeCode(SectionInput(name: "rgb", format: "jpeg", width: 65535, height: 65535, data: jpeg)), .badSection)
        XCTAssertEqual(decodeCode(SectionInput(name: "rgb", format: "jpeg", width: 0, height: 480, data: jpeg)), .badSection)
        XCTAssertNil(decodeCode(SectionInput(name: "rgb", format: "jpeg", width: 960, height: 720, data: jpeg)))
    }
}
