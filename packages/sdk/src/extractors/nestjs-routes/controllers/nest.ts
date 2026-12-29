// What a file's names stand for among the exports of NestJS's packages, and the enhancers a class's or method's
// decorators bind.
import type {Decorator} from '../scan.ts'
import {written} from '../syntax.ts'

/** The package whose exports NestJS's decorators are. */
export const NEST_COMMON = '@nestjs/common'

/** The package whose exports `NestFactory` and `RouterModule` are. */
export const NEST_CORE = '@nestjs/core'

/**
 * The packages whose exports are NestJS's decorators, as the built-in reads them: `NEST_COMMON`. A team whose own package
 * re-exports them adds it, and makes the controllers and applications stages with the list.
 */
export function nestPackages(): string[] {
  return [NEST_COMMON]
}

/**
 * What a file's names stand for among the exports of NestJS's packages: `Get` for `import {Get} from '@nestjs/common'`,
 * `Get` for `common.Get` with `import * as common from '@nestjs/common'`.
 */
export class Nest {
  readonly #named = new Map<string, string>()
  readonly #namespaces = new Set<string>()

  /** The names `imports` bind to the exports of `packages`. */
  static of(imports: readonly {local: string; imported: string; source: string}[], packages: readonly string[]): Nest {
    const nest = new Nest()
    for (const imported of imports) {
      if (!packages.includes(imported.source)) continue
      if (imported.imported === '*') nest.#namespaces.add(imported.local)
      else if (imported.imported !== 'default') nest.#named.set(imported.local, imported.imported)
    }
    return nest
  }

  /** The export a name as written (`Get`, `common.Get`) stands for, when it is one of NestJS's. */
  export(name: string): string | undefined {
    const dot = name.indexOf('.')
    if (dot < 0) return this.#named.get(name)
    const exported = name.slice(dot + 1)
    if (this.#namespaces.has(name.slice(0, dot)) && !exported.includes('.')) return exported
    else return undefined
  }

  /** Whether `decorator` is NestJS's `exported`. */
  is(decorator: Decorator, exported: string): boolean {
    return this.export(decorator.name) === exported
  }
}

/** The enhancer lists a NestJS export binds. */
const LISTS: ReadonlyMap<string, 'guards' | 'interceptors' | 'pipes' | 'filters'> = new Map([
  ['UseGuards', 'guards'],
  ['UseInterceptors', 'interceptors'],
  ['UsePipes', 'pipes'],
  ['UseFilters', 'filters'],
])

/**
 * The guards, interceptors, pipes and exception filters `@UseGuards`, `@UseInterceptors`, `@UsePipes` and `@UseFilters`
 * bind, each as written, and every other decorator (`@Roles('admin')`, `@ApiTags('orders')`), as written.
 */
export class Enhancers {
  guards: string[] = []
  interceptors: string[] = []
  pipes: string[] = []
  filters: string[] = []
  decorators: string[] = []

  /** Adds what `decorator`, NestJS's `exported` when it is one of its, binds; false when it binds no enhancer. */
  add(decorator: Decorator, exported: string | undefined): boolean {
    const list = exported === undefined ? undefined : LISTS.get(exported)
    if (list === undefined) return false
    this[list].push(...(decorator.arguments ?? []).map(written))
    return true
  }

  /** The class's, then the method's. */
  then(method: Enhancers): Enhancers {
    const joined = new Enhancers()
    joined.guards = [...this.guards, ...method.guards]
    joined.interceptors = [...this.interceptors, ...method.interceptors]
    joined.pipes = [...this.pipes, ...method.pipes]
    joined.filters = [...this.filters, ...method.filters]
    joined.decorators = [...this.decorators, ...method.decorators]
    return joined
  }
}
