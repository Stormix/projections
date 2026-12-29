// nestjs-routes' public library: the routes a NestJS application's controllers declare, read from their TypeScript
// source without the TypeScript compiler, the repository's `node_modules` or running the application. Its tokenizer and
// scanner, the facts they read, its named stages and its default composition. The built-in is `defaults(options)` run by
// `extract` (packages/extractors/nestjs-routes/src/routes.ts); an extension composes its own stages on top
// (packages/extractors/nestjs-routes/README.md#extending).
export {Context, Pipeline} from '@githubnext/projections-sdk/extractor'
export type {Stage} from '@githubnext/projections-sdk/extractor'
export {
  ABSENT,
  application,
  applicationUnknown,
  bootstraps,
  excluded,
  exclusions,
  globalPrefix as readGlobalPrefix,
  holds,
  inPath,
  known,
  notOnAnApplication,
  owner,
  root as applicationRoot,
  unknown,
  versioning as readVersioning,
} from './application.ts'
export type {Application, Exclusion, GlobalPrefix, Setting, Unread, Versioning} from './application.ts'
export {entities, signature} from './build.ts'
export type {Entity} from './build.ts'
export * as constants from './constants.ts'
export {
  controllerWith,
  Enhancers,
  handler,
  METHODS,
  Nest,
  NEST_COMMON,
  NEST_CORE,
  nestPackages,
  pathsOf,
  readController,
  versionName,
  versionsOf,
} from './controllers.ts'
export type {Controller, Handler, Paths, Redirect, Status, Version, Versions} from './controllers.ts'
export {chain, failing, RoutesFailure, routesFailure} from './failure.ts'
export {inherit} from './inheritance.ts'
export {is, isWord, template, tokenize, TokenizeError} from './lexer.ts'
export type {Kind, Template, Token} from './lexer.ts'
export {modulePaths, modules, registers} from './modules.ts'
export type {Module, ModulePath} from './modules.ts'
export {checkSources, globalPrefix, options} from './options.ts'
export type {Definition, Options} from './options.ts'
export {
  applications,
  controllersStage,
  defaults,
  entitiesStage,
  extract,
  EXTRACTOR,
  files,
  LIMITATIONS,
  NESTJS_ROUTES,
  routesStage,
  scanStage,
  SCHEMA,
  valuesStage,
} from './pipeline.ts'
export type {Fields, Reporting, RoutesStage} from './pipeline.ts'
export {draw, readControllers, readFiles, readValues, scanFiles} from './read.ts'
export {describe, modulePathsOf, resolve} from './resolve.ts'
export {join, params, routes} from './routes.ts'
export type {Route, Unresolved} from './routes.ts'
export {routing} from './routing.ts'
export type {Revision, Routing, SourceFile} from './routing.ts'
export {base, CALLS, identifier, method, nothingScanned, parameterWritten, receiver, scan} from './scan.ts'
export type {
  Call,
  Class,
  Constant,
  Decorator,
  Enum,
  Export,
  FunctionDeclaration,
  Import,
  Method,
  Parameter,
  Problem,
  Scanned,
} from './scan.ts'
export {
  DISCOVERED,
  discovered,
  globExpression,
  ignored,
  IGNORED,
  NOT_UTF8,
  notTypescript,
  select,
  sourceFile,
  testFile,
  unsupported,
  UNSUPPORTED,
  VIDEO_SEGMENT,
} from './sources.ts'
export type {Listed} from './sources.ts'
export {argumentsOf, asStr, closing, expression, property, skipAngles, split, written, writtenTokens} from './syntax.ts'
export type {Expr, Property} from './syntax.ts'
export {Values} from './values.ts'
export type {Readable} from './values.ts'
