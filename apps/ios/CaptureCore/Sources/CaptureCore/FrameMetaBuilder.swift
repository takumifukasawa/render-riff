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

    public init(sessionId: String = UUID().uuidString) {
        self.sessionId = sessionId
    }

    /// - intrinsicsColumnMajor: 9 numbers of `ARCamera.intrinsics` (simd_float3x3 columns).
    /// - referenceWidth/Height: `ARCamera.imageResolution` (the intrinsics' image size).
    /// - cameraTransformColumnMajor: 16 numbers of `ARCamera.transform` (camera -> world).
    public func build(
        frameId: UInt64, arkitTimestamp: Double, sentAtMs: Double,
        intrinsicsColumnMajor k: [Float], referenceWidth: Int, referenceHeight: Int,
        cameraTransformColumnMajor m: [Float], tracking: TrackingInput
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
            sessionId: sessionId)
    }

    /// `device-unix-ms` clock.
    public static func unixMs(_ date: Date = Date()) -> Double {
        date.timeIntervalSince1970 * 1000
    }
}
