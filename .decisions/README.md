# Decisions

Settled decisions about Projections, one record per file, so people and agents
stop relitigating them. Before feature work or a bug fix, run:

```sh
npm run tools -- decisions --changed    # what governs the files you changed, and every invariant and principle
npm run tools -- decisions <topic>      # what was decided about an area
```

and follow what they return. `--paths <globs>` chooses by area, `--all` lists
every record, `--include-superseded` adds history and `--json` prints JSON.

## Invariants

Every change must uphold these. CI, lint or a test enforces most of them.

<!-- generated: invariants -->

- Extraction runs only on compute the repository's owner already runs that
  repository's code on: their own machine or their own CI. Nothing Projections
  operates ever runs an extractor; hosted views, the website, any service, and
  the pull request commenter only read artifacts the owner's CI published.
  ([0001](0001-extraction-on-owners-compute.md))
- Projections runs at the end of a CI job, after the team's own steps have
  installed its toolchains and dependencies, built the project and run its
  tests. Projections never installs packages, toolchains or runtimes.
  ([0002](0002-runs-last-in-ci.md))
- The job that built and tested a commit projects that commit, in place, and
  publishes the extractions as an artifact. Comparing commits and integrating
  with pull requests is the job of a separate consumer, which combines published
  artifacts and never checks out or extracts another commit.
  ([0003](0003-ci-job-projects-own-commit.md))
- One Rust semantic implementation, the Engine, serves both native and Wasm
  hosts. Never add a JavaScript semantic fallback. ([0004](0004-one-engine.md))
- Collection, acquisition, semantic processing (validation, matching, hashing)
  and presentation remain separate. ([0005](0005-separate-layers.md))
- Browser-safe packages (schemas, renderers, the host and host-vscode) never
  import Node execution, authentication, extractors or host-specific UI
  dependencies. `npm run check:boundaries` enforces it.
  ([0006](0006-browser-safe-packages.md))
- No workspace depends on a third-party design system. Renderers and the host
  style themselves with the kit's own components and tokens, and each host
  themes them through those tokens. `npm run check:boundaries` enforces it.
  ([0007](0007-no-design-system.md))
- Workspaces depend strictly downward: schemas, Engine, renderer SDK, kit,
  built-in renderers, hosts, Inspector, then the VS Code extension and CLI. A
  workspace imports only first-party packages it declares, and never reaches
  into another workspace's shipped `src/` by path.
  ([0008](0008-downward-dependencies.md))
- First-party extractors, comparators and renderers use the same public SDKs as
  anyone, never the runner, CLI, host or runtime that runs them.
  ([0009](0009-public-sdks-for-first-party.md))
- Lifecycles in the hosts and integrations (anything with more than two states,
  a timer, a poll or a result that comes back later) are explicit state machines
  built with `packages/machine`, each backed by an `explore` test.
  ([0010](0010-explicit-state-machines.md))
- Recorded debt only steps down: a ceiling above what the code has fails.
  ([0011](0011-debt-only-steps-down.md))
- JSON Schemas evolve strictly additively within a major version.
  ([0012](0012-additive-schemas.md))
- We chose deliberately to install packages only through the registry the
  committed configuration names (`.npmrc`, and `nuget.config` for NuGet), never
  directly from the public registries. Use the latest version it offers. When a
  fix hasn't reached it yet, wait for it: don't work around the registry.
  ([0013](0013-committed-registry.md))
- A failing check is evidence to investigate, not a reason to loosen a deadline,
  drop an assertion or substitute a fixture.
  ([0014](0014-failing-check-is-evidence.md))
- Fixtures stay synthetic and reproducible, with no credentials, private source
  or machine state. ([0015](0015-synthetic-fixtures.md))
- Every network access the Projections CLI and hosts start is part of an
  obviously remote command or sits behind a named flag or setting, through one
  lint-enforced gate. `--trust` isn't network permission: built-ins declare
  `execution.network`. The CLI prints a line before each access, and hosts label
  results that came from the network. One `--offline` switch turns every gated
  access off. ([0040](0040-no-surprise-network-use.md))
- One extractor's output never refers to another extractor's output. Extractions
  combine only within one extractor, by composing stages from one or more
  libraries. No extractor runs downstream of another, receives another's
  extraction or reads another's output.
  ([0045](0045-extractions-combine-within-one-extractor.md))
