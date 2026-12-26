// nestjs-di's public library: the facts it reads from the container NestJS composes, the helpers that draw them, its
// named stages and its default composition. The built-in is `defaults(options)` run over `analyze()`
// (packages/extractors/nestjs-di/src/nestjs.ts); an extension composes its own stages on top
// (packages/extractors/nestjs-di/README.md#extending). The Node helper bundles this module too, so it imports nothing a
// self-contained helper can't hold.
export {Context, Graph, Pipeline} from '../../extractor/pipeline.ts'
export type {Edge, Node, Stage} from '../../extractor/pipeline.ts'
export {
  declaredDependencies,
  declaredImportsOf,
  ExtractorError,
  failureOf,
  getMetadata,
  lookup,
  MINIMUM_NEST,
  requireTrust,
} from '@githubnext/projections-typescript-support/nestjs'
export type {
  ClassOrigins,
  Dependency,
  Entity,
  Evidence,
  Extraction,
  ExtractorContext,
  Link,
  NestModule,
  Registration,
  Registrations,
  Relationship,
  Token,
  TokenIdentities,
  Toolchain,
  Wrapper,
} from '@githubnext/projections-typescript-support/nestjs'
export {analyze, withAnalysis} from './analysis.ts'
export type {Analysis, Kept} from './analysis.ts'
export {checkOptions, options, withOptions} from './options.ts'
export type {Definition, Include, Options} from './options.ts'
export {
  applicationModule,
  depend,
  dependencyOf,
  drawModule,
  ENTITY,
  evidenceOf,
  implementationOf,
  lifetimeOf,
  moduleId,
  register,
  registrationKind,
  RELATIONSHIP,
  RESERVED,
} from './registry.ts'
export type {Implementation, Lifetime, LifetimeName, NestContext, RegistrationKind} from './registry.ts'
export {build, defaults, dependencies, extract, modules, NESTJS_DI, registrations, SCHEMA, VOCABULARY} from './pipeline.ts'
export type {NestStage} from './pipeline.ts'
