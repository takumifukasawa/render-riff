import ARKit
import CaptureCore
import CoreVideo
import Metal
import MetalKit
import UIKit

/// Native on-device preview (MTKView) that sits BEHIND the transparent Capacitor WKWebView.
/// Fed from the same ARSession as the sender (`submit` is called from CaptureSession.didUpdate); pixels never cross
/// the Capacitor bridge and there is no extra JPEG encode.
///
/// Threading: `submit` / `apply` / `clear` may be called from any queue; they only take a short lock, store the latest
/// ARFrame and schedule a main-thread redraw (coalesced: at most one pending). Drawing happens on the main thread, only
/// when a new frame arrived (`isPaused = true`, `enableSetNeedsDisplay = true`). Mode `off` hides the view and `submit`
/// returns before storing anything: no GPU work at all.
final class PreviewView: MTKView, MTKViewDelegate {
    private let lock = NSLock()
    private var settings = PreviewSettings.defaults
    private var latest: ARFrame?
    private var redrawPending = false
    /// Set synchronously when the app is about to resign active; nothing is submitted to Metal while set.
    private var suspended = false

    private var queue: MTLCommandQueue?
    private var pipeline: MTLRenderPipelineState?
    private var cache: CVMetalTextureCache?
    private var linear: MTLSamplerState?
    private var nearest: MTLSamplerState?
    private var dummyDepth: MTLTexture?
    private var dummyU8: MTLTexture?

    /// Uniform block; keep in sync with `PreviewShader.source` (all float4 so the layout is trivially identical).
    private struct Uniforms {
        var abcd: SIMD4<Float>  // inverse displayTransform: x' = a*x + c*y + tx, y' = b*x + d*y + ty
        var txtyNearFar: SIMD4<Float>  // tx, ty, near, far
        var alphaMode: SIMD4<Float>  // maskAlpha, mode index, 0, 0
    }

    init() {
        let device = MTLCreateSystemDefaultDevice()
        super.init(frame: .zero, device: device)
        isPaused = true
        enableSetNeedsDisplay = true
        framebufferOnly = true
        colorPixelFormat = .bgra8Unorm
        clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
        isOpaque = true
        delegate = self
        isUserInteractionEnabled = false
        guard let device, let q = device.makeCommandQueue() else {
            isHidden = true  // no Metal (rare simulator setups): stay empty, never crash
            return
        }
        queue = q
        CVMetalTextureCacheCreate(nil, nil, device, nil, &cache)
        pipeline = try? Self.makePipeline(device: device, format: colorPixelFormat)
        linear = Self.sampler(device, .linear)
        nearest = Self.sampler(device, .nearest)
        dummyDepth = Self.dummyTexture(device, .r32Float, bytes: [0, 0, 0, 0])
        dummyU8 = Self.dummyTexture(device, .r8Unorm, bytes: [0])
        isHidden = settings.mode == .off
    }

    @available(*, unavailable) required init(coder: NSCoder) { fatalError() }

    // MARK: control (any queue)

    var currentSettings: PreviewSettings {
        lock.lock(); defer { lock.unlock() }
        return settings
    }

    func apply(_ s: PreviewSettings) {
        lock.lock()
        settings = s
        if s.mode == .off { latest = nil }
        lock.unlock()
        DispatchQueue.main.async {
            self.isHidden = s.mode == .off || self.pipeline == nil
            if s.mode != .off { self.setNeedsDisplay() }
        }
    }

    /// Drop the held frame and repaint black (capture stopped). Also flushes the texture cache so the camera buffers
    /// it still references are released.
    func clear() {
        lock.lock(); latest = nil; lock.unlock()
        DispatchQueue.main.async {
            if let cache = self.cache { CVMetalTextureCacheFlush(cache, 0) }
            if !self.isHidden, !self.isSuspended { self.setNeedsDisplay() }
        }
    }

    private var isSuspended: Bool {
        lock.lock(); defer { lock.unlock() }
        return suspended
    }

    /// Stop all drawing (call from `willResignActive`, before the app leaves the foreground: Metal submissions in the
    /// background are killed by iOS). Safe from any queue; takes effect immediately for `submit` and `draw`.
    func suspend() {
        lock.lock()
        suspended = true
        latest = nil
        redrawPending = false
        lock.unlock()
        let flush = { if let cache = self.cache { CVMetalTextureCacheFlush(cache, 0) } }
        if Thread.isMainThread { flush() } else { DispatchQueue.main.async(execute: flush) }
    }

    /// Allow drawing again (`didBecomeActive`).
    func resume() {
        lock.lock(); suspended = false; lock.unlock()
        DispatchQueue.main.async { if !self.isHidden { self.setNeedsDisplay() } }
    }

