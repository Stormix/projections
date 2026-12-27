---
description: "Built-in API renderer: exported declarations"
---

# API renderer

`@githubnext/projections-renderer-api` presents exported declarations: one row
per declaration with its label beside its signature (stacked in narrow frames)
and, in a comparison, a change footer across the row. It handles the `api`
definition renderer name.

Rows are grouped into sections (the kit's `Group`), each led by the subject it
holds, by the kind of each declaration's outermost container (`contains`):
**Routes** (`route`) for `openapi-spec`'s `operation` and `webhook` and
`rails-routes`' `route`, `mount`, `scope` and `unresolved`, and
`phoenix-routes`' `route`, `forward`, `pipeline`, `live_session` and
`unresolved`, `laravel-routes`' `route`, `middleware` and `unresolved`, and
`nestjs-routes`' `route` and `unresolved`; then every other declaration
(`symbol`), titled **Components** when they are all OpenAPI `schema`,
`property`, `value`, `parameter` and `response` entities and **Declarations**
otherwise; then **Security schemes** (`credential`) for `security-scheme`. Each
header counts the declarations it lists, folded or not: a pane's revision's, or
in the diff both revisions' (a removed declaration too), with the definition's
noun for them when it has one. It counts the rows it is drawn from (the kit's
`Group` `count`); past the 500-row limit it reads how many it draws of how many
the section holds (`500 of 600`). A section exists only when it has
declarations. The Changes scope folds within a section, never across two, and
the 500-row limit and the compact density apply to the whole list.

An MCP server's surface (`metadata.ecosystem: "mcp"`, from `mcp-server`, or
declarations that are all `tool`, `prompt`, `resource` and `resource-template`
entities) is drawn by [`mcp-view.tsx`](src/mcp-view.tsx) instead: a kit
`DataTable` per kind, in a `Group` whose meta totals its estimated tokens
(`data.tokens.estimate`). Each row's change status is the table's heading status
(`statusPlacement: 'heading'`), and its columns are the name, a tool's inputs or
a prompt's arguments (its contract's parameters, `name?: type`, a `ValueList` of
their changes in a comparison), a resource's or template's URI and MIME type,
the description (a `ValueList` of lines in a comparison: a word diff of it and
each other changed field, old and new; in a classified diff, the compatibility
and its reason under it) and the estimated tokens ([`mcp.ts`](src/mcp.ts) and
[`mcp-fields.ts`](src/mcp-fields.ts) read the fields). The summary bar counts
each kind by its own noun and adds the estimated tokens of every definition.

## Extraction shape