- Projections never parses a shell command string to run a command, propose one,
  or name one in a failure. It launches tools with an argument list, never
  through a shell, and reads anything about a command it runs (its program, its
  arguments) only from an argument list it holds. An extractor may statically
  read shell text that a repository file contains, such as a Containerfile's
  `RUN` lines, as data to extract, provided it never runs that text and redacts
  what it puts in the extraction. ([0055](0055-shell-text-as-data.md))

<!-- end generated: invariants -->

## A record

Each record is `NNNN-short-slug.md`: a four-digit ID, never reused, then a few
lowercase words. Its front matter is compatible with
[MADR](https://adr.github.io/madr/), plus fields of our own:

```yaml
---
id: '0001'
title: The rule, as a short sentence
status: accepted # proposed | accepted | superseded
date: 2026-12-18
kind: decision # decision | invariant | principle
supersedes: [] # IDs this record replaces
superseded_by: [] # IDs that replace this record
keywords: [] # synonyms, related terms and common misspellings
paths: [] # repository globs it governs, such as packages/extractors/**
links: [] # pull requests, issues and docs
---
```

- **kind**: an `invariant` holds for every change, and CI or lint usually
  enforces it. A `principle` guides choices across the product. A `decision`
  settles one question. `decisions --changed` always lists invariants and
  principles, and lists a decision when the change touches its `paths`.
- **keywords**: expand them eagerly. Search is plain text matching, so list the
  words someone would look for: synonyms, related terms, abbreviations and
  common misspellings.
- **paths**: globs relative to the repository root. A glob that matches no
  tracked file is a warning; a path without wildcards that doesn't exist is a
  problem, since it usually means the file moved.

The body has these sections, kept short:

- `## Decision`: what was decided. Its first paragraph is the one-line summary
  `decisions` prints.
- `## Why`: the reasons.
- `## Implications`: what follows for designs and code.
- `## Rejected alternatives` (optional): one list item per alternative that was
  rejected, each with its reason: `- <alternative>: <reason>`.

## When to write a record

Write a record only when all three hold:

1. There was a real choice between plausible alternatives.
2. The reason isn't evident from the code or configuration.
3. Someone, often an agent, is likely to propose the alternative again.

A record states what stays true after the work is done: a lasting rule, design
or principle. A one-time migration, move, plan or schedule ("every built-in
moves now", a list of what moves where) isn't a record: it goes in the pull
request, an issue or a [design proposal](../docs/design/proposals/README.md).
Before writing one, run `decisions <topic>` to check whether an existing record
already states the rule, and cite or supersede it instead of adding a
near-duplicate.

Tool choices and how-tos that configuration and CI already enforce don't get
records: they go in [CONTRIBUTING.md](../CONTRIBUTING.md) or
[AGENTS.md](../AGENTS.md). One decision per record: two rules that could change
independently, such as two lint rules, get two records.

## Changing a decision

Never rewrite the substance of an accepted record. To change a decision, add a
new record that names the old one in `supersedes`, and set the old one's
`status` to `superseded` and its `superseded_by` to the new ID, in the same pull
request. Fixing a typo, adding keywords, paths or links, or clarifying wording
is fine.

## Checks

`npm run tools -- check --only decisions` (part of `check --fast`) checks the
front matter, that IDs are unique, that supersession is named on both sides
without cycles, that `links` to repository files exist, that each rejected
alternative gives its reason and that the list of [invariants](#invariants)
above, which `node tools/scripts/decisions.mjs` generates from the records, is
current. `npm run check:boundaries` checks the records like any other public
file.

The `decisions` projection
([`.github/projections/decisions/`](../.github/projections/decisions/rules.yaml))
draws each record as a card holding its Decision text and all of its front
matter, in a grid; in a pull request it shows the records that changed. Its
structural rules judge most of the same format on every revision, and in a pull
request its comparison says what each change to a record means, an accepted
record whose Decision changed included.

A repository that embeds this one can add its own records: set
`PROJECTIONS_EXTRA_DECISIONS` to the path of its `.decisions` directory, and
`decisions` and the check read both sets.
