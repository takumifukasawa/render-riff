import XCTest
@testable import CaptureCore

final class FrameMetaBuilderTests: XCTestCase {
    // ARKit intrinsics (simd_float3x3, column-major): [fx 0 0 | 0 fy 0 | cx cy 1]
    let intrinsics: [Float] = [1330.5, 0, 0, 0, 1331.25, 0, 959.5, 721.75, 1]
    let transform: [Float] = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0.25, 1.5, -2, 1]

    func build(_ tracking: TrackingInput, builder: FrameMetaBuilder = FrameMetaBuilder(sessionId: "abc")) -> FrameMetaInput {
        builder.build(
            frameId: 42, arkitTimestamp: 81234.5, sentAtMs: 1764000000123.25,
            intrinsicsColumnMajor: intrinsics, referenceWidth: 1920, referenceHeight: 1440,
            cameraTransformColumnMajor: transform, tracking: tracking)
    }

    func testMapsIntrinsicsWithReferenceResolution() {
        let m = build(.normal)
        XCTAssertEqual(m.intrinsics, Intrinsics(fx: 1330.5, fy: 1331.25, cx: 959.5, cy: 721.75, referenceWidth: 1920, referenceHeight: 1440))
    }

    func testCameraToWorldKeepsColumnMajorOrder() {
        XCTAssertEqual(build(.normal).cameraToWorld, transform.map(Double.init))
        XCTAssertEqual(build(.normal).conventions, .arkit)
    }

    func testTimestampsAndClockBases() {
        let m = build(.normal)
        XCTAssertEqual(m.frameId, 42)
        XCTAssertEqual(m.timestamps, FrameTimestamps(arkit: 81234.5, sentAt: 1764000000123.25, clockBase: .device))
        XCTAssertEqual(m.timestamps.clockBase.arkit, "device-uptime-s")
        XCTAssertEqual(m.timestamps.clockBase.sentAt, "device-unix-ms")
    }

    func testTrackingStates() {
        XCTAssertEqual(build(.normal).trackingState, "normal")
        XCTAssertNil(build(.normal).trackingReason)
        XCTAssertEqual(build(.notAvailable).trackingState, "notAvailable")
        let limited = build(.limited(reason: "initializing"))
        XCTAssertEqual(limited.trackingState, "limited")
        XCTAssertEqual(limited.trackingReason, "initializing")
    }

    func testSessionIdIsAFreshUUIDPerBuilderAndOnEveryFrame() throws {
        let a = FrameMetaBuilder()
        let b = FrameMetaBuilder()
        XCTAssertNotNil(UUID(uuidString: a.sessionId))
        XCTAssertNotEqual(a.sessionId, b.sessionId)
        XCTAssertEqual(build(.normal, builder: a).sessionId, a.sessionId)
        // It reaches the wire as a metadata key.
        let payload = try encodeFramePayload(
            meta: build(.normal, builder: a),
            sections: [
                SectionInput(name: "rgb", format: "jpeg", width: 1, height: 1, data: [0]),
                .f32(name: "depth", width: 1, height: 1, values: [1]),
            ])
        XCTAssertEqual(try decodeFramePayload(payload).meta.input.sessionId, a.sessionId)
    }

    func testUnixMs() {
        XCTAssertEqual(FrameMetaBuilder.unixMs(Date(timeIntervalSince1970: 1.5)), 1500)
    }
}