    /// Called for every ARFrame on the pipeline queue. Cheap: lock + store + coalesced main-thread kick.
    func submit(_ frame: ARFrame) {
        lock.lock()
        guard settings.mode != .off, pipeline != nil, !suspended else { lock.unlock(); return }
        latest = frame
        let kick = !redrawPending
        redrawPending = true
        lock.unlock()
        if kick { DispatchQueue.main.async { self.setNeedsDisplay() } }
    }

    // MARK: MTKViewDelegate (main thread)

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        lock.lock()
        let s = settings
        let frame = latest
        let isSuspended = suspended
        redrawPending = false
        lock.unlock()
        guard !isSuspended, s.mode != .off, let queue, let pipeline, let pass = currentRenderPassDescriptor,
            let drawable = currentDrawable, let cb = queue.makeCommandBuffer()
        else { return }
        guard let enc = cb.makeRenderCommandEncoder(descriptor: pass) else { return }

        var keepAlive: [CVMetalTexture] = []
        if let frame, let y = texture(frame.capturedImage, plane: 0, .r8Unorm, &keepAlive),
            let cbcr = texture(frame.capturedImage, plane: 1, .rg8Unorm, &keepAlive)
        {
            let orientation = window?.windowScene?.interfaceOrientation ?? .portrait
            let inv = frame.displayTransform(for: orientation, viewportSize: bounds.size).inverted()
            var u = Uniforms(
                abcd: SIMD4(Float(inv.a), Float(inv.b), Float(inv.c), Float(inv.d)),
                txtyNearFar: SIMD4(Float(inv.tx), Float(inv.ty), s.near, s.far),
                alphaMode: SIMD4(s.maskAlpha, Float(s.mode.shaderIndex), 0, 0))
            let depth = frame.sceneDepth.flatMap { texture($0.depthMap, plane: nil, .r32Float, &keepAlive) }
            let conf = frame.sceneDepth?.confidenceMap.flatMap { texture($0, plane: nil, .r8Unorm, &keepAlive) }
            let seg = frame.segmentationBuffer.flatMap { texture($0, plane: nil, .r8Unorm, &keepAlive) }
            enc.setRenderPipelineState(pipeline)
            enc.setFragmentBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setVertexBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0)
            enc.setFragmentTexture(y, index: 0)
            enc.setFragmentTexture(cbcr, index: 1)
            enc.setFragmentTexture(depth ?? dummyDepth, index: 2)
            enc.setFragmentTexture(conf ?? dummyU8, index: 3)
            enc.setFragmentTexture(seg ?? dummyU8, index: 4)
            enc.setFragmentSamplerState(linear, index: 0)
            enc.setFragmentSamplerState(nearest, index: 1)
            enc.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        }
        enc.endEncoding()
        let keep = keepAlive
        cb.addCompletedHandler { _ in _ = keep }  // textures must outlive the GPU work
        cb.present(drawable)
        cb.commit()
    }

    // MARK: helpers

    private func texture(_ buffer: CVPixelBuffer, plane: Int?, _ format: MTLPixelFormat, _ keep: inout [CVMetalTexture])
        -> MTLTexture?
    {
        guard let cache else { return nil }
        let p = plane ?? 0
        let w = plane == nil ? CVPixelBufferGetWidth(buffer) : CVPixelBufferGetWidthOfPlane(buffer, p)
        let h = plane == nil ? CVPixelBufferGetHeight(buffer) : CVPixelBufferGetHeightOfPlane(buffer, p)
        var out: CVMetalTexture?
        let status = CVMetalTextureCacheCreateTextureFromImage(nil, cache, buffer, nil, format, w, h, p, &out)
        guard status == kCVReturnSuccess, let out, let tex = CVMetalTextureGetTexture(out) else { return nil }
        keep.append(out)
        return tex
    }

    private static func sampler(_ device: MTLDevice, _ filter: MTLSamplerMinMagFilter) -> MTLSamplerState? {
        let d = MTLSamplerDescriptor()
        d.minFilter = filter
        d.magFilter = filter
        d.sAddressMode = .clampToEdge
        d.tAddressMode = .clampToEdge
        return device.makeSamplerState(descriptor: d)
    }

    private static func dummyTexture(_ device: MTLDevice, _ format: MTLPixelFormat, bytes: [UInt8]) -> MTLTexture? {
        let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: 1, height: 1, mipmapped: false)
        guard let t = device.makeTexture(descriptor: d) else { return nil }
        t.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: bytes, bytesPerRow: bytes.count)
        return t
    }

    private static func makePipeline(device: MTLDevice, format: MTLPixelFormat) throws -> MTLRenderPipelineState {
        let lib = try device.makeLibrary(source: PreviewShader.source, options: nil)
        let d = MTLRenderPipelineDescriptor()
        d.vertexFunction = lib.makeFunction(name: "previewVertex")
        d.fragmentFunction = lib.makeFunction(name: "previewFragment")
        d.colorAttachments[0].pixelFormat = format
        return try device.makeRenderPipelineState(descriptor: d)
    }
}

