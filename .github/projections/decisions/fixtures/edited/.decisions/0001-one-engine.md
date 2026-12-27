---
id: '0001'
title: One engine serves every host
status: accepted
date: 2026-12-01
kind: invariant
supersedes: []
superseded_by: []
keywords: [engine, semantics]
paths: [packages/engine/**]
links: []
---

# One engine serves every host

## Decision

One implementation of the semantics serves every host.

## Why

Two implementations drift.

## Implications

- The formatter enforces it.

## Rejected alternatives

- A second implementation per host: it drifts from the first.
