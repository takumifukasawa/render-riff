// swift-tools-version: 5.9
import PackageDescription

// ARKit-independent capture logic. Builds and tests on macOS (`swift test`); consumed by the iOS app target.
// Depends on the stdlib-only wire format (packages/frame-format-swift) and re-exports it.
let package = Package(
    name: "CaptureCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "CaptureCore", targets: ["CaptureCore"])
    ],
    dependencies: [
        .package(name: "FrameFormat", path: "../../../packages/frame-format-swift")
    ],
    targets: [
        .target(name: "CaptureCore", dependencies: [.product(name: "FrameFormat", package: "FrameFormat")]),
        .testTarget(name: "CaptureCoreTests", dependencies: ["CaptureCore"]),
    ]
)
