---
id: '0031'
title: A page over the length limit is split, never condensed
status: superseded
date: 2026-12-19
kind: decision
supersedes: []
superseded_by: ['0089']
keywords:
  - documentation
  - docs
  - README
  - Markdown
  - page length
  - long page
  - too long
  - code lines
  - scc.code_lines
  - 500 lines
  - file standards
  - considered
  - variance
  - split
  - splitting
  - condense
  - condensing
  - trim
  - shorten
  - topic pages
  - index page
paths:
  - '**/*.md'
  - docs/maintainers/file-standards.md
  - .considered.yaml
links:
  - docs/maintainers/file-standards.md
---

# A page over the length limit is split, never condensed

## Decision

Documentation stays under the same 500-code-line limit as code. A page that
reaches it is split into focused topic pages, with its original path kept as
their index. Prose is never condensed or cut to fit, and a contributor's added
text is never trimmed to make room for it.

## Why

A page that long covers several topics, and readers find each faster on a page
of its own. Condensing to fit loses what the prose said, quietly rewrites text
its authors and reviewers had agreed on, and only defers the next overflow.

## Implications

- When a change pushes a page over the limit, the same pull request splits it,
  moving its text to the topic pages unchanged except for links.
- Every inbound link, including links to the moved sections, is updated to the
  topic page.

## Rejected alternatives

- A higher limit for Markdown: a longer page still mixes topics, and the limit
  would be reached again, so it only postpones the split.
- Exempting READMEs: package READMEs are the pages that grow most, one
  contribution at a time, and are where a reader most needs to find one topic
  quickly.
