import ARKit
import Foundation

/// S02 device spike: measures ARKit sceneDepth / personSegmentationWithDepth behaviour.
/// Results only; this is not the capture pipeline. All stats are rolling (no per-frame logging).
final class DepthSpike: NSObject, ARSessionDelegate {
    enum Mode: String { case depth, depthPerson }

    private let session = ARSession()
    private let queue = DispatchQueue(label: "dev.renderriff.spike")
    private var phase: Phase?
    private(set) var phases: [[String: Any]] = []
    private(set) var support: [String: Bool] = [:]
    var onFinished: (() -> Void)?

    static func fourcc(_ f: OSType) -> String {
        let b = [UInt8((f >> 24) & 255), UInt8((f >> 16) & 255), UInt8((f >> 8) & 255), UInt8(f & 255)]
        let printable = b.allSatisfy { $0 >= 32 && $0 < 127 }
        return printable ? String(bytes: b, encoding: .ascii)! : "0x" + String(f, radix: 16)
    }

    static func describe(_ pb: CVPixelBuffer?) -> [String: Any]? {
        guard let pb else { return nil }
        return [
            "w": CVPixelBufferGetWidth(pb), "h": CVPixelBufferGetHeight(pb),
            "format": fourcc(CVPixelBufferGetPixelFormatType(pb)),
            "bytesPerRow": CVPixelBufferGetBytesPerRow(pb),
            "planes": CVPixelBufferGetPlaneCount(pb),
        ]
    }

    func probeSupport() -> [String: Bool] {
        let combos: [(String, ARConfiguration.FrameSemantics)] = [
            ("sceneDepth", [.sceneDepth]),
            ("smoothedSceneDepth", [.smoothedSceneDepth]),
            ("personSegmentationWithDepth", [.personSegmentationWithDepth]),
            ("sceneDepth+personSegmentationWithDepth", [.sceneDepth, .personSegmentationWithDepth]),
            ("smoothedSceneDepth+personSegmentationWithDepth", [.smoothedSceneDepth, .personSegmentationWithDepth]),
        ]
        var r: [String: Bool] = [:]
        for (n, s) in combos { r[n] = ARWorldTrackingConfiguration.supportsFrameSemantics(s) }
        support = r
        spikeLog("[spike] supportsFrameSemantics \(r)")
        return r
    }

    /// Fallback order: sceneDepth+person, then sceneDepth only (person-only is not useful without depth).
    func semantics(for mode: Mode) -> ARConfiguration.FrameSemantics {
        switch mode {
        case .depth: return [.sceneDepth]
        case .depthPerson:
            let both: ARConfiguration.FrameSemantics = [.sceneDepth, .personSegmentationWithDepth]
            return ARWorldTrackingConfiguration.supportsFrameSemantics(both) ? both : [.sceneDepth]
        }
    }

    func run(mode: Mode, seconds: Double) {
        queue.async {
            let cfg = ARWorldTrackingConfiguration()
            cfg.frameSemantics = self.semantics(for: mode)
            self.phase = Phase(mode: mode.rawValue, semantics: String(describing: cfg.frameSemantics), duration: seconds)
            self.session.delegateQueue = self.queue
            self.session.delegate = self
            self.session.run(cfg, options: [.resetTracking, .removeExistingAnchors])
            self.queue.asyncAfter(deadline: .now() + seconds) { self.finishPhase() }
        }
    }

    func stop() { session.pause() }

    private func finishPhase() {
        guard let p = phase else { return }
        phases.append(p.summary())
        phase = nil
        NSLog("[spike] phase done %@", p.mode)
        onFinished?()
    }

    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        phase?.record(frame)
    }

    func session(_ session: ARSession, didFailWithError error: Error) {
        NSLog("[spike] session error %@", error.localizedDescription)
        phase?.errors.append(error.localizedDescription)
    }
}

private final class Phase {
    let mode: String, semantics: String, duration: Double
    var errors: [String] = []
    var frames = 0, depthFrames = 0, segFrames = 0, estFrames = 0, confFrames = 0
    var lastTs: TimeInterval?
    var deltas: [Double] = []
    var firstTs: TimeInterval?, endTs: TimeInterval = 0
    var tracking: [String: Int] = [:]
    var captured: [String: Any]?, depth: [String: Any]?, conf: [String: Any]?
    var seg: [String: Any]?, est: [String: Any]?
    var intrinsics: [String: Any]?
    var mappings: [[String: Any]] = []
    var lastMapFrame = -1000

    init(mode: String, semantics: String, duration: Double) {
        self.mode = mode; self.semantics = semantics; self.duration = duration
    }

