// swift-tools-version: 6.4
// The Swift extractor SDK (README.md): Foundation alone, for Swift 6.4, on Linux, macOS and Windows.
import PackageDescription

let package = Package(
    name: "projections-swift",
    platforms: [.macOS(.v15)],
    products: [
        .library(name: "ProjectionsExtractor", targets: ["ProjectionsExtractor"])
    ],
    targets: [
        .target(name: "ProjectionsExtractor"),
        .testTarget(name: "ProjectionsExtractorTests", dependencies: ["ProjectionsExtractor"]),
    ],
    swiftLanguageModes: [.v6]
)
