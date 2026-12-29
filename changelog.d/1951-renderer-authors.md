---
section: renderer-authors
---

- **The kit opens a renderer's view on a focus only when the host asks for one** (#1951). `focusedIds(model, focus)` takes no `diff` argument and returns nothing without a request naming an item or `{on: 'changes'}`; the graph canvas's `focusArea` frames only a request. A custom renderer that placed its own view on a diff's changes should do so only for `focusRequest?.on === 'changes'`.
- **The `opens-at-start` check** (#1951) fails a view that opens away from its start without a focus (in the diff, a progress mode and the Changes scope, at full and phone width), and a diff whose explicit focus on its changes leaves every change out of view. `opens-fitted` no longer lets a diff's canvas open on its changes instead of its start. The checks are listed in [the built-in checks](packages/renderers/testing/checks.md).
