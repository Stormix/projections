import ts from 'typescript'
import type {Entity, Json} from '../types.js'
import {child, evidence, id, native, type Project} from './model.js'
import {apiKind, facts, literalValue, type Renderer} from './contracts.js'
import {authoredValueMember, constVariable, declares, getterOnly, hasModifier, memberName, privateMember} from './symbols.js'
import {signatureDeclaration} from './text.js'
import {annotation} from './written.js'
import {memberWriting} from './mapped.js'

interface Member {
  symbol: ts.Symbol
  static: boolean
}

/** Whether a companion value type exposes own structured members rather than primitive, union, array or tuple prototypes. */
function isStructuredCompanion(checker: ts.TypeChecker, value: ts.Type): boolean {
  if (checker.isArrayType(value) || checker.isTupleType(value)) return false
  if (value.flags & ts.TypeFlags.Object) return true
  if (value.isIntersection()) return value.types.every(part => isStructuredCompanion(checker, part))
  return false
}

/** Public or protected construct signatures of `constructor`, leaving private ones out. */
function publicConstructors(constructor: ts.Type): readonly ts.Signature[] {
  return constructor.getConstructSignatures().filter(call => {
    const at = signatureDeclaration(call)
    return !at || !declares(at, ts.SyntaxKind.PrivateKeyword)
  })
}

/** Initial declared-type members before any merged value side is added. */
function initialMembers(declared: ts.Type, structuredType: boolean, isAlias: boolean): Member[] {
  if (isAlias) return []
  if (structuredType) return declared.getProperties().map(member => ({symbol: member, static: false}))
  return declared.getProperties().map(member => ({symbol: member, static: true}))
}

/** Where `MemberNodes` draws each member of an export: its entity, and the symbol it is, if it is one. */
export type MemberSink = (exportId: string, member: Entity, symbol: ts.Symbol | undefined) => void

/** The ID of the `contains` relationship from an export to its member. */
export const containsId = (exportId: string, memberId: string): string => `${id('contains')}:${exportId}:${memberId}`

/** The members of an exported class or interface, collected as `contains` children of its export. */
export class MemberNodes {
  private readonly project: Project
  private readonly checker: ts.TypeChecker
  private readonly render: Renderer
  private readonly sink: MemberSink
  private readonly sources: ReadonlySet<string>

  constructor(project: Project, checker: ts.TypeChecker, render: Renderer, sink: MemberSink) {
    this.project = project
    this.checker = checker
    this.render = render
    this.sink = sink
    this.sources = new Set(project.sources.map(({source}) => native(source.fileName)))
  }

