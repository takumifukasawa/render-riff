import CoreGraphics
import Foundation

/// Thread-safe holder of the current interface orientation.
///
/// Written on the main thread (the bridge view controller reads `windowScene.interfaceOrientation` when the layout
/// changes); read from the capture pipeline queue. UIKit is never touched off the main thread: the pipeline only
/// reads this snapshot.
public final class OrientationSnapshot: @unchecked Sendable {
    private let lock = NSLock()
    private var value: InterfaceOrientation?

    public init(_ initial: InterfaceOrientation? = nil) { value = initial }

    /// nil = not known yet (frames then omit `orientation`).
    public var current: InterfaceOrientation? {
        lock.lock(); defer { lock.unlock() }
        return value
    }

    /// Returns true when the value changed.
    @discardableResult
    public func update(_ o: InterfaceOrientation?) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard o != value else { return false }
        value = o
        return true
    }
}

extension InterfaceOrientation {
    /// From `UIInterfaceOrientation.rawValue` (unknown = 0 -> nil): portrait 1, portraitUpsideDown 2,
    /// landscapeLeft 3, landscapeRight 4.
    public init?(uiKitRawValue raw: Int) {
        switch raw {
        case 1: self = .portrait
        case 2: self = .portraitUpsideDown
        case 3: self = .landscapeLeft
        case 4: self = .landscapeRight
        default: return nil
        }
    }

    /// Inverse of `init(uiKitRawValue:)`.
    public var uiKitRawValue: Int {
        switch self {
        case .portrait: 1
        case .portraitUpsideDown: 2
        case .landscapeLeft: 3
        case .landscapeRight: 4
        }
    }

    /// True when the upright image has the sensor image's width and height swapped.
    public var isPortrait: Bool { self == .portrait || self == .portraitUpsideDown }

    /// Viewport size to pass to `ARFrame.displayTransform(for:viewportSize:)`: the upright image's size, so the
    /// transform is a pure rotation without aspect-fill crop.
    public func uprightViewport(imageWidth: Double, imageHeight: Double) -> (width: Double, height: Double) {
        isPortrait ? (imageHeight, imageWidth) : (imageWidth, imageHeight)
    }
}

/// `CGAffineTransform` as the 6 wire numbers [a, b, c, d, tx, ty] (see packages/frame-format README "Orientation").
public func displayTransformNumbers(_ t: CGAffineTransform) -> [Double] {
    [t.a, t.b, t.c, t.d, t.tx, t.ty].map(Double.init)
}
