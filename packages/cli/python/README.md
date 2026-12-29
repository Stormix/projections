---
description: The Python extractor SDK, githubnext-projections, which the CLI also bundles
---

# Python extractor SDK

`githubnext-projections` is the Python library for writing a Projections
[extractor](../../../docs/contracts/extractors.md): a process that reads one
extractor request on stdin and
[publishes](../../../docs/contracts/extractor-result.md) one extraction to the
file the request names, so stdout is free for any output (`log()` writes
diagnostics to stderr). Its `projections` module does what
[`@githubnext/projections-sdk/extractor`](../../sdk/README.md) does for
TypeScript: it reads the request, with accessors for what extractors usually
read, and writes the extraction with the protocol's fields filled in and its
items in the Engine's order, so an extractor handles none of the protocol's
JSON. It needs Python 3.9 or later and uses only the standard library. No SDK is
required: an extractor can be written in any language.

```python
from projections import request, result

entities = {
    f"file:{path}": {"kind": "file", "label": path}
    for path in request.files()
    if path.endswith(".toml")
}
result(entities=entities)
```

Start with [your first extractor](../../../docs/guides/first-extractor.md),
which writes one in Python.

## Pin it

Install the SDK in the environment your extractor runs in, at the release of the
Projections that runs it (see [Versions](#versions)): `X.Y.Z` below is the
version `projections --version` prints. It isn't on PyPI yet, so take it from
the release ([install it from a release](#install-it-from-a-release)), or have
pip or uv install it from the release's tag:

```sh
pip install "githubnext-projections @ git+https://github.com/githubnext/projections@vX.Y.Z#subdirectory=packages/cli/python"
```

### Install it from a release

Each release attaches the SDK's wheel and those of the built-ins' libraries
([`githubnext-projections-django`](../../extractors/sdk-python/django/README.md)
and
[`githubnext-projections-python`](../../extractors/sdk-python/python/README.md)),
with an sdist of each, at the CLI's version, each with a `.sha256` and the
attestation the release's approval made. Keep the wheels in a directory of their
own in your repository, such as `wheels/`, holding one release's and nothing
else. This script downloads a release's into a fresh directory, checks that the
release approval at that version's tag attested each one, and only then replaces
`wheels/` with them, so upgrading leaves no older release's behind; at the first
wheel that fails, it stops and leaves `wheels/` as it was:

```sh
#!/usr/bin/env bash
set -euo pipefail
version=X.Y.Z # the version of the CLI that runs your extractor
repository=githubnext/projections
signer="https://github.com/$repository/.github/workflows/release-approval.yml@refs/tags/v$version"
download=$(mktemp -d)
trap 'rm -rf "$download"' EXIT
gh release download "v$version" --repo "$repository" --dir "$download" --pattern 'githubnext_projections*.whl'
for wheel in "$download"/*.whl; do
  # gh's --signer-workflow matches a prefix (up to gh 2.101.0), so the certificate's exact identity is checked too.
  if ! gh attestation verify "$wheel" --repo "$repository" \
    --signer-workflow "$repository/.github/workflows/release-approval.yml" --source-ref "refs/tags/v$version" \
    --format json | jq -e --arg signer "$signer" --arg ref "refs/tags/v$version" \
    'length > 0 and all(.[]; .verificationResult.signature.certificate
      | .subjectAlternativeName == $signer and .sourceRepositoryRef == $ref)' > /dev/null; then
    echo "$(basename "$wheel") isn't attested by the v$version release's approval; wheels/ is unchanged" >&2
    exit 1
  fi
done
rm -rf wheels
mkdir wheels
cp "$download"/*.whl wheels/
```

Then install them from there alone, at the release's version, with `--no-index`
so pip never takes a same-named wheel from an index instead of the ones you
verified (install your other requirements in a pip command of their own):

```sh
python3 -m pip install --no-index --find-links wheels "githubnext-projections==X.Y.Z"
```

A library requires the SDK at exactly its own version, which pip finds in the
same directory:
`python3 -m pip install --no-index --find-links wheels "githubnext-projections-django==X.Y.Z"`.
Once they publish to PyPI, drop `--no-index --find-links wheels` and the
downloads; then the CLI stops bundling the SDK and the Python extractors.
Maintainers: [PyPI publishing](../../../docs/maintainers/pypi-publishing.md)
says how the distributions are built, checked and published.

Without one, the extractor still runs: the CLI bundles the same module and falls
back to it when nothing installed provides `projections`, so a Python extractor
needs nothing installed to start. The SDK the extractor's environment installed,
the version it pins, always comes first. An extraction made with the bundled
copy says so among its limitations ("No githubnext-projections is installed for
this extractor…"), and its stderr ends with the same warning. To run an
extractor by hand with the bundled copy, put its directory on `PYTHONPATH`:
`PYTHONPATH="$(projections __python-path)" python3 extract.py`.

## Read the revision's files

`request.files()` lists the project's files in the examined revision.
`request.read_text()` and `request.read_bytes()` read one of them by its path in
the project, only when it is one of the revision's own files (within the
declared scope, and not one Git ignores), and never through a symlink, even one
swapped in after the path was checked. `request.resolve_path()` gives where a
path is on disk, a directory to run a tool in, reached through directories
alone, and `request.repository_path()` names it from the repository's root. A
path may leave the project with `..`, but never the repository; a refused one
raises `ExtractorInputError`, saying why. `request.run()` runs a tool with an
argument list, never through a shell: trust checked first, the runner's
environment, stdout bounded, and a failure the summary names in the SDK's words,
led by the `purpose` you give it.

A built-in that declares `access: files` may be given a commit as Git objects,
with nothing on disk (`repository.mode` `git-objects`): `request.files()` lists
its tree and `request.read_text()` and `request.read_bytes()` read its blobs
with `git`, as the Rust SDK does. A symbolic link is listed but never read, and
a submodule isn't a file. `request.root` and `request.resolve_path()`, which
need a directory, say the request has no `repository.root`.

On Windows, a `.cmd` or `.bat` tool refuses arguments containing
`" % & | < > ^ !` or a line break, identifying the argument's position without
its contents: those characters cannot be passed literally to a batch file. Use a
program rather than a batch file, or explicitly run `cmd.exe` with an authored
command line. Python's shell-free tool lookup does not use `PATHEXT` to turn a
bare tool name into a batch file.

## Build it from stages

An extractor that others extend with their own conventions, or that grows past
one script, is a pipeline of named stages sharing a context, as the built-ins
are (the [TypeScript guide](../../../docs/guides/write-an-extractor.md#4-stages)
walks through the design). A stage's options are captured by the function that
makes it, never read from the context:

```python
import json
import os

from projections import Context, Pipeline, Stage, request, result, stage_names

NAMES = stage_names("turbo", TASKS="tasks", DEPENDENCIES="dependencies")


def tasks(prefix):
    def run(context):
        for name in context.analysis["tasks"]:
            context.graph.entity({"id": f"turbo:{name}", "kind": "task", "label": prefix + name})

    return Stage(NAMES.TASKS, run)


def dependencies():
    def run(context):
        for name, task in context.analysis["tasks"].items():
            for needed in task.get("dependsOn", []):
                context.graph.connect({"kind": "depends-on", "from": f"turbo:{name}", "to": f"turbo:{needed}"})

    return Stage(NAMES.DEPENDENCIES, run)


def read(request):
    with open(os.path.join(request.root, "turbo.json"), encoding="utf-8") as file:
        return json.load(file)


def defaults(options):
    return Pipeline([tasks(options.get("prefix", "")), dependencies()])


context = Context(read(request), reserved=["turbo"])
defaults(request.inputs).run(context)
result(context.graph.entities(), context.graph.relationships(), metadata=context.metadata)
```

A team composes its own stages with yours by name: `before`, `after`, `replace`
and `without` each return a new pipeline, and fail, before any stage runs, on a
stage it doesn't have or a name it has twice. A team's stage adds items with
`context.graph.draw()`, which refuses the namespaces the extractor reserves. A
stage that raises fails the run with `StageFailedError`
(`Stage "turbo/tasks" failed`), which a failure's summary names in the SDK's
words, never the error's message.

`projections.testing.compose()` checks that a composition keeps every item the
built-in draws, unchanged, keeps its schema and draws the same extraction when
run again, and returns the items it adds. `fixture_request()` makes a request
for a fixture directory, `isolated()` runs an extraction with its own record of
the subject, and `match_golden()` compares a value with a golden file
(`PROJECTIONS_UPDATE_GOLDEN=1` writes it).

## Generated values

An extractor that writes values a model generated records what each was
generated from with `basis()`, and reuses one the runner's generation store
already holds for the same declared path and basis with
`generations(request).generate(path, basis, produce)`, so equal inputs give
byte-identical text (see
[generated values](../../../docs/design/generated-values.md)). `basis_digest()`
names a basis, the same digest every SDK computes.

The whole API is in the
[Python extractor SDK reference](../../../docs/reference/python-extractor-sdk.md).

## Versions

The package is released with Projections and has its version. Use the version of
the Projections that runs your extractor; a request from another protocol
version fails with a message saying so.

## Development

`python3 -m unittest discover -s packages/cli/python/tests` runs its tests. The
cases every SDK shares run through its conformance driver (`conformance/`) with
`npm run tools -- test sdk-conformance`; see
[conformance](../../../docs/contracts/extractors.md#conformance). Its constants,
shared messages, token weights and protocol types (`_contract.py`,
`_token_weights.py`, `schema.py`) are generated from the SDK contract and the
schemas by `tools/sdkgen`. `runner/sitecustomize.py` isn't part of the package:
it is the CLI's fallback, which serves the bundled copy only when nothing
installed provides `projections` (`packages/cli/src/python.rs`).

The SDKs in every language share their concepts and names, differing only where
a language's idioms require it; a change to one is checked against the others in
[SDK consistency](../../../docs/contracts/extractors.md#sdk-consistency).
