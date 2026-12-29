---
id: '0075'
title: An extractor process's entry is run, its pure function is extract, and a language's own entry point stays main
status: accepted
date: 2026-12-26
kind: decision
supersedes: []
superseded_by: []
keywords:
  - run
  - extract
  - main
  - Main
  - MainAsync
  - RunAsync
  - main_with
  - run_with
  - MainWith
  - RunWith
  - mainSchema
  - runSchema
  - collect
  - entry point
  - process entry
  - extractor process
  - naming
  - names
  - API names
  - SDK names
  - library entry
  - Build
  - build
  - serve
paths:
  - 'packages/extractors/sdk/**'
  - 'packages/extractors/sdk-go/**'
  - 'packages/extractors/sdk-dotnet/**'
  - 'packages/extractors/sdk-java/**'
  - 'packages/extractors/sdk-python/**'
  - 'packages/extractors/prisma-typescript/**'
  - 'packages/sdk/src/extractors/**'
  - 'packages/schemas/src/sdk-concepts.ts'
  - 'tools/scripts/check-built-ins/**'
  - docs/contracts/extractors.md
links:
  - docs/contracts/extractors.md
  - '.decisions/0035-sdk-functions-for-built-ins.md'
  - '.decisions/0048-deprecation-optional-before-1-0.md'
  - '.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md'
---

# An extractor process's entry is run, its pure function is extract, and a language's own entry point stays main

## Decision

In every extractor SDK and built-in library, the function that runs a
composition as an extractor process (it reads the request on stdin and writes
the result) is `run` in the language's case: `run(compose)` in a library,
`run(extract)` in an SDK. The function that returns the extraction for a request
without touching stdin or stdout is `extract(request, compose)`. A language's
own program entry point keeps the name the language requires: Rust's `fn main`,
Go's `func main`, Java's `main(String[] args)`, C#'s `Main`, and a Python
script's `main.py`.

A variant is named for what it adds: `run_with`/`RunWith` takes how a failure is
summarized, C#'s `RunAsync` takes an asynchronous extractor, and Rust's `serve`
takes a context the caller prepared. A lower-level function that applies a
composition to an analysis already loaded is `build` (Go's `Build`), never
`run`, so it can't be confused with the process entry.

## Why

- **A verb for what it does.** `run` says the function runs the extractor;
  `main` names a place, not an action.
- **No recursion that isn't.** In Java and C#, a team's own `main` that calls
  `JpaSchema.main(compose)` reads as the program calling itself.
- **No clash with the branch.** `main` is also the default branch's name, which
  makes searches and prose about either ambiguous.
- **One name across languages.** Go, Java, .NET and TypeScript already called
  the pure function `extract`. Python's `collect` was the odd one out.
- No record chose `main`; it spread from each language's entry point.

## Implications

- New SDK functions and built-in libraries use these names; the concept table in
  `packages/schemas/src/sdk-concepts.ts` lists them per language.
- The built-ins check lets only the module-level `run` (and the options module)
  read a definition's inputs.
- Before 1.0 a rename like this one breaks at once, without aliases
  ([0048](0048-deprecation-optional-before-1-0.md)); its changelog entry lists
  each old name and its new one.

## Rejected alternatives

- Keep `main`: it isn't a verb, it reads as recursion in Java and C#, and it
  collides with the branch name.
- `serve` for every process entry: Rust already uses it for the variant that
  takes a prepared context, and it suggests a long-running server.
- Deprecated `main` aliases beside `run`: before 1.0 deprecation is optional
  ([0048](0048-deprecation-optional-before-1-0.md)), and two names for one entry
  keep the ambiguity this removes.
