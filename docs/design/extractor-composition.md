# Extractor composition: upstream extractions (removed)

Status: **removed**. A command extractor used to be able to declare built-in
extractors under `extractor.upstream` and receive their extractions in its
request. That's gone: extractions now combine only within one extractor, by
composing stages
([0045](../../.decisions/0045-extractions-combine-within-one-extractor.md)).
This page records what the feature was, why we added it, why we removed it, what
to do instead, and what the current design can't do yet.

## The original need

The built-ins already know how to read a lot: `cargo-dependencies` reads crates
and Cargo's lockfile resolution, and `workspace-dependencies` reads a JavaScript
workspace's packages. A team that wanted to say something more about those same
crates and packages had no way to build on what a built-in had read. Say it
wanted an architecture projection that marks which of them reach the network or
the filesystem. It had to write an extractor that read Cargo metadata and every
`package.json` itself, and it still lost the lockfile resolution the built-ins
did for free.

The same gap showed up in a second form: combining extractions. A projection
that joined two built-ins' items, or merged several extractions into one
picture, had nothing to join them with.

## What we built

A command extractor could declare up to eight built-ins under
`extractor.upstream`, by name, each with its own `inputs`:

```json
{
  "id": "topology",
  "renderer": "architecture",
  "extractor": {
    "command": ["node", "tools/topology.mjs"],
    "upstream": {
      "crates": {"extractor": "cargo-dependencies"},
      "packages": {"extractor": "workspace-dependencies", "inputs": {"root": "web"}}
    }
  }
}
```

Before running the command, the runner extracted the examined revision with each
built-in (as the projection `topology.crates`, and so on) and passed the
normalized extractions in the request's `upstream` field, keyed by name. The
command wrote the final extraction. Every SDK exposed them: `request.upstream`
in TypeScript and Python, `Context::upstream` in Rust, `Request.Upstream` in Go
and `Request.UpstreamExtractions` in .NET.

- **Built-ins only, up to eight.** An upstream extractor couldn't declare
  upstreams of its own, which ruled out recursion and cycles and kept the
  request bounded.
- **The same execution rules as any built-in.** Upstream runs went through the
  usual trust gating, supervision, normalization and caching under their own
  identity, and inherited the downstream definition's scope, timeout and size
  limits, so they could never read more files than the command was allowed to.
- **Deterministic inputs.** The definition's digest included `upstream`, and the
  CLI's version, which every cache key includes, pinned the built-ins' code, so
  the command saw the same input on every run.
- **The command owned the merge.** Combining extractions needs an ID convention
  (such as `<name>:` prefixes) and a rule for overlapping items, which depend on
  the domain, so the runner imposed neither.

It solved the problem it was built for: a command could add facts to a
built-in's finished items, or merge several built-ins' items, in a few lines,
without re-parsing anything. Two alternatives were rejected at the time: a
built-in `union` extractor, which could merge extractions of one schema but not
add facts to them, and letting command extractors build on other command
extractors, which would have turned a definition into a dependency graph of
programs with transitive trust decisions.

Decision 0028 later made `extractor.upstream` the only sanctioned way to combine
extractions: one extractor's output never referred to another's implicitly, only
through an explicit downstream extractor that declared the others.

## What changed

Extractors became pipelines. An extractor now exports small, typed stages with
stable names, and its default extractor is a short pipeline of them
([0019](../../.decisions/0019-extractors-are-stage-pipelines.md)). Every
built-in is a composition of public parts
([0021](../../.decisions/0021-built-ins-from-public-parts.md)), so a team's own
extractor takes a built-in library's `defaults(options)` and puts its own stages
`before` or `after` one of the built-in's, `replace`s one or drops one
(`without`).

That covers what `extractor.upstream` was for, and more:

- **Adding facts to a built-in's items** is a stage after the one that adds
  them. It reads the library's typed model, not a finished extraction, so it
  doesn't re-parse anything either.
- **Changing what the built-in finds** is possible too: a stage before the
  built-in's can add entry points it then follows. A command that received a
  finished extraction could only decorate it.
- **Combining extractions** is composing several libraries' stages in one
  extractor, which owns the ID convention and the overlap rule, as the command
  did.

Keeping both would have left two ways to do one thing, and `upstream` carried
real cost for a feature nothing in the repository used outside its schemas and
SDK test fixtures: nested runs inside an extraction, with their own freshness
checks, prepare steps and cache-key contributions; an exception for container
isolation; and a second request-size constant in every SDK. Before 1.0 there's
no deprecation window ([0030](../../.decisions/0030-bundled-extractors.md)), so
we removed it outright. A definition that still declares `extractor.upstream`
now fails to load and says what replaced it.

## What we recommend now

- **To build on a built-in**, write an extractor in the built-in library's
  language that starts from its default pipeline and adds stages of its own.
  [Add your own stages on top](../guides/write-an-extractor.md#7-add-your-own-stages-on-top)
  walks through it in TypeScript.
- **To combine extractions**, compose the libraries' stages within one
  extractor. However many libraries the stages come from, the result is one
  extractor producing one extraction, which can be cached, compared and trusted
  on its own.
- **No extractor runs downstream of another.** An extractor never runs another
  extractor, receives its extraction or reads its output.
- **To customize a built-in for a format with no language of its own**, such as
  `openapi-spec`, write a Starlark script that composes its pipeline
  ([customize a built-in with a Starlark script](../guides/starlark-scripts.md)).
  It's experimental and runs only with `--trust`
  ([0100](../../.decisions/0100-how-a-built-in-is-customized.md),
  [0053](../../.decisions/0053-a-definition-names-its-script-and-built-in.md)).

## Limitations

**Not every built-in follows the stage rules yet.** At the time of writing, many
built-in libraries don't export a factory for each stage, or read the
definition's inputs outside their options module, so a team can't put its own
stage at every point in them.
[`.built-ins/stages-pending.json`](../../.built-ins/stages-pending.json) lists
them, `npm run check:built-ins` keeps the list from growing, and
[#1494](https://github.com/githubnext/projections/issues/1494) tracks converting
them, which is a high priority.

**Stages don't compose across languages.** This is the more substantial,
long-term concern. A pipeline runs in one process, in one language, so a Python
or TypeScript extractor can't compose a Rust built-in's stages, and the bundled
built-ins for language-neutral formats are Rust. `extractor.upstream` didn't
have this limit, because it exchanged finished extractions over the
language-neutral protocol. Starlark only partly bridges the gap: it lets a team
customize a bundled built-in without Rust, but not combine it with a library
written in the team's own language, or combine libraries written in different
languages.

## Revisiting this

We may reconsider this design, or something like it, if the cross-language need
turns out to matter in practice, or if other needs turn up that composing stages
can't meet. Bringing back a way for one extractor to build on another's output
needs a decision record that supersedes
[0045](../../.decisions/0045-extractions-combine-within-one-extractor.md). The
bounds the original design chose are a reasonable place to start: built-ins
only, no recursion, the downstream definition's scope and limits, and the
upstream's identity in the cache key.
