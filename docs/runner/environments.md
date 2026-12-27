# Environments, workspaces and isolation

## Environments and workspaces

When a toolchain extractor—one that invokes `tsc`, `dotnet`, `go list`, or your
project's own code—needs to examine a commit that isn't currently checked out,
it needs that commit on disk with its dependencies installed. Projections
manages a **workspace** for that commit, and your repository can declare how to
prepare it in an **environment file** at `.github/projections/environment.json`
(or `.projections/environment.json`; this filename is reserved and is never read
as a projection definition—see the
[environment schema](../reference/schemas/environment.md)):

```json
{
  "format": "projections.environment",
  "version": 0,
  "prepare": [
    {"id": "install", "run": ["npm", "ci", "--ignore-scripts"], "key": ["package-lock.json", "**/package.json"]},
    {"id": "restore", "run": ["dotnet", "restore"], "key": ["**/*.csproj"], "directory": "src", "environment": ["NUGET_PACKAGES"], "timeoutMs": 900000}
  ],
  "toolchain": [["node", "--version"]],
  "workspace": {"strategy": "worktree"},
  "devcontainer": ".devcontainer/devcontainer.json"
}
```

<!-- prettier-ignore -->
| Field | Meaning |
|---|---|
| `prepare[].id` | Names the step in logs, records, and failures |
| `prepare[].run` | Command argv, executed directly without a shell. A relative program with a directory in it (`.venv/bin/python`) is found from the step's `directory` |
| `prepare[].key` | Globs (`*` within a segment, `**` across segments) matching the files whose contents decide whether the step needs to re-run, typically lockfiles |
| `prepare[].directory` | Working directory relative to the checkout (defaults to `.`) |
| `prepare[].environment` | Extra environment variables to pass through. Every step also receives `PATH`, home, cache, temp-directory, and proxy variables so package managers can reach their global stores |
| `prepare[].timeoutMs` | Step timeout in milliseconds (default 600000, or ten minutes; maximum 3600000) |
| `toolchain` | Commands whose output identifies the toolchain; their hashed output becomes part of the environment fingerprint that keys cached `environmental` extractions. Runs only with `--trust` |
| `workspace.strategy` | Default workspace strategy for the repository (see below) |
| `devcontainer` | Reported by `doctor`; not executed |

Before running a toolchain extractor in a workspace, Projections runs each
prepare step in order whenever its key hash—computed from its argv, directory,
variable names, and each matched file's path and Git blob—differs from the last
successful run in that workspace. Once a step runs, every step after it runs
too, whatever its own key: what the earlier step wrote may undo what a later one
did, as a fresh install undoes a later step that adds a package to it. `doctor`
reports such a step as stale, naming the earlier step. Each run is recorded with
its key, timestamp, duration, and log (up to the first 4 MiB). If a step fails,
the extraction stops immediately with an error naming the step, its log path,
and the tail of the log.

