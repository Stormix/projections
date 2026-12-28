# Packagist publishing

This guide explains how the PHP extractor SDK, `githubnext/projections-php`, is
packed, attached to each release, and, once approved, published where Packagist
reads it, and what the owner sets up once before the first publish. See
[the PHP extractor SDK](../../packages/extractors/sdk-php/README.md#installing)
for how a team installs it.

> [!IMPORTANT]
> **Packagist publishing awaits the owner's approval.** Until then, leave the
> workflow unconfigured (no `packagist` environment and no
> `PACKAGIST_PUBLISHING` variable) so it stays inactive. In the meantime, every
> GitHub release attaches the package as
> `githubnext-projections-php-<version>.zip`, with a `.sha256` checksum and the
> release's attestation, and teams install it from a Composer `artifact`
> repository.

## The package

The SDK lives in `packages/extractors/sdk-php/`, but Composer reads a package's
`composer.json` at the root of a repository, and Packagist takes no uploads: it
reads a Git repository's tags. So the SDK publishes to a mirror repository,
`githubnext/projections-php`, which holds the package's files alone, tagged with
each release's tag
([the plan](../design/proposals/extractor-sdks.md#per-ecosystem)).

The package is the archive the release attaches: `composer.json`,
`autoload.php`, `src/`, the README and the license, as `composer.json`'s
`archive.exclude` leaves them.
`packages/extractors/sdk-php/scripts/release-asset.mjs` packs it
deterministically (its entries in byte order, stored, each with the same time
and mode), and `scripts/check-package.mjs` proves it: its files, `composer.json`
at the release's version, and an extractor run on it through its own
`autoload.php` and installed by Composer with no network. The `php` gate
(`npm run check:php`) does both on every change, and the release proof's
`php-package` job does them on the attached zip, on PHP 8.3, the SDK's floor.

The package has the release version, in lockstep with the CLI: `version` in
`composer.json`, which `npm run tools -- version <version>` writes and
`tools version --tag` checks (see [releasing](releasing.md)).

## The workflow

`.github/workflows/publish-packagist.yml` runs as a dist post-announce job
(listed in `dist-workspace.toml`'s `post-announce-jobs`), after the release is
announced. Called by the release, it dispatches itself at the release's tag, as
`publish-nuget.yml` does, so every publish runs as `publish-packagist.yml`; run
it by hand with a tag to publish a release again. It:

1. Stops with a notice unless the `PACKAGIST_PUBLISHING` repository variable is
   `mirror`, and fails unless the `packagist` environment exists, requires a
   reviewer and lets only `v*.*.*` tags deploy.
2. Downloads the release's `githubnext-projections-php-<version>.zip` and checks
   its `.sha256` and the release approval's attestation, at the release's tag in
   this repository, before anything is pushed. It never packs again.
3. Clones the mirror repository with `PACKAGIST_MIRROR_TOKEN`, passed as a
   header and never in a URL, replaces its files with the archive's, commits
   them and pushes the commit and the release's tag. A tag the mirror already
   has is left as it is, so rerunning is safe.

Packagist's GitHub hook on the mirror reads the new tag.

## One-time setup

1. Create the public repository `githubnext/projections-php`, with a README
   saying it is a mirror and pull requests go to `githubnext/projections`.
2. Create a fine-grained token, or a GitHub App installation, that may write the
   mirror's contents and nothing else.
3. In this repository's settings, create the `packagist` environment: require a
   reviewer, limit deployments to `v*.*.*` tags, and add the token as its
   `PACKAGIST_MIRROR_TOKEN` secret.
4. Set the repository variable `PACKAGIST_PUBLISHING` to `mirror`. To publish to
   another repository, set `PACKAGIST_MIRROR` to its `owner/name`.
5. Run **Publish the PHP SDK to Packagist** for the latest release, then submit
   `https://github.com/githubnext/projections-php` on packagist.org with an
   account the project controls, and enable its GitHub hook.