    func record(_ f: ARFrame) {
        frames += 1
        if firstTs == nil { firstTs = f.timestamp }
        endTs = f.timestamp
        if let l = lastTs { deltas.append(f.timestamp - l) }
        lastTs = f.timestamp
        let t: String
        switch f.camera.trackingState {
        case .normal: t = "normal"
        case .notAvailable: t = "notAvailable"
        case .limited(let r): t = "limited:\(r)"
        }
        tracking[t, default: 0] += 1
        if captured == nil {
            var c = DepthSpike.describe(f.capturedImage) ?? [:]
            c["hasMetalCompat"] = true
            captured = c
            let k = f.camera.intrinsics
            intrinsics = [
                "fx": k[0][0], "fy": k[1][1], "cx": k[2][0], "cy": k[2][1],
                "imageResolution": [Int(f.camera.imageResolution.width), Int(f.camera.imageResolution.height)],
            ]
        }
        if let d = f.sceneDepth {
            depthFrames += 1
            if depth == nil { depth = DepthSpike.describe(d.depthMap) }
            if let cm = d.confidenceMap {
                confFrames += 1
                if conf == nil { conf = DepthSpike.describe(cm) }
            }
        }
        if let s = f.segmentationBuffer {
            segFrames += 1
            if seg == nil { seg = DepthSpike.describe(s) }
        }
        if let e = f.estimatedDepthData {
            estFrames += 1
            if est == nil { est = DepthSpike.describe(e) }
        }
        if let s = f.segmentationBuffer, let d = f.sceneDepth, frames - lastMapFrame >= 20, mappings.count < 6 {
            lastMapFrame = frames
            if let m = analyze(seg: s, depth: d.depthMap, est: f.estimatedDepthData, frame: f) { mappings.append(m) }
        }
    }

