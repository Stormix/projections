// swift-tools-version: 6.4
// The Swift extractor SDK (README.md): Foundation alone, for Swift 6.4, on Linux, macOS and Windows.
import PackageDescription

let package = Package(
    name: "projections-swift",
    platforms: [.macOS(.v15)],
    products: [
        .library(name: "ProjectionsExtractor", targets: ["ProjectionsExtractor"]),
        .library(name: "ProjectionsExtractorTesting", targets: ["ProjectionsExtractorTesting"]),
    ],
    targets: [
        .target(name: "ProjectionsExtractor"),
        .target(name: "ProjectionsExtractorTesting", dependencies: ["ProjectionsExtractor"]),
        .testTarget(
            name: "ProjectionsExtractorTests", dependencies: ["ProjectionsExtractor", "ProjectionsExtractorTesting"]),
    ],
    swiftLanguageModes: [.v6]
)
