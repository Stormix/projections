// The Swift SDK's protocol and domain types (packages/extractors/sdk-swift/Sources/ProjectionsExtractor/Generated), from
// the intermediate model: each record a `Codable` struct whose decoding is lenient (a field it doesn't know is kept in
// `unknownFields` and written back, so a newer runner's request is read and a document is written as it was read), and
// each named enum an extensible string type (`Confidence.derived`) that holds any value, as Swift's own
// `RawRepresentable` option types do. Per domain schema, a caseless enum holds its kinds' records and a factory per kind
// (`Database.column(id:label:data:)`). Names follow Swift's API guidelines: lowerCamelCase members, UpperCamelCase
// types, and acronyms in one case (`previousIDs`, `API`). Written with four-space indents, as the SDK's own code is.
import {capitalized, header} from '../contract.mjs'
import {documentation, swiftGenerated} from './swift.mjs'

const generatedHeader = header.replace('contract.json', 'contract.json and the published schemas')

/** What the protocol's types are called where Swift's would clash: the request message beside the SDK's `Request`. */
const renamed = {Request: 'ExtractorRequest'}

/** Words Swift writes in one case, whatever their place in a name (the API Design Guidelines' acronyms). */
const acronyms = {id: 'ID', ids: 'IDs', api: 'API', json: 'JSON', url: 'URL', uri: 'URI', sql: 'SQL', html: 'HTML'}

/** Swift's keywords, which a declaration names only in backticks. */
const keywords = new Set(
  [
    'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private',
    'precedencegroup protocol public rethrows static struct subscript typealias var break case catch continue default',
    'defer do else fallthrough for guard if in repeat return throw switch where while Any as await false is nil self',
    'Self super throws true try Type',
  ]
    .join(' ')
    .split(' '),
)

/** A name's words: `labelFormat` is label, format; `foreign-key` foreign, key; `previousIds` previous, ids. */
const words = name =>
  name
    .split(/[-_/ .]|(?=[A-Z])/u)
    .filter(Boolean)
    .map(word => word.toLowerCase())

/** `name` as a Swift type: UpperCamelCase, acronyms upper (`api` is `API`). */
export function typeName(name) {
  const type = renamed[name] ?? name
  return words(type)
    .map(word => acronyms[word] ?? capitalized(word))
    .join('')
}

/** `name` as a Swift member: lowerCamelCase, a leading acronym lower and a later one upper (`id`, `previousIDs`). */
export function memberName(name) {
  const [first, ...rest] = words(name)
  const member = [first, ...rest.map(word => acronyms[word] ?? capitalized(word))].join('')
  if (!/^[a-z][A-Za-z0-9]*$/u.test(member)) throw new Error(`${name} can't be a Swift member's name`)
  return member
}

/** A member as a declaration names it: in backticks when it is a keyword. */
const declared = member => (keywords.has(member) ? `\`${member}\`` : member)

/** The Swift type of `type`, without the `?` an absent field adds. */
function swiftType(type) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return 'String'
    case 'boolean':
      return 'Bool'
    case 'integer':
      return 'Int'
    case 'number':
      return 'Double'
    case 'json':
      return 'JSONValue'
    case 'opaque':
      return 'JSONObject'
    // Any map, as the JSON object it is: a Swift dictionary's String keys compare by canonical equivalence, so it would
    // merge two keys the protocol keeps apart (a precomposed `é` and `e` with a combining accent).
    case 'map':
      return 'JSONObject'
    case 'array':
      return `[${swiftType(type.items)}]`
    case 'named':
      return typeName(type.name)
    default:
      throw new Error(`Swift has no spelling for a ${type.kind}`)
  }
}

/** The value a field's initializer parameter defaults to, if any. */
function defaulted(type, field) {
  if (field.name === 'protocolVersion') return 'Contract.protocolVersion'
  if (type.name === 'Extraction' && field.name === 'schema') return 'Contract.defaultSchema'
  if (field.required && field.type.kind === 'array') return '[]'
  if (!field.required) return 'nil'
  return undefined
}

/**
 * A field as Swift holds it: required, its type; absent, optional; absent or null (a nullable field that may be
 * absent), a double optional, nil when absent and `.some(nil)` when null, so each is written back as it was read.
 */
function spelled(field) {
  const type = swiftType(field.type)
  if (field.required && field.type.nullable) return `${type}?`
  else if (field.required) return type
  else if (field.type.nullable) return `${type}??`
  else return `${type}?`
}

