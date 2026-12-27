import type {DeclaredNouns} from '@githubnext/projections-sdk/renderer'

/**
 * The kinds this renderer draws: a card per record, and the paths records govern, listed on the records' cards. The
 * relationships are named on the cards in words, never drawn, so the summary bar doesn't count them.
 */
export const declaredNouns: DeclaredNouns = {
  decision: {singular: 'decision', plural: 'decisions'},
  invariant: {singular: 'invariant', plural: 'invariants'},
  principle: {singular: 'principle', plural: 'principles'},
  record: {singular: 'record', plural: 'records'},
  path: {singular: 'governed path', plural: 'governed paths'},
  supersedes: {singular: 'supersession', plural: 'supersessions', summary: false},
  'links-to': {singular: 'link', plural: 'links', summary: false},
  governs: {singular: 'governed path', plural: 'governed paths', summary: false},
}
