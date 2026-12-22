import XCTest
@testable import CaptureCore

final class PlanePackingTests: XCTestCase {
    func testPacksPaddedU8RowsTightly() {
        // 3x2 u8 plane with 5-byte rows (2 padding bytes per row).
        let src: [UInt8] = [1, 2, 3, 99, 99, 4, 5, 6, 99, 99]
        let out = src.withUnsafeBytes { raw in
            PlanePacking.packRows(PlaneView(base: raw.baseAddress!, width: 3, height: 2, bytesPerRow: 5), bytesPerPixel: 1)
        }
        XCTAssertEqual(out, [1, 2, 3, 4, 5, 6])
    }

    func testTightPlaneIsCopiedAsIs() {
        let src: [UInt8] = Array(0..<12)
        let out = src.withUnsafeBytes { raw in
            PlanePacking.packRows(PlaneView(base: raw.baseAddress!, width: 3, height: 4, bytesPerRow: 3), bytesPerPixel: 1)
        }
        XCTAssertEqual(out, src)
    }

    func testDepthSectionIsTightFloat32LittleEndian() throws {
        // 2x2 depth with a padded row stride of 12 bytes (3 floats).
        let src: [Float] = [0.5, 1.0, -1, 2.0, 4.0, -1]
        let section = src.withUnsafeBytes { raw in
            PlanePacking.depthSection(PlaneView(base: raw.baseAddress!, width: 2, height: 2, bytesPerRow: 12))
        }
        XCTAssertEqual(section.name, "depth")
        XCTAssertEqual(section.format, "f32")
        XCTAssertEqual(section.width, 2)
        XCTAssertEqual(section.height, 2)
        XCTAssertNil(section.rowStride)
        XCTAssertEqual(section.data.count, 16)
        let values = section.data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        XCTAssertEqual(values, [0.5, 1.0, 2.0, 4.0])
    }

    func testConfidenceAndMaskSections() {
        let conf: [UInt8] = [0, 1, 2, 7, 2, 1, 0, 7]
        let mask: [UInt8] = [0, 255, 0, 7, 1, 0, 255, 7]
        let c = conf.withUnsafeBytes { PlanePacking.u8Section(name: "confidence", PlaneView(base: $0.baseAddress!, width: 3, height: 2, bytesPerRow: 4)) }
        let m = mask.withUnsafeBytes { PlanePacking.personMaskSection(PlaneView(base: $0.baseAddress!, width: 3, height: 2, bytesPerRow: 4)) }
        XCTAssertEqual(c.data, [0, 1, 2, 2, 1, 0])
        XCTAssertEqual(c.format, "u8")
        XCTAssertEqual(m.name, "personMask")
        // Any non-zero value is a person pixel: normalised to 255.
        XCTAssertEqual(m.data, [0, 255, 0, 255, 0, 255])
    }

    func testEncodedFrameRoundTripsThroughFrameFormat() throws {
        let depth: [Float] = [1, 2, 3, 4, 5, 6]
        let d = depth.withUnsafeBytes { PlanePacking.depthSection(PlaneView(base: $0.baseAddress!, width: 3, height: 2, bytesPerRow: 12)) }
        let rgb = SectionInput(name: "rgb", format: "jpeg", width: 960, height: 720, data: [0xFF, 0xD8, 0xFF, 0xD9])
        let meta = FrameMetaBuilder(sessionId: "s").build(
            frameId: 1, arkitTimestamp: 1, sentAtMs: 2, intrinsicsColumnMajor: [1, 0, 0, 0, 1, 0, 0, 0, 1],
            referenceWidth: 1920, referenceHeight: 1440, cameraTransformColumnMajor: identity16, tracking: .normal)
        let msg = try encodeFrameMessage(meta: meta, sections: [rgb, d])
        var reader = MessageReader()
        let raws = try reader.push(msg)
        XCTAssertEqual(raws.count, 1)
        // FX-SW: report an empty result as a failure instead of crashing the whole run on raws[0].
        guard let raw = raws.first else { return XCTFail("reader returned no message") }
        guard case .frame(let f) = try decodeMessage(raw) else { return XCTFail("not a frame") }
        XCTAssertEqual(try f.section(named: "depth")!.float32Values(), depth)
    }
}

let identity16: [Float] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
