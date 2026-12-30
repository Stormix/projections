# Packages

The first open-source release ships the CLI, the VS Code extension, and the
GitHub Action, along with a single npm
package—**`@githubnext/projections-sdk`**—for developers building custom
renderers.

> [!NOTE]
> **Decided: a release asset, not npm, at first.** Because npm publishing is
> still awaiting security approval, the npm publishing workflow remains inert
> (see [npm publishing](../maintainers/npm-publishing.md)). In the meantime,
> every GitHub release attaches the packed tarball,
> `githubnext-projections-sdk-<version>.tgz`, alongside the CLI executables with
> a `.sha256` checksum and a build provenance attestation. Renderers depend on
> it by URL
> (`https://github.com/githubnext/projections/releases/download/v<version>/githubnext-projections-sdk-<version>.tgz`),
> which `projections init --renderer custom` writes automatically. If your
> environment cannot download release assets, you can add this repository as a
> Git submodule and build and pack the tarball locally.
> [Install @githubnext/projections-sdk](../guides/develop-a-renderer.md#install-githubnextprojections-sdk)
> walks through both approaches.

Here is what each entry point in `@githubnext/projections-sdk` exports:

<!-- prettier-ignore -->
| Entry | Contents |
|---|---|
| `@githubnext/projections-sdk/kit` | The renderer kit's framework-free half: the comparison model, step timeline and staged motion, graph layout, diff mode, change status, colors and presentation helpers. Neither it nor anything it loads imports React |
| `@githubnext/projections-sdk/kit/react` | The renderer kit's React half, the default way to write a renderer: the shell (`mountRenderer`), graph canvas, components and hooks |
| `@githubnext/projections-sdk/kit/base.css` and `/kit/react.css` | The kit's plain CSS: `base.css`, the shared look for any renderer, and `react.css`, `base.css` plus the React components' rules |
| `@githubnext/projections-sdk/renderer` and `/renderer/icons.css` | The renderer SDK: the [frame protocol](renderer-frames.md) client, presentation and interpolation helpers, interactions, rings and languages, and the icon tokens. It imports no React |
| `@githubnext/projections-sdk/renderer/react` | The renderer SDK's React hooks (`useRenderer`, `useInteractions`) |
| `@githubnext/projections-sdk/vite` | The renderer build (Node) |
| `@githubnext/projections-sdk/testing` | The built-in renderer checks and Playwright fixtures (Node; loads Playwright) |
| `@githubnext/projections-sdk/schemas` | The document types |

- **Why one package.** Authors—mostly of custom renderers—only need to install a
  single dependency at a single version. Running
  `projections init --renderer custom` scaffolds a renderer wired up to it, with
  the built-in checks already hooked into `npm test`. Because the kit is the
  default starting point, new renderers begin compliant with the same checks
  every built-in renderer passes. Inside this repository, the code remains split
  across internal workspaces (`packages/renderers/sdk`,
  `packages/renderers/kit`, `packages/renderers/testing`, `schemas`), and
  `packages/sdk/` bundles both their JavaScript and type declarations with
  [tsdown](https://tsdown.dev) so nothing in the published package references an
  internal workspace.
- **Dependencies.** React and react-dom are optional peer dependencies and are
  never bundled. `/kit/react` and `/renderer/react` require them, while a
  framework-free renderer using `/kit`, `/kit/base.css`, and `/renderer`
  installs and builds without React at all. Vite is a peer dependency of
  `/vite`, and Playwright is an optional peer loaded only by `/testing`.
  Third-party libraries used by the kit and SDK (ELK, Lucide, TypeBox, and
  others) remain regular dependencies so a renderer's own build attributes them
  in `THIRD_PARTY_NOTICES.txt`. GitHub Linguist's language data ships as its own
  file under `vendor/linguist/` with its license.
- **Version.** The package and the CLI always release together at the same
  version, so install the package version that matches `projections --version`.
  Both `projections doctor` and `projections check` warn if a renderer's package
  version drifts. Every release attaches the tarball, and once npm publishing is
  approved and configured, releases will also publish it to npm with provenance
  (see [npm publishing](../maintainers/npm-publishing.md)).
- **Not published.** Every other workspace in this repository stays private: the
  hosts (`host`, `host-vscode`), the engine, the comparator runtime, the
  Action's scripts, the built-in renderers (which are embedded in and served by
  the CLI), and the internal SDK, kit, testing, and schemas workspaces that feed
  the published package. Those are implementation details and may change freely
  between releases. The CLI itself ships as a native executable through
  installers and GitHub Releases—never npm—and no Rust crate is published
  (`publish = false`). JSON Schemas are published separately on their own host,
  as described in the contracts overview. To present saved extractions and
  comparisons without the host, use the CLI's self-contained pages (see
  [viewing saved documents outside the CLI](../guides/embedding.md#viewing-saved-documents-outside-the-cli)).

CI verifies the package in the exact form it will be shipped by running
`npm run check:pack --workspace packages/sdk`. That check inspects the tarball's
contents, validates every entry point and its types under both
`moduleResolution` `bundler` and `node16`, builds a React-free renderer with
Vite alone on `/kit`, `/kit/base.css`, and `/renderer` to confirm no React leaks
into the bundle, and scaffolds a renderer with
`projections init --renderer custom` that installs the tarball, builds, and
passes all checks. The release workflow runs the same verification against the
attached tarball using the release's own Linux executable, ensuring the
scaffolded renderer works against the tarball's release URL
(`node packages/sdk/scripts/check-pack.mjs --tarball FILE`).

## .NET extractor packages

The .NET extractor SDK and the .NET built-ins' libraries are NuGet packages
under `GitHubNext.Projections.*`, at the CLI's version. They aren't on NuGet.org
yet: every release attaches each `.nupkg` with a `.sha256` and the release's
attestation, and a team adds them as a local folder source
([installing](../../packages/extractors/sdk-dotnet/README.md#installing)). CI
packs them on every change to the SDK and fails when a package's contents or
metadata drift from what `packages/extractors/sdk-dotnet/packages.json` records,
and the release installs them from a local folder before attaching them
([NuGet publishing](../maintainers/nuget-publishing.md)).

## The Java extractor SDK

The Java extractor SDK ships the same way, as a release asset until Maven
Central is approved: every release attaches
`githubnext-projections-maven-<version>.zip`, a Maven repository holding
`com.githubnext.projections:projections-extractor`,
`com.githubnext.projections:projections-extractor-testing` and
`com.githubnext.projections:projections-spring` (`spring-di`'s library) at the
CLI's version, which a team unzips and adds as a file repository
([installing](../../packages/extractors/sdk-java/README.md#installing)). Its
artifacts depend on the JDK alone, from Java 17
([why](../../packages/extractors/sdk-java/README.md#why-it-is-built-this-way)).
The `java` gate packs and proves the repository on every change, and the release
proof does it again on the attached zip.

## The Swift extractor SDK

The Swift extractor SDK is a SwiftPM package, `projections-swift`, with the
libraries `ProjectionsExtractor` and `ProjectionsExtractorTesting`, at the CLI's
version. SwiftPM resolves a package from a repository with `Package.swift` at
its root, so it ships from a mirror repository, `githubnext/projections-swift`,
which each release syncs and tags with its version without the `v` once the
owner configures it ([the Swift mirror](../maintainers/swift-mirror.md)). Every
release also attaches `githubnext-projections-swift-<version>.tar.gz`, the same
package in a `projections-swift/` directory, which a team unpacks and depends on
by path until the mirror syncs
([installing](../../packages/extractors/sdk-swift/README.md#installing)). It
depends on Foundation alone, from Swift 6.4
([why it is built this way](../../packages/extractors/sdk-swift/README.md#why-it-is-built-this-way)).
The `swift` gate packs and proves the archive on every change, and the release
proof does it again on the attached archive.

## The PHP extractor SDK

The PHP extractor SDK ships as a release asset too, until Packagist reads its
mirror repository: every release attaches
`githubnext-projections-php-<version>.zip`, the Composer package
`githubnext/projections-php` at the CLI's version, which a team installs from a
Composer `artifact` repository, or unzips and adds as a `path` repository
([installing](../../packages/extractors/sdk-php/README.md#installing)). It
depends on PHP 8.3 and its bundled extensions alone
([why](../../packages/extractors/sdk-php/README.md#why-it-is-built-this-way)).
The `php` gate packs and proves the archive on every change, and the release
proof does it again on the attached zip
([Packagist publishing](../maintainers/packagist-publishing.md)).

## The Elixir extractor SDK

The Elixir extractor SDK is the Hex package `githubnext_projections`, at the
CLI's version, which depends on Elixir and OTP alone, from Elixir 1.16
([why](../../packages/extractors/sdk-elixir/README.md#why-it-is-built-this-way)).
Until publishing to hex.pm is configured
([Hex publishing](../maintainers/hex-publishing.md)), every release attaches
`githubnext_projections-<version>.tar`, the package tarball Hex would publish,
and a team adds the package from the repository at the release's tag
([installing](../../packages/extractors/sdk-elixir/README.md#installing)). The
`elixir` gate packs and proves the tarball on every change, and the release
proof does it again on the attached one.

## The Python extractor SDK and libraries

The Python extractor SDK is the distribution `githubnext-projections`, imported
as `projections`, and the Python built-ins' libraries are
`githubnext-projections-django` and `githubnext-projections-python`, each at the
CLI's version, needing Python 3.9 or newer; each library requires the SDK at
exactly its version. Until publishing to PyPI is configured
([PyPI publishing](../maintainers/pypi-publishing.md)), every release attaches a
wheel and an sdist of each, with a `.sha256` and the release's attestation, and
a team installs the wheels with pip from a directory of its own
([installing](../../packages/cli/python/README.md#install-it-from-a-release)).
The `python-dists` gate builds and proves them on every change to them, and the
release proof does it again, installing the wheels it attaches into a fresh
virtual environment and running extractors from them.

## The Ruby extractor SDK

The Ruby extractor SDK ships as a release asset too, until rubygems.org
publishing is approved: every release attaches
`githubnext-projections-<version>.gem`, at the CLI's version, which a team
installs from the release or adds with Bundler's `git:` and `glob:`
([installing](../../packages/extractors/sdk-ruby/README.md#installing)). It
depends on what Ruby installs alone, from Ruby 3.3
([why it is built this way](../../packages/extractors/sdk-ruby/README.md#why-it-is-built-this-way)).
The `ruby` gate builds and proves the gem on every change, and the release proof
does it again on the attached gem
([RubyGems publishing](../maintainers/rubygems-publishing.md)).