  /** Adds every public member of `symbol`'s declared type (and, unless it is exported type-only, any merged value or constructor side). */
  add(exportId: string, symbol: ts.Symbol, declaration: ts.Declaration, declared: ts.Type, typeOnly = false): void {
    const isClass = Boolean(symbol.flags & ts.SymbolFlags.Class)
    const isInterface = Boolean(symbol.flags & ts.SymbolFlags.Interface)
    const isAlias = Boolean(symbol.flags & ts.SymbolFlags.TypeAlias)
    const structuredType = isClass || isInterface
    if (!structuredType && typeOnly) return
    const callableValue = !structuredType && !isAlias && !(symbol.flags & ts.SymbolFlags.ValueModule)
    const members = initialMembers(declared, structuredType, isAlias).filter(
      member => !callableValue || member.symbol.declarations?.some(at => this.authored(at)),
    )
    if (!typeOnly && (isClass || ((isInterface || isAlias) && Boolean(symbol.flags & ts.SymbolFlags.Value)))) {
      this.valueSide(exportId, symbol, declaration, isClass, members)
    }
    // Distinct unique symbols may share a name (`key` in two modules); the later ones are numbered in declaration order.
    const named = new Map<string, number>()
    for (const member of members) {
      if (privateMember(member.symbol)) continue
      const name = memberName(member.symbol)
      const side = member.static ? 'static' : 'instance'
      const count = (named.get(`${side} ${name}`) ?? 0) + 1
      named.set(`${side} ${name}`, count)
      const at = member.symbol.valueDeclaration ?? member.symbol.declarations?.[0] ?? declaration
      const memberId = child(exportId, side, count > 1 ? `${name} #${count}` : name)
      const readonlyPrefix = constVariable(member.symbol) && !hasModifier(member.symbol, ts.SyntaxKind.ReadonlyKeyword) ? 'readonly ' : ''
      this.node(exportId, memberId, member.symbol, {
        label: name,
        data: {
          signature: `${member.static ? 'static ' : ''}${readonlyPrefix}${this.render.member(member.symbol)}`,
          contract: this.contract(member, declaration),
        },
        evidence: evidence(this.project, at, declaration),
      })
    }
    if (isAlias) return
    for (const index of this.checker.getIndexInfosOfType(declared)) {
      if (!callableValue || this.authored(index.declaration)) this.index(exportId, declaration, index)
    }
    const constructors = declared.getConstructSignatures().filter(call => !callableValue || this.authored(signatureDeclaration(call)))
    const signatureGroups = structuredType
      ? ([
          ['call', declared.getCallSignatures()],
          ['construct', constructors],
        ] as const)
      : ([['construct', constructors]] as const)
    for (const [kind, signatures] of signatureGroups) {
      if (!signatures.length) continue
      this.node(exportId, child(exportId, kind), undefined, {
        label: kind,
        data: {
          signature: signatures.map(call => `${kind === 'construct' ? 'new ' : ''}${this.render.signature(call)}`).join('; '),
          contract: {...apiKind(kind), signatures: signatures.map(call => this.render.signatureFact(call))},
        },
        evidence: evidence(this.project, declaration),
      })
    }
  }

  private authored(declaration: ts.Declaration | undefined): boolean {
    return authoredValueMember(declaration, this.sources)
  }

  private valueSide(exportId: string, symbol: ts.Symbol, declaration: ts.Declaration, isClass: boolean, members: Member[]): void {
    const value = this.checker.getTypeOfSymbolAtLocation(symbol, declaration)
    if (isClass) {
      members.push(
        ...value
          .getProperties()
          .filter(member => member.name !== 'prototype')
          .map(member => ({symbol: member, static: true})),
      )
      this.constructors(exportId, declaration, value)
      return
    }
    if (!isStructuredCompanion(this.checker, value)) {
      this.companionValue(exportId, symbol, declaration, value)
      return
    }
    const properties = value.getProperties().filter(member => !privateMember(member))
    const constructors = publicConstructors(value)
    const calls = value.getCallSignatures()
    if (!properties.length && !constructors.length && !calls.length) {
      this.companionValue(exportId, symbol, declaration, value)
      return
    }
    members.push(...properties.map(member => ({symbol: member, static: true})))
    this.emitConstructors(exportId, declaration, constructors)
    if (calls.length) {
      this.node(exportId, child(exportId, 'static-call'), undefined, {
        label: 'call',
        data: {
          signature: calls.map(call => `static ${this.render.signature(call)}`).join('; '),
          contract: facts({
            ...apiKind('call'),
            static: true,
            signatures: calls.map(call => this.render.signatureFact(call)),
          }),
        },
        evidence: evidence(this.project, declaration),
      })
    }
  }

  private companionValue(exportId: string, symbol: ts.Symbol, declaration: ts.Declaration, value: ts.Type): void {
    const at = symbol.valueDeclaration ?? declaration
    const constant = symbol.flags & ts.SymbolFlags.Variable ? literalValue(value) : undefined
    this.render.within(at, () => {
      this.node(exportId, child(exportId, 'value'), undefined, {
        label: 'value',
        data: {
          signature: `static value: ${this.render.type(value, new Set(), symbol)}`,
          contract: facts({
            ...apiKind('variable'),
            static: true,
            type: this.render.fact(value, symbol, annotation(at)),
            value: constant,
          }),
        },
        evidence: evidence(this.project, at, declaration),
      })
    })
  }

