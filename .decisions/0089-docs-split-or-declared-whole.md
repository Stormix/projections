---
id: '0089'
title: A page that would go over the length limit is split or declared whole, never tweaked to fit
status: accepted
date: 2026-12-26
kind: decision
supersedes: ['0031']
superseded_by: []
keywords:
  - documentation
  - docs
  - README
  - Markdown
  - guide
  - page length
  - long page
  - too long
  - line count
  - line limit
  - length limit
  - code lines
  - scc.code_lines
  - 500 lines
  - file standards
  - considered
  - variance
  - exception
  - atomic
  - whole
  - one piece
  - end-to-end guide
  - overloaded
  - split
  - splitting
  - condense
  - condensing
  - trim
  - shorten
  - tweak
  - trivial edits
  - rewrap
  - reword
  - smell
  - topic pages
  - index page
paths:
  - '**/*.md'
  - docs/maintainers/file-standards.md
  - .considered.yaml
links:
  - docs/maintainers/file-standards.md
  - .considered.yaml
---

# A page that would go over the length limit is split or declared whole, never tweaked to fit

## Decision

Documentation stays under the same 500-code-line limit as code. Trivial tweaks
that only bring a page's line count back under the limit (rewording, joining or
rewrapping lines, dropping a sentence) are a smell, and we don't make them. When
a change would take a page past the limit, the page gets a decision instead:
either it is overloaded, and it is split into focused topic pages with its
original path kept as their index, or it is truly atomic, and it gets a variance
in `.considered.yaml` whose reason says why it reads best whole, such as an
end-to-end guide followed from start to finish. A page at exactly the limit
still meets the standard and needs neither: the decision comes with the change
that would take it past. Most of the time a page is overloaded, so lean toward
splitting. Prose is never condensed or cut to fit, and a contributor's added
text is never trimmed to make room for it.

## Why

The limit is a prompt to look at a page's shape, not a number to get under. A
tweak that buys back a few lines answers the number and leaves the question: the
page still covers several topics, or it is still one piece that should say so,
and the next change reaches the limit again. A page that long usually covers
several topics, and readers find each faster on a page of its own. Condensing to
fit loses what the prose said, quietly rewrites text its authors and reviewers
had agreed on, and only defers the next overflow. A page that really is one
piece, such as a guide read end to end, loses more than it gains when it's split
by length rather than by topic, and a variance with its reason records that
choice where every report shows it.

## Implications

- When a change pushes a page over the limit, the same pull request either
  splits it, moving its text to the topic pages unchanged except for links and
  the sentences that connect them, or adds a variance for it with its reason.
- Every inbound link, including links to the moved sections, is updated to the
  topic page or keeps working through a heading left in place.
- A page's variance follows the rules for every variance
  ([file standards](../docs/maintainers/file-standards.md#when-a-file-exceeds-a-standard)):
  its limit is the page's current value, and it only steps down.
- A diff that rewords, rewraps or trims a page only so that it passes the check
  is a review finding.

## Rejected alternatives

- Small edits to get back under the limit: they satisfy the number without
  deciding whether the page is overloaded, and the next change reaches the limit
  again.
- Always splitting, with no variance for a page: an end-to-end guide split by
  length rather than by topic leaves its reader jumping between pages to follow
  one task.
- A higher limit for Markdown: a longer page still mixes topics, and the limit
  would be reached again, so it only postpones the split.
- Exempting READMEs: package READMEs are the pages that grow most, one
  contribution at a time, and are where a reader most needs to find one topic
  quickly.
