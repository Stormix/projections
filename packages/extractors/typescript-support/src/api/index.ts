// The TypeScript loader and the public API facts typescript-public-api reads, which
// `@githubnext/projections-sdk/extractors/typescript-public-api` (packages/sdk/src/extractors/typescript-public-api)
// composes into its stages and publishes. Internal: the SDK bundles it.
export {selectTypeScript} from '../compiler.js'
export {ExtractorError, failureOf} from '../report.js'
export type {Diagnostic, Warned} from '../report.js'
export {extraction} from '../shared.js'
export type {ExtractorContext} from '../shared.js'
export {loadTypeScript, startDirectory} from '../toolchain.js'
export type {Toolchain} from '../toolchain.js'
export type {Entity, Evidence, Extraction, Json, Relationship} from '../types.js'
export {AddsNothingAlone, foundPackage} from '../typescript/alone.js'
export {renderer} from '../typescript/contracts.js'
export type {Renderer} from '../typescript/contracts.js'
export {describeExport, describeNamespace, typesOnlyNamespace} from '../typescript/declaration.js'
export {enumDeclaration} from '../typescript/enums.js'
export type {ExportDescription} from '../typescript/declaration.js'
export {apiEntries} from '../typescript/entries.js'
export type {Entry} from '../typescript/entries.js'
export {exportedSymbols, packageOwners, wildcardReporters} from '../typescript/exports.js'
export type {Exported} from '../typescript/exports.js'
export {containsId, MemberNodes} from '../typescript/members.js'
export type {MemberSink} from '../typescript/members.js'
export {child, code, evidence, id, inputs, native, slash, sort} from '../typescript/model.js'
export type {Package, Project} from '../typescript/model.js'
export {entryModule, entrySource} from '../typescript/modules.js'
export {patternMatches} from '../typescript/patterns.js'
export {privateNames, textOrder} from '../typescript/printing.js'
export {
  analysisFailure,
  ignoredTypes,
  ignoredWarning,
  toleratedErrors,
  toleratedErrorsText,
  toleratedWarning,
} from '../typescript/programs.js'
export {projectFor} from '../typescript/project.js'
export {resolve} from '../typescript/symbols.js'
export {hasRuntimeSurface, isTypeOnlyExport} from '../typescript/type-only.js'
export type {Unresolved} from '../typescript/unresolved.js'
export {untypedModules} from '../typescript/untyped.js'