`api/v0` entities, one per declaration. Declaration kinds (`function`, `class`,
`interface`, `method`, …) carry a string `data.signature`; any other entity
shows its kind instead. `contains` relationships qualify nested names (`Pet.id`)
and keep them in their container's section, and what a route contains that isn't
a route is drawn inside its row ([Route parts](#route-parts)); others are
ignored. Rows are listed in ID order within their section; at most 500 rows are
shown, with a notice, but every change is always drawn, with the declarations
containing it. A declaration's qualified name is shown under its label only when
it differs from the label; in a list of more than 30 rows, rows are compact and
a nested declaration is named by its qualified name alone, from its package down
(a package or module, by `contract.declaration`, written by its own name, the
last segment of its import path before any `/vN`, or as many last segments as
tell apart packages of the same own name: `client/dynamic`, `server/dynamic`).
It wraps (`BreakableText`) where its row is taller than a line anyway, its
signature wrapping or stacked under it; only a row that would otherwise be one
line keeps it to one line, cut at its start by CSS (the button runs right to
left around its left-to-right text, so its ellipsis is at its left) and marked
as a density cut (`name-fit.ts`: the list measures all its rows at once and
marks the cuts in place, so a long list isn't redrawn). Its whole name is its
tooltip. A path prefix every route shares on whole segments
(`sharedRoutePrefix`) is shown once on the Routes section and left out of each
compact route's name; a required prefix that is a route's whole path isn't
shared. The prefix is the revision shown's (After in the diff), so an unchanged
route reads the same whatever the other revision removes; a removed route
outside it keeps its whole path and says so (`GET /old (not under /api)`).
Declarations that would share a qualified name are told apart by what differs,
tried in order and added only where it helps: their package (`data.package`,
their own or their nearest container's, written first: `@scope/pkg · Name`),
their parameter types from `data.contract.signatures` without namespaces
(`Add(String, Int32?)`), the same types in full, and last their readable IDs
(`names.ts`).

`data.attributes`, a list of `{name, value, quiet?}`, follows the signature:
each attribute a muted name and its value, a quiet one (such as a type's
`format` or `pattern`) muted whole. In a diff an attribute only one revision has
is struck out or underlined, and a changed value marks its runs in place, as a
signature does; a pane marks the attributes the other revision lacks or gives
another value. A comparison without a compatibility classification puts each
row's status in a column after the signature.

Labels, IDs and signatures are code identifiers, drawn in the theme's monospace
font, except a label its extractor declares in words or as runs of words and
code (`labelFormat`, `labelParts`), which keeps those fonts in a list of any
length; status words stay in the text font. A long or renamed label ends in an
ellipsis (the full label is its tooltip) only when its column can't fit it.

The host's summary bar counts every declaration, whatever its kind, as one
figure (`36 declarations +10 −1 ~6`); the view draws no summary line.

### Route parts

A route is a declaration of a route kind: `operation`, `webhook`, `route`,
`mount`, `scope`, `forward`, `pipeline`, `live_session`, `middleware` and
`unresolved` ([`sections.ts`](src/sections.ts) `isRouteKind`). What a route
contains is either a route of its own or a part of it, and the test is the
contained entity's kind alone:

- An entity of a route kind is a **sub-route**: a row of its own, whatever
  contains it, named by its qualified name. So a Rails `scope`'s routes and
  scopes, a Phoenix `pipeline`'s or `live_session`'s routes, a `mount` or
  `forward`, and an operation an OpenAPI callback holds stay rows.
- Any other entity with a route among its containers (`contains`) is a **part**
  of the nearest one ([`route-parts.ts`](src/route-parts.ts) `routePartPlaces`):
  an operation's own parameters, the properties its request body or responses
  declare in place (multipart form fields included), and a response, request
  body, header, callback or anything else it contains. A part is never a row of
  its own; it is drawn inside its route's row, and a part's own parts are set in
  under it, as they are contained.

A route's parts are in one disclosure under its signature, named for the kinds
it holds (**Parameters**, **Parameters and properties**) and counting its
changed parts (`(1 changed)`). With more than one kind, each kind is titled in
it: parameters, then request body, properties, responses, headers, callbacks,
links and examples, then any other kind by name, titled as written. Each part
keeps its name, signature, attributes, changed fields, compatibility and change
status, and is selectable, a change the host counts while it is drawn. The
disclosure opens at first when a part is modified in place, changes while its
route doesn't, is classified, or is selected; a part added or removed with its
route, which the route's own signature names, waits to be opened. While it is
closed, the route's row presents its parts (`data-entity-aliases`), so the
host's selection, hover and filter of one find the row. In a still image nothing
can open it: what it says is drawn as text, with the parts under it when it is
open. A route counts as shown and as a change in the Changes scope and past the
limit when one of its parts does, and a route one of whose parts breaks is
listed with the breaking changes and kept by **Breaking only**. Parts aren't
counted in a section's header or in the shared route prefix. Declarations shared
between operations (an OpenAPI document's components) aren't contained by them,
so they stay rows of their own section.

## Comparison modes

The renderer declares `diff` (the default) and `side-by-side`. It has no
`animated` or `swipe` mode: between two listings, a scrubbed frame would only
pop rows in and out.

- **Diff**: one list of every declaration of both revisions, in ID order, each
  once. A changed declaration states its change as text in its footer
  (`+ Added`, `− Removed`, `~ Modified`, `→ Renamed`) and shows its signature
  diff:
  - an added or removed declaration's signature is one `+` or `−` line;
  - a changed signature that mostly survives is one line with its removed and
    added runs in place; a rewritten one is a removed line above an added line;
    a signature of overloads is compared overload by overload, each matched to
    its most similar, so only the overloads that changed are marked;
  - a relabelled declaration shows its previous label struck out before its
    current one, and a changed ID shows `old → new`;
  - anything else that changed is listed under the signature, each field's old
    value struck out before its new one. Its labels align with the signature
    text, after the change-marker gutter. When the signature text is the same
    but its `data.contract` changed (an alias it names gains a union member, an
    unexported options type it names changes a property), the contract's
    structured facts are told apart in the renderer's own terms: a parameter's
    optionality, variadic flag, passing or default (`parameter a · optionality`
    `required → optional`), a union member gained or lost
    (`parameter platform · union member` `"workerd"`), an object type's changed
    property (`parameter options · hash` `hash?: Function` →
    `hash?: HashFunction`), a generic parameter, a supertype or an overload. The
    declaration as its toolchain prints it (`contract.printed`) shows the lines
    it lost and gained, never the whole text twice, and only when both revisions
    have it. Any other list shows the items it gained and lost, an object of
    scalars as an object literal (`{ kind: "namespace", source: "server.ts" }`).
    A contract value nested deeper is named instead
    (`contract details changed: native.merged`), never drawn as JSON.

  Unchanged declarations are drawn exactly as in an unchanged comparison, with
  an empty footer. Every row of a comparison reserves its footer, so status
  appearing or fading never moves a row. With highlighting off the content stays
  (markers, removed and added runs) without change colors or status words.
  Removed runs are always struck out and added runs underlined, so they never
  rest on color alone.

- **Side by side**: each pane lists one revision's declarations; with
  highlighting off, exactly as its extraction alone. While the host highlights,
  each pane marks its side of the changes: footer status, a `−` (before) or `+`
  (after) line for a changed signature, with the runs the other revision lacks
  marked when most of it survives.

## Compatibility

When the comparison was made by the
[`api-compatibility` comparator](../../comparators/api-compatibility), its
`metadata.compatibility` classifies each change; without it nothing below is
drawn and rows are unchanged.

- The host's summary bar counts each level with its glyph and words, breaking
  first (`! 2 breaking changes · ⊕ 5 additive changes · = 1 compatible change`),
  each filtering to its changes, with the name of the rules that classified them
  as its tooltip (`Rules: ApiCompat (default mode), reproduced`). The
  classification's notices stay above the declarations: they qualify every
  level.
- Each changed row's reserved footer states the level after its change status,
  in a column (`~ Modified  ! Breaking`, `+ Added  ⊕ Additive`, `= Compatible`,
  `? Unknown`), fading with the change's emphasis like the status. The reason is
  its tooltip; in the diff it is also a line under the signature
  (`Binary and source: Return type changed from …`), reserved on every
  classified row and hidden with highlighting off, so nothing moves. Side by
  side, the reason is read to assistive technology instead.
- In the diff, breaking changes are listed first, then every other declaration
  in ID order. Side-by-side panes keep each revision's own order.
- The **Breaking only** control (offered only for a classified comparison) lists
  only breaking changes, in both modes.

A breaking level is drawn in the foreground color and bold, its glyph a badge (a
crack cut through a disc) like the change status beside it; the others are muted
outline glyphs. Change colors stay reserved for change status, and every level
is a glyph and a word.

The Compatibility scenarios are real extractions of the projects in each
extractor's `tests/fixtures/compatibility`, regenerated with
`node scripts/fixtures.mjs <ecosystem>…` (see the script for requirements). The
Phoenix scenario's `fixtures/phoenix-{before,after}.json` are `phoenix-routes`'s
extractions of its own `tests/fixtures/storefront/{v1,v2}`; its tests check them
and
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-phoenix-routes`
regenerates them. The Laravel scenario's `fixtures/laravel-{before,after}.json`
are `laravel-routes`'s extractions of its `tests/fixtures/helpdesk/{v1,v2}`,
regenerated the same way with `-p projections-extractor-laravel-routes`, and the
NestJS scenario's `fixtures/nestjs-{before,after}.json` are `nestjs-routes`'s
extractions of its `tests/fixtures/orders/{v1,v2}`, with
`-p projections-extractor-nestjs-routes`.

## Accessibility

Labels are buttons with `aria-pressed` reflecting the selection. A changed
signature in the diff is read as one sentence naming both revisions; its visual
runs are hidden from assistive technology. Markers are decorative; status words
and labels carry the meaning. Text is never inserted as HTML.