/** A record's field's decoding lines. */
function decoding(field, member) {
  const type = swiftType(field.type)
  const key = JSON.stringify(field.name)
  const target = `self.${declared(member)}`
  if (!field.required && field.type.nullable) {
    return [
      `        if !container.contains(${key}) {`,
      `            ${target} = nil`,
      `        } else if try container.decodeNil(forKey: ${key}) {`,
      `            ${target} = .some(nil)`,
      '        } else {',
      `            ${target} = try container.decode(${type}.self, forKey: ${key})`,
      '        }',
    ]
  }
  if (!field.required || field.type.nullable) return [`        ${target} = try container.decodeIfPresent(${type}.self, forKey: ${key})`]
  return [`        ${target} = try container.decode(${type}.self, forKey: ${key})`]
}

/** A record's field's encoding lines. */
function encoding(field, member) {
  const key = JSON.stringify(field.name)
  const source = `self.${declared(member)}`
  const nullable = [
    '            if let value {',
    `                try container.encode(value, forKey: ${key})`,
    '            } else {',
    `                try container.encodeNil(forKey: ${key})`,
    '            }',
  ]
  if (!field.required && field.type.nullable) return [`        if let value = ${source} {`, ...nullable, '        }']
  if (!field.required) return [`        try container.encodeIfPresent(${source}, forKey: ${key})`]
  if (field.type.nullable) return ['        do {', `            let value = ${source}`, ...nullable, '        }']
  return [`        try container.encode(${source}, forKey: ${key})`]
}

/** A field's documentation: the schema's, or its name's, with whether it is required. */
const fieldDocs = field => `${field.description ?? `The \`${field.name}\` field.`}${field.required ? ' Required.' : ''}`

/** A named record: a `Codable` struct, its unknown fields kept, with an initializer of every field. */
function record(type, indent) {
  const name = typeName(type.name)
  const fields = type.fields.map(field => ({field, member: memberName(field.name)}))
  for (const {member} of fields) {
    if (member === 'unknownFields') throw new Error(`${type.name} has a field Swift would name unknownFields, which the SDK keeps`)
  }
  const inner = `${indent}    `
  const body = `${indent}`
  const parameters = fields.map(({field, member}) => {
    const fallback = defaulted(type, field)
    return `${declared(member)}: ${spelled(field)}${fallback === undefined ? '' : ` = ${fallback}`}`
  })
  const signature = `${inner}public init(${parameters.join(', ')}) {`
  const wrapped =
    signature.length <= 120
      ? [signature]
      : [
          `${inner}public init(`,
          ...parameters.map((parameter, index) => `${inner}    ${parameter}${index < parameters.length - 1 ? ',' : ''}`),
          `${inner}) {`,
        ]
  return [
    ...documentation(type.description ?? `The ${name} record.`, indent),
    `${indent}public struct ${name}: Codable, Hashable, Sendable {`,
    ...fields.flatMap(({field, member}) => [
      ...documentation(fieldDocs(field), inner),
      `${inner}public var ${declared(member)}: ${spelled(field)}`,
      '',
    ]),
    ...documentation("Fields this release doesn't know, kept so that what is read is written back unchanged.", inner),
    `${inner}public var unknownFields = JSONObject()`,
    '',
    ...documentation(`${/^[AEIOU]/u.test(name) ? 'An' : 'A'} \`${name}\` of these fields.`, inner),
    ...wrapped,
    ...fields.map(({member}) => `${inner}    self.${declared(member)} = ${declared(member)}`),
    `${inner}}`,
    '',
    `${inner}public init(from decoder: any Decoder) throws {`,
    `${inner}    let container = try decoder.container(keyedBy: AnyCodingKey.self)`,
    ...fields.flatMap(({field, member}) => decoding(field, member).map(line => `${body}${line}`)),
    `${inner}    for key in container.allKeys where !Self.fieldNames.contains(key.stringValue) {`,
    `${inner}        unknownFields[key.stringValue] = try container.decode(JSONValue.self, forKey: key)`,
    `${inner}    }`,
    `${inner}}`,
    '',
    `${inner}public func encode(to encoder: any Encoder) throws {`,
    `${inner}    var container = encoder.container(keyedBy: AnyCodingKey.self)`,
    ...fields.flatMap(({field, member}) => encoding(field, member).map(line => `${body}${line}`)),
    `${inner}    for (name, value) in unknownFields where !Self.fieldNames.contains(name) {`,
    `${inner}        try container.encode(value, forKey: AnyCodingKey(name))`,
    `${inner}    }`,
    `${inner}}`,
    '',
    ...fieldNames(
      fields.map(({field}) => JSON.stringify(field.name)),
      inner,
    ),
    `${indent}}`,
  ]
}

/** The set of a record's fields' names, on one line when it fits, else one name a line. */
function fieldNames(names, indent) {
  const one = `${indent}private static let fieldNames: Set<String> = [${names.join(', ')}]`
  if (one.length <= 120) return [one]
  return [`${indent}private static let fieldNames: Set<String> = [`, ...names.map(name => `${indent}    ${name},`), `${indent}]`]
}

