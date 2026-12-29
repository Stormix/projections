// The Ruby SDK's protocol and domain types (packages/extractors/sdk-ruby/lib/githubnext/projections/schema.rb and
// domains/), from the intermediate model: each record a class over a JSON object (`Record`), declaring its fields with
// `field`, which gives each a reader and a writer in Ruby's case, so decoding is lenient and exact: a field this SDK
// doesn't know is kept, and a document is written back as it was read. A field typed by an enum is a string, with the
// enum's values as a module's constants. Per domain schema, a module holds its kinds' records and a factory per kind
// (`Domains::Database.column(id, label, data)`). Ruby 3.3, as the gem requires.
import {header, pascal, screaming, snake} from '../contract.mjs'
import {rubyClosing, rubyOpening, rubyRoot} from './ruby.mjs'
import {rubyComment, rubyString} from './ruby-text.mjs'

const generatedHeader = header.replace('contract.json', 'contract.json and the published schemas')

/**
 * Ruby's keywords, and the methods every object and module already has, which a field's reader or a kind's factory
 * would replace: such a name takes `_` after it (`class_`).
 */
const reserved = new Set(
  [
    'BEGIN END alias and begin break case class def defined do else elsif end ensure false for if in module next nil not',
    'or redo rescue retry return self super then true undef unless until when while yield __method__ __FILE__ __LINE__',
    'class clone display dup enum_for extend freeze frozen hash inspect instance_of instance_variables is_a itself',
    'kind_of method methods object_id public_send respond_to send singleton_class tap then to_enum to_s to_h to_json',
    'name include module_function private public protected constants attr ancestors instance_method define_method',
    'fields field from_h initialize',
  ]
    .join(' ')
    .split(' '),
)

/** `name` (`labelFormat`, `foreign-key`) as a Ruby method: snake_case, with `_` after a reserved word (`class_`). */
export function methodName(name) {
  const method = snake(name)
  if (!/^[a-z][a-z0-9_]*$/u.test(method)) throw new Error(`${name} can't be a Ruby method's name`)
  if (reserved.has(method)) return `${method}_`
  return method
}

/** How a field's type is declared to `Record.field`: a scalar's symbol, a record's name, an array's items in brackets. */
function spelled(type, enums) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return ':string'
    case 'boolean':
    case 'integer':
    case 'number':
    case 'json':
      return `:${type.kind}`
    case 'opaque':
    case 'map':
      return ':object'
    case 'array':
      if (type.items.kind === 'array') throw new Error('Ruby has no spelling for an array of arrays')
      return `[${spelled(type.items, enums)}]`
    case 'named':
      return enums.has(type.name) ? ':string' : `:${type.name}`
    default:
      throw new Error(`Ruby has no spelling for a ${type.kind}`)
  }
}

/** A record's field: its documentation and its declaration. */
function field(type, entry, enums, indent) {
  const method = methodName(entry.name)
  const described = `${entry.description ?? `The \`${entry.name}\` field.`}${entry.required ? ' Required.' : ''}`
  const required = entry.required ? ', required: true' : ''
  return [
    ...rubyComment(described, indent),
    `${indent}field :${method}, ${rubyString(entry.name)}, ${spelled(entry.type, enums)}${required}`,
  ]
}

/** A named record: a class over a JSON object, its fields declared. */
function record(type, indent, enums) {
  return [
    ...rubyComment(type.description ?? `The ${type.name} record.`, indent),
    `${indent}class ${type.name} < Record`,
    ...type.fields.flatMap((entry, index) => [...(index ? [''] : []), ...field(type, entry, enums, `${indent}  `)]),
    `${indent}end`,
  ]
}

/** A named enum: the values a string field takes, as a module's constants, and every one of them. */
function enumeration(type, indent) {
  const names = type.values.map(value => {
    const name = screaming(value)
    if (!/^[A-Z][A-Z0-9_]*$/u.test(name)) throw new Error(`${type.name}'s value ${value} can't be a Ruby constant's name`)
    return name
  })
  return [
    ...rubyComment(type.description ?? `The values of ${type.name}.`, indent),
    `${indent}module ${type.name}`,
    ...type.values.flatMap((value, index) => [
      ...rubyComment(`\`${value}\`.`, `${indent}  `),
      `${indent}  ${names[index]} = ${rubyString(value)}`,
    ]),
    ...rubyComment("Every value, in the schema's order.", `${indent}  `),
    `${indent}  VALUES = [${names.join(', ')}].freeze`,
    `${indent}end`,
  ]
}

