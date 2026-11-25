// swift-tools-version:6.0
// FrameFormat: Swift implementation of the render-riff wire format v1.
// The TS package (packages/frame-format) is the source of truth; see its README.md.
import PackageDescription

let package = Package(
    name: "FrameFormat",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "FrameFormat", targets: ["FrameFormat"]),
    ],
    targets: [
        .target(name: "FrameFormat"),
        .testTarget(name: "FrameFormatTests", dependencies: ["FrameFormat"]),
    ]
)
