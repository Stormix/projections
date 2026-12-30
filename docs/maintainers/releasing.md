# Releasing

This guide covers how Projections is versioned, how to bump versions across the
monorepo, and how to cut and verify a release.

## One version

Everything under `packages/` ships together under a single **release version**.
Because the repository [layout](../../CONTRIBUTING.md#layout) places everything
that ships (and everything a shipped artifact depends on) inside `packages/`,
the rule is automatic and needs no manual allowlist:

- The Cargo workspace's `[workspace.package] version` in `Cargo.toml`, inherited
  by every crate in `packages/` via `version.workspace = true`. This is the
  version dist releases, and the version `projections --version` prints when the
  CLI is built from that release's commit (tagged `v<version>`). Built from any
  other commit, the CLI prints `<next>-dev.<commit>`, such as
  `0.3.4-dev.57230f1` after `0.3.3`: the next patch, or the release named by
  `PROJECTIONS_NEXT_VERSION` at build time, and the seven-character commit.
  `npm run tools -- install` packs the SDK and the VS Code extension under the
  same version (adding `.dirty.<timestamp>` for uncommitted changes).
- The `version` field of every npm workspace in `packages/` —
  `@githubnext/projections-sdk` (`packages/sdk`), the renderers along with their
  harness and testing workspaces, the host, the Inspector, the schemas, the
  JavaScript packages for the Engine and comparator runtime, the CLI wrapper,
  the VS Code extension (whose `.vsix` is named
  `projections-vscode-<version>-<target>.vsix` and bundles the matching CLI),
  and the GitHub Action's scripts.
- The `[project] version` of the Python extractor SDK, `githubnext-projections`
  (`packages/cli/python/pyproject.toml`): each `pyproject.toml` in `packages/`
  that `.sdks/` names as an SDK's manifest.
- The `<Version>` of the .NET extractor SDK's packages,
  `GitHubNext.Projections.*`
  (`packages/extractors/sdk-dotnet/Directory.Build.props`): each
  `Directory.Build.props` in `packages/` that `.sdks/` names as an SDK's
  manifest, which every package under it packs with
  ([NuGet publishing](nuget-publishing.md)).
- The `version` of the PHP extractor SDK, `githubnext/projections-php`
  (`packages/extractors/sdk-php/composer.json`): each `composer.json` in
  `packages/` that `.sdks/` names as an SDK's manifest
  ([Packagist publishing](packagist-publishing.md)).
- Every internal dependency between those packages. Workspaces pin each other to
  the exact release version (`"@githubnext/projections-schemas": "0.1.0"`), as
  do versioned Cargo path dependencies.
- `Cargo.lock` and `package-lock.json`, which reflect those versions.

Workspaces and crates outside `packages/` (`tools/`, `examples/`) never ship:
they stay `private` (`publish = false` for Rust crates) at `0.0.0`, while
depending on `packages/` at the release version. The repository root's
`package.json` isn't a published package and stays at `0.0.0` too. The GitHub
Action has no separate version — `uses: githubnext/projections@v0.1.0` (or
`@v0`) _is_ its version, and it installs the matching CLI release. Likewise the
Go extractor SDK (`packages/extractors/sdk-go`): a Go module has no version in
its `go.mod`, only the tag `packages/extractors/sdk-go/v0.1.0`, which the
release creates (see [Cutting a release](#cutting-a-release)). The Swift
extractor SDK (`packages/extractors/sdk-swift`) has none in its `Package.swift`
either: its source archive takes `Cargo.toml`'s version, and its mirror
repository's tag is that version without the `v`
([the Swift mirror](swift-mirror.md)).

Note that the release version is separate from the protocol and schema versions.
Those are [contracts](../contracts.md#versioning-and-publishing) with their own
major version (`v0` in `$id`s, `protocolVersion: 0`) that normal releases do not
bump.

## Bumping the version

A single command updates the release version across all manifests and both
lockfiles, matching what `cargo update --workspace` and
`npm install --package-lock-only` produce. It also assembles the changelog
fragments into the version's [release notes](#release-notes):

```sh
npm run tools -- version 0.2.0
npm ci && cargo check --workspace --locked   # confirm both lockfiles
```

It prints every file it touched, including `CHANGELOG.md` and the fragments it
deleted. If a fragment is invalid, the command lists the problem and changes
nothing. Folding the fragments looks up each entry's credit on GitHub with `gh`,
as `gh` is signed in (see [credit](#credit)), so the bump needs the network;
`--offline` folds without it, for a local preview. Review the release notes,
commit everything together (for example, "Release 0.2.0"), and merge through the
normal PR flow with the `no changelog` label. For a prerelease, use a tag like
`0.2.0-beta.1`.

## Checking the version

```sh
npm run tools -- version                 # every shipped manifest agrees
npm run tools -- version --tag v0.2.0    # ... and is the tag's version
```

This check only reads files, so it finishes almost instantly with no build or
network calls. If any shipped manifest, inter-package dependency, or lockfile is
out of sync — or if anything outside `packages/` isn't private at `0.0.0` — it
fails and prints the exact file and line.

`npm run check` runs this automatically via `npm run check:versions` (the
`versions` gate of `tools check`), so CI catches partial bumps right away. The
release workflow also runs it against the release tag before building (in the
release inputs job), before packing `@githubnext/projections-sdk` (in the
release proof), and before publishing to npm (`publish-npm.yml`). dist itself
rejects any tag that doesn't match the CLI's version.

## A major release

A major release (`1.0.0`, `2.0.0` and their prereleases) replaces the schema
versions before it, so it requires the removal ledger for that major to have no
entries ([0093](../../.decisions/0093-schema-field-replaced-in-three-steps.md)).
For `1.0.0` that's
[`packages/schemas/removed-in-v1.json`](../../packages/schemas/removed-in-v1.json):
every field in its `removals` must already be left out of its schema's next
major, and its entry moved by hand to `removed`.
`npm run tools -- version 1.0.0` refuses to bump while entries remain, naming
each one and changing nothing, and the version check fails a major version set
by hand the same way.

## Release notes

Each release pulls its notes from its section in
[`CHANGELOG.md`](../../CHANGELOG.md), headed by its tag (`## v0.2.0`). When dist
plans the release, it uses that heading as the GitHub release title and places
the section body above its auto-generated install instructions. A prerelease
without its own section falls back to its base version's section
(`v0.2.0-beta.1` uses `## v0.2.0`, titled `v0.2.0-beta.1`), so release
candidates and the final release share one set of notes. If no section exists,
the release shows only dist's install instructions.

Pull requests don't edit `CHANGELOG.md`. Instead, each adds a fragment in
[`changelog.d/`](../../changelog.d/README.md), a file named after the pull
request with its section and entries. Separate files let pull requests merge
without conflicting. A pull request that users won't notice carries the
`no changelog` label instead, and the Changelog workflow
(`.github/workflows/changelog.yml`) checks for one or the other. Call out
**Behaviour changes**: anything that might make a previously passing check,
command, or workflow fail or behave differently, along with what users need to
adjust. Keep each paragraph and list item on a single line because GitHub can
treat hard line breaks as visible line breaks (`.oxfmtrc.json` leaves fragments
and `CHANGELOG.md` unwrapped).

Don't quote a credential in the notes, not even a placeholder such as
`Authorization: Bearer KEY`: GitHub Actions masks such text as a secret, and the
notes travel to the release's later jobs in dist's manifest, a job output the
runner then drops, so the release skips its builds and approval and fails at
announce (v0.7.0-rc.1 did). The `changelog` gate checks fragments and
`CHANGELOG.md` for it, and `release-notes.mjs check` checks dist's manifest.

`npm run tools -- version <version>` assembles the fragments into that version's
section, using a fixed section order and fragment order within each section,
then deletes them. Prerelease notes go under the base version (`0.2.0-beta.1`
writes `## v0.2.0`), and the final release adds any newer fragments to that
section and points its renderer authors' upgrade line at the final release.
Before bumping, preview the release notes with
`npm run tools -- changelog <version>`. Add an intro with a `section: intro`
fragment (or write it directly in `CHANGELOG.md` after the bump), and edit the
assembled release notes so they read well as a whole. dist also bundles
`CHANGELOG.md` into every CLI archive next to the README and license.

### Credit

Contributors write no credit in their fragments. When the bump folds them, each
entry ends with "Thanks to @handle." for the people outside the team who wrote
the pull request it names: its author and its merge commit's `Co-authored-by`
trailers, without bots or coding agents.
[`changelog.d/credit.json`](../../changelog.d/credit.json) lists the team and
the coding agents' emails; add a new maintainer there. The bump looks up every
pull request with `gh api graphql` before it changes anything, and says so on
stderr. It fails, naming each entry, when a number isn't a pull request, the
pull request isn't merged, or a co-author's email belongs to no GitHub account.
Fix the fragment's citation, or give the fragment `credit:`, and bump again.

Use a fragment's `credit:` front matter only for what the lookup can't see: to
thank someone who isn't an author, such as a reporter
(`credit: @someone for the report (#123)`), to write a name as its owner
prefers, or, with `credit: none`, to thank no one. It replaces the looked-up
credit, so it names everyone to thank. The format is in
[`changelog.d/README.md`](../../changelog.d/README.md#credit).

`npm run tools -- version <version> --offline` folds without looking anything up
and writes `(credit unresolved: #123)` where the credit would go. That's for a
local preview: the `changelog` gate fails `CHANGELOG.md` while a mark is there.
Likewise, `npm run tools -- changelog <version>` previews offline unless you add
`--remote`.

To preview the title and body before tagging, run the dist version pinned in
`dist-workspace.toml` (its default output only lists artifacts):

```sh
dist plan --tag v0.2.0 --allow-dirty --output-format=json \
  | jq -r '.announcement_title, .announcement_github_body'
```

GitHub allows a release body at most 125,000 characters, and dist's body is the
version's section with about 3,000 characters of install, download and
attestation instructions after it. Catch notes that are too long before tagging:
`npm run tools -- changelog <version>` and the bump fail when the notes leave
less than 5,000 characters for dist's sections, and on the release pull request
(or any later change to `CHANGELOG.md` before the tag), CI's `release-config`
job runs `dist plan --tag` and fails if dist's body is over the limit
(`node tools/scripts/release-notes.mjs check`). Each says how much to cut;
moving the Fixes section to a link to `CHANGELOG.md` is usually enough.

A release tagged with notes that are too long still publishes. Once it's
approved, `release-approval.yml` drafts the release with notes it reads from
`dist-manifest.json` (never through an environment variable or argument, which
Linux limits to 128 KiB each), replacing the Fixes section with a link to the
tag's `CHANGELOG.md`, or all the notes if that isn't enough. dist's announce job
then uploads the assets to that draft and publishes it (`create-release = false`
in `dist-workspace.toml`).

Unlike release assets, notes can still be edited after publishing. Because the
body includes dist's install instructions alongside your notes, fetch and edit
the full body rather than overwriting it from scratch:

```sh
gh release view v0.2.0 --json body --jq .body > body.md   # edit body.md
gh release edit v0.2.0 --notes-file body.md
```

## Repository settings

A repository administrator needs to configure these settings once before the
first release:

- **`release` environment:** add required reviewers (a maintainers team or named
  maintainers) and restrict deployments to selected tags with the single rule
  `v*.*.*`. Every release pauses here for human approval. Because GitHub
  silently creates an unprotected environment if a workflow references one that
  doesn't exist, the release workflow fails closed: its first approval job
  verifies the environment exists, requires a reviewer, and allows only `v*.*.*`
  tags before publishing anything.
- **Tag rulesets:** create one ruleset so only maintainers can create `v*.*.*`
  tags and nobody can move or delete them. Create a second ruleset targeting
  `v*` excluding `v*.*` (for major-version tags like `v0`) that blocks creation,
  updates, and deletion except via a deploy key — GitHub doesn't allow the
  Actions app as a bypass actor here, so the workflow token can't move major
  tags on its own. A third ruleset, "Go SDK module tags are immutable"
  (29030171), targets `refs/tags/packages/extractors/sdk-go/v*` and blocks
  updates and deletion but not creation, which the release workflow's token
  does, so a Go module version, once the checksum database records it, can't
  change.
- **Deploy key:** add a write-enabled deploy key (for instance, "Release: move
  major version tag") as the bypass for the major-tag ruleset. Store its private
  key as the `MAJOR_TAG_DEPLOY_KEY` secret in the **`major-tag` environment**,
  restricted to `v*.*.*` tags with no required reviewers (the release itself was
  already approved).
- **Immutable releases:** enable immutable releases so published tags and assets
  can't be modified after the fact.

## Cutting a release

1. Merge the version bump (above), which writes the
   [release notes](#release-notes). Pull requests merge into `main` directly,
   with no [merge queue](merging.md), once their own checks pass. The release is
   cut from that commit. Other pull requests keep merging meanwhile, with no
   freeze on `main`: a change to the release version must leave no fragment in
   `changelog.d/`, which the `release-fragments` gate checks
   (`npm run check:release-fragments`, part of `tools check`). CI's
   `release-fragments` job runs it on every pull request, comparing the release
   version with the commit the change adds to, and `ci-ok`, the required check,
   fails with it. The failure names each fragment left behind: run
   `npm run tools -- version <version>` again on the release branch to fold them
   into the same section. The check sees only what had merged when it ran, so
   merge the release pull request as soon as its checks pass; if a pull request
   with a fragment merged since, update the release branch and let the checks
   run again first. A pull request that merges after the release keeps its
   fragment for the next release.
2. Wait for `main`'s own CI to pass at the release's commit: a release is tagged
   only from a commit whose own full run passed
   ([decision 0051](../../.decisions/0051-ci-scope-linux-chromium-on-pull-requests.md)).
   A push to `main` usually runs only a smoke set, but the version bump changes
   the root `Cargo.toml`, so its push runs everything, on every platform. The
   release approval checks for that run and refuses to publish without one: if
   the tagged commit has none (it isn't the bump's commit, or that run failed),
   run the Projections workflow on the tag
   (`gh workflow run ci.yml --ref v0.2.0`) and re-run the approval once it
   passes.
3. Create and push the tag. Tag rulesets restrict `v*.*.*` creation to
   maintainers and prevent moving or deleting tags afterward:

   ```sh
   git tag v0.2.0 <commit>
   git push origin v0.2.0
   ```

4. The **Release** workflow (`.github/workflows/release.yml`, generated by
   `dist generate` from `dist-workspace.toml`) plans the release, verifies the
   version matches the tag, builds the CLI for every target, verifies each
   binary on its native platform, packages the VS Code extension, and packs
   `@githubnext/projections-sdk`, the .NET extractor SDK's packages and the Java
   and Elixir extractor SDKs. Once all checks pass, it pauses at **Release
   approval / Approve and attest** (`release-approval.yml`, a dist publish job)
   until a `release` environment reviewer approves it. Only after approval does
   it attest the assets and draft the `v0.2.0` GitHub release with its
   [notes](#release-notes), which dist's announce job publishes containing:

   | Asset                                                           | What                                                                                |
   | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
   | `projections-cli-<target>.tar.xz`, `.zip` on Windows            | dist's archives; the installers download them                                       |
   | `projections-cli-installer.sh`, `projections-cli-installer.ps1` | the installers                                                                      |
   | `gh-projections-<os>-<arch>`, `.exe` on Windows                 | the executable as a `gh` precompiled extension, which the Action installs           |
   | `gh-projections-<os>-<arch>[.exe].sigstore.json`                | the approved job's attestation bundle, for verifying without the API                |
   | `projections-vscode-<version>-<vsce target>.vsix`               | the VS Code extension with that platform's executable inside                        |
   | `githubnext-projections-sdk-<version>.tgz`                      | `@githubnext/projections-sdk`, which renderers install by URL                       |
   | `GitHubNext.Projections.<name>.<version>.nupkg`                 | the .NET packages, which teams add as a local folder source                         |
   | `githubnext-projections-maven-<version>.zip`                    | the Java extractor SDK as a Maven repository, added as a file repository            |
   | `githubnext-projections-swift-<version>.tar.gz`                 | the Swift extractor SDK's source archive, a SwiftPM package                         |
   | `githubnext_projections-<version>.tar`                          | the Elixir extractor SDK's Hex package, which hex.pm publishing publishes           |
   | `githubnext-projections-php-<version>.zip`                      | the PHP extractor SDK as a Composer package, installed from an artifact repository  |
   | `githubnext_projections*-<version>-py3-none-any.whl`, `.tar.gz` | the Python extractor SDK and the built-ins' libraries, which teams install with pip |
   | `githubnext-projections-<version>.gem`                          | the Ruby extractor SDK, which teams install from the release                        |

   Every asset receives an attestation in the approved job, and dist also
   attests its archives as they are built. Every asset except the installers
   also gets a `.sha256` file (dist generates the installers in a separate job
   without checksums, and each installer embeds its archives' SHA-256 hashes to
   verify downloads). Each `.sha256` file, and `sha256.sum`, which lists them
   all, is in `sha256sum`'s format, `<hex>  <file>` lines that
   `shasum -a 256 --check` reads without warnings: dist marks its lines binary
   and leaves a blank line after the last, so before the approval attests the
   release's assets, release-approval's checksum jobs rewrite dist's files
   (`tools/scripts/release-checksums.mjs`) and upload them over its artifacts,
   which announce attaches. Notice that the CLI archive and `gh` asset names
   omit the version number so installers, `gh extension install`, and the Action
   can locate them reliably in any release; the release tag carries the version.

   The approved job's attestation covers every asset in one Sigstore bundle,
   which it attaches beside each `gh-projections-*` executable as
   `<asset>.sigstore.json`. The Action installs the CLI only by verifying that
   bundle, with no token and no GitHub API request, so the job fails unless
   every executable the Action can install has one. Before attaching each copy,
   it checks it as the Action does: `gh attestation verify --bundle` with the
   approval workflow and the tag, then every certificate's exact signer identity
   (`release-approval.yml` at the release's tag) and the repository's ID. It
   also checks that githubnext/projections's ID is still the 1457238537 the
   Action pins. Prereleases run the approved job too, so every release after
   v0.6.0 has the bundles; the Action can't install v0.6.0 or earlier. The `@v0`
   tag needs no API request either, because the Action reads its own version
   from `packages/integrations/github-action/package.json` at the tag, which
   `tools version --tag` holds to the release tag.

   `githubnext-projections-sdk-<version>.tgz` bundles both the renderer SDK and
   all three renderer kit entry points (`/kit`, framework-free; `/kit/react`;
   `/kit/base.css` and `/kit/react.css`), so the kit doesn't need its own
   release asset. Before attaching it, the release proof validates the tarball
   with `node packages/sdk/scripts/check-pack.mjs --tarball` — checking its
   contents, every entry point and its types, a framework-free renderer built
   with Vite alone (confirming React isn't bundled), and a renderer scaffolded
   by the release CLI against the release URL.

   The `.nupkg` files are packed deterministically from the release's commit
   with the .NET helper the CLI embeds, held to the contents and metadata
   `packages/extractors/sdk-dotnet/packages.json` records, and installed from a
   local folder source by a project outside the repository before they are
   attached ([NuGet publishing](nuget-publishing.md)).
   `githubnext-projections-maven-<version>.zip` holds the Java extractor SDK's
   artifacts (`com.githubnext.projections:projections-extractor`,
   `projections-extractor-testing` and `projections-spring`) in a Maven
   repository's layout, until Maven Central is approved. The release proof's
   `maven-package` job builds it with the JDK alone on Java 17 and proves it
   with `node packages/extractors/sdk-java/scripts/check-maven.mjs --zip`: every
   file and checksum where Maven looks, each POM at the release's version, and
   an extractor and an extension test built on the jars alone.

   `githubnext-projections-swift-<version>.tar.gz` is the Swift extractor SDK's
   SwiftPM package, the one its mirror repository holds at the version. The
   release proof's `swift-package` job packs it and proves it with
   `node packages/extractors/sdk-swift/scripts/check-package.mjs --archive`: its
   files, its README's links at the tag, and an extractor outside the repository
   built on it by path ([the Swift mirror](swift-mirror.md)).

   `githubnext-projections-php-<version>.zip` is the PHP extractor SDK as a
   Composer package archive, until Packagist reads its mirror repository. The
   release proof's `php-package` job packs it deterministically and proves it on
   PHP 8.3 with
   `node packages/extractors/sdk-php/scripts/check-package.mjs --zip`: its
   files, `composer.json` at the release's version, and an extractor run on it
   through its `autoload.php` and installed by Composer with no network
   ([Packagist publishing](packagist-publishing.md)).

   `githubnext_projections-<version>.tar` is the Elixir extractor SDK's Hex
   package, packed reproducibly in Node from the files `mix.exs` lists, as Hex's
   specification recommends. The `hex-package` job proves it on Elixir 1.16 with
   `node packages/extractors/sdk-elixir/scripts/check-hex.mjs --tar`: its format
   and inner checksum, its metadata at the release's version, Hex unpacking it,
   and an extractor built on it alone.

   The `.whl` and `.tar.gz` files are the Python distributions
   (`githubnext-projections`, `githubnext-projections-django` and
   `githubnext-projections-python`), a wheel and an sdist of each, named with
   the version as PEP 440 spells it (`0.7.0rc4` for `v0.7.0-rc.4`), until PyPI
   publishing is configured. The `python-dists` job builds them
   deterministically on Python 3.9 and proves them with
   `node packages/extractors/sdk-python/scripts/check-dists.mjs --dir`: the same
   bytes built again, each one's files and metadata at the release's version,
   and extractors run from the wheels pip installed into a fresh environment
   ([PyPI publishing](pypi-publishing.md)).

   `githubnext-projections-<version>.gem` is the Ruby extractor SDK, built
   deterministically on Ruby 3.3 and proved by the `gem-package` job with
   `node packages/extractors/sdk-ruby/scripts/check-gem.mjs --gem`: the same
   bytes built again, the library's files alone at the release's version,
   installed by RubyGems and run outside the repository
   ([RubyGems publishing](rubygems-publishing.md)).

5. After the announcement, post-announce jobs publish the JSON Schemas
   ([schema publishing](schema-publishing.md)), publish
   `@githubnext/projections-sdk` to npm once approved
   ([npm publishing](npm-publishing.md)), publish the attached `.nupkg` files to
   NuGet.org once approved ([NuGet publishing](nuget-publishing.md)), commit the
   PHP SDK's archive to its mirror repository, which Packagist reads, once
   approved ([Packagist publishing](packagist-publishing.md)), publish the
   attached Hex package to hex.pm once configured
   ([Hex publishing](hex-publishing.md)), publish the attached Python
   distributions to PyPI once configured
   ([PyPI publishing](pypi-publishing.md)), publish the attached gem to
   rubygems.org once approved ([RubyGems publishing](rubygems-publishing.md)),
   tag the Go extractor SDK, sync the Swift extractor SDK's mirror repository
   once it's configured ([the Swift mirror](swift-mirror.md)), and — for stable
   releases — advance the major-version tag (`v0`) that
   `uses: githubnext/projections@v0` tracks.

   Go versions a module in a subdirectory by tags prefixed with its directory,
   so `tag-go-module.yml` creates `packages/extractors/sdk-go/v0.2.0` at the
   release's commit, for prereleases too (Go orders them below the release, and
   `@latest` skips them). It creates the tag through the API with the workflow
   token, which starts no workflow, so the tag can't start a release of its own;
   never push one by hand, which would. It then asks `proxy.golang.org` for the
   version, recording it in the checksum database. It never moves an existing
   tag. To run it again for a release, run the default branch's copy, which has
   any fixes made since the release (the input names the release's commit):
   `gh workflow run tag-go-module.yml --ref main -f tag=v0.2.0`.

   Moving the major-version tag runs in `move-major-tag.yml` inside the
   `major-tag` environment, pushing over SSH with the deploy key. It never moves
   the tag backward or onto a prerelease, and creates it if it doesn't exist
   yet. If you ever need to re-run it for a release, invoke:
   `gh workflow run move-major-tag.yml --ref v0.2.0 -f tag=v0.2.0`.

6. Once the stable release is published, move the upgrade test to it: the
   release its extractions come from is pinned in
   `tools/scripts/upgrade/release.json`, so a new release never changes an
   unrelated pull request's result, and the nightly run fails while the pin is
   behind the latest release. In a pull request, run
   `node tools/scripts/upgrade.mjs --pin-latest`, then
   `tools build packages/cli` and `node tools/scripts/upgrade.mjs --record`,
   which rewrites `tools/scripts/upgrade/known.json` from the new pin's run:
   remove the entries the new release fixed, and give each new failure a reason
   (see [the upgrade test](../../tools/scripts/upgrade.mjs)).

Prerelease tags like `v0.2.0-beta.1` publish as GitHub prereleases under npm's
`next` tag, tag the Go module `packages/extractors/sdk-go/v0.2.0-beta.1`, and
leave `v0` untouched.

## Recovering a failed release

Release tags are immutable, and a release runs the workflows at its tag, so a
fixed workflow can't rerun a release whose tag already exists. Rerunning the
run's failed jobs (`gh run rerun <run> --failed`) only helps when the failure
was transient. Otherwise, if the run got past **Release approval / Approve and
attest** (the assets are built, proved, approved and attested), finish the
release by hand from that run's artifacts. Don't do this for a run that failed
before approval: the approval is the release's human review, so cut a new
version instead.

1. Download the assets that announce would attach: every `artifacts-*` artifact
   except the granular manifests.

   ```sh
   tag=v0.2.0
   run=<the Release run's ID>
   gh run download "$run" --pattern 'artifacts-*' --dir downloaded
   mkdir release
   find downloaded -type f ! -name '*-dist-manifest.json' -exec cp {} release/ \;
   ```

2. Write the notes from `dist-manifest.json`, fitted to GitHub's limit as the
   workflow would. Run the script from an up-to-date checkout of the default
   branch, since an older tag may not have it, with the tag's `CHANGELOG.md`,
   which the Fixes link points into:

   ```sh
   git fetch origin tag "$tag"
   git show "$tag:CHANGELOG.md" > changelog-at-tag.md
   node tools/scripts/release-notes.mjs draft --manifest release/dist-manifest.json \
     --tag "$tag" --changelog changelog-at-tag.md --out notes
   ```

3. Create the release with every asset (add `--prerelease` for a prerelease). If
   the run already drafted it, upload the assets to that draft and publish it
   instead: `--clobber` replaces any a failed announce job uploaded, which is
   also why rerunning announce alone fails after a partial upload:

   ```sh
   gh release create "$tag" --verify-tag --title "$(cat notes/title)" --notes-file notes/notes.md release/*
   # or, with a draft (already a prerelease if it should be): gh release upload "$tag" release/* --clobber && gh release edit "$tag" --draft=false
   ```

4. Start the post-announce workflows the run never reached:

   ```sh
   gh workflow run publish-schemas.yml --ref "$tag" -f tag="$tag"
   gh workflow run schemas-pages.yml --ref main
   gh workflow run publish-npm.yml --ref "$tag" -f tag="$tag"
   gh workflow run move-major-tag.yml --ref "$tag" -f tag="$tag"
   ```

   Schemas on GitHub Pages builds from every published release on the default
   branch, so it takes no tag. Each is safe to run again. Schemas on GitHub
   Pages and the major version tag never go backwards. But if a newer stable
   release is already published, skip Publish schemas and Publish npm package:
   they'd replace that release's current schemas with this tag's, and move npm's
   `latest` tag back to this version.

## Trying a release locally

You can dry-run the release pipeline locally without pushing a tag or publishing
anything, using the dist version pinned in `dist-workspace.toml`
(`cargo-dist-version`):

```sh
npm run tools -- version --tag v0.2.0
dist plan --tag v0.2.0 --allow-dirty         # what the release would contain
npm run build                                # the inputs the executable embeds, and the extension
dist build --tag v0.2.0 --allow-dirty --artifacts=local --target aarch64-apple-darwin
node packages/cli/scripts/release-asset.mjs target/distrib aarch64-apple-darwin gh-projections-darwin-arm64 dist/release
dist/release/gh-projections-darwin-arm64 --version
node packages/integrations/vscode/scripts/release-asset.mjs --target darwin-arm64 --binary dist/release/gh-projections-darwin-arm64 --out dist/release
node packages/sdk/scripts/release-asset.mjs dist/release
```

Passing `--allow-dirty` stops dist from comparing
`.github/workflows/release.yml` against what it would freshly generate, which is
handy while editing `dist-workspace.toml` or working inside a nested repository.
Run `node tools/scripts/dist.mjs --check` to verify the generated workflow
matches. The `.vsix` script installs the built extension with VS Code's own CLI
and confirms that both the extension and its bundled CLI report the expected
version.
