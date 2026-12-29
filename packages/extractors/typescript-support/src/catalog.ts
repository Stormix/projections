import {collectFiles} from './files.js'
import type {Warned} from './report.js'
import type {Extraction, ExtractorRequest} from './types.js'
import type {ExtractorContext} from './shared.js'
import type {Toolchain} from './toolchain.js'

/**
 * What the helper gives a built-in: the checkout's toolchain only when it runs with one, and the request as the runner
 * sent it, which a built-in that reads files through the SDK's request reads.
 */
export type HelperContext = Omit<ExtractorContext, 'toolchain'> & {toolchain?: Toolchain | undefined; request: ExtractorRequest}

/**
 * `context` for a built-in that resolves the project's installed packages: one without a checkout (a commit read from
 * Git objects, or a run under container isolation) can't run it.
 */
function withToolchain(context: HelperContext): ExtractorContext {
  if (!context.toolchain) {
    throw new Error(
      `${context.extractor} resolves the project's installed packages, which this run does not provide (container isolation and Git-object reads omit them)`,
    )
  }
  return {...context, toolchain: context.toolchain}
}

export async function collectBuiltin(context: HelperContext): Promise<Warned<Extraction>> {
  const extractor: string = context.extractor
  switch (extractor) {
    case 'typescript-public-api':
      // The built-in's own entry, beside its Rust crate: a composition of its public library.
      return (await import('../../typescript-public-api/src/typescript.js')).collectTypeScript(withToolchain(context))
    case 'effect-di':
      // The built-in's own entry, beside its Rust crate: a composition of its public library.
      return (await import('../../effect-di/src/effect.js')).collectEffect(withToolchain(context))
    case 'nestjs-di':
      // The built-in's own entry, beside its Rust crate: a composition of its public library.
      return (await import('../../nestjs-di/src/nestjs.js')).collectNest(withToolchain(context))
    case 'nestjs-routes':
      // The built-in's own entry, beside its Rust crate: it reads files alone, so it needs no checkout.
      return collectFiles((await import('../../nestjs-routes/src/routes.js')).collectRoutes, context.request)
    default:
      throw new Error(`The Node extractor helper does not implement ${extractor}`)
  }
}
