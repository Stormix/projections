# Architecture card facts

The [`architecture`](../builtins/renderers/graph/presentations.md#architecture)
presentation of request flows can say on each component's card what a reviewer
asks of it, read from the document's own relationships, so any extraction with
them gets the facts without extra data. Each is a control, off until the
definition presets it in `presentation.rendererOptions` or a reader turns it on,
and offered only when a revision can say it. A recessed band below the card's
identity separates what the component touches from its name, source and
measurements:

- **Runs in**: the nearest entry point whose flows run the component, with its
  kind and how many more do (`go jobs.retry`, background loop +6). A route leads
  with its request method in a pill, as its own card's title does. Override its
  default glyph with a [card icon](../builtins/renderers/graph.md) in
  `presentation.kinds.<kind>.icon`. Entry points are the kinds the reach view
  lists: those `reaches` relationships come from, or those `metadata.reaches`
  lists. The walk follows every relationship up from the component except
  containment, `reaches` and `gated-by`.
- **Reaches**: the outside systems the component reaches within a number of
  calls (**Reach within**, 5 by default, at most 10), nearest first. A `reaches`
  relationship's `data.path`, the functions from its entry point to the one that
  crosses into its `boundary` (as `go-request-flows`' boundary reach writes it),
  credits each card along the path with that boundary's system; a relationship
  to a component outside every boundary that leads nowhere further (a store, an
  outside service) credits the card it comes from. A component that reaches none
  says so (nothing outside within 5 calls). Bound it: in a large service most
  paths join within ten calls, so an unbounded reach names every system. Hover a
  disc for its system name. A boundary's `data.category` groups `database`,
  `table` and `storage` as Data, `http` as Web, and `auth`, `cache`, `queue`,
  `runtime` and `service` separately. An unknown category uses Service.
  `data.icon` can override the glyph with a card icon or `github` for the GitHub
  group.
- **Flags**: the feature flags the component or a caller within a number of
  calls up (**Flags within**, 3 by default) checks, through `gated-by`
  relationships: the first name (a changed name in a diff), then a count.

**Source** puts each component's file and line, from its first source evidence,
under its name (`orders.go:42`). Only components drawn inside a boundary (a
package's functions) have facts; entry points, stores, flags and boundaries
don't. In a comparison each revision's card reads its own revision, so a
component that newly reaches a system shows it as added. Reordering the same
systems never counts as a removal. Other controls show the extraction's data: a
line count through **Size by**, a worded fact through **Labels**.

```json
"presentation": {"rendererOptions": {"source": true, "runsIn": true, "reaches": true, "reachCalls": 5, "flags": true, "sizeBy": "/data/lines"}}
```

## Card header metrics

For `graph`, `graph-horizontal`, `dag`, and `architecture`, replace **Size by**
with one to four measurements in the card header. Set `metrics` in the
definition, in reading order:

```json
{
  "presentation": {
    "rendererOptions": {
      "metrics": [
        {"field": "/data/lines", "unit": "lines"},
        {"field": "/data/tests", "unit": "tests", "icon": "flask-conical"}
      ]
    }
  }
}
```

Each `field` is a JSON pointer to a top-level numeric data field (up to 64
characters). A missing or nonnumeric value shows nothing, not zero. Give each
measurement a short `unit` (1–24 characters) and optionally a
[card icon](../builtins/renderers/graph.md). An unknown icon leaves the text
intact. The numbers share the right edge of the kind line and keep their space
during playback. In Diff, `9 → 14 tests` shows the old count struck through and
the new count beside it. If the comparator records the difference as within
tolerance, both numbers and the arrow stay neutral, without a strike or change
colors. Volatile values beyond tolerance still show a change. A value that
changes by less than its rounding gains the digits that tell its two values
apart (`2.893K → 2.89K`) in every mode, at both endpoints too. While a
comparison plays, a changed value fades out before the new one fades in, so the
two are never drawn over each other, and the unit holds still.

## What changed

Added and removed cards deepen their green or red tint in the fact band.
Modified cards keep the body and facts neutral, with an amber edge, rule and
light amber status footer. This leaves individual fact changes easy to see.

The comparator gets the first word on added, removed and modified cards. The
footer uses the first nonblank verdict in `metadata.interpretations` or
`metadata.annotations`, keyed by change ID, then the change's `summary`. Both
maps can also live under a comparator namespace. A verdict can be a string, an
object with a `verdict` or `name`, or a list of these in priority order. A rules
comparator must publish `classify.annotation` in metadata or set
`classify.summary`; local expressions alone aren't in the comparison.

Without a comparator verdict or summary, **Modified** uses the changed field's
`presentation.kinds.<kind>.fields.<field>.phrase`, then a description such as
`Signature changed`. Authored wording follows the status, as in
`Modified · serves cached results`. The renderer doesn't infer reasons from
graph relationships. Changed facts stay marked in the band, and unchanged cards
have no status footer. During playback, a changed card's footer grows below the
facts with its step and retracts at the neutral endpoints. Switching
highlighting on or off doesn't move the cards or their links.

`go-request-flows` records `data.implementationDigest` for each function's own
body, not the bodies of helpers folded into its card. The card says
`Implementation modified` instead of printing the digest. Compare two
extractions made with the same version: introducing the digest itself is a
change in tracking, not evidence of a body edit.
