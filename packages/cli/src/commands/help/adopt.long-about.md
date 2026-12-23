Keep projections `projections explore` proposed, or any built-in extractor by ID
(`projections adopt repository-map`). Each is written to
.github/projections/\<id>/projection.json (or .projections/ when the repository
uses that), from the extractor's template, and never over an existing file. A
candidate explore says can't extract as proposed (a need it marks blocking, such
as a settings module it couldn't find) isn't swept or written, and neither is
one whose every extraction failed, in adopt's own sweep or the latest
`projections explore --sweep`: adopt names each it left out and why in a note
(and in --json's notAdopted), and adopts the others. The recent changes each
showed the most on are added to .projections-bookmarks.json, so the team can
come back to them; a change that only moved versions (a dependency or action
bump) isn't one. To find them, adopt reuses the results of each projection's
latest `projections explore --sweep` that finished wherever its changes, the
projection's definition and the CLI version still match, and sweeps only the
rest; a sweep that was stopped is never used. A change too large to read (a
picture that draws more than 200 changes, or one past the renderers' limits) is
skipped for the next most changed, and reported on standard error and in
--json's skipped. What a picture draws is what its renderer says it draws after
its folds and the Changes scope, measured by drawing the change in a headless
browser when it changed more than 200 items; without a browser, or for an old
renderer bundle that breaks the renderer contract by not saying, adopt judges
the items the change changed. Preview with --dry-run. Then add them to CI with
your coding agent: projections help agents ci.

Exit status: 0 when it adopted every projection named (with --dry-run, would
adopt), 1 when it left any out or failed. A projection it left out doesn't stop
the others: they're still written, or previewed with --dry-run.
