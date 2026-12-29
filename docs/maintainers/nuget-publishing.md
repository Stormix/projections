# NuGet publishing

This guide explains how the .NET extractor SDK's packages are packed, attached
to each release, and, once approved, published to NuGet.org, and what the owner
sets up once before the first publish. See
[the .NET extractor SDK](../../packages/extractors/sdk-dotnet/README.md#installing)
for how a team references them.

> [!IMPORTANT]
> **NuGet.org publishing awaits the owner's approval.** Until then, leave the
> workflow unconfigured (no `nuget` environment and no `NUGET_PUBLISHING`
> variable) so it stays inactive. In the meantime, every GitHub release attaches
> the packages, `GitHubNext.Projections.<name>.<version>.nupkg`, each with a
> `.sha256` checksum and the release's attestation, and teams add them as a
> local folder source. The CLI keeps bundling the .NET extractors until the
> packages publish
> ([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
> so no definition changes yet.

## The packages

Every project in `packages/extractors/sdk-dotnet/` that sets `IsPackable` packs,
with the metadata `Directory.Build.props` gives them all and its own
`Description` and README:

| Package                                            | What                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GitHubNext.Projections.Extractor`                 | the extractor SDK's core                                                                       |
| `GitHubNext.Projections.Extractor.Testing`         | the extension conformance harness                                                              |
| `GitHubNext.Projections.Extractors.DotnetServices` | `dotnet-di`'s library, with the prebuilt .NET helper it runs, copied beside a consumer's build |
| `GitHubNext.Projections.Extractors.EfCore`         | `efcore-schema`'s library, with the same helper                                                |
| `GitHubNext.Projections.Extractors.PublicApi`      | `dotnet-public-api`'s library, with the same helper                                            |
| `GitHubNext.Projections.Extractors.Aspire`         | `aspire-app-model`'s library, which reads an AppHost's C# itself, with no helper               |

Every package has the release version, in lockstep with the CLI: `<Version>` in
`Directory.Build.props`, which `npm run tools -- version <version>` writes and
`tools version --tag` checks (see [releasing](releasing.md)). An extractor
library will move to a version of its own once extractors are versioned apart
from the CLI ([the plan](../design/proposals/extractor-sdks.md#versions)); its
csproj can then set its own `<Version>`.

Packing is deterministic: `scripts/packages.mjs` packs with
`ContinuousIntegrationBuild`, so no path of the machine that packed it is in the
assemblies, and stamps every entry with the commit's time, so packing a commit
twice gives the same bytes. Each package names the commit it was packed from in
its repository metadata, and embeds its symbols and Source Link.

## What checks them

`packages/extractors/sdk-dotnet/packages.json` records what every package holds
and its nuspec, with the release version and the commit as placeholders.
`node packages/extractors/sdk-dotnet/scripts/check-pack.mjs` packs them and
fails when:

- a package is added or missing, or isn't the release version;
- a package holds a file `packages.json` doesn't list, or lacks one it lists;
- a nuspec line differs: a description, a dependency, the license, the
  repository and so on;
- a package that carries the helper doesn't carry exactly the published helper's
  files, byte for byte.

It then installs them as a team would: a project outside the repository adds the
packages' directory as a local folder source for `GitHubNext.Projections.*`
(everything else through the package proxy), references every package at once,
publishes, and runs the published extractor, which loads each library and finds
the helper beside it. Publishing, not just building, is the test: every package
that carries the helper packs it under `buildTransitive/` with the same
`build/ProjectionsDotnetHelper.targets`, and only the first one imported copies
it, because `dotnet publish` refuses two files for one output path (NETSDK1152)
where a build would overwrite one with the other. A referenced project whose
package reference doesn't flow to the program (`PrivateAssets`) brings its own
copy from another package's folder, so the same targets file also keeps one
package's copy when publishing. A second program proves that: it references one
package that carries the helper and a library that takes another privately, and
must publish with the helper beside it.

CI runs it on every change to the .NET solution, after publishing the helper
(`npm run check:dotnet-packages`, in the `dotnet` job). When a change to a
package's contents or metadata is meant, rewrite the record and review its diff:

```sh
node packages/extractors/dotnet-support/scripts/publish.mjs
node packages/extractors/sdk-dotnet/scripts/check-pack.mjs --update
npm run format
```

## How a release attaches them

The release proof's `nuget-packages` job (`release-proof.yml`, a dist global
artifacts job) checks out the release's commit, downloads the helper the release
embeds, checks that every manifest carries the tag's version, and runs
`node packages/extractors/sdk-dotnet/scripts/release-asset.mjs release`: it
packs, runs the checks above against `release/`, and writes each package's
`.sha256`. The `artifacts-nuget-packages` artifact holds them, and once a person
approves the release, release-approval attests them with every other asset and
announce attaches them.

## How a release publishes

`.github/workflows/publish-nuget.yml` runs as a dist post-announce job (listed
under `post-announce-jobs` in `dist-workspace.toml`), so nothing reaches
NuGet.org before the release exists. As `publish-npm.yml` does, the release
doesn't publish itself: it dispatches **Publish NuGet packages** at the release
tag, so NuGet.org's trusted publishing policy names one workflow file,
`publish-nuget.yml`, for automatic and manual runs alike (see
[npm's reasons](npm-publishing.md#why-one-workflow-publishes)). You can also run
it from the Actions tab, picking the release tag under **Use workflow from** and
passing the same tag as `tag`.

The publish job, in the `nuget` environment:

1. **Downloads the release's packages** and checks each one: it is the tag's
   version, it matches its `.sha256`, and `gh attestation verify` finds the
   approval's attestation for it (`release-approval.yml` at the tag). It never
   checks out or packs anything, so it publishes exactly what was approved.
2. **Logs in with trusted publishing.** `nuget/login` exchanges the job's OIDC
   token for an API key that lasts an hour, for the NuGet.org account
   `NUGET_USER` names. No key is stored.
3. **Pushes each package** with `dotnet nuget push --skip-duplicate`, so a
   version already on NuGet.org is left as it is and rerunning is safe.

Before any of this, once publishing is configured, the workflow checks the
`nuget` environment as release-approval checks `release`: it must exist, require
a reviewer, and let only `v*.*.*` tags deploy, or nothing is published. Until
publishing is configured, the workflow logs a notice and exits cleanly.

## Set up

Wait until NuGet.org publishing is approved before these steps. They are the
owner's, once.

1. **Choose the owner.** Create, or pick, the NuGet.org account or organization
   that will own the packages (an organization, such as `githubnext`, lets more
   than one person manage them). The account that signs in below must be able to
   publish for it.
2. **Reserve the prefix.** Ask NuGet.org to reserve the `GitHubNext.Projections`
   ID prefix for that owner, as
   [ID prefix reservation](https://learn.microsoft.com/nuget/nuget-org/id-prefix-reservation)
   describes, so only it can publish `GitHubNext.Projections.*` and each package
   shows as verified.
3. **Create a GitHub environment named `nuget`** under Settings → Environments,
   and protect it; both settings are required. Under **Deployment branches and
   tags**, choose **Selected branches and tags** and add one tag rule, `v*.*.*`,
   and nothing else. Under **Required reviewers**, add at least one person or
   team, who signs off before each publish. The workflow checks both before it
   publishes and fails, publishing nothing, if the environment is missing or
   either setting differs: GitHub would create a missing environment
   unprotected, and the trusted publishing policy names no branch, so without
   the tag rule a branch that edits the workflow could publish.
4. **Add the trusted publishing policy.** On NuGet.org, under your username →
   **Trusted Publishing**, add a GitHub Actions policy owned by the owner from
   step 1:
   - Repository owner: `githubnext`
   - Repository: `projections`
   - Workflow file: `publish-nuget.yml` (the file name only, not `release.yml`)
   - Environment: `nuget`

   Allow it to publish new packages and new versions of existing ones, for
   `GitHubNext.Projections.*`.

5. **Turn the workflow on.** Set two repository variables (Settings → Secrets
   and variables → Actions → Variables): `NUGET_USER` to the NuGet.org username
   (the profile name, not the email address) that created the policy, and
   `NUGET_PUBLISHING` to `trusted`. No key or secret is stored.
6. **Publish the current release.** From the Actions tab, run **Publish NuGet
   packages** for the current release tag. A policy NuGet.org shows as
   temporarily active becomes permanent with its first successful publish, and
   lapses if none happens within 7 days; start it again from the policy's page
   if it does. Later releases publish on their own.

Once the packages are on NuGet.org, the CLI's interim bridges can go and
definitions can name the packages teams reference, each in a change the owner
approves
([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)):
[turning on registry publishing](registry-publishing.md) is the checklist.
