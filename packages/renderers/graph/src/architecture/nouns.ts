import {boundaryNouns, type ComparisonModel, type SummaryNouns} from '@githubnext/projections-renderer-kit'
import {aspireRelationshipNouns} from '../declared-nouns.js'
import {boundaryKindsOf} from './boundary-kinds.js'

/**
 * Whether a document is an Aspire app model (`aspire-app-model`): only one with an AppHost is, in either revision.
 * Another extraction's `project` may be code, not a service, and its `waits-for` isn't a start-up wait.
 */
export const isAspireAppModel = (model: Pick<ComparisonModel, 'entities'>) =>
  model.entities.some(row => row.before?.kind === 'app-host' || row.after?.kind === 'app-host')

/**
 * Containment is drawn as boundaries, so it is no figure of the summary bar, which counts the components by kind; nor
 * are the containers that are only boundaries round them (see `boundaryNouns`, `boundaryKindsOf`). An Aspire app
 * model's start-up waits are start-up dependencies (`aspireRelationshipNouns`). This refines the graph renderers'
 * `declaredNouns`.
 */
export const architectureNouns = (model: ComparisonModel): SummaryNouns => ({
  ...(isAspireAppModel(model) ? aspireRelationshipNouns : {}),
  contains: false,
  ...boundaryNouns(model, boundaryKindsOf(model)),
})