/// Metal source compiled at runtime (no .metal build phase). The math mirrors `CaptureCore.PreviewMath`
/// (`turbo`, `depthT`, `invalidDepth`, `confidenceColor`, `ycbcrFullRangeToRGB`, `maskOverlay`); change both together.
/// Mode indices mirror `PreviewMode.shaderIndex`: 0 rgb, 1 depth, 2 mask, 3 confidence.
///
/// Orientation: the vertex shader emits viewport UV (origin top-left); the fragment stage maps it into camera-image UV
/// with the INVERSE of `ARFrame.displayTransform(for:viewportSize:)` (which already contains rotation from the
/// landscape-native sensor and the aspect-fill crop). Depth, confidence and segmentation share the camera image's
/// orientation and normalised coordinates (identity mapping, docs/references/arkit-iphone16pro.md), so one UV serves all.
enum PreviewShader {
    static let source = """
        #include <metal_stdlib>
        using namespace metal;

        struct Uniforms {
            float4 abcd;
            float4 txtyNearFar;
            float4 alphaMode;
        };
        struct VOut { float4 position [[position]]; float2 uv; };

        vertex VOut previewVertex(uint vid [[vertex_id]], constant Uniforms& u [[buffer(0)]]) {
            float2 p = float2((vid & 1) ? 1.0 : -1.0, (vid & 2) ? 1.0 : -1.0);
            float2 view = float2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
            VOut o;
            o.position = float4(p, 0.0, 1.0);
            o.uv = float2(u.abcd.x * view.x + u.abcd.z * view.y + u.txtyNearFar.x,
                          u.abcd.y * view.x + u.abcd.w * view.y + u.txtyNearFar.y);
            return o;
        }

        static float3 turbo(float t) {
            float x = clamp(t, 0.0, 1.0);
            float x2 = x * x, x3 = x2 * x, x4 = x3 * x, x5 = x4 * x;
            float r = 0.13572138 + 4.61539260 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5;
            float g = 0.09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5;
            float b = 0.10667330 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5;
            return clamp(float3(r, g, b), 0.0, 1.0);
        }

        static float3 cameraRGB(texture2d<float> yTex, texture2d<float> cbcrTex, sampler s, float2 uv) {
            float y = yTex.sample(s, uv).r;
            float2 c = cbcrTex.sample(s, uv).rg - 0.5;
            return clamp(float3(y + 1.402 * c.y, y - 0.344136 * c.x - 0.714136 * c.y, y + 1.772 * c.x), 0.0, 1.0);
        }

        fragment float4 previewFragment(VOut in [[stage_in]],
                                        constant Uniforms& u [[buffer(0)]],
                                        texture2d<float> yTex [[texture(0)]],
                                        texture2d<float> cbcrTex [[texture(1)]],
                                        texture2d<float> depthTex [[texture(2)]],
                                        texture2d<float> confTex [[texture(3)]],
                                        texture2d<float> segTex [[texture(4)]],
                                        sampler linearS [[sampler(0)]],
                                        sampler nearestS [[sampler(1)]]) {
            int mode = int(u.alphaMode.y + 0.5);
            float3 rgb = float3(0.0);
            if (mode == 0 || mode == 2) {
                rgb = cameraRGB(yTex, cbcrTex, linearS, in.uv);
                if (mode == 2) {
                    float m = segTex.sample(linearS, in.uv).r;
                    float k = clamp(m, 0.0, 1.0) * clamp(u.alphaMode.x, 0.0, 1.0);
                    rgb = mix(rgb, float3(1.0, 0.2, 0.55), k);
                }
            } else if (mode == 1) {
                float d = depthTex.sample(nearestS, in.uv).r;
                if (!(d > 0.0) || isinf(d)) {
                    rgb = float3(0.12, 0.0, 0.12);
                } else {
                    float span = max(u.txtyNearFar.w - u.txtyNearFar.z, 0.1);
                    float t = 1.0 - clamp((d - u.txtyNearFar.z) / span, 0.0, 1.0);
                    rgb = turbo(t);
                }
            } else if (mode == 3) {
                int level = int(confTex.sample(nearestS, in.uv).r * 255.0 + 0.5);
                rgb = level == 0 ? float3(0.9, 0.15, 0.15)
                    : level == 1 ? float3(0.95, 0.8, 0.1)
                    : level == 2 ? float3(0.15, 0.8, 0.3)
                    : float3(0.3, 0.3, 0.3);
            }
            return float4(rgb, 1.0);
        }
        """
}