/** A named type's declaration. */
const declaration = (type, indent, enums) => (type.kind === 'enum' ? enumeration(type, indent) : record(type, indent, enums))

/** Each named type of `types`, a blank line between each. */
const declarations = (types, indent, enums) => types.flatMap((type, index) => [...(index ? [''] : []), ...declaration(type, indent, enums)])

/** The names of a model's enums, which fields hold as strings. */
const enumsOf = model => new Set([...model.types.values()].filter(type => type.kind === 'enum').map(type => type.name))

/** A domain kind's factory: the item of that kind, its `data` the record. */
function factory({collection, kind, data}, indent) {
  const entity = collection === 'entities'
  const parameters = entity ? 'id, label, data' : 'id, from, to, data'
  const item = entity ? 'Schema::Entity' : 'Schema::Relationship'
  const ends = entity ? 'label:' : 'from:, to:'
  return [
    ...rubyComment(
      `${/^[aeiou]/u.test(kind) ? 'An' : 'A'} \`${kind}\` ${entity ? 'entity' : 'relationship'}, its \`data\` the ${data} given.`,
      indent,
    ),
    `${indent}def self.${methodName(kind)}(${parameters}) = ${item}.new(id:, kind: ${rubyString(kind)}, ${ends}, data:)`,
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

/** A domain schema's module name: `database/v0.json` is `Database`. */
const domainName = document => pascal(document.replace(/\/v0\.json$/u, ''))

/** The file of one domain schema: a module holding its kinds' records and factories. */
function domainFile({document, model, kinds}) {
  const factories = kinds.flatMap(({collection, kinds: names, data}) => names.map(kind => ({collection, kind, data})))
  return [
    ...rubyOpening(generatedHeader),
    '    module Domains',
    ...rubyComment(`\`${document.replace(/\.json$/u, '')}\`'s kinds, what their \`data\` holds, and a factory per kind.`, '      '),
    `      module ${domainName(document)}`,
    ...declarations(documented(model, kinds), '        ', enumsOf(model)),
    ...factories.flatMap(entry => ['', ...factory(entry, '        ')]),
    '      end',
    '    end',
    ...rubyClosing,
  ]
}

/** The protocol's types in one file, and a file per domain schema that refines kinds, with one requiring them all. */
export function rubyTypes(protocol, domains) {
  const files = domains.map(domain => [`${rubyRoot}/domains/${snake(domainName(domain.document))}.rb`, domainFile(domain)])
  return {
    [`${rubyRoot}/schema.rb`]: [
      ...rubyOpening(generatedHeader),
      ...rubyComment(
        "The protocol's messages, each a record over the JSON object it reads and writes: the request and an extraction (`Request`, `Extraction`, `Entity`, ...).",
        '    ',
      ),
      '    module Schema',
      ...declarations([...protocol.types.values()], '      ', enumsOf(protocol)),
      '    end',
      ...rubyClosing,
    ],
    ...Object.fromEntries(files),
    [`${rubyRoot}/domains.rb`]: [
      ...rubyOpening(generatedHeader).slice(0, 4),
      ...files.map(([path]) => `require_relative ${rubyString(path.slice(`${rubyRoot}/`.length).replace(/\.rb$/u, ''))}`),
      '',
    ],
  }
}
