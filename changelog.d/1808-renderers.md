---
section: renderers
credit: @burraksumer for the report (#1781)
---

- **The api, database and graph renderers, and the CLI's brief, show numbers past JavaScript's safe-integer range exactly** (#1808). An MCP tool's annotations and a contract's list items (api), a column's default and a Django condition's bound (database), a resource's values such as a CRD's `maximum`, and a card's badges, colors and sizes (graph) read an exact number as its number, so `BigIntegerField(default=9223372036854775807)` shows `1000000 → 9223372036854775807`, never an object or a rounded `9223372036854776000`. A metric whose value is an exact number keeps its own change line, since a card's header shows only its nearest double. The CLI's comparison brief writes an exact version as its number. New scenarios show each: `mcp-int64-bound`, `django-big-defaults` and `crd-int64-maximum`.
