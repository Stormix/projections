---
id: '0002'
title: Indent with tabs
status: superseded
date: 2026-12-02
kind: decision
supersedes: []
superseded_by: ['0004']
keywords: [indentation, tabs, whitespace, formatting]
paths: [src/**]
links: []
---

# Indent with tabs

## Decision

Source files indent with tabs, one per level.

## Why

Each reader picks their own width.

## Implications

- The formatter enforces it.

## Rejected alternatives

- Spaces: every reader sees the author's width.