    func summary() -> [String: Any] {
        let span = endTs - (firstTs ?? endTs)
        let sorted = deltas.sorted()
        func pct(_ p: Double) -> Double { sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * p))] }
        let dms: [String: Double] = ["min": (sorted.first ?? 0) * 1000, "median": pct(0.5) * 1000, "p95": pct(0.95) * 1000, "max": (sorted.last ?? 0) * 1000]
        var r: [String: Any] = [:]
        r["mode"] = mode; r["semantics"] = semantics; r["plannedSeconds"] = duration
        r["frames"] = frames; r["spanSeconds"] = span
        r["fps"] = span > 0 ? Double(frames - 1) / span : 0.0
        r["deltaMs"] = dms
        r["depthFrames"] = depthFrames; r["confidenceFrames"] = confFrames
        r["segmentationFrames"] = segFrames; r["estimatedDepthFrames"] = estFrames
        r["tracking"] = tracking; r["errors"] = errors; r["mappings"] = mappings
        r["capturedImage"] = captured; r["depthMap"] = depth; r["confidenceMap"] = conf
        r["segmentationBuffer"] = seg; r["estimatedDepthData"] = est; r["camera"] = intrinsics
        return r
    }

    /// Compares the person mask with depthMap under 4 orientation hypotheses (identity, flip u, flip v, both).
    /// A correct mapping puts person pixels at a near-constant, nearer depth than their surroundings.
    private func analyze(seg: CVPixelBuffer, depth: CVPixelBuffer, est: CVPixelBuffer?, frame: ARFrame) -> [String: Any]? {
        CVPixelBufferLockBaseAddress(seg, .readOnly); CVPixelBufferLockBaseAddress(depth, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(seg, .readOnly); CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        let sw = CVPixelBufferGetWidth(seg), sh = CVPixelBufferGetHeight(seg), sb = CVPixelBufferGetBytesPerRow(seg)
        let dw = CVPixelBufferGetWidth(depth), dh = CVPixelBufferGetHeight(depth), db = CVPixelBufferGetBytesPerRow(depth)
        guard let sp = CVPixelBufferGetBaseAddress(seg), let dp = CVPixelBufferGetBaseAddress(depth),
              CVPixelBufferGetPixelFormatType(depth) == kCVPixelFormatType_DepthFloat32 else { return nil }
        func m(_ x: Int, _ y: Int) -> UInt8 { sp.load(fromByteOffset: y * sb + x, as: UInt8.self) }
        func d(_ x: Int, _ y: Int) -> Float { dp.load(fromByteOffset: y * db + x * 4, as: Float.self) }
        var count = 0, minX = sw, minY = sh, maxX = -1, maxY = -1
        var sx = 0.0, sy = 0.0
        var values = Set<UInt8>()
        for y in 0..<sh { for x in 0..<sw {
            let v = m(x, y); values.insert(v)
            if v > 127 { count += 1; sx += Double(x); sy += Double(y); minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y) }
        } }
        let cover = Double(count) / Double(sw * sh)
        guard cover > 0.005 else { return ["personCoverage": cover, "note": "no person (coverage < 0.5%)"] }
        let cu = sx / Double(count) / Double(sw), cv = sy / Double(count) / Double(sh)
        var hyp: [String: Any] = [:]
        var bestName = "", bestScore = -Double.infinity
        for (name, fu, fv) in [("identity", false, false), ("flipU", true, false), ("flipV", false, true), ("flipUV", true, true)] {
            var inS = 0.0, inS2 = 0.0, inN = 0.0, outS = 0.0, outN = 0.0
            var y = 0
            while y < sh {
                var x = 0
                while x < sw {
                    var u = (Double(x) + 0.5) / Double(sw), v = (Double(y) + 0.5) / Double(sh)
                    if fu { u = 1 - u }; if fv { v = 1 - v }
                    let z = Double(d(min(dw - 1, Int(u * Double(dw))), min(dh - 1, Int(v * Double(dh)))))
                    if z > 0 && z.isFinite {
                        if m(x, y) > 127 { inS += z; inS2 += z * z; inN += 1 } else { outS += z; outN += 1 }
                    }
                    x += 2
                }
                y += 2
            }
            guard inN > 0, outN > 0 else { continue }
            let inM = inS / inN, outM = outS / outN
            let sd = max(0, inS2 / inN - inM * inM).squareRoot()
            let score = (outM - inM) / (sd + 0.05)  // nearer-than-surround and tight = good
            hyp[name] = ["meanDepthInMask": inM, "stdInMask": sd, "meanDepthOutside": outM, "score": score]
            if score > bestScore { bestScore = score; bestName = name }
        }
        var out: [String: Any] = [
            "seg": ["w": sw, "h": sh, "distinctValues": values.sorted().map { Int($0) }],
            "depth": ["w": dw, "h": dh],
            "personCoverage": cover,
            "bboxUV": [Double(minX) / Double(sw), Double(minY) / Double(sh), Double(maxX + 1) / Double(sw), Double(maxY + 1) / Double(sh)],
            "centroidUV": [cu, cv],
            "orientationHypotheses": hyp, "bestHypothesis": bestName,
            "sameAspect": abs(Double(sw) / Double(sh) - Double(dw) / Double(dh)) < 0.01,
            "capturedAspect": Double(CVPixelBufferGetWidth(frame.capturedImage)) / Double(CVPixelBufferGetHeight(frame.capturedImage)),
        ]
        // Sample a person pixel (centroid, snapped to nearest masked pixel) and the depth at the same normalized UV.
        var px = Int(cu * Double(sw)), py = Int(cv * Double(sh))
        if m(px, py) <= 127 {
            outer: for r in 1..<max(sw, sh) { for dy in -r...r { for dx in -r...r where max(abs(dx), abs(dy)) == r {
                let x = px + dx, y = py + dy
                if x >= 0, y >= 0, x < sw, y < sh, m(x, y) > 127 { px = x; py = y; break outer }
            } } }
        }
        let u = (Double(px) + 0.5) / Double(sw), v = (Double(py) + 0.5) / Double(sh)
        var sample: [String: Any] = ["segPixel": [px, py], "uv": [u, v], "maskValue": Int(m(px, py)),
            "depthAtSameUV": Double(d(min(dw - 1, Int(u * Double(dw))), min(dh - 1, Int(v * Double(dh)))))]
        if let est {
            CVPixelBufferLockBaseAddress(est, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(est, .readOnly) }
            let ew = CVPixelBufferGetWidth(est), eh = CVPixelBufferGetHeight(est), eb = CVPixelBufferGetBytesPerRow(est)
            if let ep = CVPixelBufferGetBaseAddress(est), CVPixelBufferGetPixelFormatType(est) == kCVPixelFormatType_DepthFloat32 {
                let ex = min(ew - 1, Int(u * Double(ew))), ey = min(eh - 1, Int(v * Double(eh)))
                let h = ep.load(fromByteOffset: ey * eb + ex * 4, as: Float.self)
                sample["estimatedDepthAtSameUV"] = Double(h)
                sample["estimatedSize"] = [ew, eh]
                // Fraction of mask pixels that also have non-zero estimatedDepth (same-grid check when sizes match).
                if ew == sw && eh == sh {
                    var both = 0, tot = 0
                    for y in stride(from: 0, to: sh, by: 2) { for x in stride(from: 0, to: sw, by: 2) where m(x, y) > 127 {
                        tot += 1; if ep.load(fromByteOffset: y * eb + x * 4, as: Float.self) > 0 { both += 1 }
                    } }
                    sample["maskPixelsWithEstimatedDepth"] = tot > 0 ? Double(both) / Double(tot) : 0
                }
            }
        }
        out["sample"] = sample
        return out
    }
}

/// Debug breadcrumbs: devicectl --console does not show NSLog/os_log, so also append to Documents/spike.log.
func spikeLog(_ line: String) {
    print(line); fflush(stdout)
    NSLog("%@", line)
    guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    let url = dir.appendingPathComponent("spike.log")
    let data = (line + "\n").data(using: .utf8)!
    if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(data); try? h.close() } else { try? data.write(to: url) }
}
