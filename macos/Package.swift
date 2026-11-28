// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "GPUBar",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "GPUBar", path: "Sources/GPUBar")
    ]
)
