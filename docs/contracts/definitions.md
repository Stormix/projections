# Projection definitions

A projection definition ties an extractor, an optional comparator, and a
renderer together into a named view for a repository. Each projection is a
folder named for its ID in a definition directory, `.github/projections` or
`.projections`, inside a
[project](../runner/execution.md#nested-projects)—either the repository root or
a nested directory that keeps its own definitions. The definition is the
folder's `projection.json` (`.github/projections/<id>/projection.json`), and its
`id` must match the folder's name. Every path in a definition is relative to its
project, not to the definition file, and the project is also the working
directory where its extractor runs. Leading `../` segments can reach outside a
nested project, though never outside the repository itself.

```json
{
  "id": "dependencies",
  "title": "Package dependencies",
  "extractor": {"command": ["python3", "tools/x.py"], "sources": ["tools/x.py"]},
  "comparator": {"options": {"order": {"by": "dependents", "direction": "descending"}}},
  "renderer": "graph",
  "inputs": {},
  "correspondence": {"currentId": ["oldId"]},
  "execution": {"timeoutMs": 30000, "environment": [], "network": false, "reproducibility": "local", "determinism": "environmental"},
  "presentation": {"highlighting": "animated", "changesOnly": false, "mode": "side-by-side", "rendererOptions": {"showRelationships": true}}
}
```

The core component fields work as follows:

- `extractor` is either a built-in extractor ID or
  `{command, access?, sources?}`. `access: "files"` says the command only reads
  the revision's files, as `projections init`'s starters do: another commit is
  then a temporary copy, and the environment's prepare steps never run for it.
  The default, `checkout`, may read what they install or generate.
- `comparator` is optional; when omitted, Projections uses the default
  comparator with no options. To use a custom comparator, point to a
  [comparator file](comparisons.md#comparator-files), named `comparator.yaml` or
  ending in `.comparator.yaml` (or `.yml`). You can pass either the path string
  on its own (`"comparator": ".github/projections/<id>/comparator.yaml"`) or
  `{file, sources?, options?}` to pass options (available to the file as
  `options`) and declare extra source files it depends on. The default
  comparator uses an object without `file`—either `{}` or
  `{options: {order: {by, direction?}}}`. The rule for telling them apart is
  straightforward: **a string, or an object with `file`, is a custom comparator;
  an object without `file` is the default comparator**, and the two forms never
  mix. The CLI normalizes both custom forms into `{file, ...}` so they produce
  the same definition digest, and the comparator file is always included in the
  definition whether or not you list it in `sources`. Comparator files are the
  only supported custom comparators—there are no comparator modules or
  JavaScript comparators. If a definition still uses `comparator.module`, the
  old `comparator.rules` key (renamed to `file`), or a path that isn't a
  comparator file, Projections reports it as invalid with guidance on migrating
  to a comparator file, while still loading other valid definitions.
- `renderer` is a built-in renderer ID, `{source, sources?}` or
  `{bundle, sources?}`. `source` is the renderer's package directory, whose own
  `renderer.json` gives the renderer's manifest and where its output comes from:
  `output`, already there (a built directory, or one HTML file), or
  `build: {command, output}`, a command the CLI runs in the package, with trust,
  to build it
  ([say where a renderer's output comes from](../guides/renderer-source.md)).
  `bundle` is a built directory containing `index.html` and `renderer.json`
  (plus an optional `THIRD_PARTY_NOTICES.txt`, which hosts ignore). For a
  `source`, `sources` defaults to the package less the output `build` writes.
- `sources` lists the files or directories whose contents belong to that
  component.
- `correspondence` maps a current item ID to one or more previous IDs; the
  runner adds them to the item's `previousIds` before saving the extraction,
  beside any the extractor wrote, and records them in the extraction's
  `correspondence`, so comparators match them before the extractor's own claims.
  A revision without the current ID, or that still has a previous ID, claims
  nothing for it and keeps the extractor's claims, so revisions before and
  around a rename compare as they are.

Execution settings control caching and what files an extractor depends on:

- `execution.determinism` describes how reproducible the extraction is, much
  like a test's stability. Set it to `pure` when output depends only on the
  revision's files (cached by Git tree, and reruns must match), `environmental`
  when output also depends on the toolchain and installed dependencies (cached
  only within a single environment fingerprint, and the default for custom
  extractors), or `observed` for live or varying data like timings (never reused
  silently). This declaration is descriptive rather than enforced:
  `projections check` reruns the extraction and warns if two runs diverge.
  Built-in extractors declare their own class; a definition can declare a less
  reproducible class, never a more reproducible one. See
  [determinism and authority](../models/domain-model/extension-points.md#determinism-and-authority).
- `execution.scope` optionally narrows what the extractor depends on to specific
  files, directories and globs (`adapters/*/package.json`,
  `**/build.gradle.kts`; `.` means the project itself), or widens a nested
  project's scope beyond its directory using `../` paths. See the
  [runner](../runner/execution.md#scopes) docs for details.
- `execution.buildOutputs` names files an earlier build step produces rather
  than files the repository tracks, as globs relative to the project, such as
  `["target/rewrite/datatables/**/*.csv"]`. They're read from disk where the
  revision is extracted in place, even when Git ignores them, and are otherwise
  unavailable. See [build outputs](../runner/execution.md#build-outputs).
- `execution.prepare` names the environment's prepare steps the extractor needs
  before it reads another revision, by ID; `[]` runs none of them, though the
  runner still installs a commit's Node packages for an extractor that reads
  them (see
  [Node packages](../runner/environments.md#node-packages-a-commit-installs-itself)).
  Omitted, every step runs. See
  [which projections run them](../runner/environments.md#which-projections-run-prepare-steps).

`relevance` optionally lists globs, relative to the project, naming the files
whose changes may change what the projection shows, such as
`["db/schema.rb", "config/routes.rb"]` (`*` within a path segment, `**` across
them; a directory holds everything in it; leading `../` segments reach beyond a
nested project). Unlike `execution.scope`, they're hints rather than a boundary:
they never limit what the extractor reads, an extraction never fails because
they're wrong, and CI never skips extracting because of them.
`projections explore --sweep` samples each projection's changes from those that
touch them, plus one in ten (at least one) from those that don't; when one of
those changes the projection, the sweep says its hints miss files it reads. They
steer the sweep even when the definition has an `execution.scope`: the scope
says what the extractor may read, and `relevance` where its changes usually come
from, so a projection that must read all of `app` but changes with two files is
sampled by those two, and the changes it samples outside them are drawn from
those that touch its scope. Without `relevance`, a projection with
`execution.scope` is sampled by its scope, and a built-in extractor's default
for its inputs applies (`projections extractor view <id>` lists it), and
`projections explore` writes that default into each definition it proposes, so
you can tune it; a custom extractor without it is swept on every change. Like
`presentation`, it never changes an extraction or a comparison, and it's left
out of the definition digest.

`tokens` names the token estimator an extractor estimates tokens with:
`{"estimator": "1", "family": "claude"}`. `estimator` is a version, and a
version never changes, so the extraction's estimates are the same with every
release of Projections; `family` is optional, the version's default (`typical`)
when omitted. The SDKs' token helpers (`request.estimateTokens()` and the rest;
see [token estimates](../guides/token-estimates.md)) read it, and fail when a
definition has none rather than pick a version. It's part of the definition
digest, so moving to a new version reads as a definition change beside the
estimates it moves. A version newer than the CLI is an error that says to
upgrade. `projections init` writes the newest version into the definitions it
creates for a custom extractor.

`$schema` optionally names the definition schema,
`"https://schemas.projections.githubnext.com/definition/v0.json"`, so editors
validate the file as you write it. Projections ignores it: it's left out of the
normalized definition, so it never changes the definition digest.

### Configuration

`configuration` optionally lists up to 32 globs, relative to the project, naming
the repository files that shape what the extractor produces without being what
it describes, such as `["rewrite.yml", "tsconfig.json"]` (`*` within a path
segment, `**` across them; leading `../` segments reach beyond a nested
project). A built-in extractor may declare its own: `openrewrite-data-tables`
declares the recipe file its run loads, `rewrite.yml` in `inputs.root`
(`projections extractor list --json` lists each one's `configuration`). Each
extraction records the SHA-256 of every file they match at its revision, its
CRLF line endings read as LF
([`provenance.configuration`](saved-documents.md#saved-extractions)), so a
comparison whose two sides' configuration differs
[says its changes may come from it](comparisons.md#attribution). Like
`relevance`, it never limits what the extractor reads and never changes an
extraction, and it's left out of the definition digest: declaring a file to
watch doesn't make extractions incomparable. Unlike `sources`, a changed
configuration file doesn't stop a comparison either; it qualifies it.

A definition directory can also contain `environment.json`, the repository's
environment file (`format: "projections.environment"`,
[schema](../../packages/schemas/schemas/environment/v0.json)), which specifies
the prepare steps that make a checkout ready for toolchain extractors. That
filename is reserved: it stays directly in the definition directory and is never
treated as a projection definition. See
[Environments and workspaces](../runner/environments.md#environments-and-workspaces).

## A projection's folder

Everything that belongs to one projection lives in its folder, the way an action
lives in `.github/actions/<name>/action.yml`: the definition, its
[structural rules](structural-rules.md) and their tests, its custom comparator
and its tests, and a custom extractor's code, `package.json` and lockfile,
reference data and a custom renderer's package. The definition points into the
folder with project-relative paths:

```text
.github/projections/
  environment.json             the environment file (not a projection)
  access-map/
    projection.json            the definition
    rules.yaml                 structural rules, if it has any
    rules.test.yaml            their tests
    comparator.yaml            a custom comparator, if it has one
    comparator.test.yaml       its tests
    extract.mjs                its extractor
    package.json               the extractor's dependencies, if it has any
    package-lock.json
    classification.json        reference data (see below)
  lib/                         code that several extractors share
```

```json
{
  "id": "access-map",
  "extractor": {
    "command": ["node", ".github/projections/access-map/extract.mjs"],
    "sources": [".github/projections/access-map", ".github/projections/lib"]
  },
  "comparator": ".github/projections/access-map/comparator.yaml",
  "renderer": "graph"
}
```

A folder without a `projection.json`, such as `lib/` above, is not a projection.
A `package.json`, `package-lock.json` or `npm-shrinkwrap.json` left directly in
the definition directory is reported as an invalid definition that says to move
it into a subfolder; the valid definitions beside it still load.

### The flat layout

Earlier releases kept a projection's files side by side in the definition
directory: `<id>.json`, `<id>.rules.yaml`, `<id>.rules.test.yaml` and
`<id>.comparator.yaml` (or `<id>/<id>.comparator.yaml`) with its tests. That
layout is deprecated and is still read for one release: each definition found in
it prints a warning on stderr that names `projections migrate`. A projection
whose ID is defined in both layouts is an invalid definition, which `list` and
`check` report, never a silent choice between them.

`projections migrate` moves every flat projection in the project into its
folder, renaming its files as it goes:

| Flat layout                                           | Folder layout               |
| ----------------------------------------------------- | --------------------------- |
| `<id>.json`                                           | `<id>/projection.json`      |
| `<id>.rules.yaml`                                     | `<id>/rules.yaml`           |
| `<id>.rules.test.yaml`                                | `<id>/rules.test.yaml`      |
| `<id>.comparator.yaml` or `<id>/<id>.comparator.yaml` | `<id>/comparator.yaml`      |
| `<id>.comparator.test.yaml` (or in `<id>/`)           | `<id>/comparator.test.yaml` |

In a Git repository it moves them with `git mv`, so their history follows. It
rewrites the paths in the definition that name moved files, and the relative
paths inside moved files (a `$schema`, a `# yaml-language-server: $schema=`
comment, a comparator test's fixtures and snapshots) so they still resolve.
`--dry-run` lists the moves without making them, and `--json` prints them.
Running it again changes nothing, and `-C <dir>` migrates a nested project.
`environment.json` stays where it is.

### A newer layout or format

A repository set up with a newer Projections may hold definitions an earlier CLI
can't read. Rather than report no projections, or an invalid field, the CLI
reports each such file as an invalid definition that says the repository uses a
newer version of Projections and how to upgrade the CLI:

- **A later layout**: a projection folder holding a `projection.<extension>`
  file other than `projection.json`, and no `projection.json`. Later layouts
  keep a folder per projection with its definition in such a file.
- **A later definition format**: a definition whose `$schema` names a later
  version of the definition schema, such as
  `https://schemas.projections.githubnext.com/definition/v1.json`. A release
  that changes the format writes that `$schema` in the definitions it creates.
- **A later environment file**: an `environment.json` whose `version` is above
  the one the CLI reads.

When a definition directory holds projection folders but no definition at all,
the CLI also warns on stderr that it found none there and how to upgrade, in
case the repository uses a newer version. Releases before this behavior report
such a repository as defining no projections; upgrading them is the only fix.

### Invalid definitions

A definition file that isn't valid never hides the others: `list` and `check`
report it with each problem's file, line, column and JSON pointer, and the valid
definitions beside it still load. While the working tree has a definition file
for a projection, that file is the one `-p ID` names: no built-in default or
projection `projections explore` proposes stands in for it, even one with the
same ID. If it isn't valid, `show`, `compare` and `enforce` fail before
extracting anything, with the `INVALID_DEFINITION` code and the same
diagnostics, so a definition being edited never falls back to a built-in
extractor's default inputs.

## Reference data that doesn't vary by revision

Some projections read data that is about the projection rather than about the
code it shows: a reviewed classification of actions, a list of owners, a mapping
from paths to teams. That data should apply the same way to both sides of a
comparison, and to older revisions that never had the file.

Keep such a file beside the extractor and declare it in `extractor.sources`, as
`classification.json` is above, then read it relative to the extractor's own
location (`new URL('./classification.json', import.meta.url)` in Node,
`Path(__file__).parent / "classification.json"` in Python), not through
`request.repository.root`. Declared sources come from the
[definition revision](../runner/execution.md) on both sides of a comparison, so
an older revision is classified with the same data, whether or not the file
existed then. The data is part of the definition digest, so changing it
re-extracts both sides.

The caveats follow from that:

- **The data is the definition revision's, not the examined revision's.** A
  comparison uses the base revision's definition by default, so a pull request
  that edits the reference data is shown with the old data on both sides (and a
  notice that the head revision changes the projection's component code).
  `--definition head`, or `--definition-revision working-tree` while you edit,
  applies the new data instead.
- **History is read with today's data.** An entry for something that no longer
  exists is never used, and something an older revision had but the data doesn't
  mention must be handled (left unclassified, say) rather than fail the
  extraction.
- **It isn't repository data.** Anything that should change with the code, such
  as a configuration file the code itself reads, belongs in the repository and
  is read through `request.repository.root`, so a comparison shows its changes.

`presentation` is optional and sets initial viewer defaults that people can
still override in the UI:

- `highlighting` controls change highlighting (`animated`, `on`, or `off`).
- `changesOnly` is a boolean that filters down to changed items.
- `mode` chooses the comparison layout (`animated`, `side-by-side`, `swipe`, or
  `diff`) when the renderer supports it; otherwise the renderer uses its own
  default.
- `durationMs` sets playback duration at 1× speed (500–120000 ms). When omitted,
  hosts use the renderer's declared `pace.stepMs` per step, or fall back to 1500
  ms per step with a minimum of 4.5 seconds.
- `rendererOptions` sets initial values for the renderer's declared controls,
  keyed by control ID (at most 32 entries; IDs must match
  `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`, and values must be strings, numbers, or
  booleans). Hosts ignore unknown IDs or invalid values and display a notice.
  One structured option, `metrics`, can instead be an array of one to four
  [graph card metrics](../guides/architecture-card-facts.md#card-header-metrics).
  Hosts pass that array directly to the renderer, not as a viewer control.
- `noun` names what the projection tracks, `{"singular": …, "plural": …}` (1–64
  characters each), such as
  `{"singular": "request flow", "plural": "request flows"}`. A comparison
  without changes says it, as written, in the renderer's Changes pane, the
  viewer's summary, `projections compare` and the agent's tools: "No request
  flow changes". A built-in extractor whose noun is plain gives a default that
  the definition's own `noun` replaces; without either they name the title: "No
  changes tracked by “Go request flows”", so the message never reads as the
  change changing nothing. The defaults are request flows (`go-request-flows`),
  workflows (`github-actions-jobs`), schemas (the database extractors),
  dependencies (the dependency extractors), APIs (the public API extractors and
  `openapi-spec`) and routes (`rails-routes`, `phoenix-routes`,
  `nestjs-routes`). Each new extraction records the default in its definition
  (`provenance.definition`), so every surface reads the same words; one saved
  before keeps the definition it recorded.
- `kinds` customizes how viewers present extraction kinds, keyed by kind (at
  most 64 entries). Each entry can specify a `color`—used by renderers that
  color items by kind, such as `file-packing` for a weighted hierarchy—using
  either a semantic meaning (`danger`, `warning`, `success`, `info`, `neutral`)
  or a categorical hue (`blue`, `teal`, `pink`, `lime`, `purple`, `cyan`,
  `indigo`, `sky`, `orange`, `green`, `red`, `violet`, `emerald`, `rose`,
  `amber`, `citron`), always rendered with the host's theme tokens. An entry can
  also set a `noun`, `{"singular": …, "plural": …}` (1–64 characters each), for
  the summary bar's counts and folds, and whose `singular` is the word on a
  graph card's kind line and a boundary's heading, exactly as written ("API
  route"). It comes before the renderer's own word for the kind ("Route"), and
  without either the card shows the kind as written. A kind's key also names the
  matching flag wherever a renderer draws flags. An entry can also present its
  items' data fields, keyed by field name (at most 16): a field's `phrase` (1–64
  characters) joins the card a relationship comes from to that field's change,
  on the card the relationship points to, exactly as written. With
  `"dependencies": {"fields": {"version": {"phrase": "requires"}}}`, a changed
  range reads `@acme/web requires ^5.107.2 → ^5.108.5`; without one, the card
  names the field after where it comes from (`← @acme/web version`). The
  dependency extractors whose relationships hold a declared requirement give
  `requires` as a default for its `version` field (`workspace-dependencies`,
  `python-dependencies`, `composer-dependencies`, `go-dependencies`,
  `bundler-dependencies` and `mix-dependencies`; a Composer `replaces`
  relationship reads `replaces`), which each new extraction records in its
  definition, as it does the default noun, and which the definition's own phrase
  replaces. Renderers ignore any kinds they don't draw.
- `versionAttributes` lists the data attributes of entities and relationships
  that hold only versions (1–16 names, such as `["version", "resolved"]`).
  Viewers ignore it. When `projections explore --sweep` ranks projections, a
  change that only moved the versions in these attributes counts as version-only
  (`versionOnly`), not as a change, even where a requirement gained or dropped a
  bound (`~> 0.1` to `~> 0.1, >= 0.1.14`), or where a bump unified or split the
  versions of a list's tallied entries (a job using `actions/cache` at `v5` once
  and `v6` twice, to `v6` three times; an entry tallies with a whole-number
  `count`), and in a dependency graph so does a lockfile update that only adds
  or drops transitive packages, or a requirement declared where there was none
  (`prism` to `prism (>= 0.28)`). A direct dependency moved to another major
  version (by SemVer: `3.x` to `4.x`, or `0.3` to `0.4` below 1.0) always
  counts. Text that restates one of these values, as a constant's signature
  restates its `value`, masks with it. Without it, no change is version-only.
  `projections explore` and `projections init` fill it in for the built-in
  dependency and GitHub Actions extractors, and as `["value"]` for the Go, Rust,
  .NET and TypeScript public API ones, so a constant that only holds a release
  version or image reference (`v0.19.3`, `engine:v0.19.3@sha256:…`) moving is
  version-only, though a decimal constant (`1.5` to `2.5`) reads as one too, and
  when `projections init` replaces a projection's extractor it replaces this
  list with the new extractor's, removing it for a command or starter. Leave it
  out of a projection whose versions are what it shows, such as one of releases.
  It never changes an extraction, a comparison or a picture.

```json
"presentation": {
  "kinds": {
    "secret": {"color": "danger", "noun": {"singular": "secret key", "plural": "secret keys"}},
    "pre-release": {"color": "warning"},
    "dependencies": {"fields": {"version": {"phrase": "requires"}}}
  }
}
```

The runner validates `presentation` and stores it alongside the rest of the
definition in each saved extraction's provenance, though it never changes what
gets extracted or compared.

The **definition digest** is `sha256:` computed over the RFC 8785 canonical JSON
of the definition **without `presentation`, `relevance` or `configuration`**,
followed by the path and content bytes of every file under the extractor's and
comparator's declared sources (not the renderer's, which never changes what is
extracted or compared) in sorted path order (Git blob contents for a commit, or
working-tree bytes otherwise). Leaving `presentation` out of the digest means
tweaking a viewer default never invalidates existing extractions—two extractions
whose definitions differ only in `presentation` share the same digest and
compare cleanly, with viewers picking up the presentation recorded on the after
extraction. Tuning `relevance` or `configuration` leaves extractions comparable
the same way.
