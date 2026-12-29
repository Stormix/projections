---
id: '0039'
title: CEL holds a single predicate or value; anything that needs a stage is code
status: accepted
date: 2026-12-19
kind: decision
supersedes: []
superseded_by: []
keywords:
  - CEL
  - Common Expression Language
  - Starlark
  - script
  - scripts
  - expression
  - expressions
  - expression language
  - predicate
  - single value
  - hooks
  - CEL hooks
  - option hooks
  - extractor options
  - structural rules
  - rules
  - custom comparators
  - comparators
  - cost-bounded
  - cost budget
  - stage
  - stages
  - multi-step logic
  - add items
  - remove items
  - relate items
  - prisma-schema
  - go-orm-schema
  - boundary
paths:
  - "packages/extractors/**"
  - "packages/sdk/**"
  - "packages/engine/**"
  - docs/design/proposals/embedded-transform-language.md
  - docs/design/proposals/extractor-sdks.md
links:
  - "https://github.com/githubnext/projections/pull/1343"
  - ".decisions/0100-how-a-built-in-is-customized.md"
  - docs/design/proposals/embedded-transform-language.md
---

# CEL holds a single predicate or value; anything that needs a stage is code

## Decision

CEL is for structural rules, custom comparators and extractor option values that
are a single predicate or value, checked and cost-bounded before it runs.
Anything that needs a stage (multi-step logic, or adding, removing or relating
items) is code: a Starlark script for a built-in whose format has no language of
its own, or the team's SDK language otherwise
([0100](0100-how-a-built-in-is-customized.md)).

## Why

CEL is checked and bounded before it runs because it holds one expression with
no loops of its own. Growing it into a stage would make it a different language
under CEL's name and lose those guarantees, while a stage written as code keeps
the pipeline model every SDK shares
([0019](0019-extractors-are-stage-pipelines.md)) and its errors, tests and
versioning.

## Implications

- Scope note: extractor options take no CEL at all
  ([0100](0100-how-a-built-in-is-customized.md)), so the `prisma-schema` and
  `go-orm-schema` hooks below are removed. This record still sets the size of a
  structural rule's or custom comparator's expression.
- Whether an extractor's options accept an expression at all is still its own
  choice ([0029](0029-cel-is-each-extractors-choice.md)); this record sets the
  size of what an expression may do.
- `prisma-schema` and `go-orm-schema` keep their existing CEL option hooks, with
  no change in behavior.
- New extractors don't add CEL hooks that do a stage's job. A hook that would
  add, remove or relate items, or chain steps, is a stage in the team's
  extractor instead.
- Structural rules and custom comparator files keep CEL as it is.

## Rejected alternatives

- Extending CEL until it can do a stage's job: a different language under CEL's
  name, without the checks and cost bounds rules and comparators rely on.
- Starlark for rules, comparators and single option values too: a whole
  language, with a heavier evaluator, where one checked expression is enough.
