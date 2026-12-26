// effect-di's public library: the facts it reads from a project, the helpers that draw them, its named stages and its
// default composition. The built-in is `defaults(options)` run over `analyze()` (packages/extractors/effect-di/src/effect.ts);
// an extension composes its own stages on top (packages/extractors/effect-di/README.md#extending). The Node helper
// bundles this module too, so it imports nothing a self-contained helper can't hold.
export {Context, Graph, Pipeline} from '../../extractor/pipeline.ts'
export type {Edge, Node, Stage} from '../../extractor/pipeline.ts'
export {
  classKey,
  declaredTag,
  effectOperation,
  enclosingName,
  ExtractorError,
  failureOf,
  layerBindings,
  layerName,
  layerTypes,
  provision,
  Sites,
  symbolAt,
  unresolvedWarnings,
} from '@githubnext/projections-typescript-support/effect'
export type {
  Diagnostic,
  EffectOperation,
  Entity,
  Extraction,
  ExtractorContext,
  LayerBinding,
  LayerReading,
  LayerTypes,
  Project,
  Provision,
  ProvisionSite,
  Relationship,
  Toolchain,
  Unresolved,
  Warned,
} from '@githubnext/projections-typescript-support/effect'
export {analyze} from './analysis.ts'
export type {Analysis, Root, Tag} from './analysis.ts'
export {checkOptions, options, withOptions} from './options.ts'
export type {Definition, Options} from './options.ts'
export {declare, ENTITY, fileOf, lifetimeOf, register, RELATIONSHIP, RESERVED, service} from './registry.ts'
export type {EffectContext, ImplementationData, Lifetime, RegistrationData, ServiceData} from './registry.ts'
export {build, defaults, EFFECT_DI, extract, layers, provisions, SCHEMA, services, VOCABULARY} from './pipeline.ts'
export type {EffectStage} from './pipeline.ts'
