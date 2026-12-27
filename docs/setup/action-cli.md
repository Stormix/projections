# The Action's CLI

The project command (`githubnext/projections@v0`) and the compare command
(`githubnext/projections/compare@v0`) each install the Projections CLI,
downloaded and verified the same way. Only the project command can build it from
source instead (`build-from-source: true`) or use one you pass with
[`cli-path`](#a-cli-the-action-doesnt-install).

## Running it in a later step

To run that CLI in a later step of the same job, give the step an `id` and use
its `cli-path` output:

```yaml
- id: projections
  uses: githubnext/projections@v0
- run: '"$PROJECTIONS_CLI" --version'
  env:
    PROJECTIONS_CLI: ${{ steps.projections.outputs.cli-path }}
```

Pass the path through `env`, as above, rather than writing the expression into
the script. Use `cli-path` rather than a path under `$RUNNER_TEMP`: where the
Action installs the CLI isn't part of its interface. Its `cli-version` output is
the CLI's `--version`. The
[GitHub Action reference](../reference/github-action.md) lists every output.

## Where it comes from

The CLI comes only from githubnext/projections's releases, which are public on
github.com, so installing it takes no token on any host, `*.ghe.com` and GitHub
Enterprise Server included, and asks no GitHub API. The Action downloads the
binary, its `.sha256` and its attestation bundle (`<asset>.sigstore.json`) from
the release and verifies the bundle locally with
`gh attestation verify --bundle`: every certificate must name exactly the
release's approval workflow at its tag, and githubnext/projections's repository
ID. So an older release, another workflow, a renamed repository or one that took
the name can't pass.

The project command installs the release its `version` input names, else the
Action's own: `@v0.7.0` installs v0.7.0, and `@v0` the release `v0` points to,
read from the Action's checkout. `latest`, and an Action pinned to a commit or
branch, install the latest release, resolved once from where
`github.com/githubnext/projections/releases/latest` redirects, so the downloads
and the verification name that one release. `latest` trusts that redirect to
pick the version, and only refuses a release older than the Action's own, so pin
an exact tag where a rollback to an older signed release matters. Between a
version bump and its release, an Action pinned to a branch or commit is ahead of
the latest release, so its install fails. `allow-previous-release: true` (an
input of the project and compare commands and of the pull request workflow)
accepts the version just before the Action's own while that release isn't
published yet (its checksum's download answers 404), and the log notes it. A
proxy that can rewrite the redirect can answer the 404 too, so leave it off
where a rollback matters. The compare command installs the release that made the
artifacts it compares (the newer of the two), else the latest, the same way. The
install reaches only `github.com`, the release-asset storage its downloads
redirect to (`release-assets.githubusercontent.com`), and Sigstore's trust roots
(`tuf-repo-cdn.sigstore.dev` and `tuf-repo.github.com`).

An explicit `version: v0` on an Action pinned to a branch, a commit or another
version can't be resolved that way: leave `version` empty, or set an exact
release tag or `latest`. Releases up to v0.6.0 have no bundle, so the Action
can't install them. Verification is never skipped: if it can't be done (for
example, because the job can't reach those hosts), the step fails. Then set the
project command's `build-from-source: true`, or install the CLI yourself.

## A CLI the Action doesn't install

The project command's `cli-path` runs a CLI an earlier step put on the runner,
which the Action neither downloads nor verifies, and says so in a notice on
every run. It's for GitHub Enterprise Server that syncs actions with
[actions-sync](https://github.com/actions/actions-sync), which copies an
action's repository but not its release assets, and for runners whose egress
can't reach `release-assets.githubusercontent.com` or Sigstore. Verify the CLI
in that step, for example from your organization's copy of the release:

```yaml
- run: |
    cd "$RUNNER_TEMP" && sha256sum --check gh-projections-linux-amd64.sha256
    # gh's own configuration, for github.com, whatever host the runner names.
    GH_CONFIG_DIR="$(mktemp -d)" GH_HOST=github.com gh attestation verify gh-projections-linux-amd64 \
      --bundle gh-projections-linux-amd64.sigstore.json --repo githubnext/projections \
      --cert-identity https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/v0.7.0 \
      --source-ref refs/tags/v0.7.0 --format json > verified.json
    jq -e 'length > 0 and all(.[]; .verificationResult.signature.certificate.sourceRepositoryIdentifier == "1457238537")' verified.json
    chmod +x gh-projections-linux-amd64
- uses: githubnext/projections@v0
  with:
    cli-path: ${{ runner.temp }}/gh-projections-linux-amd64
```

`cli-path` is also how to run a CLI from anywhere other than
githubnext/projections's releases.

## What the install runs

The Action runs the `gh` and `curl` it finds on `PATH`, from the runner's
temporary directory, never ones from the repository: it skips any whose file,
with symbolic links resolved, is in the workspace (`GITHUB_WORKSPACE`), the
`working-directory` or the step's working directory, such as a
`node_modules/.bin` a workflow put on `PATH` (and on Windows, a bare `gh` would
run a `gh.exe` from the current directory first). It removes `GH_TOKEN`,
`GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GITHUB_ENTERPRISE_TOKEN` from
everything it runs. `gh` and `curl` get only the environment they need to run
and reach the network (`PATH`, the home, temporary and system directories, the
proxy variables and `SSL_CERT_FILE`, `SSL_CERT_DIR` and `CURL_CA_BUNDLE`), and
`gh` an empty configuration directory of its own, so no configuration on the
runner can add a credential or redirect their requests. `curl` reads no
`.curlrc`.
