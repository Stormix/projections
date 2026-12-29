---
description: The Ruby extractor SDK, the githubnext-projections gem (Ruby 3.3, the standard library alone), its conformance driver and tests
---

# The Ruby extractor SDK

`githubnext-projections`, the extractor SDK for Ruby, is being built in slices
([#1787](https://github.com/githubnext/projections/issues/1787), the plan in
[extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)), so that the
Rails built-ins can move to Ruby. It needs **Ruby 3.3 or later**, the oldest
Ruby still maintained upstream, and depends on Ruby's standard library alone. It
passes the `core` tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/ruby.yaml`; the cases it doesn't run yet, and those Ruby rules out, are
declared in [`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). It isn't
published yet. Why it is built this way is [below](#why-it-is-built-this-way).

```ruby
require "githubnext/projections"

GitHubNext::Projections.run do |request|
  gemfiles = request.files.select { |path| File.basename(path) == "Gemfile" }
  {entities: gemfiles.map { |path| {id: "bundle:#{path}", kind: "bundle", label: path} }}
end
```

`Projections.run` reads the request on stdin, gives it to the block, the
extractor, and [publishes](../../../docs/contracts/extractor-result.md) the
extraction the block answers to the file the request names, so stdout is free
for any output (`Projections.log` writes diagnostics to stderr). An extraction
is a hash, its keys strings or symbols, or a `Schema::Extraction`: its entities
and relationships are arrays of items with an `id`, or hashes of them keyed by
ID, which the SDK checks and writes in the Engine's order, with the protocol's
fields filled in.

An error the extractor doesn't rescue is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request#run`
ran ended, or the error's class (`The extractor failed with KeyError`), and
where the whole error is, never its message, which can hold a tool's output or a
secret. **To share why, call `Projections.fail` with a reason in your own
words**, keeping tool output and secrets out of it:
`Projections.fail("No Gemfile.lock in the project: run bundle lock")`.
`Projections.run(summaries: :messages)` designates your errors' messages for
output instead: you are then responsible for none of them holding a tool's
output or a secret, and a tool's failure still says only the SDK's words. Either
way, a tool run with a `purpose:`, what the extractor was doing in your words,
leads the summary with it
(`Listing the routes failed: bin/rails exited with exit code 1`). A command
`Kernel#system` ran with `exception: true` is said by how it ended
(`A command exited with exit code 1`), never by its command line.

## What's in it

- `GitHubNext::Projections`: the entry point (`run`, `fail`, `log`),
  `normalize`, which checks and orders an extraction as the runner reads it, and
  the contract's constants (`PROTOCOL_VERSION`, `MAX_WARNINGS`, …).
- `Request`: the request (`Request.read`, `Request.parse`), its accessors
  (`root`, `project`, `files`, `definition`, `inputs`, `trusted?`, …), the
  subject's anchors (`subject_exists?`, `subject_matches?`), warnings (`warn`,
  given a message, a hash or a `Diagnostic`), tools run from an argument list,
  never through a shell, with the runner's environment, trust checked and stdout
  bounded (`run`, raising a `ToolError`), and the extraction it finishes and
  writes, once (`finish`, `write`).
- `Pipeline` and `Stage`: named stages over a shared context, which a team
  composes with its own (`before`, `after`, `replace`, `without`); a stage's
  failure is a `StageFailedError`.
- `Schema`: the protocol's types (`Extraction`, `Entity`, `Relationship`,
  `Evidence`, the request's `Request`), records over JSON: each field has a
  reader and a writer in Ruby's case (`entity.previous_ids`,
  `entity.label = "A"`), and `to_h` is the record's JSON, members this SDK
  doesn't know included. A reader answers nil for a member that's absent, and a
  writer given nil removes it; an array of records is the record's own, so
  `extraction.entities << entity` adds to it.
- `Domains`: each domain schema's kinds, what their `data` holds, and a factory
  per kind
  (`Domains::Database.column(id, label, Domains::Database::ColumnData.new(type: "integer"))`).
- `Written`: an `api/v0` declaration's signature and written form, built a
  fragment at a time so they always agree
  (`Written.new.push("def", kind: "keyword")`; `signature` and `fragments`), and
  `Written.text`, the text of the fragments within one structure.
- `Json`: JSON as the protocol reads it, refusing an object with a member twice
  as the Engine does, and writes it.

The rest of the plan's tiers (paths and reads inside the revision, Git objects,
generated values, token estimates, composition and the extension harness) come
in the next slices.

## Why it is built this way

Every extractor SDK follows
[decision 0111](../../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md):
it depends on its language alone, generates its types with `tools/sdkgen`, and
follows its language's idioms. What that means here:

