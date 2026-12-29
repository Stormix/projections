# Hex publishing

This guide explains how the Elixir extractor SDK's Hex package is packed,
attached to each release, and, once configured, published to hex.pm, and what
the owner sets up once before the first publish. See
[the Elixir extractor SDK](../../packages/extractors/sdk-elixir/README.md#installing)
for how a team adds it.

> [!IMPORTANT]
> **Publishing to hex.pm is inert until configured.** Until then, leave the
> workflow unconfigured (no `hex` environment and no `HEX_PUBLISHING` variable)
> so it only logs a notice. In the meantime, every GitHub release attaches the
> package, `githubnext_projections-<version>.tar`, with a `.sha256` checksum and
> the release's attestation, and teams add the SDK from the repository at the
> release's tag.

## The package

`githubnext_projections` is the SDK's Mix project,
`packages/extractors/sdk-elixir`: the files its `mix.exs` lists under `package`
(`lib/`, `mix.exs`, `.formatter.exs`, the README and the license), never its
tests, conformance driver or scripts. It depends on Elixir and OTP alone
([0111](../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md)),
and has the release version, in lockstep with the CLI: `@version` in `mix.exs`,
which `npm run tools -- version <version>` writes and `tools version --tag`
checks (see [releasing](releasing.md)).

`node packages/extractors/sdk-elixir/scripts/release-asset.mjs OUTPUT` packs it
in Hex's
[package tarball format](https://github.com/hexpm/specifications/blob/main/package_tarball.md)
with Node alone, as that specification recommends for reproducible tarballs:
files in order of name, every time 2000-01-01, owner 0, mode 0644, a gzip header
without a time or operating system, and metadata keys in order. Packing a commit
twice gives the same bytes. `mix hex.build` would need Hex installed, and writes
the files in the order the file system lists them.

## What checks it

`node packages/extractors/sdk-elixir/scripts/check-hex.mjs` packs the package
(or takes one with `--tar FILE`) and fails when:

- the tarball doesn't hold `VERSION` (3), `CHECKSUM`, `metadata.config` and
  `contents.tar.gz`, in that order, or `CHECKSUM` isn't their inner checksum;
- its metadata isn't `githubnext_projections` at the release version with no
  requirements, or the files it lists aren't exactly the files it holds and the
  files `mix.exs` lists;
- Hex, where it is installed, refuses the tarball or reads other metadata or
  files from it (in CI, Hex must be installed);
- a Mix project outside the repository that depends on the unpacked package
  alone (`path:`) doesn't build with every warning an error, or its extractor
  doesn't write the extraction for a request.

The `elixir` gate runs it on every change to the SDK.

## How a release attaches it

The release proof's `hex-package` job (`release-proof.yml`, a dist global
artifacts job) installs Elixir 1.16 on OTP 25, the SDK's floor, with Hex, checks
that every manifest carries the tag's version, packs the package into `release/`
and proves it with `check-hex.mjs --tar`. The `artifacts-hex-package` artifact
holds the tarball and its `.sha256`, and once a person approves the release,
release-approval attests them with every other asset and announce attaches them.

## How a release publishes

`.github/workflows/publish-hex.yml` runs as a dist post-announce job (listed
under `post-announce-jobs` in `dist-workspace.toml`), so nothing reaches hex.pm
before the release exists. As `publish-nuget.yml` does, the release doesn't
publish itself: it dispatches **Publish the Hex package** at the release tag, so
hex.pm's [workload identity](https://hex.pm/docs/workload-identity) (its trusted
publishing) names one workflow file, `publish-hex.yml`, for automatic and manual
runs alike. You can also run it from the Actions tab, picking the release tag
under **Use workflow from** and passing the same tag as `tag`.

The publish job, in the `hex` environment:

1. **Downloads the release's package** and checks it: it matches its `.sha256`,
   and `gh attestation verify` finds the approval's attestation for it
   (`release-approval.yml` at the tag, in this repository). It never checks out
   or packs anything, so it publishes exactly what was approved.
2. **Asks hex.pm whether the version is published.** A version already there
   with the same checksum is left as it is, so rerunning is safe; one with other
   bytes is an error, and nothing is replaced.
3. **Authenticates.** With `HEX_PUBLISHING` set to `trusted`, it checks that
   hex.pm expects the audience `hexpm` (the job's own, never the server's),
   exchanges the job's OIDC token for a Hex token that lasts 15 minutes and
   publishes only `githubnext_projections`, and revokes it once used. No key is
   stored. With `key`, it uses the `hex` environment's `HEX_API_KEY`, which only
   this step sees; that's for the first release, which a workload identity can't
   publish.
4. **Publishes the tarball** to hex.pm's publish endpoint, never replacing a
   release. With staged publishing on, hex.pm holds the release until an owner
   approves it there with two-factor authentication; the job then says so, with
   the approval page, and succeeds.

Before any of this, once publishing is configured, the workflow checks the `hex`
environment as release-approval checks `release`: it must exist, require a
reviewer, and let only `v*.*.*` tags deploy, or nothing is published. Until
publishing is configured, the workflow logs a notice and exits cleanly.

## Set up

These steps are the owner's, once. hex.pm requires two-factor authentication on
the account for each of them.

1. **Choose the owner.** Create, or pick, the hex.pm account or organization
   that will own `githubnext_projections`. The first publish registers the name
   to the publishing account.
2. **Create a GitHub environment named `hex`** under Settings → Environments,
   and protect it; both settings are required. Under **Deployment branches and
   tags**, choose **Selected branches and tags** and add one tag rule, `v*.*.*`,
   and nothing else. Under **Required reviewers**, add at least one person or
   team, who signs off before each publish. The workflow checks both before it
   publishes and fails, publishing nothing, if the environment is missing or
   either setting differs: GitHub would create a missing environment
   unprotected, and the workload identity is only as narrow as the environment.
3. **Publish the first release with a key**, since a workload identity can't
   create a package. Create a personal key on hex.pm (Dashboard → Keys) with
   only the `publish` permission (not `api:write`, which can also change
   owners), and add it as the `hex` environment's secret `HEX_API_KEY`, never as
   a repository secret. Set the repository variable `HEX_PUBLISHING` to `key`
   (Settings → Secrets and variables → Actions → Variables), and run **Publish
   the Hex package** for the current release tag.
4. **Transfer it to the owner, if that's an organization.** The first publish
   leaves the package owned by the key's account. Transfer it to the
   organization from step 1 now (`mix hex.owner transfer`, or the package's
   Settings → Owners), before the next step: a transfer removes the package's
   workload identities.
5. **Add the workload identity.** On hex.pm, under the package's Settings →
   Workload identities:
   - Repository owner: `githubnext`
   - Repositories: `projections`
   - Workflow: `publish-hex.yml` (the file name only, not `release.yml`)
   - Environment: `hex`

   An organization can instead add the same as one of its own workload
   identities (role `write`, public packages: `githubnext_projections`).

6. **Switch to it.** Set `HEX_PUBLISHING` to `trusted`, delete the `hex`
   environment's `HEX_API_KEY`, and revoke the key on hex.pm. Later releases
   publish on their own. Turning on
   [staged publishing](https://hex.pm/docs/publish#staged-publishing) for the
   package, as hex.pm recommends, holds each release for an owner's approval.

Once the package is on hex.pm, the SDK's README can tell teams to add
`{:githubnext_projections, "~> VERSION"}` instead of the repository.
