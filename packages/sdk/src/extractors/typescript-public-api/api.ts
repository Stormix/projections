import type ts from 'typescript'
import {
  containsId,
  entrySource,
  packageOwners,
  renderer,
  untypedModules,
  type Entity,
  type Entry,
  type ExportDescription,
  type Relationship,
  type Renderer,
  type Unresolved,
} from '@githubnext/projections-typescript-support/api'
import type {Context} from '../../extractor/pipeline.ts'
import type {Analysis} from './analysis.ts'

/** The namespace of the built-in's entities: an export's ID is `ts-api:<package>:<subpath>:<name>`, a member's below it. */
export const NAMESPACE = 'ts-api'
/** The namespaces the built-in's entities use; an extension draws its own items in others. */
export const RESERVED: readonly string[] = [NAMESPACE]

/** The kinds of the built-in's entities: a type (an interface or type alias), any other export, and a member of either. */
export const ENTITY = {type: 'type', export: 'export', member: 'member'} as const
/** The kind of relationship from an export to each of its members. */
export const RELATIONSHIP = {contains: 'contains'} as const

/** One name an entry point exports, before its declaration is read. */
export interface Export {
  /** The entry point, a package's subpath, exporting it. */
  readonly entry: Entry
  /** The name it is exported as. */
  readonly name: string
  /** Its entity's ID: its package, public subpath and exported name, never the file declaring it. */
  readonly id: string
  /** The checker of the program holding its entry point. */
  readonly checker: ts.TypeChecker
  /** What it is, resolved through re-exports and import aliases; without declarations when it doesn't resolve. */
  readonly symbol: ts.Symbol | undefined
  /** Its declaration, the one its signature is read from. */
  readonly declaration: ts.Declaration | undefined
  /** Whether the entry point exports it only as a type (`export type`), omitting its runtime value binding. */
  readonly typeOnly?: boolean
  /**
   * Whether this entry reports it: a declaration a wildcard subpath (`./*`) reaches is reported once, under a subpath
   * of its own when one exports it, else under the wildcard subpath of the module declaring it, else under the first
   * that re-exports it. `declarations` decides it again among the exports the stages kept, so leaving one out never
   * leaves out a declaration another that is kept exports.
   */
  readonly reported: boolean
}

/** An export whose declaration resolved, as `declarations` reads it. */
export interface Resolved extends Export {
  readonly symbol: ts.Symbol
  readonly declaration: ts.Declaration
}

/** An export drawn as an entity: its declaration's text and contract facts. */
export interface Declaration {
  readonly exported: Resolved
  readonly description: ExportDescription
  /** Its entity, which a stage may annotate (its `data`) before the extraction is written. */
  readonly entity: Entity
}

/** A member of a drawn class or interface: a property, method, constructor, index or call signature. */
export interface Member {
  /** The ID of the export it is a member of. */
  readonly parent: string
  /** The property or method it is, if it is one; a constructor, index or call signature is none. */
  readonly symbol: ts.Symbol | undefined
  readonly entity: Entity
}

/**
 * The public API as stages read and draw it: the entry points, what they export, and the entities drawn from them. A
 * stage may replace `entries` (before `exports`) or `exports` (before `declarations`), annotate a drawn entity's data, or
 * `remove` an entity it doesn't want; an export removed before `declarations` is never read.
 */
export class Api {
  readonly analysis: Analysis
  /** Each entry point: a package's subpath and the source it reads. `entries` finds them. */
  entries: Entry[] = []
  /** Each name an entry point exports, in the order entry points export them. `exports` lists them. */
  exports: Export[] = []
  /** The symbols spelled by name in signatures: every export, and an exported namespace of types' members. */
  exported = new Set<ts.Symbol>()
  /** Exported namespaces' members, by their namespace's name (`API.Left`). */
  qualified = new Map<ts.Symbol, string>()
  /**
   * The entry points `exports` listed any export of. One a stage then left every export of out of `exports` declares
   * none of the API, so an error in its file doesn't fail the extraction.
   */
  readonly listed = new Set<Entry>()
  private readonly nodes = new Map<string, Entity>()
  private readonly edges: Relationship[] = []
  private readonly drawn = new Map<string, Declaration>()
  private readonly memberships = new Map<string, Member>()
  private readonly renderers = new Map<Entry, Renderer>()
  private owners: ((file: string) => string) | undefined