/** A named enum: an extensible string type, each of the schema's values a constant, any other value held too. */
function enumeration(type, indent) {
  const name = typeName(type.name)
  const inner = `${indent}    `
  return [
    ...documentation(type.description ?? `The values of ${name}.`, indent),
    `${indent}public struct ${name}: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral {`,
    ...documentation('The value, as the protocol writes it.', inner),
    `${inner}public var rawValue: String`,
    '',
    `${inner}public init(rawValue: String) {`,
    `${inner}    self.rawValue = rawValue`,
    `${inner}}`,
    '',
    `${inner}public init(stringLiteral value: String) {`,
    `${inner}    rawValue = value`,
    `${inner}}`,
    ...type.values.flatMap(value => [
      '',
      ...documentation(`\`${value}\`.`, inner),
      `${inner}public static let ${declared(memberName(value))} = ${name}(rawValue: ${JSON.stringify(value)})`,
    ]),
    `${indent}}`,
  ]
}

/** A named type's declaration. */
const declaration = (type, indent) => (type.kind === 'enum' ? enumeration(type, indent) : record(type, indent))

/** A domain kind's factory: the item of that kind, its `data` the record. */
function factory({collection, kind, data}, indent) {
  const entity = collection === 'entities'
  const item = entity ? 'Entity' : 'Relationship'
  const parameters = [
    ...(entity ? ['id: String', 'label: String'] : ['id: String', 'from: String', 'to: String']),
    `data: ${typeName(data)}`,
  ]
  const ends = entity ? 'label: label' : 'from: from, to: to'
  const signature = `${indent}public static func ${declared(memberName(kind))}(${parameters.join(', ')}) throws -> ${item} {`
  const wrapped =
    signature.length <= 120
      ? [signature]
      : [
          `${indent}public static func ${declared(memberName(kind))}(`,
          ...parameters.map((parameter, index) => `${indent}    ${parameter}${index < parameters.length - 1 ? ',' : ''}`),
          `${indent}) throws -> ${item} {`,
        ]
  const body = `${indent}    ${item}(id: id, kind: ${JSON.stringify(kind)}, ${ends}, data: try JSONValue(encoding: data).objectValue)`
  return [
    ...documentation(`A \`${kind}\` ${entity ? 'entity' : 'relationship'}, its \`data\` the record given.`, indent),
    ...documentation(`- Throws: \`EncodingError\` when \`data\` holds a number JSON can't hold.`, indent),
    ...wrapped,
    ...(body.length <= 120
      ? [body]
      : [
          `${indent}    ${item}(`,
          `${indent}        id: id,`,
          `${indent}        kind: ${JSON.stringify(kind)},`,
          ...ends.split(', ').map(end => `${indent}        ${end},`),
          `${indent}        data: try JSONValue(encoding: data).objectValue`,
          `${indent}    )`,
        ]),
    `${indent}}`,
  ]
}

/** A model whose data records say which kinds hold them, when the schema doesn't describe them itself. */
function documented(model, kinds) {
  const holders = new Map(kinds.map(({collection, kinds: names, data}) => [data, {collection, names}]))
  return [...model.types.values()].map(type => {
    const holder = holders.get(type.name)
    if (type.description || !holder) return type
    const item = holder.collection === 'entities' ? 'an entity' : 'a relationship'
    const named = holder.names.map(kind => `\`${kind}\``).join(', ')
    return {...type, description: `What ${item}'s \`data\` holds when its kind is ${named}.`}
  })
}

/** The file of one domain schema: a caseless enum holding its kinds' records and factories. */
function domainFile({document, model, kinds}) {
  const name = typeName(document.replace(/\/v0\.json$/u, ''))
  const factories = kinds.flatMap(({collection, kinds: names, data}) => names.map(kind => ({collection, kind, data})))
  return [
    `// ${generatedHeader}`,
    '',
    ...documentation(`\`${document.replace(/\.json$/u, '')}\`'s kinds, what their \`data\` holds, and a factory per kind.`, ''),
    `public enum ${name} {`,
    ...documented(model, kinds).flatMap((type, index) => [...(index ? [''] : []), ...declaration(type, '    ')]),
    ...factories.flatMap(entry => ['', ...factory(entry, '    ')]),
    '}',
    '',
  ]
}

/** The protocol's types in one file, and a file per domain schema that refines kinds. */
export function swiftTypes(protocol, domains) {
  const named = [...protocol.types.values()]
  return {
    [`${swiftGenerated}/Protocol.swift`]: [
      `// ${generatedHeader}`,
      '',
      ...named.flatMap((type, index) => [...(index ? [''] : []), ...declaration(type, '')]),
      '',
    ],
    ...Object.fromEntries(
      domains.map(domain => [
        `${swiftGenerated}/Domains/${typeName(domain.document.replace(/\/v0\.json$/u, ''))}.swift`,
        domainFile(domain),
      ]),
    ),
  }
}
