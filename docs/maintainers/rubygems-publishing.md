# RubyGems publishing

This guide explains how the Ruby extractor SDK's gem is built, attached to each
release, and, once approved, published to rubygems.org, and what the owner sets
up once before the first publish. See
[the Ruby extractor SDK](../../packages/extractors/sdk-ruby/README.md#installing)
for how a team installs it.

> [!IMPORTANT]
> **rubygems.org publishing awaits the owner's approval.** Until then, leave the
> workflow unconfigured (no `rubygems` environment and no `RUBYGEMS_PUBLISHING`
> variable) so it stays inactive. In the meantime, every GitHub release attaches
> the gem, `githubnext-projections-<version>.gem`, with a `.sha256` checksum and
> the release's attestation, and teams install it from the release or add it
> with Bundler's `git:` and `glob:`.

## The gem

`githubnext-projections` holds the SDK's library (`lib/`), its README and the
repository's MIT license, at the release version, in lockstep with the CLI:
`VERSION` in `lib/githubnext/projections/version.rb`, which
`npm run tools -- version <version>` writes and `tools version --tag` checks
(see [releasing](releasing.md)). It needs Ruby 3.3 or later and depends on
Fiddle alone, which every Ruby installs
([why it is built this way](../../packages/extractors/sdk-ruby/README.md#why-it-is-built-this-way)).

Building is deterministic: `scripts/release-asset.mjs` runs RubyGems' own
`gem build --strict` with `SOURCE_DATE_EPOCH` set to the commit's time, so every
entry is stamped with it and building a commit twice gives the same bytes.

## What checks it

`node packages/extractors/sdk-ruby/scripts/check-gem.mjs` builds the gem twice
and fails unless both are the same bytes, the gem holds exactly the library's
files Git tracks, the README and the license, at the release version, for Ruby
3.3 and later, depending on Fiddle alone, and, installed by RubyGems into an
empty directory, it runs an extractor that reads a file of its revision and an
extension test, outside the repository. The `ruby` gate runs it on every change
to the SDK, except in `check --fast`, which builds nothing.

## How a release attaches it

The release proof's `gem-package` job (`release-proof.yml`, a dist global
artifacts job) checks out the release's commit on Ruby 3.3, checks that every
manifest carries the tag's version, builds the gem with
`node packages/extractors/sdk-ruby/scripts/release-asset.mjs release`, which
writes its `.sha256`, and proves it with `check-gem.mjs --gem`, which builds it
once more and compares the bytes. The `artifacts-gem-package` artifact holds
them, and once a person approves the release, release-approval attests them with
every other asset and announce attaches them.

## How a release publishes

`.github/workflows/publish-rubygems.yml` runs as a dist post-announce job
(listed under `post-announce-jobs` in `dist-workspace.toml`), so nothing reaches
rubygems.org before the release exists. As `publish-npm.yml` does, the release
doesn't publish itself: it dispatches **Publish RubyGems** at the release tag,
so rubygems.org's trusted publishing policy names one workflow file,
`publish-rubygems.yml`, for automatic and manual runs alike (see
[npm's reasons](npm-publishing.md#why-one-workflow-publishes)). You can also run
it from the Actions tab, picking the release tag under **Use workflow from** and
passing the same tag as `tag`.

The publish job, in the `rubygems` environment, uses no action:

1. **Downloads the release's gem** and checks it: it is the tag's version, it
   matches its `.sha256`, and `gh attestation verify` finds the approval's
   attestation for it (`release-approval.yml` at the tag). It never checks out
   or builds anything, so it publishes exactly what was approved.
2. **Leaves a published version as it is**: rubygems.org refuses to push a
   version again, so a version already there ends the job, and rerunning is
   safe.
3. **Exchanges the job's OIDC token** (audience `rubygems.org`) for an API key
   that lasts an hour, and **pushes the gem** with `gem push`. No key is stored.

Before any of this, once publishing is configured, the workflow checks the
`rubygems` environment as release-approval checks `release`: it must exist,
require a reviewer, and let only `v*.*.*` tags deploy, or nothing is published.
Until publishing is configured, the workflow logs a notice and exits cleanly.

## Set up

Wait until rubygems.org publishing is approved before these steps. They are the
owner's, once.

1. **Choose the owner.** Create, or pick, the rubygems.org account that will own
   `githubnext-projections`, with multi-factor authentication on (the gemspec
   requires it for every owner).
2. **Create a GitHub environment named `rubygems`** under Settings →
   Environments, and protect it; both settings are required. Under **Deployment
   branches and tags**, choose **Selected branches and tags** and add one tag
   rule, `v*.*.*`, and nothing else. Under **Required reviewers**, add at least
   one person or team, who signs off before each publish. The workflow checks
   both before it publishes and fails, publishing nothing, if the environment is
   missing or either setting differs.
3. **Add the trusted publisher.** On rubygems.org, as the owner, add a pending
   trusted publisher for the gem `githubnext-projections` (it doesn't exist
   until its first push): GitHub Actions, repository `githubnext/projections`,
   workflow file `publish-rubygems.yml` (the file name only, not `release.yml`),
   environment `rubygems`.
4. **Turn the workflow on.** Set the repository variables (Settings → Secrets
   and variables → Actions → Variables) `RUBYGEMS_PUBLISHING` to `trusted` and
   `RUBYGEMS_OWNER` to the owner's rubygems.org account ID (its handle works
   too, but a handle can be renamed and taken by someone else). The workflow
   asserts that owner when it exchanges its token, which is how rubygems.org
   finds the owner's pending trusted publisher on the gem's first push. No key
   or secret is stored.
5. **Publish the current release.** From the Actions tab, run **Publish
   RubyGems** for the current release tag. Later releases publish on their own.
