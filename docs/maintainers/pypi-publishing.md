# PyPI publishing

This guide explains how the Python distributions are built, attached to each
release, and, once configured, published to PyPI, and what the owner sets up
once before the first publish. See
[the Python extractor SDK](../../packages/cli/python/README.md#install-it-from-a-release)
for how a team installs them.

> [!IMPORTANT]
> **PyPI publishing awaits the owner.** Until then, leave the workflow
> unconfigured (no `pypi` environment and no `PYPI_PUBLISHING` variable) so it
> stays inactive. In the meantime, every GitHub release attaches each
> distribution's wheel and sdist, each with a `.sha256` checksum and the
> release's attestation, and teams install the wheels with pip. The CLI keeps
> bundling the SDK and the Python extractors until they publish
> ([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md),
> [0091](../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)),
> so no definition changes yet.

## The distributions

| Distribution                    | Import package       | What                                                                                         |
| ------------------------------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `githubnext-projections`        | `projections`        | the extractor SDK (`packages/cli/python`)                                                    |
| `githubnext-projections-django` | `projections_django` | `django-schema`'s and `django-migrations`' library (`packages/extractors/sdk-python/django`) |
| `githubnext-projections-python` | `projections_python` | `python-public-api`'s library (`packages/extractors/sdk-python/python`)                      |

The SDK and the libraries all publish, rather than the SDK alone: the CLI's
bridge to the Python extractors goes only once a team can install their
libraries from PyPI
([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).

Every distribution has the release version, in lockstep with the CLI:
`[project] version` in its `pyproject.toml`, which
`npm run tools -- version <version>` writes and `tools version --tag` checks
(see [releasing](releasing.md)). Each library requires the SDK at exactly that
version (`githubnext-projections==<version>`), which `tools version` writes too.
A prerelease is named as PEP 440 spells it: `v0.7.0-rc.4`'s files are
`…-0.7.0rc4…`.

Building is deterministic:
`packages/extractors/sdk-python/scripts/release-asset.mjs` builds each
distribution with the Python Packaging Authority's `build` and the setuptools
its `pyproject.toml` names, both installed through the package proxy, from a
copy of the files Git tracks in its directory. `build` makes the sdist, then the
wheel from the sdist. setuptools stamps the wheel's files with the commit's time
(`SOURCE_DATE_EPOCH`); it doesn't do so for an sdist, so the script rewrites
each sdist with its members in order, stamped with the commit's time and owned
by root, gzipped without a time, leaving every member's bytes as they were. A
setuptools warning, such as a deprecated `pyproject.toml` field, fails the
build.

## What checks them

`node packages/extractors/sdk-python/scripts/check-dists.mjs` builds them twice
and fails when:

- the two builds' bytes differ;
- a wheel holds a file its import package's directory doesn't track, or lacks
  one it tracks, or lacks the license;
- an sdist lacks one of those files, `pyproject.toml`, `PKG-INFO` or the
  license, or holds compiled Python;
- a distribution isn't the release version, doesn't require Python 3.9 or newer,
  isn't MIT, or, for a library, doesn't require the SDK at exactly the release
  version.

It then installs them as a team would: pip installs the three wheels into a
fresh virtual environment from those files alone (`--no-index`), and, outside
the repository, runs `python-public-api`'s and `django-migrations`' default
compositions on a small synthetic package and app, failing unless every module
of ours they import comes from the virtual environment and each extraction holds
what the fixture declares.

CI runs it on every change to the distributions or the scripts
(`npm run check:python-dists`, in the checks).

## How a release attaches them

The release proof's `python-dists` job (`release-proof.yml`, a dist global
artifacts job) checks out the release's commit, checks that every manifest
carries the tag's version, then, on Python 3.9 (the SDK's floor), builds the
distributions into `release/` with their `.sha256` files and runs
`check-dists.mjs --dir release`, which builds them again to compare. The
`artifacts-python-dists` artifact holds them, and once a person approves the
release, release-approval attests them with every other asset and announce
attaches them.

## How a release publishes

