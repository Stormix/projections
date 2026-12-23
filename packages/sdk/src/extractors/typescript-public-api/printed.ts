// typescript-public-api's `printed` stage: each drawn entity's declaration as TypeScript's declaration emit prints it,
// recorded as the contract fact `printed` (decision 0043, docs/design/public-api-fidelity.md). A change the other facts
// miss (a re-export made type-only, a merged declaration's value side, a type parameter's binding) changes this text,
// so a comparison shows it, classified `unknown`, rather than nothing.
import type * as TypeScript from 'typescript'
import {native, type Entity, type Json} from '@githubnext/projections-typescript-support/api'
import type {Api, Declaration, Export, Member} from './api.ts'
import {PRINTED_FACT} from './constants.ts'
import {TYPESCRIPT_PUBLIC_API, type ApiStage} from './pipeline.ts'
import {Emitter} from './printed-emit.ts'
import {normalize, type Normalization, type PrintedOptions} from './printed-order.ts'
import {Routes} from './printed-routes.ts'
import {Companions, keyIn} from './printed-companions.ts'
import {isNeeded, typeDependencies} from './printed-dependencies.ts'
import {fileOf} from './printed-scopes.ts'
import {hasTypeSide, shownStatement} from './printed-values.ts'
import {elementKey, elementsOf, hasNominalMembers, memberKey, valueSide, type MemberKey} from './printed-syntax.ts'

export type {PrintedOptions} from './printed-order.ts'

type Node = TypeScript.Node

/**
 * The `typescript-public-api/printed` stage, composed after `typescript-public-api/members`. Each drawn entity gets its
 * declaration as declaration emit prints it, as `contract.printed`: an export's re-export hops from its entry point to
 * the module declaring it, then the statements of every declaration merged into it; a container's text leaves out the
 * members drawn as entities of their own, which have theirs: a class's, an interface's, and the statics of a `const`,
 * `function` or `namespace` merged into an interface, type alias, class or function, each printed from that value's
 * emitted statement. An export exported only as a type (a hop is `export type`, `import type` or a `type` specifier)
 * leaves out what it doesn't export: a class's constructors and statics, and the `const`s, `function`s and namespaces'
 * values merged into a class, interface or type alias, but for those its types reach (`typeof k`), whose type they
 * depend on. Comments are left out, and a
 * hop to one of the package's
 * own modules is written `"<module>"`, unless it re-exports a class with private or protected members, which compares by
 * where it is declared. An entity whose text can't be printed (its emit fails) gets none, and the extraction says how
 * many in its limitations.
 */
export function printed(options: PrintedOptions = {}): ApiStage {
  const normalization = {unions: options.unions ?? true, members: options.members ?? true}
  return {
    name: TYPESCRIPT_PUBLIC_API.PRINTED,
    run(context) {
      const printer = new Printer(context.analysis, normalization)
      const unprinted = [
        ...context.analysis.declarations().map(declaration => record(declaration.entity, printer.declaration(declaration))),
        ...context.analysis.members().map(member => record(member.entity, printer.member(member))),
      ].filter(recorded => !recorded).length
      if (!unprinted) return
      const limitation = `${unprinted} ${unprinted === 1 ? 'declaration has' : 'declarations have'} no \`contract.printed\`: TypeScript's declaration emit didn't print ${unprinted === 1 ? 'it' : 'them'}.`
      const earlier = context.metadata.limitations
      context.metadata.limitations = [...[earlier ?? []].flat(), limitation]
    },
  }
}

/** Record `text` as an entity's `contract.printed`; whether it has one now. An entity without a contract is left as it is. */
function record(entity: Entity, text: string | undefined): boolean {
  const contract = entity.data?.contract
  if (typeof contract !== 'object' || contract === null || Array.isArray(contract)) return true
  if (text === undefined) return false
  entity.data = {...entity.data, contract: {...(contract as Record<string, Json>), [PRINTED_FACT]: text}}
  return true
}

class Printer {
  readonly #ts: typeof TypeScript
  readonly #api: Api
  readonly #normalization: Normalization
  readonly #printer: TypeScript.Printer
  readonly #emitter: Emitter
  readonly #routes: Routes
  readonly #companions: Companions

  constructor(api: Api, normalization: Normalization) {
    this.#api = api
    this.#ts = api.analysis.compiler
    this.#normalization = normalization
    this.#printer = this.#ts.createPrinter({removeComments: true, newLine: this.#ts.NewLineKind.LineFeed})
    this.#emitter = new Emitter(api)
    this.#companions = new Companions(api, this.#emitter)
    this.#routes = new Routes(this.#ts, api.analysis.project.root, (node, file) => this.#printNode(node, file))
  }

