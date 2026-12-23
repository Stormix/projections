import {boundaryNouns, type SummaryFactContext, type SummaryNouns} from '@githubnext/projections-renderer-kit'
import {architectureNouns} from './architecture/nouns.js'
import {dagRelationshipNouns} from './declared-nouns.js'
import {dependencyNouns} from './dependencies/facts.js'
import {boundaryKinds} from './infrastructure/resources.js'

/**
 * The summary bar's words for one document, by renderer, refining the static `declaredNouns` from the whole document
 * (the Changes scope lays out only part of it, and the Changes scope of a comparison without changes draws no
 * picture): a dependency graph's workspaces and packages and its NuGet target memberships, which are no figures, a
 * DAG's `precedes` dependencies, an Aspire app model's start-up dependencies, and an architecture or infrastructure
 * graph's containment and the kinds it draws only as boundaries, which are no figures either. A kind only one
 * extraction gives a meaning of its own is said in its words only here, by the renderer that draws that extraction.
 */
export function graphNounsOf({model, rendererName}: Pick<SummaryFactContext, 'model' | 'rendererName'>): SummaryNouns {
  if (rendererName === 'dependencies') return dependencyNouns(model)
  if (rendererName === 'architecture') return architectureNouns(model)
  if (rendererName === 'dag') return dagRelationshipNouns
  if (rendererName === 'infrastructure') return {contains: false, ...boundaryNouns(model, boundaryKinds)}
  return {}
}
