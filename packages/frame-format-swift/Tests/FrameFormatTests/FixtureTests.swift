import Foundation
import XCTest
@testable import FrameFormat

/// Cross-language golden fixtures (packages/frame-format/fixtures).
/// - TS-written `cases.jsonl`: Swift must decode each .bin to `expected` and encode `input` to the same bytes.
/// - Swift-written `swift-cases.jsonl` (+ swift-*.bin): produced here; TS vitest decodes and re-encodes them.
///   Regenerate with `UPDATE_FIXTURES=1 swift test` (also written when missing).
final class FixtureTests: XCTestCase {
    func testTSFixtures() throws {
        let cases = try Fixtures.cases("cases.jsonl")
        XCTAssertGreaterThanOrEqual(cases.count, 11)
        for c in cases {
            let file = c["file"]!.stringValue!
            let bytes = try Fixtures.bytes(file)
            XCTAssertEqual(try CaseCodec.decodedShape(bytes), CaseCodec.expectedShape(c), "decode \(file)")
            XCTAssertEqual(try CaseCodec.encode(c), bytes, "encode \(file)")
        }
    }

    func testTSFixtureValues() throws {
        // Spot-check typed values (not only the JSON shape) on the basic frame.
        guard case .frame(let f) = try decodeMessage(decodeMessageBytes(Fixtures.bytes("frame-basic.bin"))) else {
            return XCTFail()
        }
        XCTAssertEqual(f.meta.frameId, 1)
        XCTAssertEqual(f.meta.input.conventions, .arkit)
        XCTAssertEqual(f.meta.input.timestamps.clockBase, .device)
        XCTAssertEqual(try f.section(named: "depth")!.float32Values(), [0.5, 1, 1.5, 2, 0.25, 0.75, 1.25, 1.75, 3, 3.5, 4, 0])
        XCTAssertEqual(f.section(named: "personMask")!.data.count, 12)
        guard case .frame(let nm) = try decodeMessage(decodeMessageBytes(Fixtures.bytes("frame-no-mask.bin"))) else {
            return XCTFail()
        }
        XCTAssertNil(nm.section(named: "personMask"))
        XCTAssertEqual(nm.meta.frameId, 9_007_199_254_740_991)
        XCTAssertEqual(nm.meta.input.trackingReason, "initializing")
    }

