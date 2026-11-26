import ARKit
import CaptureCore
import CoreImage
import Foundation

/// ARKit capture -> frame-format v1 messages.
/// All mutable state lives on `queue` (the ARSession delegate queue, shared with StreamServer).
/// JPEG + frame encoding runs on a separate background queue; at most one frame is encoding at a time,
/// and frames arriving while it is busy are dropped (counted). Nothing runs on the main thread except
/// ARSession.run/pause.
final class CaptureSession: NSObject, ARSessionDelegate {
    enum PersonMask: String { case active, unsupported, off }

    let queue: DispatchQueue
    private let encodeQueue = DispatchQueue(label: "dev.renderriff.capture.encode", qos: .userInitiated)
    private let session = ARSession()
    private let ciContext = CIContext(options: [.cacheIntermediates: false])
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

    /// Called on `queue` with one complete encoded frame message.
    var onFrame: (([UInt8]) -> Void)?
    /// Asked on `queue` before a frame is encoded (no client -> no work).
    var wantsFrames: () -> Bool = { false }
    /// Called on `queue` for every ARFrame while capturing, before throttling (on-device preview; must stay cheap).
    var onPreviewFrame: ((ARFrame) -> Void)?
    /// Called on `queue` when the session fails (e.g. camera permission denied).
    var onError: ((String) -> Void)?

    /// Called on `queue` when ARKit interrupts / resumes the session (camera taken by another app, multitasking).
    var onInterruptionChange: (() -> Void)?

    private(set) var running = false
    /// True between `sessionWasInterrupted` and `sessionInterruptionEnded`: no frames flow, status must not say streaming.
    private(set) var interrupted = false
    private(set) var settings = StreamSettings.defaults
    private var throttle = FrameThrottle(fps: StreamSettings.defaults.fps)
    /// Interface orientation, written on the main thread (RcamBridgeViewController); read here via snapshot only.
    let orientation: OrientationSnapshot
    private(set) var metaBuilder: FrameMetaBuilder
    private var nextFrameId: UInt64 = 1
    private var encoding = false
    /// Bumped on start/stop/settings change/failure; an encode started under an older generation is discarded.
    private var generation = 0

    // Status (read on `queue`).
    private(set) var sentFps = FpsCounter(window: 2)
    private(set) var sourceFps = FpsCounter(window: 2)
    private(set) var framesEncoded = 0
    private(set) var framesDroppedEncoder = 0
    private(set) var framesWithoutDepth = 0
    private(set) var tracking = "unavailable"
    private(set) var trackingReason: String?
    private(set) var depthAvailable = false
    private(set) var personMask: PersonMask = .off
    private(set) var lastError: String?

    init(queue: DispatchQueue, orientation: OrientationSnapshot) {
        self.queue = queue
        self.orientation = orientation
        self.metaBuilder = FrameMetaBuilder(orientation: orientation)
        super.init()
        session.delegate = self
        session.delegateQueue = queue
    }

    static var isSupported: Bool {
        ARWorldTrackingConfiguration.isSupported && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
    }

    /// Call on `queue`. The client changed: an encode started for the previous client must not reach the new one.
    func invalidateInFlight() {
        generation += 1
    }

    /// Call on `queue`.
    func apply(_ s: StreamSettings) {
        settings = s
        generation += 1
        throttle = FrameThrottle(fps: s.fps)
        if running { personMask = resolvePersonMask() }
    }

    private func resolvePersonMask() -> PersonMask {
        guard settings.personMask else { return .off }
        return ARWorldTrackingConfiguration.supportsFrameSemantics([.sceneDepth, .personSegmentationWithDepth])
            ? .active : .unsupported
    }

    /// Call on `queue`. A new session id each time capture starts.
    func start() {
        guard !running else { return }
        guard Self.isSupported else {
            lastError = "ARWorldTracking with sceneDepth is not supported on this device"
            onError?(lastError!)
            return
        }
        running = true
        generation += 1
        lastError = nil
        metaBuilder = FrameMetaBuilder(orientation: orientation)
        throttle.reset()
        sentFps = FpsCounter(window: 2)
        sourceFps = FpsCounter(window: 2)
        // Ask for person segmentation whenever supported (fallback: sceneDepth only, reported in status);
        // `settings.personMask` only controls whether the section is sent.
        let config = ARWorldTrackingConfiguration()
        if ARWorldTrackingConfiguration.supportsFrameSemantics([.sceneDepth, .personSegmentationWithDepth]) {
            config.frameSemantics = [.sceneDepth, .personSegmentationWithDepth]
        } else {
            config.frameSemantics = [.sceneDepth]
        }
        personMask = resolvePersonMask()
        let session = self.session
        DispatchQueue.main.async { session.run(config, options: [.resetTracking, .removeExistingAnchors]) }
    }

    /// Call on `queue`.
    func stop() {
        guard running else { return }
        running = false
        interrupted = false
        generation += 1
        tracking = "unavailable"
        trackingReason = nil
        depthAvailable = false
        sentFps.reset()
        sourceFps.reset()
        let session = self.session
        DispatchQueue.main.async { session.pause() }
    }

    // MARK: ARSessionDelegate (on `queue`)

    func session(_ session: ARSession, didFailWithError error: Error) {
        lastError = error.localizedDescription
        running = false
        interrupted = false
        generation += 1
        sentFps.reset()
        sourceFps.reset()
        onError?(lastError!)
    }