  constructor(analysis: Analysis) {
    this.analysis = analysis
  }

  /** The package (its directory) a source file belongs to: the nearest package manifest's above it. */
  packageOf(file: string): string {
    this.owners ??= packageOwners(this.analysis.project)
    return this.owners(file)
  }

  /**
   * The renderer of an entry point's declarations, one for each entry point: it writes a type by name when it is
   * exported or another package's, and records what didn't resolve.
   */
  renderer(entry: Entry): Renderer {
    const known = this.renderers.get(entry)
    if (known) return known
    const {project} = this.analysis
    const {checker} = entrySource(project, entry)
    const home = this.packageOf(entry.file)
    const program = project.programs.find(candidate => candidate.getTypeChecker() === checker)
    const created = renderer(
      checker,
      this.exported,
      file => this.packageOf(file) === home,
      this.qualified,
      program && untypedModules(program),
    )
    this.renderers.set(entry, created)
    return created
  }

  /** Draw an export's entity. A built-in stage's step: an extension draws its own items with `context.graph`. */
  draw(declaration: Declaration): void {
    this.drawn.set(declaration.entity.id, declaration)
    this.nodes.set(declaration.entity.id, declaration.entity)
  }

  /** Draw a member of the export `parent`, and the `contains` relationship to it. */
  member(parent: string, entity: Entity, symbol: ts.Symbol | undefined): void {
    this.nodes.set(entity.id, entity)
    this.memberships.set(entity.id, {parent, symbol, entity})
    this.edges.push({id: containsId(parent, entity.id), kind: RELATIONSHIP.contains, from: parent, to: entity.id})
  }

  /** Whether an export with this ID is drawn. */
  has(id: string): boolean {
    return this.drawn.has(id)
  }

  /** The drawn export with this ID. */
  declaration(id: string): Declaration | undefined {
    return this.drawn.get(id)
  }

  /** The drawn exports, in the order they were drawn. */
  declarations(): Declaration[] {
    return [...this.drawn.values()]
  }

  /** The drawn members, of `parent` alone when given, in the order they were drawn. */
  members(parent?: string): Member[] {
    return [...this.memberships.values()].filter(member => parent === undefined || member.parent === parent)
  }

  /** Leave out an entity: an export with its members, or one member. An ID nothing has removes nothing. */
  remove(id: string): void {
    const removed = new Set([id, ...(this.drawn.has(id) ? this.members(id).map(member => member.entity.id) : [])])
    for (const item of removed) {
      this.nodes.delete(item)
      this.drawn.delete(item)
      this.memberships.delete(item)
    }
    const kept = this.edges.filter(edge => !removed.has(edge.from) && !removed.has(edge.to))
    this.edges.splice(0, this.edges.length, ...kept)
  }

  /** The built-in's entities as drawn, exports and members. */
  entities(): Entity[] {
    return [...this.nodes.values()]
  }

  /** The built-in's relationships as drawn. */
  relationships(): Relationship[] {
    return [...this.edges]
  }

  /** Every type the rendered declarations use that didn't resolve. */
  unresolved(): Unresolved[] {
    const found = new Map<string, Unresolved>()
    for (const render of this.renderers.values()) {
      for (const item of render.unresolved()) found.set(`${item.file}:${item.line}:${item.name}`, item)
    }
    return [...found.values()]
  }

  /** Every type the rendered declarations use that didn't resolve, where the compiler is told to ignore the error. */
  ignored(): Unresolved[] {
    const found = new Map<string, Unresolved>()
    for (const render of this.renderers.values()) {
      for (const item of render.ignored()) found.set(`${item.file}:${item.line}:${item.name}`, item)
    }
    return [...found.values()]
  }

  /** The files declaring a type the rendered declarations write by name. */
  named(): Set<string> {
    return new Set([...this.renderers.values()].flatMap(render => [...render.named()]))
  }
}

/** The state typescript-public-api's stages share: its `Api` as `context.analysis`, and an extension's own items. */
export type ApiContext = Context<Api>
