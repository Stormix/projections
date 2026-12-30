// swift-tools-version: 6.4
// The package of the "{{id}}" projection's extractor. Projections builds and runs it with `swift run`.
//
// It depends on the Swift extractor SDK (ProjectionsExtractor), which comes with the Projections CLI: when the CLI runs
// this package, it names its copy's directory in PROJECTIONS_SWIFT_SDK, so nothing of the SDK needs to be in this
// repository. Built any other way (from Xcode, say), the package resolves the SDK from its mirror repository at this
// CLI's version, once the mirror publishes it.
import PackageDescription

let sdk: Package.Dependency =
    if let path = Context.environment["PROJECTIONS_SWIFT_SDK"] {
        .package(name: "projections-swift", path: path)
    } else {
        .package(url: "https://github.com/githubnext/projections-swift", exact: "{{version}}")
    }

let package = Package(
    name: "{{name}}",
    platforms: [.macOS(.v15)],
    dependencies: [sdk],
    targets: [
        .executableTarget(
            name: "Extract",
            dependencies: [.product(name: "ProjectionsExtractor", package: "projections-swift")],
            path: "Sources"
        )
    ],
    swiftLanguageModes: [.v6]
)
