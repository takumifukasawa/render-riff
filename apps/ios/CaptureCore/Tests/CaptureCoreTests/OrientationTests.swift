import XCTest
@testable import CaptureCore

final class OrientationTests: XCTestCase {
    func testUIKitRawValuesRoundTrip() {
        XCTAssertNil(InterfaceOrientation(uiKitRawValue: 0))
        XCTAssertNil(InterfaceOrientation(uiKitRawValue: 5))
        for o in InterfaceOrientation.allCases {
            XCTAssertEqual(InterfaceOrientation(uiKitRawValue: o.uiKitRawValue), o)
        }
        // UIInterfaceOrientation: portrait 1, portraitUpsideDown 2, landscapeLeft 3, landscapeRight 4.
        XCTAssertEqual(InterfaceOrientation(uiKitRawValue: 3), .landscapeLeft)
        XCTAssertEqual(InterfaceOrientation(uiKitRawValue: 4), .landscapeRight)
    }

    func testUprightViewportSwapsOnlyForPortrait() {
        XCTAssertTrue(InterfaceOrientation.portrait.uprightViewport(imageWidth: 1920, imageHeight: 1440) == (1440, 1920))
        XCTAssertTrue(InterfaceOrientation.portraitUpsideDown.uprightViewport(imageWidth: 1920, imageHeight: 1440) == (1440, 1920))
        XCTAssertTrue(InterfaceOrientation.landscapeLeft.uprightViewport(imageWidth: 1920, imageHeight: 1440) == (1920, 1440))
        XCTAssertTrue(InterfaceOrientation.landscapeRight.uprightViewport(imageWidth: 1920, imageHeight: 1440) == (1920, 1440))
    }

    func testDisplayTransformNumbersOrder() {
        // CGAffineTransform(a, b, c, d, tx, ty) -> [a, b, c, d, tx, ty]; portrait = rotate 90 deg cw.
        XCTAssertEqual(displayTransformNumbers(CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 1, ty: 0)), [0, 1, -1, 0, 1, 0])
        let p = CGPoint(x: 0, y: 0).applying(CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 1, ty: 0))
        XCTAssertEqual(p, CGPoint(x: 1, y: 0))  // image top-left -> viewport top-right
    }

    func testSnapshotReportsChangesAndIsReadableFromOtherQueues() {
        let s = OrientationSnapshot()
        XCTAssertNil(s.current)
        XCTAssertTrue(s.update(.portrait))
        XCTAssertFalse(s.update(.portrait))
        let done = expectation(description: "read on another queue")
        DispatchQueue.global().async {
            XCTAssertEqual(s.current, .portrait)
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
        XCTAssertTrue(s.update(nil))
        XCTAssertNil(s.current)
    }

    func testBuilderSharesTheSnapshotItWasGiven() {
        let s = OrientationSnapshot(.landscapeLeft)
        XCTAssertEqual(FrameMetaBuilder(orientation: s).orientation.current, .landscapeLeft)
    }
}
