import type {DeclaredNouns} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * The GitHub Actions renderer's words for the kinds github-actions-jobs emits: jobs, the needs between them and the
 * jobs the workflow's trigger starts, each drawn as an arrow and so counted in the summary bar; and the trigger itself,
 * drawn and named as the start card but no figure of the bar (its one entity stands for all of the workflow's events).
 */
export const declaredNouns = {
  job: {singular: 'job', plural: 'jobs'},
  trigger: {singular: 'trigger', plural: 'triggers', summary: false},
  'relationships:precedes': {singular: 'need', plural: 'needs'},
  'relationships:triggers': {singular: 'triggered job', plural: 'triggered jobs'},
} as const satisfies DeclaredNouns
