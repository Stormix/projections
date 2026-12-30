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
| `<id>/` | One built-in extractor: `src/lib.rs` (descriptor, trust rule, `collect`), `README.md`, `tests/cases/` (its [end-to-end cases](#end-to-end-cases)), `tests/fixtures/` and, when it runs an ecosystem program, `helper/` |
| `<library>/` | A composable built-in's public library, its core and stages: each one is named under `library:` in `.built-ins/extractors/<id>.yaml` and linked from the built-in's README |
| `sdk/` | The public Rust [extractor SDK](sdk/README.md), the only Projections library extractors depend on |
| `sdk-go/` | The public [Go extractor SDK](sdk-go/README.md), a Go module for custom extractors written in Go |
| `sdk-java/` | The public [Java extractor SDK](sdk-java/README.md), for custom extractors written in Java, built with the JDK alone |
| `sdk-swift/` | The public [Swift extractor SDK](sdk-swift/README.md), for custom extractors written in Swift, with Foundation alone |
| `sdk-elixir/` | The public [Elixir extractor SDK](sdk-elixir/README.md), for custom extractors written in Elixir, with Elixir and OTP alone |
| `sdk-php/` | The public [PHP extractor SDK](sdk-php/README.md), for custom extractors written in PHP, with PHP's bundled extensions alone |
| `sdk-ruby/` | The public [Ruby extractor SDK](sdk-ruby/README.md), the `githubnext-projections` gem, for custom extractors written in Ruby, with Ruby's standard library alone |
| `catalog/` | The registry of the built-in extractors, in published order ([catalog](catalog/README.md)) |
| `dotnet-support/` | The shared .NET helper and build orchestration for `dotnet-public-api`, `dotnet-di` and `efcore-schema`, and what runs `aspire-app-model`'s program ([.NET support](dotnet-support/README.md)) |
| `typescript-support/` | Builds the self-contained Node helper for `typescript-public-api`, `effect-di`, `nestjs-di` and `nestjs-routes`, and the Rust code that runs it ([TypeScript support](typescript-support/README.md)) |
| `go-support/` | The toolchain runner for the Go extractors, whose programs are in the Go SDK ([Go support](go-support/README.md)) |
| `ruby-support/` | The reader for declarative Ruby and ActiveSupport's inflections that `rails-schema` and `rails-routes` share ([Ruby support](ruby-support/README.md)) |
| `elixir-support/` | Interim: the bridge that runs the Elixir built-ins' programs ([Elixir support](elixir-support/README.md)) |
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

## End-to-end cases

A built-in's end-to-end tests are data, so a contributor adds one by adding
files, whatever language the extractor is written in. Rust test code is for the
CLI and for what a case can't express
([decision 0065](../../.decisions/0065-end-to-end-tests-are-data-cases.md)). One
runner, `tools/scripts/extractor-cases.mjs`, runs every case through the
`projections` CLI, as a user runs it: it copies the repository to a scratch
directory, commits it, writes a definition beside its files and runs
`projections show` offline, without the extraction cache. It compares the
outcome with the files the case expects, byte for byte. A case is a directory
`<id>/tests/cases/<case>/`:

<!-- prettier-ignore -->
| File | What it holds |
| --- | --- |
| `case.yaml` | `description` (what the case shows, and why its outcome is right), and optionally `requires`, `trust`, `inputs`, `execution`, `repository` and `expected` |
| `repo/` | The repository it examines; or `before/` and `after/`, two revisions it compares |
| `expected.json` | The extraction, as `projections show --json` gives it |
| `expected-failure.json` | Instead, the failure: the CLI's error `code`, the extractor's `summary` and its `first` error |
| `expected-warnings.json` | The warnings the extractor reported, when it reported any |
| `expected-before.json`, `expected-after.json`, `expected-comparison.json` | For `before/` and `after/`: each side's extraction (or `expected-<side>-failure.json`, `expected-<side>-warnings.json`) and `projections compare`'s comparison of the two |

In `case.yaml`:

- `requires` lists the toolchains it runs, each alone or with its oldest version
  (`go>=1.24`, `python>=3.9`, `java>=17`, `dotnet`, `node`). Where one isn't
  installed the case is skipped, and the runner says why; where
  `PROJECTIONS_REQUIRE_TOOLCHAINS` names it (comma-separated, as the CI jobs
  that install it set it), the case fails instead.
- `trust: true` runs it with `--trust`.
- `inputs` and `execution` go into the definition, over the extractor's template
  (`projections extractor view <id> --json`).
- `repository` names another directory under the extractor's `tests/`, relative
  to the case (`../flags/repo`), or one for each side, so cases can share one.
- `expected` names the file that holds the expected extraction when it isn't
  beside the case: a renderer's scenario fixture that is the extractor's own
  output, say.

The runner copies the extractor's `tests/` directory, so a repository's relative
paths resolve as they do in the checkout: a `go.mod` in `tests/cases/chi/repo/`
can replace a module with a stand-in in `tests/fixtures/stubs/`. What differs
from machine to machine is written as a placeholder: the scratch repository as
`<repository>`, and the home directory as `~`.

```sh
npm run tools -- test packages/extractors/<id>                        # its crate's tests, then its cases
npm run tools -- test extractor-cases                                 # every built-in's cases
PROJECTIONS_UPDATE_GOLDEN=1 npm run tools -- test extractor-cases --filter <id>/<case>   # write what a case expects
```

`tools test` builds the CLI first when it is out of date (`--no-build` uses it
as it is), so bless through it. The runner alone
(`node tools/scripts/extractor-cases.mjs`, with `--bless` to write) runs
`packages/cli/dist/projections` as it is, holding the extractors as they were
when it was built, or the CLI `--cli` or `PROJECTIONS_CLI` names; `--keep` keeps
each case's scratch copy.
[Contribute a built-in extractor](../../docs/guides/contribute-a-built-in-extractor.md#what-the-tests-cover)
says how a case fits a built-in's tests.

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
| `helpers/python-extractors` | `sdk-python`'s programs (`cmd`) and its libraries' packages (`django/projections_django`, `django-schema`'s with its helper and `django-migrations`', and `python/projections_python`, with the `python-public-api` helper, which uses only Python's standard library), until they publish ([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)) |
| `helpers/elixir-extractors` | `sdk-elixir`'s sources the Elixir built-ins' programs run with, which the machine's Elixir compiles in memory: the SDK's (`lib`), the programs (`cmd`) and the libraries' (`elixir/lib`, the reader of Elixir source, and `ecto/lib` and `phoenix/lib`, the built-ins'), until they publish ([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)) |
| `helpers/php-extractors` | `sdk-php`'s `autoload.php` and `src`, the PHP SDK, its programs (`cmd`) and its libraries' (`php-api`, `php-public-api`'s, and `laravel`, `laravel-schema`'s and `laravel-routes`', each with its `autoload.php`), which use only PHP's built-in extensions, until they publish ([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)) |
| `helpers/java-programs` | The Java built-ins' programs, first-party code only, built by `sdk-java/scripts/publish.mjs`: `projections-spring-di.jar` (the Java SDK, `projections-spring`, whose resources hold the helper's source, and the entry), run with the project's own JDK, and `projections-jpa-schema.jar` (the Java SDK, `jpa` and the entry), run with the machine's Java |
| `helpers/node/extractor.mjs` | `typescript-support/dist/extractor.mjs` (one bundled file) |

## Runtime requirements

Every built-in extractor needs only the Projections executable and the toolchain
the examined project already uses. Helpers ship with the executable and never
download dependencies while extracting; a missing or unsupported toolchain fails
with an explicit error, never a fallback.

Built-ins for a code ecosystem are moving, one at a time, to extractors in that
ecosystem's language, on its SDK, including those that read source statically
and need nothing today. From the release that moves one, it needs that
ecosystem's runtime on `PATH`: Python 3.9 or newer for `django-migrations`,
Elixir 1.16 or newer for `ecto-schema` and `phoenix-routes`, Go 1.24 or newer
for `go-orm-schema`, PHP 8.3 or newer for `php-public-api`, `laravel-schema` and
`laravel-routes`, a JDK 17 or newer for `jpa-schema`, and Node.js for
`prisma-schema` (Node.js 20 or newer for `nestjs-routes`). Projections assumes
the runtime is already there, on CI machines and dev boxes, and never installs
it. A moved built-in that still only reads files still needs no `--trust`. It's
a deliberate trade: a team customizes the extractor in the language it already
writes
([decision 0092](../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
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
| `aspire-app-model` | The .NET 10 runtime (no SDK) on `PATH`, outside the repository, which runs its prebuilt program, except at a revision without C#: it reads the AppHost's C# and project files as text and never builds or runs them, so it needs no `--trust` ([Aspire app model](aspire-app-model/README.md)). Before this release it needed nothing ([0092][0092]) |
| `django-schema` | Python with the project's Django, and Python 3.9 or newer on `PATH`, outside the repository, which runs its program ([Django](django-schema/README.md)) |
| `django-migrations` | Python 3.9 or newer on `PATH`, outside the repository, which runs its program, except at a revision without migrations: it reads the migrations as text and never imports them or the project, so it needs no `--trust` ([Django migrations](django-migrations/README.md)). Before this release it needed nothing ([0092][0092]) |
| `jpa-schema` | Java 17 or newer (a JDK or a JRE) on `PATH`, outside the repository, which runs its program, except for a snapshot: it reads the sources as text, so it needs no `--trust` ([JPA schema](jpa-schema/README.md), [Java support](java-support/README.md)). Before this release it needed nothing ([0092][0092]) |
| `spring-di` | A JDK 17+ with `javac`, which runs its prebuilt program and compiles the helper, and the project's Gradle or Maven (wrapper or on PATH); Spring Boot 3.0+ ([Spring](spring-di/README.md), [Java support](java-support/README.md)) |
| `php-public-api` | PHP 8.3 or newer on `PATH`, outside the repository, which runs its program (`php -n`), except at a revision without `composer.json`. It reads the sources as text, so it needs no `--trust`; on macOS and Windows from a copy with no links in it ([PHP public API](php-public-api/README.md)). Before this release it needed nothing ([0092][0092]) |
| `laravel-schema` | PHP 8.3 or newer on `PATH`, outside the repository, which runs its program (`php -n`), except at a revision without migrations or a schema dump. It reads them as text, so it needs no `--trust`; on macOS and Windows from a copy with no links in it ([Laravel schema](laravel-schema/README.md)). Before this release it needed nothing ([0092][0092]) |
| `laravel-routes` | PHP 8.3 or newer on `PATH`, outside the repository, which runs its program (`php -n`), except at a revision without route files or a routing registration. It reads them as text, so it needs no `--trust`; on macOS and Windows from a copy with no links in it ([Laravel routes](laravel-routes/README.md)). Before this release it needed nothing ([0092][0092]) |
| `cargo-dependencies`, `nuget-dependencies`, `terraform-infrastructure`, `azure-what-if` | The ecosystem's tool when not importing a pre-exported model |
| `swift-package-dependencies` | Nothing; a Swift toolchain only with `manifest: "dump-package"` ([Swift package dependencies](swift-package-dependencies/README.md)) |
| `python-public-api` | Python 3.9 or newer, only its standard library: it parses the sources with `ast` and never imports them ([Python public API](python-public-api/README.md)) |
| `python-dependencies` | Nothing: it reads `pyproject.toml` and the lockfile or requirements files, with no Python and no installs ([Python dependencies](python-dependencies/README.md)) |
| `bundler-dependencies`, `go-dependencies`, `mix-dependencies` | Nothing: they read `Gemfile.lock`, `go.mod`, or `mix.lock` and `mix.exs`, with no Ruby, Go or Elixir and no network ([Bundler](bundler-dependencies/README.md), [Go](go-dependencies/README.md), [Mix](mix-dependencies/README.md)) |
| `composer-dependencies` | Nothing: it reads every `composer.json` and the `composer.lock` beside it, with no PHP, Composer or network ([Composer](composer-dependencies/README.md)) |
| `ecto-schema` | Elixir 1.16 or newer on Erlang/OTP 25 or newer, on `PATH` outside the repository, unless the revision has no Elixir sources or migrations. It reads them as text, never compiling or running the application, so it needs no `--trust`, Mix or database ([Ecto schema](ecto-schema/README.md)). It used to need nothing ([0092][0092]) |
| `phoenix-routes` | Elixir 1.16 or newer on Erlang/OTP 25 or newer, on `PATH` outside the repository, unless the revision has no router to discover. It reads the router as text, never compiling the application, so it needs no `--trust`, Mix or dependencies ([Phoenix routes](phoenix-routes/README.md)). It used to need nothing ([0092][0092]) |
| `nestjs-routes` | Node.js 20+: it reads the controllers' TypeScript source as files, with no TypeScript compiler, `node_modules` or `--trust` ([NestJS routes](nestjs-routes/README.md)). Before this release it needed nothing ([0092][0092]) |
| `go-orm-schema` | Nothing: it reads the xorm and GORM models' struct tags from Go source, with no Go toolchain, build or database ([Go ORM schema](go-orm-schema/README.md)) |
| `drizzle-schema` | Nothing. It reads committed drizzle-kit snapshots ([Drizzle schema](drizzle-schema/README.md)) |
| `xcode-modules` | Nothing: it reads project files and sources without Xcode ([Xcode modules](xcode-modules/README.md)) |
| `openrewrite-data-tables` | Nothing: it reads the CSV data tables an OpenRewrite or Moderne run exported, with no JVM and no downloads ([OpenRewrite data tables](openrewrite-data-tables/README.md)) |
| `scip-file-references` | The project's own SCIP indexer (`scip-typescript`, `rust-analyzer`, `scip-go`, `scip-python`, …) when not reading an existing index ([SCIP](scip-file-references/README.md)) |
| `command-output` | Whatever the configured repository commands run |
| `tetragon-policies` | Nothing, or the repository's own `helm` or `kustomize` when it renders a chart or kustomization ([Tetragon policies](tetragon-policies/README.md)) |
| All others | Nothing beyond the executable |

[0092]: ../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md

`prisma-schema` parses Prisma schemas itself instead of using the project's
`prisma` installation, a deliberate exception: Prisma has no stable public API
for its schema ([Prisma](prisma-schema/README.md)). `jpa-schema` reads the JPA
annotations of Java and Kotlin entity classes itself, with its own Java program
and no build ([JPA schema](jpa-schema/README.md)). `rails-schema` and
`rails-routes` read `db/schema.rb` (or `db/structure.sql`, with sqlparser) and
`config/routes.rb` themselves instead of booting the application, so every
revision can be extracted without its gems
([Rails schema](rails-schema/README.md),
[Rails routes](rails-routes/README.md)). `phoenix-routes` reads a Phoenix router
as text too, with the machine's Elixir, instead of compiling the application
with its dependencies ([Phoenix routes](phoenix-routes/README.md)), and
`ecto-schema` reads Ecto schema modules and migrations the same way, never
compiling the application ([Ecto schema](ecto-schema/README.md)).
`nestjs-routes` reads a NestJS application's controllers' decorators the same
way, with a TypeScript scanner of its own run in Node.js, instead of booting the
application, which is the only place NestJS computes its routes
([NestJS routes](nestjs-routes/README.md)). `django-migrations` likewise reads a
Django project's committed migrations itself, as text, replaying their
operations without importing them, so it needs neither the project's environment
nor trust, only the machine's Python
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
