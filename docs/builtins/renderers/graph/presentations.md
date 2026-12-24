# Graph presentations

The six domain presentations of the [graph renderer](../graph.md), each chosen
by the `renderer` field in your projection definition.

## `graph`

The general-purpose, top-to-bottom layout. Every entity kind is a card and every
relationship kind is an arrow, with no automatic grouping.

## `graph-horizontal`

The same general layout rotated left to right—handy for long chains and wide
pipelines that would otherwise form a single tall column.

## `dag`

Top-to-bottom directed acyclic graphs for pipelines and build graphs. It also
draws [`github-actions-jobs`](../../extractors/github-actions-jobs.md) as a
plain job graph, for definitions that name it (that extractor's default is
[`github-actions`](../github-actions.md)). In a single revision of a `dag/v0`
extraction made entirely of `job`s (and the `trigger` that starts them), if
several jobs all wait on the same group of upstream jobs (which lead nowhere
else), their `precedes` arrows merge at a single join point instead of crossing
in a dense mesh, and **Inspect N shared dependencies** beneath the graph lets
you list and select them. Comparisons draw each arrow individually. (`graph`
applies the same join points whenever the extraction matches—the behavior comes
from the data, not the presentation name.)

## `architecture`

Groups components by their container, of any kind: a `module`, `package`,
`app-host` (the Aspire AppHost
[`aspire-app-model`](../../extractors/aspire-app-model.md) draws around its
resources) or a custom `service` holding its endpoints. A container that only
`contains` children with no other parent is a dashed boundary labeled along its
top edge, otherwise a card. Other relationships remain arrows crossing those
boundaries. Boundary containment edges are left out of the summary bar, as are
modules, packages or AppHosts when every one of them renders as a boundary. A
boundary's label, and the kind line of a module, package or AppHost card or of
the summary card that stands for one, leads with a small muted icon for what it
is (a puzzle piece for a module, a box for a package, a server for an AppHost).
In an Aspire app model each resource's kind line does too: a server for a
project or external service, a window for an executable, a container, a cylinder
for a database, database server, cache or storage, a radio tower for a broker,
queue, topic or subscription, and a gear for a parameter or connection string (a
key for a secret parameter). A card's data can name another through the **Icon**
control. A resource an `#if` branch adds says when it applies under its name
(`when !UsePostgreSQL && UseSqlServer`), unless the **Subtitle** control names
another field.

A single card that names its boundary (`GET /healthz` in `/healthz`) needs no
frame, even in Changes scope. Both revisions count together so the frame stays
stable during playback. A modified boundary, or one added or removed around an
unchanged card, keeps its frame. Selection, hover, filters and annotations still
find an unframed boundary through its card.

Single revisions with up to 60 components render fully expanded; larger graphs
open at the 8 px text floor on the top row so you can scroll without clicking
anything open. Above 40 components in a comparison (or 60 in a single revision,
where full layout gets slow), unchanged boundaries fold into summary cards with
the boundary's name, kind, and count (`extractors`, `Module · 31 components`)
while keeping its `data` (subtitle, size, color). Incoming and outgoing edges
merge onto the summary card as one arrow per pair of cards. Any boundary holding
a changed item, touched by a changed relationship, or containing a host-focused
item stays open.

[Architecture card facts](../../../guides/architecture-card-facts.md) show which
entry point runs a component, which systems it reaches and which flags gate it.

Collapsed summary cards show an expand icon in the corner: click, double-click,
or press Enter/Space on the card (or an arrow attached to it) to expand it, and
use the collapse icon to fold it back up. Cards behave as controls so clicking
them never accidentally selects text, and selecting a hidden component in the
host's table or another pane automatically expands its boundary. Toggle **Every
component** to expand all boundaries at once.

## `infrastructure`

Draws infrastructure resources, such as cloud resources and Kubernetes objects,
following the [infrastructure model](../../../models/infrastructure-model.md).
Each card's kind line shows its resource type (`aws_db_instance`,
`virtualNetworks/subnets`, or `data.<type>` for data sources), and its label
shows the resource name. Modules, resource groups, and parent resources with
containment-only relationships (such as a virtual network around its subnets)
render as boundaries. A module (its boundary label or card), a resource group
and a module's input variable lead with a small muted icon for what they are: a
puzzle piece, a stack of layers and a gear. A resource's kind line is its type,
an open set, so it draws none. An extraction of what configuration declares
rather than a plan (`metadata.planned: false`, as `terraform-modules` writes)
keeps the plain change words (Added, Removed, Modified) and states no plan in
the summary bar.