    func sessionWasInterrupted(_ session: ARSession) {
        guard running else { return }
        interrupted = true
        generation += 1  // frames encoded before the interruption are stale
        tracking = "unavailable"
        trackingReason = "interrupted"
        depthAvailable = false
        onInterruptionChange?()
    }

    func sessionInterruptionEnded(_ session: ARSession) {
        guard interrupted else { return }
        interrupted = false
        onInterruptionChange?()
    }

    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        guard running, !interrupted else { return }
        sourceFps.record(timestamp: frame.timestamp)
        let trackingInput = Self.tracking(frame.camera.trackingState)
        tracking = trackingInput.stateString
        if case .limited(let r) = trackingInput { trackingReason = r } else { trackingReason = nil }
        depthAvailable = frame.sceneDepth != nil
        onPreviewFrame?(frame)

        guard wantsFrames(), throttle.shouldSend(timestamp: frame.timestamp) else { return }
        guard let depth = frame.sceneDepth else {
            framesWithoutDepth += 1
            return
        }
        if encoding {
            framesDroppedEncoder += 1
            return
        }

        // Copy the small planes now so the ARFrame is released at the end of this callback.
        var sections = [Self.withPlane(depth.depthMap) { PlanePacking.depthSection($0) }]
        if let conf = depth.confidenceMap {
            sections.append(Self.withPlane(conf) { PlanePacking.u8Section(name: "confidence", $0) })
        }
        if personMask == .active, let seg = frame.segmentationBuffer {
            sections.append(Self.withPlane(seg) { PlanePacking.personMaskSection($0) })
        }
        let k = frame.camera.intrinsics
        let t = frame.camera.transform
        let intrinsics: [Float] = [k.columns.0, k.columns.1, k.columns.2].flatMap { [$0.x, $0.y, $0.z] }
        let transform: [Float] = [t.columns.0, t.columns.1, t.columns.2, t.columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] }
        let reference = frame.camera.imageResolution
        // Orientation snapshot + the matching ARKit displayTransform (viewport = upright image size: no crop).
        let frameOrientation = orientation.current
        var displayTransform: [Double]?
        if let o = frameOrientation, let ui = UIInterfaceOrientation(rawValue: o.uiKitRawValue) {
            let vp = o.uprightViewport(imageWidth: Double(reference.width), imageHeight: Double(reference.height))
            displayTransform = displayTransformNumbers(
                frame.displayTransform(for: ui, viewportSize: CGSize(width: vp.width, height: vp.height)))
        }
        let image = frame.capturedImage
        let timestamp = frame.timestamp
        let frameId = nextFrameId
        nextFrameId += 1
        let builder = metaBuilder
        let s = settings
        let gen = generation
        encoding = true

        encodeQueue.async { [weak self] in
            guard let self else { return }
            let message: [UInt8]?
            if let jpeg = self.jpeg(image, width: s.rgbWidth, height: s.rgbHeight, quality: s.jpegQuality) {
                let meta = builder.build(
                    frameId: frameId, arkitTimestamp: timestamp, sentAtMs: FrameMetaBuilder.unixMs(),
                    intrinsicsColumnMajor: intrinsics, referenceWidth: Int(reference.width),
                    referenceHeight: Int(reference.height), cameraTransformColumnMajor: transform,
                    tracking: trackingInput, orientation: frameOrientation, displayTransform: displayTransform)
                let rgb = SectionInput(name: "rgb", format: "jpeg", width: s.rgbWidth, height: s.rgbHeight, data: jpeg)
                message = try? encodeFrameMessage(meta: meta, sections: [rgb] + sections)
            } else {
                message = nil
            }
            self.queue.async {
                self.encoding = false
                guard self.running, gen == self.generation else { return }
                guard let message else {
                    self.framesDroppedEncoder += 1
                    return
                }
                self.framesEncoded += 1
                self.sentFps.record(timestamp: ProcessInfo.processInfo.systemUptime)
                self.onFrame?(message)
            }
        }
    }

    // MARK: helpers

    private func jpeg(_ buffer: CVPixelBuffer, width: Int, height: Int, quality: Double) -> [UInt8]? {
        let src = CIImage(cvPixelBuffer: buffer)
        let sx = CGFloat(width) / src.extent.width
        let sy = CGFloat(height) / src.extent.height
        let scaled = src.transformed(by: CGAffineTransform(scaleX: sx, y: sy))
        let opts = [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): quality]
        guard let data = ciContext.jpegRepresentation(of: scaled, colorSpace: colorSpace, options: opts) else { return nil }
        return [UInt8](data)
    }

    private static func withPlane<T>(_ buffer: CVPixelBuffer, _ body: (PlaneView) -> T) -> T {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        let view = PlaneView(
            base: UnsafeRawPointer(CVPixelBufferGetBaseAddress(buffer)!),
            width: CVPixelBufferGetWidth(buffer), height: CVPixelBufferGetHeight(buffer),
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer))
        return body(view)
    }

    static func tracking(_ s: ARCamera.TrackingState) -> TrackingInput {
        switch s {
        case .normal: return .normal
        case .notAvailable: return .notAvailable
        case .limited(let r):
            switch r {
            case .initializing: return .limited(reason: "initializing")
            case .excessiveMotion: return .limited(reason: "excessiveMotion")
            case .insufficientFeatures: return .limited(reason: "insufficientFeatures")
            case .relocalizing: return .limited(reason: "relocalizing")
            @unknown default: return .limited(reason: "unknown")
            }
        }
    }
}
