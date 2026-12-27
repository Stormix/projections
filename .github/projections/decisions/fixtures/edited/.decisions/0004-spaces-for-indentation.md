---
id: '0004'
title: Indent with two spaces
status: accepted
date: 2026-12-18
kind: decision
supersedes: ['0002']
superseded_by: []
keywords: [indentation, spaces, whitespace, formatter]
paths: [src/**, indent.txt]
links: []
---

# Indent with two spaces

## Decision

Source files indent with two spaces, as the formatter writes them.

## Why

The formatter can't keep tabs in generated files, and one style beats two.

## Implications

- The formatter enforces it.

## Rejected alternatives

- Keeping tabs: the formatter rewrites them in generated files.
- Four spaces: deeply nested code wraps sooner.
