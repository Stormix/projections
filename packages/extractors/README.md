---
description: The built-in extractors, one Rust crate each
icon: pickaxe
---

# Extractors

Each built-in extractor is its own Rust crate, `projections-extractor-<id>`,
with its code, README, fixtures and any ecosystem helper together. To add one,
read
[contribute a built-in extractor](../../docs/guides/contribute-a-built-in-extractor.md)
first.

<!-- Per-built-in entries (a built-in's library, its status) belong in .built-ins and the built-in's README, not here. -->
<!-- prettier-ignore -->
| Directory | Contents |
| --- | --- |
| `<id>/` | One built-in extractor: `src/lib.rs` (descriptor, trust rule, `collect`), `README.md`, `tests/fixtures/` and, when it runs an ecosystem program, `helper/` |
| `<library>/` | A composable built-in's public library, its core and stages: each one is named under `library:` in `.built-ins/extractors/<id>.yaml` and linked from the built-in's README |
| `sdk/` | The public Rust [extractor SDK](sdk/README.md), the only Projections library extractors depend on |
| `sdk-go/` | The public [Go extractor SDK](sdk-go/README.md), a Go module for custom extractors written in Go |
| `sdk-java/` | The public [Java extractor SDK](sdk-java/README.md), for custom extractors written in Java, built with the JDK alone |
| `catalog/` | The registry of the built-in extractors, in published order ([catalog](catalog/README.md)) |
| `dotnet-support/` | The shared .NET helper and build orchestration for `dotnet-public-api`, `dotnet-di` and `efcore-schema` ([.NET support](dotnet-support/README.md)) |
| `typescript-support/` | Builds the self-contained Node helper for `typescript-public-api`, `effect-di` and `nestjs-di`, and the Rust code that runs it ([TypeScript support](typescript-support/README.md)) |
| `go-support/` | The toolchain runner for the Go extractors, whose programs are in the Go SDK ([Go support](go-support/README.md)) |
| `ruby-support/` | The reader for declarative Ruby and ActiveSupport's inflections that `rails-schema` and `rails-routes` share ([Ruby support](ruby-support/README.md)) |
| `elixir-support/` | The reader for Elixir source that `phoenix-routes` and `ecto-schema` share ([Elixir support](elixir-support/README.md)) |
| `swift-support/` | The Swift lexer, package manifest readers and `Package.resolved` shared by the Swift extractors ([Swift support](swift-support/README.md)) |

Built-in extractors are deterministic: the same revision produces the same
extraction, in a stable order, from declared or resolved structure rather than
observed behavior (see
[determinism and authority](../../docs/models/domain-model/extension-points.md#determinism-and-authority)).

Extractors depend on the SDK, never on the CLI, runner or Engine. Each built-in
runs as its own process, `projections __extract <id>`, which reads the public
extractor request, dispatches through `catalog` and writes the extraction; the
runner starts it, supervises it and normalizes its extraction exactly as it does
a custom extractor's.

## Embedded helpers

A source build resolves helpers from their crates. The released executable (and
`npm run build`'s `packages/cli/dist/projections`) embeds them; the first
extraction that needs one unpacks the complete set into the per-user cache and
verifies it on every use (see
[helper cache](../../docs/runner/caches.md#helper-cache)).
`PROJECTIONS_COLLECTOR_ASSETS` names a directory with the same layout instead:

<!-- prettier-ignore -->
| Path | Source |
| --- | --- |
| `helpers/go` | `sdk-go`, the Go SDK module, whose programs the Go built-ins run; it uses only the Go standard library |
| `helpers/dotnet` | The slim prebuilt `dotnet-support/helper` (`Projections.Dotnet.dll`, `.deps.json` and `.runtimeconfig.json`, first-party code only), published by `dotnet-support/scripts/publish.mjs` |
| `helpers/python-sdk` | `packages/cli/python/projections`, the Python SDK's module, which the Python built-ins' programs import |
| `helpers/python-extractors` | `sdk-python`'s programs (`cmd`) and its libraries' packages (`django/projections_django`, with the `django-schema` helper), until they publish to PyPI ([0061](../../.decisions/0061-python-extractors-bundled-until-pypi.md)) |
| `helpers/python-public-api` | `python-public-api/helper`, which uses only Python's standard library |
| `helpers/spring` | `spring-beans/helper`, first-party Java source compiled with the project's own JDK |
| `helpers/node/extractor.mjs` | `typescript-support/dist/extractor.mjs` (one bundled file) |

## Runtime requirements

Every built-in extractor needs only the Projections executable and the toolchain
the examined project already uses. Helpers ship with the executable and never
download dependencies while extracting; a missing or unsupported toolchain fails
with an explicit error, never a fallback.

Built-ins for a code ecosystem are moving, one at a time, to extractors in that
ecosystem's language, on its SDK, including those that read source statically
and need nothing today. From the release that moves one, it needs that
ecosystem's runtime on `PATH`: Python 3.9 or newer for `django-migrations`, Go
1.24 or newer for `go-orm-schema`, a JDK 17 or newer for `jpa-schema` and
Node.js for `prisma-schema`. Projections assumes the runtime is already there,
on CI machines and dev boxes, and never installs it. A moved built-in that still
only reads files still needs no `--trust`. It's a deliberate trade: a team
customizes the extractor in the language it already writes
([decision 0067](../../.decisions/0067-built-ins-move-to-their-ecosystem-runtime.md)).
The table below says what each needs in this release.

<!-- prettier-ignore -->
| Extractors | Requires |
| --- | --- |
| `typescript-public-api` | Node.js 20+ and the repository's own installed `typescript` 5.x/6.x (or `@typescript/typescript6` beside TypeScript 7) ([TypeScript support](typescript-support/README.md)) |
| `effect-di` | Node.js 20+, the repository's own installed `typescript` 5.x/6.x and Effect 3 declarations ([Effect](effect-di/README.md)) |
| `nestjs-di` | Node.js 20+, the repository's own installed `typescript` 5.x/6.x and `@nestjs/core` 9.3+ ([NestJS](nestjs-di/README.md)) |
| `swift-public-api` | The package's Swift toolchain 5.9+, which builds it, when not importing symbol graphs ([Swift public API](swift-public-api/README.md)) |
| `go-public-api` | Go 1.24+ ([Go public API](go-public-api/README.md), [Go support](go-support/README.md)) |
| `go-request-flows` | Go 1.24+; it type-checks the module and never runs it ([Go request flows](go-request-flows/README.md), [Go support](go-support/README.md)) |
| `rust-public-api` | The project's Cargo with a nightly toolchain for rustdoc JSON format 61 ([Rust public API](rust-public-api/README.md)) |
| `dotnet-public-api`, `dotnet-di`, `efcore-schema` | .NET SDK 8.0.100+; the slim helper ships prebuilt and uses the SDK's Roslyn and the application's own dependency injection and EF Core ([.NET support](dotnet-support/README.md)) |
| `django-schema` | Python with the project's Django, and Python 3.9 or newer on `PATH`, outside the repository, which runs its program ([Django](django-schema/README.md)) |
| `spring-di` | A JDK 17+ with `javac` and the project's Gradle or Maven (wrapper or on PATH); Spring Boot 3.0+ ([Spring](spring-di/README.md)) |
| `cargo-dependencies`, `nuget-dependencies`, `terraform-infrastructure`, `azure-what-if` | The ecosystem's tool when not importing a pre-exported model |
| `swift-package-dependencies` | Nothing; a Swift toolchain only with `manifest: "dump-package"` ([Swift package dependencies](swift-package-dependencies/README.md)) |
| `python-public-api` | Python 3.9 or newer, only its standard library: it parses the sources with `ast` and never imports them ([Python public API](python-public-api/README.md)) |
| `python-dependencies` | Nothing: it reads `pyproject.toml` and the lockfile or requirements files, with no Python and no installs ([Python dependencies](python-dependencies/README.md)) |
| `bundler-dependencies`, `go-dependencies`, `mix-dependencies` | Nothing: they read `Gemfile.lock`, `go.mod`, or `mix.lock` and `mix.exs`, with no Ruby, Go or Elixir and no network ([Bundler](bundler-dependencies/README.md), [Go](go-dependencies/README.md), [Mix](mix-dependencies/README.md)) |
| `composer-dependencies` | Nothing: it reads every `composer.json` and the `composer.lock` beside it, with no PHP, Composer or network ([Composer](composer-dependencies/README.md)) |
| `phoenix-routes`, `ecto-schema` | Nothing: they read the router, schema modules and migrations, with no Elixir, Mix or database ([Phoenix routes](phoenix-routes/README.md), [Ecto schema](ecto-schema/README.md)) |
| `nestjs-routes` | Nothing: it reads the controllers' TypeScript source, with no Node, TypeScript compiler or `node_modules` ([NestJS routes](nestjs-routes/README.md)) |
| `go-orm-schema` | Nothing: it reads the xorm and GORM models' struct tags from Go source, with no Go toolchain, build or database ([Go ORM schema](go-orm-schema/README.md)) |
| `drizzle-schema` | Nothing. It reads committed drizzle-kit snapshots ([Drizzle schema](drizzle-schema/README.md)) |
| `xcode-modules` | Nothing: it reads project files and sources without Xcode ([Xcode modules](xcode-modules/README.md)) |
| `openrewrite-data-tables` | Nothing: it reads the CSV data tables an OpenRewrite or Moderne run exported, with no JVM and no downloads ([OpenRewrite data tables](openrewrite-data-tables/README.md)) |
| `scip-file-references` | The project's own SCIP indexer (`scip-typescript`, `rust-analyzer`, `scip-go`, `scip-python`, …) when not reading an existing index ([SCIP](scip-file-references/README.md)) |
| `command-output` | Whatever the configured repository commands run |
| `tetragon-policies` | Nothing, or the repository's own `helm` or `kustomize` when it renders a chart or kustomization ([Tetragon policies](tetragon-policies/README.md)) |
| All others | Nothing beyond the executable |

`prisma-schema` parses Prisma schemas itself instead of using the project's
`prisma` installation, a deliberate exception: Prisma has no stable public API
for its schema ([Prisma](prisma-schema/README.md)). `jpa-schema` reads the JPA
annotations of Java and Kotlin entity classes itself, without a JDK or a build
([JPA schema](jpa-schema/README.md)). `rails-schema` and `rails-routes` read
`db/schema.rb` (or `db/structure.sql`, with sqlparser) and `config/routes.rb`
themselves instead of booting the application, so every revision can be
extracted without its gems ([Rails schema](rails-schema/README.md),
[Rails routes](rails-routes/README.md)). `phoenix-routes` and `ecto-schema` read
a Phoenix router and Ecto schema modules and migrations the same way, instead of
compiling the application with its dependencies
([Phoenix routes](phoenix-routes/README.md),
[Ecto schema](ecto-schema/README.md)). `nestjs-routes` reads a NestJS
application's controllers' decorators the same way, with a TypeScript scanner of
its own, instead of booting the application, which is the only place NestJS
computes its routes ([NestJS routes](nestjs-routes/README.md)).
`django-migrations` likewise reads a Django project's committed migrations
itself, replaying their operations without Python, so it needs neither the
project's environment nor trust
([Django migrations](django-migrations/README.md)). `go-orm-schema` reads the
struct tags of the models a Go application registers with xorm or GORM, without
building it or running the ORM ([Go ORM schema](go-orm-schema/README.md)).

The examined project's installed Node packages are resolved from the repository
checkout, because materialized revisions omit ignored files such as
`node_modules`; one installation examines every compared revision, as a
toolchain on `PATH` does. For `typescript-public-api` this includes the types of
installed dependencies, while workspace packages linked there are read from the
examined revision; `nestjs-di` loads the application's packages from there too.
The project's own dependencies (its NuGet packages, Go modules) remain the
project's. .NET restores follow the repository's NuGet configuration and
otherwise reuse your NuGet global packages folder; grant a prepared cache
through `execution.environment` to extract offline.

Extractors are **not** network or filesystem sandboxed. Built-in and custom
extractors, the ecosystem tools they run and the repository code those tools
execute have your user's privileges: they can read and write files, reach the
network and use any credentials in the granted environment. `--trust` is the
control; an environment allowlist limits what is passed along, not what the
process can do. Optional container isolation (`--container-image`) is the only
stronger boundary.

## Ecosystem extractors

`cargo-dependencies`, `nuget-dependencies`, `terraform-infrastructure`,
`azure-what-if`, `github-actions-jobs` and `scip-file-references` share these
rules. All imported JSON/YAML paths are repository-relative regular files,
disallow traversal and symlinks, and are limited to 32 MiB. Imports do **not**
require trust. Native tools require `--trust`, run without a shell, and honor
the projection execution timeout. Tool failure, malformed input, unknown schema
versions, and unresolved required dependencies are errors—not empty or
source-regex-derived approximations.

Configure these keys inside a projection's `inputs`. Paths to executable tools
can be absolute, including portable SDK installations. SDK environment variables
must be listed in `execution.environment` (for example `RUSTUP_HOME`,
`CARGO_HOME`, `GOMODCACHE`, `GOOS`, `GOARCH`, `GOFLAGS`); the runner gives every
extractor Projections' own Go build cache in `GOCACHE` and a Cargo target
directory in `CARGO_TARGET_DIR`. Tool execution can compile repository code and
download dependencies; only trust reviewed repositories. Normal fixture tests do
not execute ecosystem tools.

### Verification and CI

Hermetic tests read captured real Cargo and Terraform models, realistic NuGet
restore assets and Actions YAML from each extractor's `tests/fixtures`:

```sh
cargo test -p projections-cli --test extractors
```

Opt-in native tests **fail**, rather than skip, when a dependency is missing:

```sh
PROJECTIONS_NATIVE_ECOSYSTEMS=1 \
PROJECTIONS_GO=/portable/go/bin/go \
PROJECTIONS_TERRAFORM=/portable/terraform \
PROJECTIONS_DOTNET_EXECUTABLE=/portable/dotnet/dotnet \
PROJECTIONS_CARGO=/portable/cargo/bin/cargo \
PROJECTIONS_SCIP_TYPESCRIPT=/portable/scip-typescript \
CARGO_HOME=/portable/cargo \
cargo test -p projections-cli --test native_tools
```

The executable variables default to PATH when omitted. The Go helper uses only
the standard library, so the Go suite runs with `GOPROXY=off` and empty module
caches. Tests create and clean scratch repositories under
`packages/cli/target/native-tool-tests`, not system temp paths. The native NuGet
test requires the .NET 8 SDK (or a newer SDK with the .NET 8 targeting pack). It
creates a small project, actually executes `dotnet restore` with
`Microsoft.Extensions.DependencyInjection` 8.0.1, then collects the generated
`obj/project.assets.json` without trust. Assertions cover the direct package,
its transitive Abstractions dependency, resolved versions and graph
relationships. Restore uses the existing NuGet cache or the official NuGet feed;
`NUGET_PACKAGES` can select a prepopulated CI cache. Package vulnerability
auditing is disabled for this bounded restore test. Missing SDKs or failed
restores fail the native suite.

These suites were ported from the former TypeScript extractor tests to Rust,
which now runs the shipped extractors. The Cargo, Go and NuGet suites were
verified locally on macOS arm64 with Cargo 1.97.1, Go 1.27.1, .NET SDK 9.0.318
and Node 26.12.1. The Terraform suite was verified with OpenTofu 1.12.6
(`PROJECTIONS_TERRAFORM=$(command -v tofu)`); it also runs where CI selects
`PROJECTIONS_NATIVE_ECOSYSTEMS=1` with Terraform provisioned.
