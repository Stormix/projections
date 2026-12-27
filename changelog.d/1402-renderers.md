---
section: renderers
---

- **A change's status is one icon and one string** (#1402). Every kit status (card footers, SVG status lines, pill tabs, glyph cells) now draws a change worded in several parts as one string after one icon, the last part's: a renamed and modified item reads `Renamed and modified` with the modified icon, where it drew two icons, one per word. A custom renderer's `describeStatus` and `SvgChangeStatus` parts are joined the same way, so they need no change (see [decision 0076](.decisions/0076-status-is-one-icon-and-one-string.md)).
