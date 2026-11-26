/// A read-only view of one pixel plane, shaped like a locked CVPixelBuffer plane
/// (`CVPixelBufferGetBaseAddress`, width, height, `CVPixelBufferGetBytesPerRow`).
public struct PlaneView {
    public var base: UnsafeRawPointer
    public var width: Int
    public var height: Int
    public var bytesPerRow: Int

    public init(base: UnsafeRawPointer, width: Int, height: Int, bytesPerRow: Int) {
        self.base = base; self.width = width; self.height = height; self.bytesPerRow = bytesPerRow
    }
}

/// Copies planes out of (padded) pixel buffers into tightly packed wire sections.
public enum PlanePacking {
    /// Rows packed to `width * bytesPerPixel` bytes each.
    public static func packRows(_ p: PlaneView, bytesPerPixel: Int) -> [UInt8] {
        let tight = p.width * bytesPerPixel
        precondition(p.bytesPerRow >= tight, "bytesPerRow \(p.bytesPerRow) < width*bpp \(tight)")
        let count = tight * p.height
        return [UInt8](unsafeUninitializedCapacity: count) { buf, initialized in
            guard let dst = buf.baseAddress else { initialized = 0; return }
            if p.bytesPerRow == tight {
                UnsafeMutableRawPointer(dst).copyMemory(from: p.base, byteCount: count)
            } else {
                for y in 0..<p.height {
                    UnsafeMutableRawPointer(dst + y * tight).copyMemory(from: p.base + y * p.bytesPerRow, byteCount: tight)
                }
            }
            initialized = count
        }
    }

    /// `sceneDepth.depthMap` (DepthFloat32, metres). Host byte order is little-endian on Apple silicon/ARM.
    public static func depthSection(_ p: PlaneView) -> SectionInput {
        SectionInput(name: "depth", format: "f32", width: p.width, height: p.height, data: packRows(p, bytesPerPixel: 4))
    }

    /// One-byte-per-pixel plane (e.g. `sceneDepth.confidenceMap`).
    public static func u8Section(name: String, _ p: PlaneView) -> SectionInput {
        SectionInput(name: name, format: "u8", width: p.width, height: p.height, data: packRows(p, bytesPerPixel: 1))
    }

    /// `segmentationBuffer`: 0 = background, 255 = person (any non-zero is normalised to 255).
    public static func personMaskSection(_ p: PlaneView) -> SectionInput {
        var s = u8Section(name: "personMask", p)
        for i in s.data.indices where s.data[i] != 0 && s.data[i] != 255 { s.data[i] = 255 }
        return s
    }
}
