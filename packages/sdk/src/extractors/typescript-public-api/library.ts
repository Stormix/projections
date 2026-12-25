// typescript-public-api's public library: the project it loads, the model of its public API that stages read and
// draw, the utilities a team's conventions use, its named stages and its default composition. The built-in is
// `defaults(options)` run over `analyze()` (packages/extractors/typescript-public-api/src/typescript.ts); an extension
// composes its own stages on top (packages/extractors/typescript-public-api/README.md#extending). The Node helper
// bundles this module too, so it imports nothing a self-contained helper can't hold.
export {Context, Graph, Pipeline} from '../../extractor/pipeline.ts'
export type {Edge, Node, Stage} from '../../extractor/pipeline.ts'
export {child, ExtractorFailure, failureOf} from '@githubnext/projections-typescript-support/api'
export type {
  Diagnostic,
  Entity,
  Entry,
  Evidence,
  ExportDescription,
  Extraction,
  ExtractorContext,
  Json,
  Package,
  Project,
  Relationship,
  Renderer,
  Toolchain,
  Unresolved,
  Warned,
} from '@githubnext/projections-typescript-support/api'
export {analyze} from './analysis.ts'
export type {Analysis} from './analysis.ts'
export {options, withOptions} from './options.ts'
export type {Definition, Options} from './options.ts'
export {Api, ENTITY, NAMESPACE, RELATIONSHIP, RESERVED} from './api.ts'
export type {ApiContext, Declaration, Export, Member, Resolved} from './api.ts'
export {ELIDED_MODULE, GENERATED_MARKERS, PRINTED_FACT} from './constants.ts'
export {printed} from './printed.ts'
export type {PrintedOptions} from './printed.ts'
export {declaredIn, generatedSource, hasTag, reexported, tagsOf} from './conventions.ts'
export {internalDeclaration, strippedInternal, strippedMember, stripsInternal} from './internal.ts'
export {withoutInternal} from './internal-facts.ts'
export {strippedExport} from './internal-exports.ts'
export {withoutInternalEnumMembers} from './internal-enums.ts'
export type {Tag} from './conventions.ts'
export {
  declarations,
  declare,
  defaults,
  drawMembers,
  ECOSYSTEM,
  emptyExtraction,
  entries,
  exportId,
  exportsOf,
  exportsStage,
  extract,
  members,
  run,
  SCHEMA,
  stripInternal,
  TYPESCRIPT_PUBLIC_API,
} from './pipeline.ts'
export type {ApiStage} from './pipeline.ts'