The Ruby extractor SDK is the gem `githubnext-projections`, the name the
[proposal](../../../docs/design/proposals/extractor-sdks.md#per-ecosystem)
settled. It needs Ruby 3.3 or later and depends on Ruby's standard library
alone, `json` included. Its types are records over the JSON they read, generated
by `tools/sdkgen`. Our build is its `Rakefile`, with the `rake` and `minitest`
every Ruby installs. Its names follow Ruby's idioms where they differ from the
other SDKs':

- The gem's name is required as its path and its namespace, as the RubyGems
  naming guide has a hyphenated name do: `require "githubnext/projections"` and
  `GitHubNext::Projections`. A built-in's library is
  `githubnext-projections-<ecosystem>`, required as
  `githubnext/projections/<ecosystem>` (`GitHubNext::Projections::Rails`).
- The process entry is `Projections.run`, given the extractor as a block, which
  answers the extraction
  ([0075](../../../.decisions/0075-run-and-extract-entry-names.md));
  `Projections.fail` raises `ExtractorFailedError`, as `fail` raises in Ruby.
- Members are the concept table's names in snake_case, a predicate ending in `?`
  (`Request#trusted?`, `Request#subject_exists?`), keyword arguments for what is
  optional (`request.run("bundle", ["exec", …], purpose:, chdir:)`), errors
  named `…Error` under one `Error`, and constants in `SCREAMING_SNAKE_CASE`
  (`Projections::PROTOCOL_VERSION`). The protocol's types are under
  `Projections::Schema` and each domain's under `Projections::Domains`
  (`Domains::Database.column(id, label, data)`).

### Why

- **Ruby 3.3.** It is the oldest Ruby still maintained upstream: 3.2 reached its
  end of life in March 2026. It has `Data`, `ObjectSpace::WeakKeyMap` and
  keyword shorthand. CI runs the SDK on 3.3, so nothing newer creeps in.
- **The standard library alone.** Each SDK's core depends on its language's
  standard library
  ([the proposal](../../../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)),
  so a team adds the gem and resolves nothing else, and Bundler never meets a
  version of ours that clashes with theirs. Ruby's `json` refuses a member twice
  from 2.13 (`allow_duplicate_key: false`); before that, Ruby 3.3's 2.7 sets
  each member with `[]=`, which the SDK's object refuses a second time, so a
  request is read as strictly as the Engine reads it on every Ruby it supports.
- **No Bundler in our build.** Our builds install packages only through the
  committed registry ([0013](../../../.decisions/0013-committed-registry.md)),
  which serves no RubyGems. The SDK and its tests need nothing outside Ruby's
  own install.
- **Records over JSON.** A record reads and writes the JSON it holds, so a
  request is read leniently and written back exactly, members this SDK doesn't
  know included, and normalization checks the JSON's shapes, so the SDK runs the
  protocol cases a typed list rules out in .NET and Go. Ruby's own hashes, with
  string or symbol keys, are extractions too: a Ruby extractor answers
  `{entities: […]}` as readily as a record.
- **`Kernel#system`.** Ruby raises for a program that fails only through
  `system(…, exception: true)`, a `RuntimeError` whose message holds the
  command. A failure's summary says how such a command ended
  (`A command exited with exit code 3`), read from the message's fixed start,
  never its command, as Python's says a `CalledProcessError`.
- **The names.** A hyphen in a gem's name is a namespace in Ruby's convention
  (`net-http-persistent` is `Net::HTTP::Persistent`), so the gem's name, its
  require path and its module agree, and `Projections` alone never collides with
  a team's own constant. A predicate ends in `?` and a block is how Ruby passes
  the code a method runs. The owner left the names to Ruby's idiom, as for Java
  ([0058](../../../.decisions/0058-java-sdk-jdk-alone.md)).

### What follows

- A Ruby built-in's library (`rails-routes`' and `rails-schema`'s, next) is a
  gem in this SDK's directory, depending on the SDK and Ruby's standard library
  alone.
- An aggregate of errors can't be expressed in Ruby, so the conformance cases
  that need one are declared gaps.
- Until the gem is published, a team adds it from the release, with Bundler's
  `git:` and `glob:`, or as the gem file attached to each release.

### Rejected alternatives

- A top-level `Projections` module, as Python's `projections`: a hyphenated gem
  name is a namespace in Ruby, and a bare `Projections` may already be a team's
  own constant.
- Ruby 3.2: no longer maintained upstream.
- `oj` or `multi_json`: a dependency for every team, where `json` reads strictly
  enough on every supported Ruby.
- RSpec, or Bundler for our build: gems from a registry our builds don't reach,
  for tests `minitest` handles.
- Method names without `?` or with Java's case (`trusted`, `subjectExists`):
  they aren't Ruby's.

## Development

`ruby -S rake` checks that every file parses and the library loads without a
warning (`rake check`, the `ruby` gate of `npm run tools -- check`) and runs the
tests (`rake test`, or `npm run tools -- test packages/extractors/sdk-ruby`).
The cases every SDK shares run through its conformance driver (`conformance/`)
with `npm run tools -- test sdk-conformance`; see
[conformance](../../../docs/contracts/extractors.md#conformance). Its constants,
shared messages, token weights, and protocol and domain types (`contract.rb`,
`token_weights.rb`, `schema.rb`, `domains/`) are generated from the SDK contract
and the schemas by `tools/sdkgen`.

The SDKs in every language share their concepts and names, differing only where
a language's idioms require it; a change to one is checked against the others in
[SDK consistency](../../../docs/contracts/extractors.md#sdk-consistency).
