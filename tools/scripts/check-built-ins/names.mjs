// The built-ins check's names and limits, which the check and its language adapters share.

export const registryFile = '.built-ins'
export const design = 'docs/design/built-ins-from-public-parts.md'

/** The module path a Go module in `directory` (repository-relative) must have for `go get` to resolve it. */
export const goModulePrefix = 'github.com/githubnext/projections'
/** The public Go SDK module: any of its packages but `internal` and `cmd` ones is public API. */
export const goSdkModule = `${goModulePrefix}/packages/extractors/sdk-go`
/** The public Rust SDK crate, and the npm package that publishes the TypeScript SDKs. */
export const rustSdk = 'packages/extractors/sdk'
export const npmSdk = '@githubnext/projections-sdk'
/** The .NET SDK's directory, whose projects publish the .NET built-ins' libraries, and its core's namespace (and project). */
export const dotnetSdk = 'packages/extractors/sdk-dotnet'
export const dotnetSdkNamespace = 'GitHubNext.Projections.Extractor'
/** The Java SDK's directory, whose projects publish the Java built-ins' libraries, and its core's package. */
export const javaSdk = 'packages/extractors/sdk-java'
export const javaSdkPackage = 'com.githubnext.projections.extractor'
/** The PHP SDK's directory, beside which the PHP built-ins' libraries and programs live, and its namespace. */
export const phpSdk = 'packages/extractors/sdk-php'
export const phpSdkNamespace = 'GitHubNext\\Projections\\Extractor'
export const firstPartyScope = '@githubnext/projections-'

/** A built-in's own code stays a composition: at most this many code lines per entry file, tests excluded. */
export const entryLineCeiling = 300

/** The README heading every built-in with public parts documents its extension point under. */
export const extendingHeading = /^##\s+Extending\b/mu

/** The Python extractors' directory, whose distributions publish the Python built-ins' libraries and programs. */
export const pythonExtractors = 'packages/extractors/sdk-python'

/** The Elixir SDK's directory, beside which the Mix projects of the Elixir built-ins' libraries and programs are. */
export const elixirSdk = 'packages/extractors/sdk-elixir'

export const languages = {go: '.go', rust: '.rs', csharp: '.cs', java: '.java', python: '.py', php: '.php'}
export const scriptFile = /\.[cm]?[jt]sx?$/u
