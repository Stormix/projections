---
section: behaviour-changes
---

- **A view opens at its start; only an explicit focus moves it** (#1951). A diff, the Changes scope and a frame shorter than the page no longer scroll a list to its first change or zoom a graph onto its changes when it opens, in every host: the viewer, `--html` pages, pull request artifact pages, VS Code, the Copilot canvas and images. A page whose first change was far down opened scrolled past its summary, often with a card cut in half at the top. To open on the changes, ask for it: `--focus changes` (images and the screenshot tool), `--entity ID`, or an agent's focus; the Changes scope still narrows a comparison to its changes and their context. `--fit` alone now fits everything rather than the changes. See [decision 0101](.decisions/0101-views-open-at-their-start.md).