Changes use planned-action icons and labels directly on each card—**Create**,
**Destroy**, **Replace** (**Replace, create first** when the replacement is
created before destroying the old resource), **Update in place**, **Redeploy**,
**Read**, **Import**, **Forget**, and **Moved**—so a replacement never looks
like an in-place update. Single-revision views also display pending actions
beside the resource type (`aws_db_instance · Replace`).

With **Dependents** turned on, selecting a resource highlights everything with a
`references` path to it, dims everything else, and notes the count in the footer
(`3 resources depend on db`).

## `dependencies`

A left-to-right package dependency graph starting from workspace members
(`data.workspaceMember`), NuGet projects and target frameworks, or Swift targets
and products, showing direct and transitive dependencies. Each card displays its
kind (Workspace, Package, or an extractor-specific kind like Project) above the
package name and version in monospace. A small muted icon before the kind says
what kind of thing it is at a glance: a package box for packages (and their
summary cards), and the `module` icon for workspace members, projects and
project references, the repository's own code. A long dotted package name
(`Microsoft.Extensions.Logging.Abstractions`) wraps after its dots onto up to
three lines instead of being cut short, so cards stay narrow and names whole. A
package a dependency installs under another name, such as an npm alias
(`"web-vitals-soft-navs": "npm:web-vitals@6.2.1"`), says so under its name
(`imported as web-vitals-soft-navs`, or `also imported as …` when other
dependents use its own name), from the dependency's `data.alias`.

Because lockfiles often resolve hundreds of packages, this presentation surfaces
what explains a change and summarizes the rest:

- **Always visible.** Roots, their direct dependencies, every changed package,
  both ends of every changed dependency, and the shortest path from a root to
  each of them stay expanded.
- **Churn folded.** A changed transitive package folds into the summary card of
  the package that pulls it in when it only changes with a direct dependency
  that changes (arrives, leaves or moves to another version), or when it only
  moves to another version itself (a bump, or npm installing it under another
  key). The card counts it in each revision and presents it, so selecting or
  finding the package lands there. The package that pulls it in holds that
  change rather than changing itself: its card stays neutral, and while the
  change is emphasized its status band says how many it holds ("1 change
  below"). Replacing webpack with Rspack then reads as eight direct dependency
  changes rather than 150 transitive packages, even across a pull request that
  also refreshes the lockfile. A transitive package new to the dependency tree,
  or gone from it, under an unchanged dependency stays visible.
- **Collapsed subtrees.** Remaining packages group under the first visible
  package that pulls them in as a single summary card ("12 more packages").
  Selecting it expands that package by one level and turns the card into
  "Collapse 12 packages" to fold it back up (clearing any selection it hides).
  Turn on **All packages** to show everything without summary cards.
- **One arrow per package.** In All, shared packages keep only the arrow from
  the first package that pulls them in, plus any added or removed dependency.
  Turn on **Every dependency** to draw all edges. The Changes scope draws every
  edge between two packages it shows. A package's dependents without a drawn
  arrow to it (folded into a summary card, left out of the Changes scope, or in
  All shown as cards whose arrows are left out) are counted on its kind line
  ("Package · +3 dependents"). The count is of the packages this view shows, so
  an unchanged package's count can differ between a comparison and either
  revision on its own; it describes the view, not a change.
- **Focus highlighting.** Selecting a package highlights both its dependents and
  its dependencies—whether or not every arrow is drawn—and shows the counts in
  the footer (`3 packages depend on debug; it depends on 1 package`).

NuGet's `resolved` relationships indicate target-framework membership rather
than dependencies and aren't drawn. When every project targets one framework,
the same in both revisions, a project and its framework share one card: the
framework's (selecting it selects the framework), named for its project, with
the framework at the right of its kind line where a package shows its version. A
typical .NET graph then reads project, packages, transitive packages, without a
column of framework cards. A project with several frameworks, or one that
changes framework, keeps every project and framework a card, in every project,
so each project's packages line up in one column.
