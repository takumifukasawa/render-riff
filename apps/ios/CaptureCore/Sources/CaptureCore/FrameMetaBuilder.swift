import Foundation

/// ARKit tracking state, flattened (ARCamera.TrackingState without ARKit).
public enum TrackingInput: Equatable, Sendable {
    case normal
    case notAvailable
    /// `reason`: initializing | excessiveMotion | insufficientFeatures | relocalizing | unknown
    case limited(reason: String)

    public var stateString: String {
        switch self {
        case .normal: "normal"
        case .notAvailable: "notAvailable"
        case .limited: "limited"
        }
    }
}

/// Builds frame metadata from ARKit-shaped values. One builder per capture session: its `sessionId`
/// (random UUID) is stamped on every frame so the receiver can tell a restarted app from duplicates.
public struct FrameMetaBuilder: Sendable {
    public let sessionId: String
    /// Main-thread-written snapshot of the interface orientation; read here (capture / encode queue).
    public let orientation: OrientationSnapshot

    public init(sessionId: String = UUID().uuidString, orientation: OrientationSnapshot = OrientationSnapshot()) {
        self.sessionId = sessionId
        self.orientation = orientation
    }

    /// - intrinsicsColumnMajor: 9 numbers of `ARCamera.intrinsics` (simd_float3x3 columns).
    /// - referenceWidth/Height: `ARCamera.imageResolution` (the intrinsics' image size).
    /// - cameraTransformColumnMajor: 16 numbers of `ARCamera.transform` (camera -> world).
    /// - orientation: the orientation the `displayTransform` was computed for (use `orientation.current` captured
    ///   at the same time); nil omits both optional fields.
    /// - displayTransform: `ARFrame.displayTransform` as [a, b, c, d, tx, ty]; ignored unless 6 finite numbers.
    public func build(
        frameId: UInt64, arkitTimestamp: Double, sentAtMs: Double,
        intrinsicsColumnMajor k: [Float], referenceWidth: Int, referenceHeight: Int,
        cameraTransformColumnMajor m: [Float], tracking: TrackingInput,
        orientation: InterfaceOrientation? = nil, displayTransform: [Double]? = nil
    ) -> FrameMetaInput {
        precondition(k.count == 9 && m.count == 16)
        var reason: String?
        if case .limited(let r) = tracking { reason = r }
        return FrameMetaInput(
            frameId: frameId,
            timestamps: FrameTimestamps(arkit: arkitTimestamp, sentAt: sentAtMs, clockBase: .device),
            intrinsics: Intrinsics(
                fx: Double(k[0]), fy: Double(k[4]), cx: Double(k[6]), cy: Double(k[7]),
                referenceWidth: referenceWidth, referenceHeight: referenceHeight),
            cameraToWorld: m.map(Double.init),
            conventions: .arkit,
            trackingState: tracking.stateString,
            trackingReason: reason,
            sessionId: sessionId,
            orientation: orientation,
            displayTransform: orientation == nil ? nil : validTransform(displayTransform))
    }

    private func validTransform(_ t: [Double]?) -> [Double]? {
        guard let t, t.count == 6, t.allSatisfy(\.isFinite) else { return nil }
        return t
    }

    /// `device-unix-ms` clock.
    public static func unixMs(_ date: Date = Date()) -> Double {
        date.timeIntervalSince1970 * 1000
    }
}
