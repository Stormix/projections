# Subtrees off the design system

Which of the built-in checks a subtree marked
`data-projections-off-system="<reason>"` is held to.
[Renderer testing](README.md) covers the checks and the rest of the helpers.

A subtree that needs styling of its own, such as a data-driven heat map or a
brand's color samples, is marked `data-projections-off-system="<reason>"`. Each
check is either a check of the design system's look (its colors, type, spacing,
change hues and marks, and the shapes the kit draws) or of the renderer's
behavior (what it shows of a comparison, how it answers selection, hover and
focus, what it tells assistive technology and the host, how its frame scrolls
and fits, and that its text, marks and links read as meant). The look checks
pass a marked subtree by, and each lists it with its reason
(`Exempt (data-projections-off-system): div.heatmap: values are colored by magnitude`),
so a review sees what was left out. The behavior checks hold it like anything
else. Inside a card or frame that isn't marked, a marked subtree counts as one
box: nothing in it is measured. The groups are `checkGroups` (with `lookChecks`
and `behaviorChecks`):

<!-- check-groups:start -->

- **Look**, which pass a marked subtree by and list it: `card-insets`,
  `centred-pixels`, `chip-density`, `code-font`, `dashes-removed`,
  `frame-edges`, `identifiers`, `label-centring`, `link-craft`, `link-shape`,
  `mixed-treatments`, `nested-accents`, `palette`, `region-insets`, `spacing`,
  `stage-surface`, `status-bands`, `touching`, `type-scale`,
  `unchecked-surfaces`.
- **Behavior**, which hold a marked subtree too: `affordances`, `change-values`,
  `changes-shown`, `content-top`, `diff-changes`, `diff-clipping`,
  `diff-neutral`, `drawn-reported`, `extraction-status`, `foot-clear`,
  `header-counts`, `highlight-scope`, `kind-lines`, `label-lines`, `legend`,
  `link-routes`, `neutral-endpoints`, `opens-at-start`, `opens-fitted`,
  `pane-marks`, `phone-overflow`, `quiet-endpoints`, `read-only`,
  `relationships`, `repeated-headers`, `rings`, `scope-hidden`, `scope-switch`,
  `selection`, `stable-layout`, `stage-frame`, `stage-insets`, `stage-overflow`,
  `status-glyphs`, `status-text`, `step-holds`, `still-controls`,
  `subject-icons`, `summary`, `text-breaks`, `wrap-before-cut`.

<!-- check-groups:end -->