    /// Canonical Swift-side inputs (different values from the TS ones on purpose).
    static func swiftCases() throws -> [JSONValue] {
        let meta = FrameMetaInput(
            frameId: 4_503_599_627_370_497,
            timestamps: FrameTimestamps(arkit: 12.000001, sentAt: 1764000000999.875),
            intrinsics: Intrinsics(fx: 211.5, fy: 211.25, cx: 127.5, cy: 95.5, referenceWidth: 256, referenceHeight: 192),
            cameraToWorld: [-0.25, 0.3333333333333333, 1e-9, 0, 2e21, 1, 0, 0, 0, 0, 1, 0, -1.5, 0.000123, 42, 1],
            trackingState: "notAvailable")
        let sections: [SectionInput] = [
            SectionInput(name: "rgb", format: "jpeg", width: 4, height: 2, data: [0xFF, 0xD8, 0x01, 0xFF, 0xD9]),
            // 2 rows of 3 floats with one padding float per row (source stride 16 bytes).
            .f32(name: "depth", width: 3, height: 2, values: [0.125, 2.5, 5, -9, 7.75, 1.0e-3, -1, -9], rowStride: 16),
            SectionInput(name: "x-swift", format: "x-blob", width: 0, height: 0, data: [1, 2, 3, 4, 5]),
            SectionInput(name: "confidence", format: "u8", width: 3, height: 2, data: [2, 2, 1, 0, 1, 2]),
            SectionInput(name: "personMask", format: "u8", width: 3, height: 2, data: [255, 0, 255, 7, 7, 0, 255, 0, 7, 7], rowStride: 5),
            SectionInput(name: "depthCompressed", format: "u16mm-zstd", width: 3, height: 2, data: [0x28, 0xB5, 0x2F, 0xFD, 0, 0, 0]),
        ]
        var out: [JSONValue] = []
        func frameCase(_ file: String, _ m: FrameMetaInput, _ s: [SectionInput]) throws {
            var c: [String: JSONValue] = [
                "file": .string(file), "kind": .string("frame"),
                "input": .object(["meta": m.json, "sections": .array(s.map(CaseCodec.sectionInputJSON))]),
            ]
            c["expected"] = try CaseCodec.decodedShape(encodeFrameMessage(meta: m, sections: s))
            out.append(.object(c))
        }
        try frameCase("swift-frame-basic.bin", meta, sections)
        var limited = meta
        limited.frameId = 0
        limited.trackingState = "limited"
        limited.trackingReason = "excessiveMotion"
        try frameCase("swift-frame-minimal.bin", limited, [
            sections[0], .f32(name: "depth", width: 3, height: 2, values: [1, 2, 3, 4, 5, 6]),
        ])
        var oriented = meta
        oriented.frameId = 5
        oriented.orientation = .portraitUpsideDown
        oriented.displayTransform = [0, -1, 1, 0, 0, 1]
        try frameCase("swift-frame-orientation.bin", oriented, [sections[0], sections[1], sections[3]])
        let controls: [(String, ControlMessage)] = [
            ("swift-control-pong.bin", .pong(t0: 1764000000000.125, t1: 1764000000301.5, t2: 1764000000301.75)),
            ("swift-control-config.bin", .config(StreamConfig(
                rgb: .init(width: 1920, height: 1440, quality: 0.85), fps: 60, depthEncoding: "u16mm-zstd", personMask: false))),
            ("swift-control-status.bin", .status(StreamStatus(
                state: "error", fps: 14.5, framesSent: 31, framesDropped: 0, personMaskSupported: false))),
            ("swift-control-error.bin", .error(code: "thermal", message: "熱い\t\"serious\"\u{1F}")),
            // F5 remote kinds 9...12.
            ("swift-control-remoteOpen.bin", .remoteOpen(open: false)),
            ("swift-control-remoteSurface.bin", .remoteSurface(RemoteSurface(
                rev: 4_294_967_296, part: 1, parts: 2,
                pages: [
                    RemotePage(name: "B\u{08}\"面\"", controls: [
                        RemoteControl(type: "xy", params: ["cam.orbit.x", "cam.orbit.y"]),
                        RemoteControl(type: "toggle", params: ["fx.on"], disabled: "not midi: true"),
                    ]),
                    RemotePage(name: "Empty", controls: []),
                ],
                params: [
                    RemoteParamInfo(id: "cam.orbit.x", label: "Orbit X", type: "float", min: -3.5, max: 1e21, n: 0.000001, held: false),
                    RemoteParamInfo(id: "cam.orbit.y", label: "Orbit Y", type: "float", min: 0, max: 1, n: 1, held: true),
                    RemoteParamInfo(id: "fx.on", label: "FX", type: "bool", n: 0, held: false),
                ],
                presets: []))),
            ("swift-control-remoteValues.bin", .remoteValues(RemoteValues(rev: 4_294_967_296, seq: 0, values: []))),
            ("swift-control-remoteInput.bin", .remoteInput(RemoteInput(
                rev: 4_294_967_296, seq: 1, t: 1764000000999.0625,
                writes: [RemoteWrite(id: "cam.orbit.x", n: 0.1), RemoteWrite(id: "cam.orbit.y", n: 0)],
                press: [], action: RemoteAction(op: "timeline.rewind")))),
        ]
        for (file, m) in controls {
            out.append(.object([
                "file": .string(file), "kind": .string(String(describing: m.kind)), "message": CaseCodec.controlJSON(m),
            ]))
        }
        return out
    }

    func testSwiftFixturesMatchCommitted() throws {
        let cases = try Self.swiftCases()
        let jsonl = try cases.map { try $0.canonicalString() }.joined(separator: "\n") + "\n"
        if Fixtures.update || !Fixtures.exists("swift-cases.jsonl") {
            try Data(jsonl.utf8).write(to: Fixtures.url("swift-cases.jsonl"))
            for c in cases {
                try Data(CaseCodec.encode(c)).write(to: Fixtures.url(c["file"]!.stringValue!))
            }
        }
        XCTAssertEqual(try Fixtures.text("swift-cases.jsonl"), jsonl,
                       "swift-cases.jsonl drifted: rerun with UPDATE_FIXTURES=1 swift test if the change is intended")
        for c in cases {
            let file = c["file"]!.stringValue!
            let bytes = try Fixtures.bytes(file)
            XCTAssertEqual(try CaseCodec.encode(c), bytes, "encode \(file)")
            XCTAssertEqual(try CaseCodec.decodedShape(bytes), CaseCodec.expectedShape(c), "decode \(file)")
        }
    }
}
