# Order of the summary bar

The host's summary bar shows a renderer's figures in the order it sends them.
`summaryItems` (from `@githubnext/projections-renderer-sdk/presentation`, and
the kit's `rendererSummary`, which uses it) sends entity kinds, then
relationship kinds, each largest first, with one exception: a count of a subset
of a kind comes directly after that kind's count.

## Subsets follow their kind

A count of a subset of a kind's items comes directly after that kind's count:
`5 jobs · 3 triggered jobs · 3 needs · 7 runs`, not
`5 jobs · 3 needs · 3 triggered jobs · 7 runs`. `summaryItems` works out the
common case from the data, so most renderers declare nothing. A relationship
kind's count follows an entity kind's count when, in every revision:

- each of its items reaches a different entity of that kind at one end (`to`,
  else `from`), and every entity at the other end is of a kind the summary shows
  no figure of. Each arrow from a workflow's trigger (`summary: false`) to a job
  stands for the job it starts, so `triggered jobs` follow `jobs`; or
- it's counted by key (`distinct`) and every key is the ID of the entity at one
  end, all of that kind: counted by the job each need is on, `waiting jobs`
  follow `jobs`.

A relationship between kinds the summary counts on both ends, such as needs
between jobs or foreign keys between tables, relates them and keeps its place,
and so does one whose ends are of mixed kinds. When the data doesn't say, or
says something else, declare it with `parent` on the noun: a kind, or a
collection and a kind (`relationships:precedes`), as `nouns` keys name them;
`parent: false` keeps the count in its own place. A declaration always beats the
data.

```ts
export const declaredNouns = {
  file: {singular: 'file', plural: 'files'},
  symlink: {singular: 'symlink', plural: 'symlinks', parent: 'file'},
  'relationships:triggers': {singular: 'triggered job', plural: 'triggered jobs'},
  'relationships:precedes': {singular: 'need', plural: 'needs', parent: false},
} as const satisfies DeclaredNouns
```

Kinds named alike are one figure in the bar (`summaryFigureKey`), so they stay
together, and a subset of any of them follows that figure. Several subsets of
one kind keep their own order among themselves (largest first), and a subset may
have subsets of its own. A parent the summary shows no figure of places nothing.
Nothing is ever placed by its words: `triggered jobs` doesn't follow `jobs`
because it ends with "jobs", which would break once the words are translated and
could match by coincidence.
