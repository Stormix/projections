# Graph

This renderer draws entities as cards and relationships as arrows arranged in
layers, highlighting every change right where it happens. A single renderer
powers six domain presentations—`graph`, `graph-horizontal`, `dag`,
`architecture`, `infrastructure`, and `dependencies`—chosen via the `renderer`
field in your projection definition. Across a pull request, it shows what was
added, removed, or rewired, and what connects to it.

<!-- generated: facts -->

- Name: `graph`; also answers to `graph-horizontal`, `dag`, `architecture`,
  `infrastructure`, `dependencies`
- Draws: [`graph/v0`](../../reference/schemas/graph.md),
  [`dag/v0`](../../reference/schemas/dag.md),
  [`architecture/v0`](../../reference/schemas/architecture.md)
- Comparison modes: Diff, Side by side, Animated, Swipe; a comparison opens in
  Diff
- Package: `@githubnext/projections-renderer-graph`

<!-- end generated: facts -->

## When to use it

Use this renderer whenever the story lives in the connections—services and the
calls between them, pipeline jobs and what they wait on, cloud resources and
their references, or packages and what pulls them in. All six presentations
accept the same extractions and tailor the wording and layout to their domain,
so pick the one that best fits what you're reviewing.

It works best for graphs up to a few hundred entities. For weighted containment
hierarchies like file trees, use [`file-packing`](file-packing.md); for DI
container registrations, use [`dependency-injection`](dependency-injection.md);
and for database schemas, use [`database`](database.md).

Built-in extractors that use it by default:

<!-- generated: extractors -->

| Built-in extractor                                                          | Its default `renderer` |
| --------------------------------------------------------------------------- | ---------------------- |
| [`workspace-dependencies`](../extractors/workspace-dependencies.md)         | `dependencies`         |
| [`go-request-flows`](../extractors/go-request-flows.md)                     | `architecture`         |
| [`cargo-dependencies`](../extractors/cargo-dependencies.md)                 | `dependencies`         |
| [`swift-package-dependencies`](../extractors/swift-package-dependencies.md) | `dependencies`         |
| [`xcode-modules`](../extractors/xcode-modules.md)                           | `dependencies`         |
| [`nuget-dependencies`](../extractors/nuget-dependencies.md)                 | `dependencies`         |
| [`python-dependencies`](../extractors/python-dependencies.md)               | `dependencies`         |
| [`bundler-dependencies`](../extractors/bundler-dependencies.md)             | `dependencies`         |
| [`go-dependencies`](../extractors/go-dependencies.md)                       | `dependencies`         |
| [`mix-dependencies`](../extractors/mix-dependencies.md)                     | `dependencies`         |
| [`composer-dependencies`](../extractors/composer-dependencies.md)           | `dependencies`         |
| [`terraform-infrastructure`](../extractors/terraform-infrastructure.md)     | `infrastructure`       |
| [`terraform-modules`](../extractors/terraform-modules.md)                   | `infrastructure`       |
| [`azure-what-if`](../extractors/azure-what-if.md)                           | `infrastructure`       |
| [`kubernetes-resources`](../extractors/kubernetes-resources.md)             | `infrastructure`       |
| [`aspire-app-model`](../extractors/aspire-app-model.md)                     | `architecture`         |
| [`openrewrite-data-tables`](../extractors/openrewrite-data-tables.md)       | `architecture`         |
| [`scip-file-references`](../extractors/scip-file-references.md)             | `graph`                |

<!-- end generated: extractors -->

## What it draws

Each entity renders as a card with its kind in a small header line (`component`
reads as Component) and its label in monospace underneath. Each relationship
renders as a directed arrow from source to target. Cards are arranged in layers
(top to bottom or left to right) so most arrows flow in one direction, and every
card shares a uniform width sized to its longest text, up to the widest card. A
label longer than that wraps between its words onto up to three lines and the
card grows to hold them; only a label longer still is cut, keeping its end, with
the full value in a tooltip.

By default, the graph opens fitted to the viewport unless doing so would push
the smallest text below 8 px. When that happens, it opens at 8 px on the top row
(centered for top-to-bottom graphs, or starting from the leftmost card for
left-to-right ones) so you can scroll; **Fit to view** always zooms back out to
the full graph. In **Diff** mode, a graph that won't fit at 8 px focuses on its
changes instead—centering all changed cards and arrows if they fit, or starting
at the top-left changed card. Hosts can also request a specific opening focus
via `RendererFocus` (changes fitted at 8 px–100%, a single item with its
neighbors, or the full graph), and image exports can force-fit everything
regardless of text size (`projections compare --png … --focus changes --fit`).
In the Changes scope, a focus on changes frames the changed cards and the cards
next to them, not the rest of the scope's context, so a change at the end of a
long dependency path stays in view. At most 500 entities are drawn. Past that,
the graph keeps every change first, then the most connected entities (its hubs)
with the relationships among them, and a notice says how many entities, changes
and relationships it left out.

When many arrows converge on a single hub card, each gets its own port: the card
widens (up to four times its base width) so arrowheads stay at least 12 units
apart, and incoming edges take separate tracks across the gap above it. Hovering
or selecting a card highlights all of its connected arrows with a halo.

