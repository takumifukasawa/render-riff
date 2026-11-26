import Foundation

/// On-device preview settings and the pure math shared (mirrored) with the Metal shader in
/// `ios/App/App/Plugins/PreviewRenderer.swift`. Everything here is ARKit/Metal independent so it can be tested on macOS.

public enum PreviewMode: String, CaseIterable, Sendable {
    case rgb, depth, mask, confidence, off

    /// Shader mode index. Keep in sync with `PreviewShader.source` (`mode` constant).
    public var shaderIndex: Int32 {
        switch self {
        case .rgb: 0
        case .depth: 1
        case .mask: 2
        case .confidence: 3
        case .off: 4
        }
    }

    public static func parse(_ s: String?) -> PreviewMode? {
        guard let s else { return nil }
        return PreviewMode(rawValue: s.lowercased())
    }
}

public struct PreviewSettings: Equatable, Sendable {
    public static let depthRangeLimit: Float = 10  // m; LiDAR is useful to ~5 m
    public static let minDepthSpan: Float = 0.1  // far - near
    public static let defaultNear: Float = 0.2
    public static let defaultFar: Float = 4.0
    public static let defaultMaskAlpha: Float = 0.5

    public private(set) var mode: PreviewMode
    public private(set) var near: Float
    public private(set) var far: Float
    public private(set) var maskAlpha: Float

    public static let defaults = PreviewSettings(mode: .rgb)

    public init(
        mode: PreviewMode, near: Float = defaultNear, far: Float = defaultFar, maskAlpha: Float = defaultMaskAlpha
    ) {
        self.mode = mode
        (self.near, self.far) = Self.clampRange(near: near, far: far)
        self.maskAlpha = Self.clampAlpha(maskAlpha)
    }

    /// near in [0, limit - span]; far in [near + span, limit]. Non-finite input falls back to defaults.
    public static func clampRange(near: Float, far: Float) -> (near: Float, far: Float) {
        let n = near.isFinite ? near : defaultNear
        let f = far.isFinite ? far : defaultFar
        let cn = min(max(n, 0), depthRangeLimit - minDepthSpan)
        let cf = min(max(f, cn + minDepthSpan), depthRangeLimit)
        return (cn, cf)
    }

    public static func clampAlpha(_ a: Float) -> Float {
        a.isFinite ? min(max(a, 0), 1) : defaultMaskAlpha
    }

    /// Partial update (plugin `setPreview`): absent fields keep their value. An unknown mode is an error.
    public func applying(mode m: String?, near n: Double?, far f: Double?, maskAlpha a: Double?) -> PreviewSettings? {
        var mode = self.mode
        if let m {
            guard let parsed = PreviewMode.parse(m) else { return nil }
            mode = parsed
        }
        return PreviewSettings(
            mode: mode, near: n.map { Float($0) } ?? near, far: f.map { Float($0) } ?? far,
            maskAlpha: a.map { Float($0) } ?? maskAlpha)
    }
}

public struct RGB: Equatable, Sendable {
    public var r: Float, g: Float, b: Float
    public init(_ r: Float, _ g: Float, _ b: Float) { (self.r, self.g, self.b) = (r, g, b) }
}

public enum PreviewMath {
    /// Colour for depth <= 0 / NaN / inf ("no measurement"): dark magenta, distinct from every colormap entry.
    public static let invalidDepth = RGB(0.12, 0, 0.12)

    /// Google "Turbo" colormap, polynomial approximation (Anton Mikhailov, Apache-2.0). t in [0, 1] (clamped).
    public static func turbo(_ t: Float) -> RGB {
        let x = min(max(t, 0), 1)
        let x2 = x * x, x3 = x2 * x, x4 = x3 * x, x5 = x4 * x
        let r = 0.13572138 + 4.61539260 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5
        let g = 0.09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5
        let b = 0.10667330 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5
        return RGB(min(max(r, 0), 1), min(max(g, 0), 1), min(max(b, 0), 1))
    }

    /// Normalised position of `depth` in [near, far], clamped to [0, 1]. Near maps to 1 (warm), far to 0 (cool).
    public static func depthT(_ depth: Float, near: Float, far: Float) -> Float {
        let span = max(far - near, PreviewSettings.minDepthSpan)
        return 1 - min(max((depth - near) / span, 0), 1)
    }

    public static func depthColor(_ depth: Float, near: Float, far: Float) -> RGB {
        guard depth.isFinite, depth > 0 else { return invalidDepth }
        return turbo(depthT(depth, near: near, far: far))
    }

    /// ARKit ARConfidenceLevel raw values: 0 low (red), 1 medium (yellow), 2 high (green); others grey.
    public static func confidenceColor(_ level: UInt8) -> RGB {
        switch level {
        case 0: RGB(0.9, 0.15, 0.15)
        case 1: RGB(0.95, 0.8, 0.1)
        case 2: RGB(0.15, 0.8, 0.3)
        default: RGB(0.3, 0.3, 0.3)
        }
    }

    /// Full-range BT.601 YCbCr -> RGB (ARKit `capturedImage` is 420f). y, cb, cr in [0, 1]; output clamped.
    public static func ycbcrFullRangeToRGB(y: Float, cb: Float, cr: Float) -> RGB {
        let u = cb - 0.5, v = cr - 0.5
        func c(_ x: Float) -> Float { min(max(x, 0), 1) }
        return RGB(c(y + 1.402 * v), c(y - 0.344136 * u - 0.714136 * v), c(y + 1.772 * u))
    }

    /// Mask overlay: `base` blended towards the tint by `alpha * mask` (mask in [0, 1]).
    public static func maskOverlay(base: RGB, mask: Float, alpha: Float, tint: RGB = RGB(1, 0.2, 0.55)) -> RGB {
        let k = min(max(mask, 0), 1) * min(max(alpha, 0), 1)
        return RGB(base.r + (tint.r - base.r) * k, base.g + (tint.g - base.g) * k, base.b + (tint.b - base.b) * k)
    }
}
