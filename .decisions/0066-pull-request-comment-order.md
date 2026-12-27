---
id: '0066'
title: The pull request comment shows the best comparison by one order
status: accepted
date: 2026-12-25
kind: decision
supersedes: []
superseded_by: []
keywords:
  - pull request comment
  - sticky comment
  - comment ordering
  - comparison order
  - rank
  - re-run
  - attempt
  - base branch run
  - out of date
  - post.mjs
  - comment model
paths:
  - packages/integrations/github-action/src/pull-request/ranking.mjs
  - packages/integrations/github-action/src/pull-request/post.mjs
  - packages/integrations/github-action/src/pull-request/resolve.mjs
  - packages/integrations/github-action/test/comment-model/**
  - packages/integrations/github-action/test/comment-ordering.test.mjs
links:
  - docs/setup/pull-request-comments.md
  - .decisions/0003-ci-job-projects-own-commit.md
  - .decisions/0010-explicit-state-machines.md
---

# The pull request comment shows the best comparison by one order

## Decision

Every comparison of a pull request is ranked in one total order: the current
head, then the newer base, then the more complete comparison (all projections,
some, none), then the newer pull request run and attempt, then the newer base
artifact it compared, then how far the base branch's runs it saw had got (every
one of them, not only the newest, which may finish first). The comment step
writes, or deletes, the one comment only when the comparison the comment's
hidden rank line records doesn't outrank its own, and only when GitHub has
nothing newer than what it compared (a newer run or attempt that uploaded an
artifact, or a base artifact newer than any it looked at), whose own comparison
decides. That holds because every artifact gets a comparison: a pull request
run's completion compares the pull request's newest run with an artifact, and a
base branch run's completion compares each open pull request whose newest run
merged into its commit, even once the branch has moved on. What makes a
comparison more or less complete is decided in one function,
`comparisonCompleteness` in `ranking.mjs`. The comment's text is a pure function
of the winning comparison.

The model in `test/comment-model/` explores every interleaving of runs, re-runs,
base branch moves, new heads, reopens and comment steps, running the real
`post.mjs`, and checks that a settled pull request's comment shows the best
comparison offered. It runs in CI with zero violations.

## Why

The comment step used to decide through special cases about the comment's
recorded state (waiting, partial, moved, which base runs had finished). Each new
case interacted with the others, and the model found more than a dozen orders of
events that left the wrong comment on main. One order with one write rule closes
the whole class: a later comparison can only replace a worse one.

## Implications

- A change to what the comment shows adds a key to the order or a case to
  `comparisonCompleteness`, never a guard in `post.mjs`, and keeps the model
  passing.
- Deleting the comment leaves no record, so a lower comparison must not recreate
  it: the comment step defers to newer inputs it can see in GitHub's API. It
  defers to a newer base artifact only while the pull request targets the branch
  it was compared with, since a base run's completion compares only the pull
  requests into its own branch; in a stack, to the pull request below's
  artifacts only while it is still the one open pull request from the base
  branch, since compare takes them as the base only then.
- Base artifacts have one order, newest upload first (`newestUploadFirst` and
  `uploadedAfter` in `workflow-runs.mjs`), whichever run uploaded them: compare
  tries the base's runs in it, the rank compares by it, and the comment step
  defers by it. A comparison that deferred to an artifact compare would never
  take would wait forever. In a stack, compare takes the newest artifact of the
  pull request below's runs that compares every projection before one that
  compares some: a later comparison sees every artifact an earlier one saw, so
  it is never less complete, and a comparison only ever defers to one that
  outranks it.
- Every completed run is compared, a cancelled one included (the caller has no
  condition on the run's conclusion): a run can upload its artifact before it is
  cancelled, and a comparison that saw that artifact defers to its comparison.
- A comparison that only says the base branch has moved on corrects a waiting
  comment but never creates one.
- The deferral needs every artifact to get a comparison: a change to which runs
  plan.mjs plans, or which run compare compares, keeps that true, and the model
  checks it (coverage). A pull request run may have merged into a base commit
  when it started after that commit's first run, so plan.mjs dates it against
  that run, not the one whose completion it plans for: a second push run of the
  same commit can start after the pull request's. Any completed run at the head
  counts, since compare takes the newest with an artifact, and those pull
  requests come first under the fan-out cap. The cap stays (the comparisons
  share the repository's API quota), so past 20 pull requests waiting on one
  commit, the rest compare on their next run, and until then their comment may
  show an older comparison: a known bound, like the one below.
- A head none of whose runs uploaded an artifact can't be compared, so the
  comment stays as the previous head's comparison left it.
- A re-run replaces its run's earlier artifact (the Action uploads with
  `overwrite`). In a stack, if a re-run of the pull request below withholds
  projections its first attempt compared, a complete comparison that deleted the
  comment leaves no rank, and the partial comparison that follows creates one,
  though it ranks lower: a known bound. Closing it would need every attempt's
  artifact kept under its own name, or a record kept when the best comparison
  has nothing to show instead of deleting the comment.
