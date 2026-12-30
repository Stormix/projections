# The Swift mirror

This guide explains how the Swift extractor SDK reaches SwiftPM: the source
archive every release attaches, the mirror repository that each release syncs it
to, and what the owner sets up once before the first sync. See
[the Swift extractor SDK](../../packages/extractors/sdk-swift/README.md#installing)
for how a team depends on it.

> [!IMPORTANT]
> **The mirror stays unconfigured until the owner creates it.** Until then, the
> workflow logs a notice and syncs nothing (no `SWIFT_MIRROR` variable and no
> `swift-mirror` environment). In the meantime, every GitHub release attaches
> the source archive, `githubnext-projections-swift-<version>.tar.gz`, with a
> `.sha256` checksum and the release's attestation, and teams depend on it by
> path.

## Why a mirror

SwiftPM resolves a package from a Git repository by its tags and reads
`Package.swift` at the repository's root. It can't depend on a package in a
subdirectory, such as `packages/extractors/sdk-swift` here. So the SDK ships
from a repository of its own, `githubnext/projections-swift`, which holds the
package at its root and is tagged with the CLI's version without the `v`, in
lockstep ([the plan](../design/proposals/extractor-sdks.md#per-ecosystem)). A
team depends on it as
`.package(url: "https://github.com/githubnext/projections-swift", exact: "0.14.0")`.
Nothing else writes to the mirror: each of its commits is one release's archive.

## Until it publishes

Until the mirror publishes the SDK, the CLI bundles it
([0091](../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)):
it embeds the SDK's manifest and the targets it declares (`helpers/swift-sdk`; a
source build copies its checkout's), unpacked into the per-user cache in a
directory named `projections-swift`, the package identity the mirror's URL gives
it. SwiftPM finds a dependency only through the manifest that declares one, so
the runner names that directory in an environment variable,
`PROJECTIONS_SWIFT_SDK`, which the starter's `Package.swift` reads; what a team
sees of it is in the SDK's
[installing](../../packages/extractors/sdk-swift/README.md#installing) section.
The code is interim: `packages/cli/src/swift.rs` and the CLI's
`helpers/swift-sdk` go when the mirror publishes.

## The archive

`node packages/extractors/sdk-swift/scripts/release-asset.mjs OUTPUT` packs
`githubnext-projections-swift-<version>.tar.gz`, at the CLI's version (`version`
in `Cargo.toml`'s `[workspace.package]`, which `tools version` sets). It holds
one directory, `projections-swift/`, so a path dependency on it has the same
package identity as the mirror's URL, containing:

- `Package.swift`, `Sources/` and `Tests/`, as they are here;
- the repository's `LICENSE`;
- the README, with its front matter dropped and its links into this repository
  pointed at the release's tag;
- a `.gitignore` for SwiftPM's build output.

The conformance driver (`Conformance/`), which depends on the SDK by a path into
this repository, and the scripts stay here. Packing is deterministic: sorted
entries, fixed owners, modes and times, and a gzip header without a name, time
or OS, so a commit packs to the same bytes on every machine.

`node packages/extractors/sdk-swift/scripts/check-package.mjs [--archive FILE]`
proves it: every entry is inside `projections-swift/`; the required files are
there and the driver and scripts aren't; every README link is absolute and at
the release's tag; `Package.swift` declares the `ProjectionsExtractor` and
`ProjectionsExtractorTesting` libraries; and an extractor package outside the
repository that depends on the unpacked archive by path builds with every
warning an error, writes its extraction for a request, and passes the extension
harness. The `swift` gate runs it on every change to the SDK, packing first.

## How a release attaches it

The release proof's `swift-package` job (`release-proof.yml`, a dist global
artifacts job) checks out the release's commit, installs Swift 6.4
(`tools/scripts/swift-toolchain.mjs`), checks that every manifest carries the
tag's version, packs the archive and proves it with `check-package.mjs`. The
`artifacts-swift-package` artifact holds the archive and its `.sha256`, and once
a person approves the release, release-approval attests them with every other
asset and announce attaches them.

## How a release syncs the mirror

`.github/workflows/sync-swift-mirror.yml` runs as a dist post-announce job
(listed under `post-announce-jobs` in `dist-workspace.toml`), so nothing reaches
the mirror before the release exists. In the `swift-mirror` environment, it:

1. **Downloads the release's archive** and checks that it matches its `.sha256`
   and that `gh attestation verify` finds the approval's attestation for it
   (`release-approval.yml` at the tag). It never checks out or packs anything,
   so the mirror gets exactly what was approved.
2. **Commits the archive's files as the mirror's whole tree**, with the mirror's
   `main` as the parent, and names the release's tag and commit in the message.
3. **Pushes the version's tag**, the version without its `v` (`0.14.0`), and
   moves `main` to the same commit when the version is a stable release newer
   than every stable version the mirror has, or the mirror has no `main` yet, in
   one atomic push over SSH with the deploy key.

A version's tag is never moved. Syncing a version again leaves the mirror as it
is when the tag already holds the archive's tree, and fails if it holds anything
else. To sync a release again, run **Sync the Swift mirror** on that release's
tag, since the environment lets only release tags deploy:

```sh
gh workflow run sync-swift-mirror.yml --ref v0.14.0 -f tag=v0.14.0
```

## Set up

These steps are the owner's, once.

1. **Create the mirror**, `githubnext/projections-swift`, public and empty: no
   README, license or `.gitignore`, so the first sync's commit is its first.
   Describe it as a mirror, and turn off issues, pull requests, wikis and
   projects, pointing contributors to this repository. Protect `main` and the
   tags with a ruleset that only the deploy key below can bypass, so nothing
   else writes to it.
2. **Make a deploy key** (`ssh-keygen -t ed25519 -N '' -f swift-mirror`), and
   add its public half to the mirror under Settings → Deploy keys, with write
   access. It can write to the mirror alone.
3. **Create a GitHub environment named `swift-mirror`** in this repository,
   under Settings → Environments. Under **Deployment branches and tags**, choose
   **Selected branches and tags** and add one tag rule, `v*.*.*`, and nothing
   else, so only a release tag's workflow can use the key. Add the private half
   as its `SWIFT_MIRROR_DEPLOY_KEY` secret, then delete both files.
4. **Turn the workflow on.** Set the `SWIFT_MIRROR` repository variable
   (Settings → Secrets and variables → Actions → Variables) to
   `githubnext/projections-swift`.
5. **Sync the current release.** Run **Sync the Swift mirror** for the current
   release tag, as above. Later releases sync on their own.
