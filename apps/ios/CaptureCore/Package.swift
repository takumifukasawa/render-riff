// swift-tools-version: 5.9
import PackageDescription

// ARKit-independent capture logic. Builds and tests on macOS (`swift test`); consumed by the iOS app target.
let package = Package(
    name: "CaptureCore",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [
        .library(name: "CaptureCore", targets: ["CaptureCore"])
    ],
    targets: [
        .target(name: "CaptureCore"),
        .testTarget(name: "CaptureCoreTests", dependencies: ["CaptureCore"]),
    ]
)