`.github/workflows/publish-pypi.yml` runs as a dist post-announce job (listed
under `post-announce-jobs` in `dist-workspace.toml`), so nothing reaches PyPI
before the release exists. As `publish-nuget.yml` does, the release doesn't
publish itself: it dispatches **Publish PyPI distributions** at the release tag,
so PyPI's trusted publishers name one workflow file, `publish-pypi.yml`, for
automatic and manual runs alike (see
[npm's reasons](npm-publishing.md#why-one-workflow-publishes)). You can also run
it from the Actions tab, picking the release tag under **Use workflow from** and
passing the same tag as `tag`.

The publish job, in the `pypi` environment:

1. **Downloads the release's distributions** and checks each one: all six files
   are there, at the tag's version, each matches its `.sha256`, and
   `gh attestation verify` finds the approval's attestation for it
   (`release-approval.yml` at the tag). It never checks out or builds anything,
   so it publishes exactly what was approved.
2. **Installs twine**, PyPA's uploader, into a virtual environment of its own,
   through the package proxy, before it mints any token. It runs no action:
   `pypa/gh-action-pypi-publish` runs an image from outside the committed
   registry.
3. **Asks PyPI which files it has.** A file PyPI has with the release's bytes is
   left as it is, so rerunning is safe; one with other bytes stops the publish.
4. **Mints a token with trusted publishing** for each project with a missing
   file, before uploading it. It checks PyPI expects the audience `pypi`, then
   exchanges an OIDC token of the job's for a PyPI API token that lasts 15
   minutes; PyPI accepts each OIDC token once. An exchange creates the project
   of the pending trusted publisher it matches, if there is one. No key is
   stored.
5. **Uploads each missing file**, the SDK first, with twine. At the first file
   PyPI refuses, it stops and says so; what it uploaded stays, and running it
   again skips it.

Before any of this, once publishing is configured, the workflow checks the
`pypi` environment as release-approval checks `release`: it must exist, require
a reviewer, and let only `v*.*.*` tags deploy, or nothing is published. Until
publishing is configured, the workflow logs a notice and exits cleanly.

## Set up

These steps are the owner's, once.

1. **Choose the owner.** Create, or pick, the PyPI account or organization that
   will own the projects (an organization, such as `githubnext`, lets more than
   one person manage them).
2. **Create a GitHub environment named `pypi`** under Settings → Environments,
   and protect it; both settings are required. Under **Deployment branches and
   tags**, choose **Selected branches and tags** and add one tag rule, `v*.*.*`,
   and nothing else. Under **Required reviewers**, add at least one person or
   team, who signs off before each publish. The workflow checks both before it
   publishes and fails, publishing nothing, if the environment is missing or
   either setting differs: GitHub would create a missing environment
   unprotected, and a trusted publisher names no branch, so without the tag rule
   a branch that edits the workflow could publish.
3. **Add a pending trusted publisher for `githubnext-projections`.** On PyPI,
   under **Your projects** → **Publishing** (or the organization's), add a
   GitHub Actions publisher for the project `githubnext-projections`:
   - Owner: `githubnext`
   - Repository name: `projections`
   - Workflow name: `publish-pypi.yml` (the file name only, not `release.yml`)
   - Environment name: `pypi`

   A pending publisher creates its project on the first publish, so no project
   needs to exist first, and no API token is ever made. PyPI holds only one
   pending publisher for a repository, workflow and environment at a time
   ([pypi/warehouse#16920](https://github.com/pypi/warehouse/issues/16920)), so
   the three projects are created one run at a time (step 5).

4. **Turn the workflow on.** Set the repository variable `PYPI_PUBLISHING` to
   `trusted` (Settings → Secrets and variables → Actions → Variables). No key or
   secret is stored.
5. **Publish the current release, one project at a time.** From the Actions tab,
   run **Publish PyPI distributions** for the current release tag. It creates
   `githubnext-projections` and uploads its files, then stops at
   `githubnext-projections-django`, which PyPI doesn't trust yet. Add a pending
   publisher like step 3's for `githubnext-projections-django` and run it again,
   then for `githubnext-projections-python` and run it once more; each run
   leaves what is already on PyPI as it is. A created project's publisher is
   then under its own **Publishing** settings, the same publisher for all three.
   Later releases publish all three in one run, on their own.

Once the distributions are on PyPI, the CLI's interim bridge to the Python
extractors and its bundled SDK can go, and definitions can name the libraries
teams install, each in a change the owner approves
([0102](../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md),
[0091](../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)).
