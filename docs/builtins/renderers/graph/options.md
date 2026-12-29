# Graph options

The controls of the [graph renderer](../graph.md).

The host provides these controls; set their starting values by ID in
`presentation.rendererOptions`:

<!-- prettier-ignore -->
| Presentation | Control | ID | Values | Default |
|---|---|---|---|---|
| `graph`, `graph-horizontal`, `dag`, `architecture` | Subtitle (offered when an entity's `data` has a field of strings) | `subtitle` | `none`, or a field as a JSON pointer (`/data/description`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Icon (always offered: the `icon` field, and any other field of strings that names a card icon) | `icon` | `none`, or a field as a JSON pointer (`/data/icon`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Size by (offered when an entity's `data` has a field of numbers) | `sizeBy` | `none`, or a field (`/data/tokens`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Badges (offered when an entity's `data` has a field of strings, numbers or booleans, or lists of them) | `badges` | `none`, or a field as a JSON pointer (`/data/capabilities`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Labels (offered with Badges) | `labels` | `none`, or a field (`/data/traits`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Highlights (offered with Badges) | `highlights` | `none`, or a field (`/data/verification`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Tags (offered with Badges) | `tags` | `none`, or a field (`/data/runs`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Color by | `colorBy` | `none`, `kind`, or a field of strings, numbers or booleans (`/data/scope`) | `none` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Relationships (offered when two or more relationship kinds are drawn) | `relationships` | `all`, or one relationship kind (`depends-on`) | `all` |
| `graph`, `graph-horizontal`, `dag`, `architecture` | Relationship colors (offered when two or more relationship kinds are drawn) | `relationshipColors` | `true`, `false` | `true` when two cards are linked by relationships of different kinds that no declared vocabulary labels, otherwise `false` |
| `architecture` | Source (offered when a component inside a boundary has evidence) | `source` | `true`, `false` | `false` |
| `architecture` | Runs in (offered when the document has entry points) | `runsIn` | `true`, `false` | `false` |
| `architecture` | Reaches (offered when a component reaches an outside system) | `reaches` | `true`, `false` | `false` |
| `architecture` | Reach within (offered with Reaches) | `reachCalls` | 1 to 10 calls | `5` |
| `architecture` | Flags (offered when the document has `gated-by` relationships) | `flags` | `true`, `false` | `false` |
| `architecture` | Flags within (offered with Flags) | `flagCalls` | 0 to 10 calls | `3` |
| `infrastructure` | Dependents | `dependents` | `true`, `false` | `true` |
| `dependencies` | All packages | `transitive` | `true`, `false` | `false` |
| `dependencies` | Every dependency | `paths` | `true`, `false` | `false` |

```json
"presentation": {"rendererOptions": {"badges": "/data/capabilities", "colorBy": "/data/scope", "icon": "/data/icon"}}
```

The card options surface extra metadata from each entity's `data` directly on
the canvas:

- **Subtitle** renders a text field (such as a short description) beneath the
  card's label in the body font, wrapping up to three lines with an ellipsis and
  showing the full text on hover. Cards grow taller to fit each line.
- **Icon** places a small muted icon before each card's kind word (and before
  boundary headings) so the eye lands on what kind of thing changed before
  reading. It always sits beside the word, never in place of it. The field holds
  an icon name—never raw markup or a URL, since extraction data is untrusted and
  renderers run sandboxed. Only this fixed set of names is supported: the
  subjects of the
  [renderer icon vocabulary](../../../guides/renderer-sdk.md#icons) (`route`,
  `command`, `package`, `table`, `schema`, `event`, `job`, `symbol`, `page`,
  `plugin`, `setting`, `host`, `workload`, `credential`, `module` and the rest,
  and `settings`), drawn as the host draws them everywhere else, and
  [Lucide](https://lucide.dev/icons) icon names for other parts of a system. A
  name in both sets is the subject, so one name means one icon in every view:

  <!-- card-icons -->

  `activity`, `app-window`, `application`, `arrow-up-right`, `binary`, `blocks`,
  `book-open`, `bot`, `box`, `boxes`, `braces`, `brain`, `bytecode`, `cable`,
  `chart-bar`, `cloud`, `code`, `code-xml`, `command`, `component`, `container`,
  `cpu`, `credential`, `database`, `event`, `file`, `file-code`, `file-text`,
  `flag`, `flask-conical`, `folder`, `folder-tree`, `gauge`, `git-branch`,
  `git-compare`, `git-merge`, `git-pull-request`, `globe`, `hammer`,
  `hard-drive`, `host`, `job`, `key-round`, `layers`, `layout-dashboard`,
  `library`, `list-tree`, `lock`, `mail`, `message-square`, `module`, `monitor`,
  `namespace`, `network`, `other`, `package`, `page`, `palette`, `panel-right`,
  `pickaxe`, `play`, `plug`, `plugin`, `policy`, `process`, `puzzle`,
  `refresh-cw`, `rocket`, `route`, `scan`, `scan-search`, `schema`, `search`,
  `server`, `setting`, `settings`, `shapes`, `shield`, `smartphone`, `sparkles`,
  `square-terminal`, `symbol`, `table`, `terminal`, `test-tube`, `user`,
  `users`, `webhook`, `workflow`, `workload`, `wrench`, `zap`

  <!-- end card-icons -->

  The `icon` field is always offered as a choice so definitions presetting it
  still work cleanly on older revisions without icons. Unknown icon names render
  no icon and trigger a summary-bar warning (`1 unknown icon`) that filters to
  affected cards and names them on hover. Changed icons crossfade during their
  step; Diff mode displays the After icon and notes the change alongside other
  field updates.

- **Size by** shows one compact value (`12K`) beside the kind. The legend names
  its field. When a value changes by less than its rounding (2,893 to 2,890
  files), the card writes both with the digits that tell them apart (`2.893K`,
  then `2.89K`), in every mode and at every frame, so its number keeps one form
  and changes once. `projections check` lists such a card as exempt from Neutral
  endpoints, with the reason. To show units or several numbers, set
  [`metrics`](../../../guides/architecture-card-facts.md#card-header-metrics)
  instead.
- **Badges** renders a field's values as compact monospace pills beneath the
  label—one per list item, a single string or number, or the field's name for a
  `true` boolean—expanding the card as rows wrap.
- **Labels** renders values the same way in the body font (for prose tags like
  `property tests` or `on npm`), placed ahead of badges.
- **Highlights** renders values first as semibold accent labels with a
  shield-check icon—useful for high-priority facts such as formal verification.
- **Tags** renders values last as a quiet monospace line without pill borders
  (for example, where a component runs).

A [presentation field](../../../design/presentation-data.md) shown as a badge,
label, highlight, tag, Size by or header metric is never marked as changed: in
**Diff** the card shows the After value unmarked, and while scrubbing each
revision shows its own.

In **Diff**, cards list only changes not shown inline. A list or object with one
or two edits shows each by path with old and new values
(`payload.Payment.API: → int OrderId`); more, or a generated value's basis, is
named (`capabilityModules changed`), and past two such fields counted. Fields
are named by their key as written, in code (`testTokens`). Long values keep the
changed part and replace the rest with `…`.

The target card shows relationship changes by source
(`← webfrontend (waits for) conditional`). Only multiple kinds between the same
cards need labels. They share an arrow labelled with the declared vocabulary
(`references · waits for`) unless they changed differently, in which case each
gets its own arrow and label.

- **Color by** adds a colored accent stripe along each card's leading edge based
  on its kind or a field value (booleans show the field name or `not <field>`).
  Cards missing that field show no stripe.
- **Relationships** filters the canvas to a single relationship kind (while
  always keeping containment boundaries), which helps untangle dense graphs.
- **Relationship colors** gives each relationship kind its own distinct color.
  It starts on when two cards are linked by relationships of different kinds,
  which would otherwise look the same, unless the extraction's vocabulary labels
  them: then they are drawn as one labelled arrow instead.

Colors come from the theme's categorical palette—never from change colors—and
card values never collide with relationship colors. If every value in a field is
a programming language (`Rust`, `TypeScript`), it uses GitHub's language colors
just like file packing and code statistics. The host's legend lists card colors
under the field name (or **Kind**), followed by each relationship kind. Fields
absent from the extraction aren't offered, and the host notes when a preset
field isn't present.

Every presentation also provides **Zoom in**, **Zoom out**, and **Fit to view**
(`zoom-in`, `zoom-out`, `zoom-fit`) as interactive actions rather than preset
options, along with Ctrl/⌘-wheel, pinch zoom, and scroll-to-pan.

All four comparison modes are supported—Diff (the default), Side by side,
Animated, and Swipe. Set `presentation.mode` to open in another mode.