  private node(
    exportId: string,
    memberId: string,
    symbol: ts.Symbol | undefined,
    entity: Pick<Entity, 'label' | 'data' | 'evidence'>,
  ): void {
    this.sink(exportId, {id: memberId, kind: 'member', ...entity, confidence: 'authoritative'}, symbol)
  }

  private constructors(exportId: string, declaration: ts.Declaration, constructor: ts.Type): void {
    this.emitConstructors(exportId, declaration, publicConstructors(constructor))
  }

  private emitConstructors(exportId: string, declaration: ts.Declaration, constructors: readonly ts.Signature[]): void {
    if (!constructors.length) return
    const isProtected = (call: ts.Signature): boolean => {
      const at = signatureDeclaration(call)
      return at !== undefined && declares(at, ts.SyntaxKind.ProtectedKeyword)
    }
    this.node(exportId, child(exportId, 'constructor'), undefined, {
      label: 'constructor',
      data: {
        signature: constructors.map(call => `${isProtected(call) ? 'protected ' : ''}new ${this.render.signature(call)}`).join('; '),
        contract: facts({
          ...apiKind('constructor'),
          visibility: constructors.some(isProtected) ? 'protected' : 'public',
          signatures: constructors.map(call => this.render.signatureFact(call)),
        }),
      },
      evidence: evidence(this.project, declaration),
    })
  }

  private contract(member: Member, declaration: ts.Declaration): Json {
    const at = member.symbol.valueDeclaration ?? member.symbol.declarations?.[0] ?? declaration
    const value = this.checker.getTypeOfSymbolAtLocation(member.symbol, at)
    const writing = memberWriting(this.checker, member.symbol, value)
    // A mapped type's own template is judged first, inside the property it maps (see `MemberWriting`).
    return this.render.within(at, () => this.render.within(writing.declaration, () => this.facts(member, value, writing.annotation)))
  }

  private facts(member: Member, value: ts.Type, written: ts.TypeNode | undefined): Json {
    const common = {
      optional: Boolean(member.symbol.flags & ts.SymbolFlags.Optional),
      static: member.static,
      abstract: hasModifier(member.symbol, ts.SyntaxKind.AbstractKeyword),
      visibility: hasModifier(member.symbol, ts.SyntaxKind.ProtectedKeyword) ? 'protected' : 'public',
    }
    return member.symbol.flags & ts.SymbolFlags.Method && value.getCallSignatures().length
      ? facts({...apiKind('method'), ...common, signatures: value.getCallSignatures().map(call => this.render.signatureFact(call))})
      : facts({
          ...apiKind('property'),
          ...common,
          readonly:
            hasModifier(member.symbol, ts.SyntaxKind.ReadonlyKeyword) || Boolean(getterOnly(member.symbol)) || constVariable(member.symbol),
          type: this.render.fact(value, undefined, written),
        })
  }

  private index(exportId: string, declaration: ts.Declaration, index: ts.IndexInfo): void {
    // An inherited index signature is declared in its base, where an unresolved type in it is written.
    this.render.within(index.declaration, () => this.indexNode(exportId, declaration, index))
  }

  private indexNode(exportId: string, declaration: ts.Declaration, index: ts.IndexInfo): void {
    const key = this.render.type(index.keyType)
    this.node(exportId, child(exportId, 'index', key), undefined, {
      label: `[${key}]`,
      data: {
        signature: `${index.isReadonly ? 'readonly ' : ''}[key: ${key}]: ${this.render.type(index.type)}`,
        contract: facts({
          ...apiKind('index'),
          readonly: index.isReadonly,
          type: this.render.fact(index.type),
          // An index signature is read with a key: its one parameter.
          signatures: [
            {
              parameters: [{name: 'key', type: this.render.textFact(key), optional: false, variadic: false, passing: 'value'}],
              returns: this.render.fact(index.type),
            },
          ],
        }),
      },
      evidence: evidence(this.project, declaration),
    })
  }
}