What prepare steps install or generate stays on disk for the extractor to read
by path, but it isn't part of the revision: the runner lists the revision's own
files before any step runs and gives the extractor that list
(`repository.files`), so `files()` in every SDK is the same in a workspace, in a
temporary copy and in place. A generated file the extractor should treat as
input belongs in the definition's
[`execution.buildOutputs`](execution.md#build-outputs).

Because prepare steps run repository code, they execute only with `--trust` and
are allowed to access the network. Without `--trust`, a toolchain extractor in a
workspace runs without the steps it needs: the extraction is approximate and not
cached, a limitation names the steps that didn't run, and if it fails, the error
says they didn't run before the extractor's own words. `projections explore`
marks such a proposal `requiresTrust`, naming the steps in `prepares`, and an
untrusted sweep skips a projection that runs prepare steps, as it skips one
whose extractor runs repository code: its row's `status` is `trust`, naming the
steps in `prepares`. On timeout or cancellation, the runner stops the entire
process tree. Projections reads the environment file from the definition's
revision. By default that is the commit being examined, just as CI uses each
commit's own workflow. When `--definition-revision` is set, Projections reads it
from that revision instead (for example `working-tree`, to try an uncommitted
environment on past commits). A proposal that isn't adopted yet, which `show`
and `compare` use when no revision defines the projection, is the working
tree's, so it runs the working tree's prepare steps, as an adopted definition
not yet committed does. The runner records the steps and keys that ran in
`provenance.execution.prepared`.

**Nothing runs automatically in your working tree**—that environment belongs to
you, just as it does for tests. So a commit that is your checkout's clean
`HEAD`, which is otherwise extracted in place, is extracted in a prepared
workspace like any other commit when a trusted run's prepare steps aren't
current in the working tree; once `projections prepare --trust` has run them
there, it is read in place again. `--in-place` reads the checkout as it is. You
can run prepare steps on demand with `projections prepare --trust` (recorded
under `prepared/<checkout>/` in the per-user cache, for each checkout of a
repository: what they install is in that checkout alone), or prepare a commit's
workspace ahead of time with `projections prepare --revision REV --trust`. Run
`projections doctor` to see what the environment declares, each step's status in
the working tree (`current`, `stale`, `failed`, or never run), any missing
tools, and which workspace strategy is active and why.

**Without an environment file** (or without `--trust`), a toolchain extraction
of another commit borrows your working tree's installed dependencies
(`request.repository.checkout` points to your checkout). If any well-known
lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`,
`go.sum`, `packages.lock.json`, `poetry.lock`, `uv.lock`, `Pipfile.lock`,
`Gemfile.lock`, `composer.lock`, and similar) differs between that commit and
your working tree, and may pin what the extractor reads, the extraction is
marked `approximate` with a limitation listing the differing lockfiles, and a
failure of it names them. A lockfile may pin what an extractor reads unless:

- it is under a definition directory (`.github/projections`, `.projections`),
  where it pins Projections' own packages, such as a custom renderer's, which
  come with the definition rather than the commit;
- it belongs to an ecosystem whose packages a built-in extractor doesn't read: a
  `package-lock.json` for `dotnet-public-api` (a custom extractor may read any,
  whatever its program); or
- it is outside the extraction's `execution.scope`, neither at, above nor inside
  one of its paths.

The copy or workspace a borrowing extraction runs in gets a `node_modules` of
its own in each directory that holds its files, and above, where your working
tree has one, whose entries (`@scope` packages one level deeper) link to your
installed packages. A Node extractor's imports, and those of the project's
modules it loads from `request.repository.root`, resolve them as they would in
place, whatever runs it (`node`, `npx tsx`). A package that is the repository's
own source, such as an npm workspace package linked to `packages/model`, links
to that path in the copy instead, so it loads the examined revision's source;
when the copy doesn't hold it, it loads your working tree's, and the run's
limitations say so. So do they when an installed package may import a workspace
package (unless the npm lockfile shows none does), since Node resolves that
import from your working tree, where the installed package is, and for
executables run through `node_modules/.bin`, which are your working tree's. A
copy of the definition's own files from another revision, and a copy for
`extractor.access: "files"`, get the same links. The built-in TypeScript
extractors read an installed package's declarations through these links as they
read them in place. A link counts as lent only when it resolves to the same real
path as your working tree's entry at that path; any other link that leaves the
copy is still refused.

What such a run loads from your packages is nothing its cache key holds, so a
run that borrows them is never read from or written to the extraction cache,
whatever its `execution.determinism`, and its limitations say "Not cached". The
linked packages are your working tree's own, not copies, so an extractor must
not install or write there. Nothing is lent where the copy has a `node_modules`
of an install already (one a commit's own install put there), nor from a
`node_modules` outside the repository, and a workspace keeps none after the run:
no prepare step, install or checkout runs while one is there. Where the commit
tracks files in a `node_modules` (a vendored `node_modules/x.js`, a
`node_modules/.gitkeep`) and it holds nothing else, your working tree's packages
are lent beside them, one link each, and never in place of an entry the commit
tracks; the run's limitations say so, and name any entry of the commit's that
your working tree also installs. Cleanup removes only what lending made (the
`node_modules` and `@scope` directories it made, and each link it added beside
tracked files, while it still points where it was made to), reached through real
directories, never following a link and never past another file system mounted
inside (a bind mount); when one can't be removed, or isn't the one it made, the
next run refuses that workspace until `projections workspace clean` removes it.
Where links can't be made (Windows without Developer Mode or the privilege to
create them), the run says so in its limitations.

Extractors that read the project's Node packages install a commit's own instead,
when you pass `--trust` (see
[Node packages a commit installs itself](#node-packages-a-commit-installs-itself)).

**Workspace strategies** control how Projections checks out another commit:

<!-- prettier-ignore -->
| Strategy | What |
|---|---|
| `fresh` | Creates a temporary full copy for each run and deletes it afterward (prepare steps run every time) |
| `worktree` | Maintains a persistent linked Git worktree under the per-user cache (`workspaces/<repository>/`). Switching commits rewrites only changed files, preserves ignored files (installed dependencies, build caches), and removes untracked ones |
| `clone` | Creates a worktree seeded with a copy-on-write clone of your checkout (APFS `clonefile`, or btrfs/XFS reflink) so installed dependencies come along nearly for free; falls back to a regular worktree with a note if the filesystem doesn't support cloning |
| `sparse` | Creates a worktree containing only the definition's `execution.scope` (using Git's sparse checkout, which sets `extensions.worktreeConfig` in the repository); falls back to a regular worktree with a note if no scope is declared |
| `none` | Never creates copies; extractions of other commits fail and suggest `--remote`, checking out the commit, or every other strategy that applies: `sparse` when the definition has a scope, `clone` where the filesystem clones copy-on-write, and `worktree` |

Projections picks the workspace strategy in this precedence order:

1. `--workspace STRATEGY` on the command line (which the VS Code setting
   `projections.workspace` passes through).
2. Your user configuration file, `config.json`, in the per-user configuration
   directory (`PROJECTIONS_CONFIG_DIR`, or
   `~/Library/Application Support/projections` on macOS,
   `$XDG_CONFIG_HOME/projections` / `~/.config/projections` on Linux, and
   `%APPDATA%\projections` on Windows):

```json
{"workspace": "clone", "remote": true, "repositories": {"/Users/me/src/monorepo": {"workspace": "none"}}}
```

3. The environment file's `workspace.strategy`.
4. Automatic selection: `fresh` if the repository has fewer than 2,000 files and
   20 MiB tracked; otherwise `worktree` when free disk space is at least four
   times the tracked size; otherwise `clone` if the filesystem supports it;
   otherwise `none`.

In `config.json`, `"remote": true` turns on `--remote` by default, and
`"network": "off"` turns every network access off, as `--offline` does
([network use](network.md)). `"ci": true` is the deprecated name for
`"remote": true`, which it still turns on for one more minor release. And
`"ciWorkflows": [".github/workflows/ci.yml"]` restricts which workflow runs
`--remote` accepts, just like
[`--ci-workflow`](caches.md#ci-artifacts-as-a-source).
`"toolchainCaches": {"go": {"budgetBytes": 4294967296}}` sets the budget of the
Go build cache Projections keeps, `"goModules"` that of its Go module cache,
`"cargoTarget"` that of its Cargo target directories and `"extractor"` that of
custom extractors' caches (see [toolchain caches](caches.md#toolchain-caches)).

Each strategy keeps up to four workspace slots per repository, guarded by OS
file locks so concurrent runs never step on each other. Use
`projections workspace list` to inspect them (strategy, commit, prepared steps,
and lock status) and `projections workspace clean` to remove unused slots along
with their Git worktree registrations. Deleting the cache directory is also
safe—run `git worktree prune` afterward to clean up the Git registrations.

Only one run holds a slot's lock at a time, so no other run uses Git in that
workspace. If Git stops mid-switch because of a timeout or cancellation,
Projections clears any `index.lock` left behind. If a later run still finds a
stale lock, it deletes it and adds a note to the comparison's limitations.

A run's extractor can outlive it: on Unix, killing `projections` with `SIGKILL`
releases its slot's lock but not the extractor's process group. So a run records
the extractor's group in its slot while it runs, with when its leader started
and in which boot, and the next run to take the slot, or
`projections workspace clean`, stops it if it's still running before it changes
the slot. Prepare steps and Git aren't recorded. If Projections can't confirm a
recorded group is the one that run started (its leader has exited, for example),
or the run was killed while starting its extractor, it stops nothing: the run
fails, saying which record to remove once you've checked nothing that run
started is still running, and `workspace clean` keeps the slot and says why.
Records from before the machine restarted are dropped. On Windows, the extractor
ends with `projections` itself.

### Which projections run prepare steps

A projection runs the environment's prepare steps only when it reads another
revision in a workspace, which only an extractor that reads a checkout does:

- A built-in that only reads files (`access: files`, shown by
  `projections extractor view`) reads Git objects, so it runs none.
- A custom extractor whose definition declares `extractor.access: "files"` reads
  a temporary copy of the commit and runs none. `projections init`'s starters
  declare it.
- Any other extractor runs every step, unless its definition's
  `execution.prepare` names the ones it needs (`["install", "build"]`), in the
  environment's order, or none of them (`[]`). A named step that a revision's
  environment doesn't declare is passed over. A projection that runs none of the
  declared steps still gets the runner's own install of a commit's
  [Node packages](#node-packages-a-commit-installs-itself) when it reads them;
  `extractor.access: "files"`, or selecting steps that install them, avoids that
  install.

`projections explore` writes `execution.prepare` for a built-in proposal when it
can tell which steps are its own ecosystem's, by the program each step runs
(`npm` and `pnpm` are Node's, `uv` is Python's): a Go proposal in a repository
whose steps only install Node packages runs none. A step whose program it
doesn't know, such as a shell script, may prepare anything, so the proposal then
runs every step. `projections doctor` lists the steps each projection runs, and
suggests `access: files` or `execution.prepare` for a custom extractor that runs
them all.

### Node packages a commit installs itself

Extractors that read the project's installed Node packages are the exception:
the built-in `typescript-public-api` and `nestjs-di`, which use the project's
own TypeScript compiler and the types it resolves, and custom extractors run by
`node`, `npx`, `tsx`, `ts-node`, `bun` or `bunx`. When the projection runs no
prepare steps and you pass `--trust`, Projections looks at the JavaScript
lockfiles that govern such an extraction: for the project's directory and each
file or directory its `inputs` name, the nearest `bun.lock`, `bun.lockb`,
`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json` or `npm-shrinkwrap.json` at
or above it. A projection runs no prepare steps when the environment declares
none, or its definition selects none (`execution.prepare: []`, or names only
steps a revision doesn't declare); a custom extractor that declares
`extractor.access: "files"` gets no install either.

- If they all match your working tree's, the commit borrows your installation,
  as above, with no install and no cost.
- If any differs, the commit's workspace installs that commit's own packages
  before the extractor runs, with scripts disabled, from each governing
  lockfile's directory, and `request.repository.checkout` points to the
  workspace. Installing may download, so it needs `--remote` too: without it, or
  offline when the package manager's cache doesn't hold them, the extraction
  fails, naming `--remote` and `--hold-extractor`
  ([network use](network.md#holding-the-extractor-fixed)):

<!-- prettier-ignore -->
| Lockfile | Install |
|---|---|
| `package-lock.json`, `npm-shrinkwrap.json` | `npm ci --ignore-scripts --prefer-offline --no-audit --no-fund` |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile --ignore-scripts --prefer-offline` |
| `yarn.lock` | `yarn install --frozen-lockfile --ignore-scripts --prefer-offline --non-interactive`, or with a `.yarnrc.yml` beside it (Yarn 2 and later), `yarn install --immutable --mode=skip-build` |
| `bun.lock`, `bun.lockb` | `bun install --frozen-lockfile --ignore-scripts` |

Each install is a prepare step (`node-install`, or `node-install-<directory>`
for a nested lockfile) recorded in the workspace like a declared one, so it runs
again only when its lockfile changes, appears in
`provenance.execution.prepared`, and is named in a limitation. A persistent
workspace also records the lockfile its latest install used, until any other
prepare step runs there. When a later run there borrows your installation
instead, it keeps the `node_modules` in an install's own directory only if that
lockfile is the same in the commit and your working tree (and says so in a
limitation). It removes any other `node_modules` where the extractor's imports
would resolve (another commit's, a workspace package's, one no install explains,
or one in a directory the commit tracks nothing in, such as generated output in
`dist/node_modules` that a generated module beside it would load first) before
lending yours, without following links, so the extractor loads the packages its
provenance names. When another file system is mounted in one, or another
repository is checked out inside it, it removes nothing there and the run fails
instead. From a `node_modules` the commit tracks files in, it removes only what
earlier runs left beside them, then lends yours beside the commit's files.
Everything prepared in that workspace is then due again: the next commit that
needs its own packages installs them. Installs use the package manager's own
cache in your home directory, and also receive the registry, cache and
certificate settings `NPM_CONFIG_REGISTRY`, `NPM_CONFIG_USERCONFIG`,
`NPM_CONFIG_CACHE` (and their lowercase forms), `YARN_REGISTRY`,
`YARN_NPM_REGISTRY_SERVER`, `YARN_CACHE_FOLDER`, `PNPM_HOME`, `BUN_INSTALL`,
`BUN_INSTALL_CACHE_DIR`, `COREPACK_HOME` and `NODE_EXTRA_CA_CERTS`, so repeated
installs are cheap. They time out after fifteen minutes. The package manager
must be on `PATH`.

If an install fails (the package manager is missing, the registry is
unreachable, the lockfile is out of date), the extraction still runs: it borrows
your working tree's installation, is marked `approximate`, and its limitation
names the failure, the first error line the install wrote, and the install's
log. A comparison or sweep also says it once, error first: the first error line
and the lines after it, then the log, for the commits that failed the same way.
The log holds the install's standard output and error (or why it couldn't
start); a fresh copy's logs are kept in the per-user cache under `logs/` for a
week, after the copy itself is gone. When the package manager isn't on `PATH`,
nothing runs: the comparison or sweep says once which tool is missing and how to
get it (for Yarn or pnpm, `corepack enable`, which provides the version
`package.json`'s `packageManager` names), and `projections doctor` warns about
it. Such an extraction isn't cached, so the next run tries the install again.

Installing runs the package manager on the commit's lockfile and may download
what it names from your registry, so it happens only with `--trust` and
`--remote` (or `"remote": true` in your user configuration; see
[network use](network.md#--remote)); a trusted run reuses an install its
workspace already holds without `--remote`. Without `--trust`, an extraction
whose lockfile differs borrows your installation and its limitation says to pass
`--trust` and `--remote`. `--hold-extractor` borrows it on purpose, installing
nothing, and says so. A commit installed this way uses its own TypeScript, which
can print an unchanged declaration differently from your working tree's version.
Declared prepare steps replace this install entirely: declare them when the
project needs its install scripts, a build, or other setup.

### A Python virtual environment

A relative `extractor.command` runs the definition's own copy of the program,
from the definition's project in the revision that supplied the definition. That
revision holds only committed files, so a command such as `.venv/bin/python`,
which Git ignores, starts in your working tree but not in a comparison, and
`projections check` reports that it could not start. Start the extractor with an
interpreter on `PATH` instead, and have it hand over to the environment that
`request.repository.checkout` holds (your checkout, or a workspace that prepare
steps installed):

```python
# .github/projections/models/run-in-venv.py: runs extract.py with the checkout's .venv.
import json, os, subprocess, sys

raw = sys.stdin.buffer.read()
repository = json.loads(raw)["repository"]
checkout = repository.get("checkout")
bin_dir = "Scripts" if os.name == "nt" else "bin"
# In a nested project, its own .venv is under repository.project.
venv = os.path.join(checkout, repository.get("project", ""), ".venv") if checkout else None
python = os.path.join(venv, bin_dir, "python") if venv else sys.executable
here = os.path.dirname(os.path.abspath(__file__))
sys.exit(subprocess.run([python, os.path.join(here, "extract.py")], input=raw).returncode)
```

```json
{"extractor": {"command": ["python3", ".github/projections/models/run-in-venv.py"], "sources": [".github/projections/models/run-in-venv.py", ".github/projections/models/extract.py"]}}
```

Declare a prepare step that creates `.venv` and installs the project into it
(for example `python3 -m venv .venv` then `pip install .` with
`.venv/bin/python -m pip`), so a workspace for another commit has its own.

## Optional container isolation

```sh
projections -C /path/to/repository compare HEAD~1..HEAD -p services --trust \
  --container-engine docker \
  --container-image registry.example/extractors@sha256:REPLACE_WITH_64_HEX_DIGEST
```

If you want to isolate repository-owned executable extractors in a container,
pull and review the image ahead of time. The runner never pulls images on its
own, accepts only immutable digests, and supports repository-owned executable
extractors in this mode (not installation-owned built-in extractors).

Inside the container, the runner mounts a temporary copy of the examined
revision read-only at `/repository` (and, when a comparison uses another
revision's definition, mounts that revision read-only at `/definition` as the
working directory), along with the `projections` Python module read-only at
`/projections/python` at the front of `PYTHONPATH` and the Node extractor module
read-only at `/projections/node` (preloaded for a bare `node`). It updates the
request root to match, drops Linux capabilities, disables networking, caps
resources, uses a read-only container filesystem, and provides a bounded
writable `/tmp`. The one directory it may write on the host is `/result`, where
the extractor publishes its result
([publishing the result](../contracts/extractor-result.md)): the kernel bounds
each file it writes (`--ulimit fsize`, never below what `/tmp` holds), and the
runner stops the run once that directory holds anything but the result and its
temporary file, or more than they may.

Container provenance records the exact image digest as `pinned-toolchain` rather
than `hermetic`. The container daemon itself remains trusted, and no socket,
credential home, or live checkout is ever mounted. Containers are cleaned up
explicitly even after a timeout or abort.
