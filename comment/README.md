# Projections comment

`githubnext/projections/comment@v0` keeps one sticky pull request comment with
the [compare](../compare/README.md) command's comparison: each projection the
pull request changes, with the images the [publish](../publish/README.md)
command committed (else a link to the comparison artifact), playing where
compare recorded them with `apng`, and its list of changes, and, given compare's
`html-artifact-url`, a link to the interactive viewers. It updates the comment
on each run, deletes it when every projection was compared and none changed (a
projection neither side produced isn't compared and doesn't keep it), and does
nothing for a run the pull request has moved on from. If an extraction is
unavailable at the base or was not produced at the head, the comment stays
visible and identifies the missing side. It is the only command that needs
`pull-requests: write`.

Most repositories use it through the pull request workflow: see
[Pull request comments](../docs/setup/ci.md#pull-request-comments) and the
[reference](../docs/reference/github-action.md#comment). Its script is
[`post.mjs`](../packages/integrations/github-action/src/pull-request/post.mjs).