Each presentation is described in [Graph presentations](graph/presentations.md):
[`graph`](graph/presentations.md#graph),
[`graph-horizontal`](graph/presentations.md#graph-horizontal),
[`dag`](graph/presentations.md#dag),
[`architecture`](graph/presentations.md#architecture),
[`infrastructure`](graph/presentations.md#infrastructure) and
[`dependencies`](graph/presentations.md#dependencies).

## Options

The host provides controls for what cards show (subtitle, icon, size, badges and
colors), which relationships are drawn, and each presentation's own views, and
you set their starting values by ID in `presentation.rendererOptions`.
[Graph options](graph/options.md) lists every control with its ID, values and
default.

## What a comparison shows

- **Side by side and Swipe** lay out each revision in its own pane and mark its
  changes in each card's footer (`+ Added`, `− Removed`, `~ Modified`,
  `→ Renamed`, or the presentation's domain wording) when highlighting is on.
- **Animated** transitions a single graph from Before to After step by step.
  Removed cards fade out before their gap closes, added cards open room before
  fading in, and arrows follow their endpoints or crossfade when rewired. Cards
  preserve their layers and order so nothing passes through another card and the
  viewport never zooms mid-scrub; if a single-revision layout would cause a
  crossing, that endpoint keeps the combined layout and fades cards in or out in
  place. A module emptied by removals stays visible as a boundary.
- **Diff** merges both revisions into one static graph. Added cards and arrows
  use the added color, removed ones stay in place dashed and struck through, and
  modified cards show old labels or versions struck through before new ones.
  Change colours never nest, so a modified card whose changes are drawn in
  colour stays neutral: the old and new values carry the colour, and its status
  (`Modified`, `Renamed`) keeps its change's colour. A card whose only change is
  a summary note (a bulky object's, say) has no coloured part and keeps its
  amber fill and edge. Rewired arrows appear twice—removed on the old route and
  added on the new one. Diff cards wrap text instead of truncating, and modified
  cards list up to three changed `data` fields inline (old value struck through,
  then new value; a field only one side has shows only its value, marked new
  where it was added and struck through where it was removed) before counting
  the rest. In `infrastructure`, changed resource cards instead list
  attribute-level diffs (down to paths like
  `properties.hardwareProfile.vmSize`), putting changes that force replacement
  first and apply-time values last, then any other `data` field of the resource
  that changed (a `count` or `destination` an extractor keeps at the top of
  `data`). The plan's own fields (`action`, the replacement's order, reason and
  paths, ARM's `changedProperties`) and the resource's `address` are left to the
  status words and label, and a field that repeats an attribute of the same name
  (a module call's `version`) shows once, as the attribute. Added badges appear
  in the added color and removed badges are struck through.

Change marks follow the host's highlighting toggle, so Before, After, and
unhighlighted views render plain.

The **summary bar** counts each entity and relationship kind with its deltas in
the presentation's wording, falling back to host labels for unnamed kinds
(`5 components +1 −1 · 3 modules · 4 uses +3 −3`). Every count acts as a filter.
Kinds rendered purely as boundaries (`architecture` modules, `infrastructure`
modules and resource groups) aren't counted separately since they only group
cards already in the bar. Each presentation then appends its own summary facts:

- `graph`, `graph-horizontal`, `dag`, and `architecture` show counts only (on
  `dag`, `precedes` edges count as dependencies, such as `6 dependencies`).
- `infrastructure` counts resources, data sources, and card-rendered modules and
  resource groups, followed by Terraform-style plan actions with icons
  (`2 to add · 3 to change · 1 to replace · 1 to destroy · 1 to move`, plus
  `to import`, `to redeploy`, `to read`, and `to forget`). Single-revision views
  count pending actions the same way, excluding modules and resource groups.
- `dependencies` counts workspaces (or projects and target frameworks),
  packages, and dependency kinds (`dev dependency`, `peer dependency`). In
  comparisons, it counts changes of source first (`2 sources changed`), then
  breaks down version bumps by semver level
  (`18 major upgrades · 6 minor upgrades · 4 patch upgrades · 1 patch downgrade`),
  notes non-orderable or renamed packages (`2 packages changed otherwise`), and
  highlights direct dependency changes (`3 direct dependencies changed`). Cards
  name the exact bump of a version change in every mode (**Major upgrade**,
  **Patch downgrade**).

Selecting any card or arrow highlights it across every pane and in the host's
table, where the details panel shows the change and any comparator summary.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "workspace-dependencies",
  "id": "workspace-dependencies",
  "presentation": {
    "versionAttributes": [
      "version",
      "resolved"
    ]
  },
  "renderer": "dependencies",
  "title": "Workspace dependencies"
}
```

<!-- end generated: definition -->

## Screenshot

Here is the `architecture` presentation side by side: `InvoiceService` arrives
inside the `invoicing` module along with its new dependencies.

![The architecture presentation side by side: modules drawn as dashed boundaries, and InvoiceService marked Added in the invoicing module with its new arrows](../../images/comparators/moved-components-default.png)

## Limitations

- At most 500 entities are drawn: changes first, then the most connected. For
  larger graphs, filter at the extractor (using its include/exclude inputs where
  available) or inspect everything in the host's table.
- Layout is [automatic](../../../.decisions/0046-layout-from-meaning.md)—you
  can't pin cards or assign layers, and grouping is limited to containment-only
  `module`s in `architecture` and the boundary kinds in `infrastructure`.
- Outside Diff mode, a label longer than three lines on the widest card is cut
  in its middle, keeping its end; check the tooltip or the host's details panel
  for the full text.
- In Diff mode, only `infrastructure` lists attribute-level changes on modified
  cards; other presentations mark the card modified with its label or version
  change, while the host's details panel shows individual fields.
- Join points in `dag` appear only in a single-revision view of an extraction
  composed entirely of `job`s (and a `trigger`).
- `dependencies` compares versions using semantic versioning; non-semver strings
  (such as commit hashes, tags, or compound ranges) simply display as
  **Modified**.

## Related

- Default extractors:
  [`workspace-dependencies`](../extractors/workspace-dependencies.md),
  [`cargo-dependencies`](../extractors/cargo-dependencies.md),
  [`nuget-dependencies`](../extractors/nuget-dependencies.md),
  [`python-dependencies`](../extractors/python-dependencies.md),
  [`bundler-dependencies`](../extractors/bundler-dependencies.md),
  [`go-dependencies`](../extractors/go-dependencies.md),
  [`mix-dependencies`](../extractors/mix-dependencies.md) and
  [`composer-dependencies`](../extractors/composer-dependencies.md)
  (`dependencies`);
  [`terraform-infrastructure`](../extractors/terraform-infrastructure.md),
  [`terraform-modules`](../extractors/terraform-modules.md) and
  [`azure-what-if`](../extractors/azure-what-if.md) (`infrastructure`);
  [`github-actions-jobs`](../extractors/github-actions-jobs.md) (`dag`); and
  [`scip-file-references`](../extractors/scip-file-references.md) (`graph`).
- [`file-packing`](file-packing.md) — also renders `graph/v0`, drawing
  containment hierarchies as nested circles.
- [`dependency-injection`](dependency-injection.md) and
  [`runtime-policy`](runtime-policy.md) — render `architecture/v0` extractions
  using their own domain vocabularies.
- [The default comparator](../comparators/default.md) — determines the step
  order for animations.

## How it works

See the [package README](../../../packages/renderers/graph/README.md) for how a
single bundle powers all six presentations, and the
[renderer kit guide](../../guides/renderer-kit-graphs.md) for the shared graph
canvas, layout, and routing.

## Build your own

The built-in graph renderer draws every graph as cards and arrows in
automatically chosen layers. Build a custom renderer when your team needs a more
specialized diagram:

- **A different visual language** — swimlanes per team, a map of regions and
  zones, sequence or state diagrams, C4 or BPMN notation, or custom icons per
  service type.
- **Custom grouping or placement** — cards grouped by owner or deployment unit,
  fixed layers you control, or a dedicated spot for high-priority nodes.
- **Data-driven emphasis** — highlighting the critical path, heat-mapping by
  latency, cost, or test time, or encoding meaning in custom sizes and colors.

Check the lighter options first. Another built-in presentation may already fit:
`graph-horizontal` handles long chains, and `architecture` turns
containment-only `module` entities (using `contains`) into boundaries. The
[controls](graph/options.md) and `presentation.mode` customize how the view
opens, and [`file-packing`](file-packing.md) renders the same `graph/v0`
extraction as a hierarchy. If you only want to reorder steps or add
domain-specific change summaries (which appear in the host's details panel), add
a comparator file instead.

**In VS Code**, select **+ New Projection…** in the Projections view, choose
**Write a custom extractor, renderer or comparator** › **Custom renderer**, and
pick the built-in extractor it draws. VS Code scaffolds the definition
(`.github/projections/<id>/projection.json`) and a TypeScript, Vite, and React
renderer package built on the renderer kit
(`.github/projections/<id>/renderer`), then opens both the definition and the
projection tab. You can also choose **Ask an agent to write it** and describe
what you want shown.

**With the CLI**:

```sh
projections init <id> --extractor <extractor> --renderer custom
```

Inside the generated renderer package, run `npm install`, then use `npm run dev`
for a hot-reloading dev server, `npm run workbench` to preview your scenarios in
the browser, and `npm test` to run renderer checks across every scenario.

In VS Code, an open projection tab picks up your uncommitted definition edits
("Your edits"), and saving renderer source files automatically rebuilds and
reloads the view in a trusted workspace (using its `watch` or `build` script).
Run projection and renderer checks from the Testing view or via
`projections check -p <id>`. For a full walkthrough, see
[Develop a renderer](../../guides/develop-a-renderer.md), the
[renderer kit guide](../../guides/renderer-kit.md), and the
[renderer kit API](../../reference/renderer-kit.md)—including the shared graph
canvas that this renderer is built on.