  /** An export's text: of every entry point that exports it under its ID, each distinct one, labelled by its entry. */
  declaration(declaration: Declaration): string | undefined {
    const id = declaration.entity.id
    const removed = new Set(this.#api.members(id).map(member => memberKey(member)))
    const variants = this.#api.exports.filter(item => item.id === id && item.symbol !== undefined)
    const texts = new Map<string, string>()
    for (const variant of variants) {
      const text = this.#export(variant, removed)
      if (text === undefined) return undefined
      texts.set(this.#routes.relative(variant.entry.file), text)
    }
    const distinct = [...new Set(texts.values())]
    if (distinct.length <= 1) return distinct[0]
    // Format conditions share one ID: a change confined to one of them still shows.
    return [...texts]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([file, text]) => `// ${file}\n${text}`)
      .join('\n')
  }

  /**
   * A member's text: its own declarations as its container's emit prints them. A static of a value merged into a type
   * (a `const`, `function` or `namespace` sharing its name) is its declaration in that value's emitted statement.
   */
  member(member: Member): string | undefined {
    const ts = this.#ts
    const key = memberKey(member)
    const nodes: {node: Node; file: TypeScript.SourceFile}[] = []
    for (const container of this.#containers(member)) {
      const {file, nodes: emitted} = this.#emitter.emittedFor(container)
      if (!file) continue
      for (const element of emitted.flatMap(statement => elementsOf(ts, statement))) {
        if (keyIn(ts, container, element, member) === key && this.#indexMatches(element, member, file)) {
          nodes.push({node: element, file})
        }
      }
    }
    nodes.push(...this.#companions.elements(member, key))
    if (!nodes.length) return undefined
    return nodes.map(({node, file}) => this.#print(node, file)).join('\n')
  }

  /** The classes and interfaces declaring a member: a parameter property's is its constructor's class. */
  #containers(member: Member): Set<TypeScript.ClassDeclaration | TypeScript.InterfaceDeclaration> {
    const ts = this.#ts
    const parent = this.#api.declaration(member.parent)?.exported.symbol
    const sources = member.symbol?.declarations ?? parent?.declarations ?? []
    const containers = new Set<TypeScript.ClassDeclaration | TypeScript.InterfaceDeclaration>()
    for (const source of sources) {
      let container: Node | undefined = member.symbol ? source.parent : source
      while (container && !ts.isClassDeclaration(container) && !ts.isInterfaceDeclaration(container)) {
        container = ts.isConstructorDeclaration(container) || ts.isParameter(container) ? container.parent : undefined
      }
      if (container) containers.add(container)
    }
    return containers
  }

  /** One export's text: its hops, then its declarations' emitted statements, a container's members `removed`. */
  #export(item: Export, removed: ReadonlySet<MemberKey>): string | undefined {
    const ts = this.#ts
    const {checker, symbol, entry} = item
    if (!symbol) return undefined
    const source = this.#api.analysis.project.sources.find(candidate => native(candidate.source.fileName) === entry.file)?.source
    const declarations = (symbol.declarations ?? []).toSorted(
      (a, b) => a.getSourceFile().fileName.localeCompare(b.getSourceFile().fileName) || a.pos - b.pos,
    )
    const nominalFor = (instanceOnly: boolean) =>
      declarations.find(declaration => ts.isClassDeclaration(declaration) && hasNominalMembers(ts, declaration, instanceOnly))
    const routed = source ? this.#routes.route(checker, source, item.name, nominalFor(false)) : {hops: [], typeOnly: false}
    // Exported only as a type, a class is nominal by its instance members alone: its constructors and statics aren't exported.
    const {hops, typeOnly} = source && routed.typeOnly ? this.#routes.route(checker, source, item.name, nominalFor(true)) : routed
    const typeSide = typeOnly && hasTypeSide(ts, declarations)
    const emitted: {declaration: Node; node: Node; file: TypeScript.SourceFile}[] = []
    const seen = new Set<Node>()
    for (const declaration of declarations) {
      const {file, nodes} = this.#emitter.emittedFor(declaration)
      if (!file) continue
      for (const node of nodes.filter(each => !seen.has(each))) {
        seen.add(node)
        emitted.push({declaration, node, file})
      }
    }
    // Exported only as a type, the values its types reach (`typeof k`) stay: a change to their type changes those types.
    const modules = new Set(declarations.map(declaration => declaration.getSourceFile().fileName))
    const ownModule = (specifier: string, at: Node) => modules.has(this.#emitter.resolve(specifier, fileOf(ts, at)) ?? '')
    const needed = typeSide
      ? typeDependencies(
          ts,
          emitted.map(each => each.node),
          ownModule,
        )
      : new Set<Node>()
    // Exported as a type only, a class has no value: its constructors and statics aren't the export's API.
    const kept = <T extends Node>(members: readonly T[]) =>
      members.filter(
        member => !removed.has(elementKey(ts, member) ?? '') && (!typeOnly || !valueSide(ts, member) || isNeeded(ts, needed, member)),
      )
    const statements: string[] = []
    for (const {declaration, node, file} of emitted) {
      const shown = shownStatement(ts, declaration, node, {kept, removed, typeSide, needed})
      if (shown) statements.push(this.#print(shown, file))
    }
    if (!statements.length) return undefined
    return [...hops, ...statements].join('\n')
  }

  /** An index signature is a member per key type: the one whose key type is the member's. Anything else matches. */
  #indexMatches(element: Node, member: Member, file: TypeScript.SourceFile): boolean {
    if (!this.#ts.isIndexSignatureDeclaration(element)) return true
    const key = element.parameters[0]?.type
    return key !== undefined && `[${this.#printNode(key, file)}]` === member.entity.label
  }

  #print(node: Node, file: TypeScript.SourceFile): string {
    return this.#printNode(
      normalize(this.#ts, node, this.#normalization, item => this.#printNode(item, file)),
      file,
    )
  }

  /** `node` printed; `file` is the one it was parsed from, whose text its literals and names are read from. */
  #printNode(node: Node, file: TypeScript.SourceFile): string {
    return this.#printer.printNode(this.#ts.EmitHint.Unspecified, node, file)
  }
}
