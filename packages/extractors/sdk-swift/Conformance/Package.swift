// swift-tools-version: 6.4
// The Swift SDK's conformance driver (docs/contracts/extractors.md#conformance), apart from the published package: it
// uses the SDK through its public API alone.
import PackageDescription

let package = Package(
    name: "projections-swift-conformance",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "..")],
    targets: [
        .executableTarget(
            name: "ProjectionsConformance",
            dependencies: [
                .product(name: "ProjectionsExtractor", package: "sdk-swift"),
                .product(name: "ProjectionsExtractorTesting", package: "sdk-swift"),
            ]
        )
    ],
    swiftLanguageModes: [.v6]
)
