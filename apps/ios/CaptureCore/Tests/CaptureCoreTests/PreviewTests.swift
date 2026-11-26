import XCTest
@testable import CaptureCore

final class PreviewTests: XCTestCase {
    func testModeParsing() {
        XCTAssertEqual(PreviewMode.parse("rgb"), .rgb)
        XCTAssertEqual(PreviewMode.parse("DEPTH"), .depth)
        XCTAssertEqual(PreviewMode.parse("off"), .off)
        XCTAssertNil(PreviewMode.parse("nope"))
        XCTAssertNil(PreviewMode.parse(nil))
        XCTAssertEqual(Set(PreviewMode.allCases.map(\.shaderIndex)).count, PreviewMode.allCases.count)
    }

    func testClampKeepsOrderAndLimits() {
        var r = PreviewSettings.clampRange(near: -1, far: 100)
        XCTAssertEqual(r.near, 0); XCTAssertEqual(r.far, 10)
        r = PreviewSettings.clampRange(near: 3, far: 1)  // far below near -> near + span
        XCTAssertEqual(r.near, 3); XCTAssertEqual(r.far, 3.1, accuracy: 1e-6)
        r = PreviewSettings.clampRange(near: 50, far: 60)  // both above the limit
        XCTAssertEqual(r.far, 10); XCTAssertEqual(r.near, 9.9, accuracy: 1e-6)
        r = PreviewSettings.clampRange(near: .nan, far: .infinity)
        XCTAssertEqual(r.near, PreviewSettings.defaultNear); XCTAssertEqual(r.far, PreviewSettings.defaultFar)
        XCTAssertEqual(PreviewSettings.clampAlpha(2), 1); XCTAssertEqual(PreviewSettings.clampAlpha(-1), 0)
    }

    func testPartialApply() {
        let s = PreviewSettings.defaults
        let d = s.applying(mode: "depth", near: nil, far: 2, maskAlpha: nil)
        XCTAssertEqual(d?.mode, .depth); XCTAssertEqual(d?.far, 2); XCTAssertEqual(d?.near, s.near)
        XCTAssertNil(s.applying(mode: "bogus", near: nil, far: nil, maskAlpha: nil))
        let k = s.applying(mode: nil, near: nil, far: nil, maskAlpha: 0.8)
        XCTAssertEqual(k?.mode, .rgb); XCTAssertEqual(k?.maskAlpha ?? 0, 0.8, accuracy: 1e-6)
    }

    func testTurboEndpoints() {
        let lo = PreviewMath.turbo(0), hi = PreviewMath.turbo(1)
        XCTAssertLessThan(lo.r, 0.3); XCTAssertLessThan(lo.g, 0.2)  // dark blue/purple
        XCTAssertGreaterThan(hi.r, 0.4); XCTAssertLessThan(hi.b, 0.2)  // dark red
        let mid = PreviewMath.turbo(0.5)
        XCTAssertGreaterThan(mid.g, 0.8)  // green-ish centre
        XCTAssertEqual(PreviewMath.turbo(-3), lo); XCTAssertEqual(PreviewMath.turbo(7), hi)
    }

    func testDepthColorNearIsWarmFarIsCool() {
        let near = PreviewMath.depthColor(0.2, near: 0.2, far: 4)
        let far = PreviewMath.depthColor(4, near: 0.2, far: 4)
        XCTAssertGreaterThan(near.r, near.b)
        XCTAssertEqual(far, PreviewMath.turbo(0)); XCTAssertEqual(near, PreviewMath.turbo(1))
        let mid = PreviewMath.depthColor(3.2, near: 0.2, far: 4)  // t ~ 0.2: blue
        XCTAssertGreaterThan(mid.b, mid.r)
        XCTAssertEqual(PreviewMath.depthColor(99, near: 0.2, far: 4), far)  // clamped
    }

    func testInvalidDepthIsDistinct() {
        for d: Float in [0, -1, .nan, .infinity] {
            XCTAssertEqual(PreviewMath.depthColor(d, near: 0.2, far: 4), PreviewMath.invalidDepth)
        }
        for i in 0...20 { XCTAssertNotEqual(PreviewMath.turbo(Float(i) / 20), PreviewMath.invalidDepth) }
    }

    func testConfidenceColours() {
        let c = (0...3).map { PreviewMath.confidenceColor(UInt8($0)) }
        XCTAssertEqual(Set(c.map { "\($0.r),\($0.g),\($0.b)" }).count, 4)
        XCTAssertGreaterThan(c[0].r, c[0].g); XCTAssertGreaterThan(c[2].g, c[2].r)
    }

    func testYCbCr() {
        XCTAssertEqual(PreviewMath.ycbcrFullRangeToRGB(y: 0.5, cb: 0.5, cr: 0.5), RGB(0.5, 0.5, 0.5))
        let red = PreviewMath.ycbcrFullRangeToRGB(y: 0.299, cb: 0.5 - 0.168736, cr: 1.0)
        XCTAssertEqual(red.r, 1, accuracy: 0.01); XCTAssertEqual(red.g, 0, accuracy: 0.01); XCTAssertEqual(red.b, 0, accuracy: 0.01)
        let w = PreviewMath.ycbcrFullRangeToRGB(y: 1, cb: 1, cr: 1)  // clamped
        XCTAssertLessThanOrEqual(w.r, 1); XCTAssertLessThanOrEqual(w.b, 1)
    }

    func testMaskOverlay() {
        let base = RGB(0.2, 0.4, 0.6)
        XCTAssertEqual(PreviewMath.maskOverlay(base: base, mask: 0, alpha: 1), base)
        XCTAssertEqual(PreviewMath.maskOverlay(base: base, mask: 1, alpha: 0), base)
        let full = PreviewMath.maskOverlay(base: base, mask: 1, alpha: 1, tint: RGB(1, 0, 0))
        XCTAssertEqual(full, RGB(1, 0, 0))
        let half = PreviewMath.maskOverlay(base: RGB(0, 0, 0), mask: 1, alpha: 0.5, tint: RGB(1, 1, 1))
        XCTAssertEqual(half.r, 0.5, accuracy: 1e-6)
    }
}
