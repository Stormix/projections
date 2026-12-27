// The Elixir SDK's protocol and domain types (packages/extractors/sdk-elixir/lib/projections/schema and …/domains),
// from the intermediate model: each record a struct whose fields are the schema's in snake_case, declared with
// `use Projections.Record`, which decodes a JSON object leniently (a field this SDK doesn't know is kept in `extra`) and
// encodes it back as it was read; each enum a module naming its values, which stay strings. Per domain schema, a module
// holds its kinds' records and a constructor per kind (`Projections.Domains.Database.column(id, label, data)`). The
// codecs are behaviour, hand-written in Projections.Record; these files are only data: each field's names and shape.
import {header, pascal, snake} from '../contract.mjs'
import {ELIXIR_LINE, elixirRoot, elixirString, escaped, heredoc, listItem, wrapped} from './elixir.mjs'

const generatedHeader = header.replace('contract.json', 'contract.json and the published schemas')

/** The field names a struct can't have: the ones `Projections.Record` gives every record, and Elixir's literals. */
const reserved = new Set(['extra', '__struct__', 'nil', 'true', 'false'])

/** `name` (`labelFormat`, `foreign-key`) as an Elixir atom or function name: snake_case. */
export function fieldName(name) {
  const atom = snake(name)
  if (!/^[a-z][a-z0-9_]*$/u.test(atom)) throw new Error(`${name} can't be an Elixir field's name`)
  if (reserved.has(atom)) throw new Error(`${name} would be the Elixir field ${atom}, which a record can't have`)
  return atom
}

/** A named type's module, in its namespace. */
const moduleOf = (space, name) => `${space}.${name}`

/** How `Projections.Record` reads and writes a field: a record's module, a list or map of one, or a value as it is. */
function codec(type, space, records) {
  switch (type.kind) {
    case 'named':
      return records.has(type.name) ? moduleOf(space, type.name) : ':value'
    case 'array': {
      const items = codec(type.items, space, records)
      return `{:list, ${items}}`
    }
    case 'map': {
      const values = codec(type.values, space, records)
      return values === ':value' ? ':value' : `{:map, ${values}}`
    }
    case 'string':
    case 'boolean':
    case 'integer':
    case 'number':
    case 'json':
    case 'opaque':
    case 'enum':
      return ':value'
    default:
      throw new Error(`Elixir has no codec for a ${type.kind}`)
  }
}

/** A field's typespec. */
function typespec(type, space) {
  switch (type.kind) {
    case 'string':
      return 'String.t()'
    case 'boolean':
      return 'boolean()'
    case 'integer':
      return 'integer()'
    case 'number':
      return 'number()'
    case 'json':
      return 'term()'
    case 'opaque':
      return 'map()'
    // A typespec can't hold a string: an enum's value is one, its values documented.
    case 'enum':
      return 'String.t()'
    case 'array':
      return `[${typespec(type.items, space)}]`
    case 'map':
      return `%{optional(String.t()) => ${typespec(type.values, space)}}`
    case 'named':
      return `${moduleOf(space, type.name)}.t()`
    default:
      throw new Error(`Elixir has no typespec for a ${type.kind}`)
  }
}

/**
 * A comma-separated sequence of `items` inside `open` … `close` after `lead` at `indent`, on one line when it fits,
 * else one item per line, as `mix format` writes a list or tuple.
 */
function sequence(lead, open, items, close, indent, end = '') {
  const line = `${indent}${lead}${open}${items.join(', ')}${close}${end}`
  if (line.length <= ELIXIR_LINE) return [line]
  return [
    `${indent}${lead}${open}`,
    ...items.map((item, index) => `${indent}  ${item}${index < items.length - 1 ? ',' : ''}`),
    `${indent}${close}${end}`,
  ]
}

/** A field's entry in `use Projections.Record`'s list: its atom, its JSON name and its codec, broken as `mix format` breaks it. */
function fieldEntry(field, space, records, indent, last) {
  const parts = [`:${fieldName(field.name)}`, elixirString(field.name), codec(field.type, space, records)]
  return sequence('', '{', parts, '}', indent, last ? '' : ',')
}

/** The module's documentation: its description, then its fields, each a list item. */
function moduledoc(type, indent) {
  const description = type.description ?? `The \`${type.name}\` record.`
  const fields = type.fields.map(field => {
    const said = field.description ?? `The \`${field.name}\` field.`
    const text = `\`:${fieldName(field.name)}\` (\`"${field.name}"\`${field.required ? ', required' : ''}): ${said}`
    return listItem(escaped(text), indent)
  })
  return [
    `${indent}@moduledoc """`,
    ...wrapped(escaped(description), indent),
    '',
    `${indent}## Fields`,
    '',
    ...fields.flat(),
    `${indent}"""`,
  ]
}

/** A `@type t` of a record's struct, as `mix format` writes a long one. */
function structType(type, space, indent) {
  const fields = [
    ...type.fields.map(field => `${fieldName(field.name)}: ${typespec(field.type, space)} | nil`),
    'extra: %{optional(String.t()) => term()}',
  ]
  return [
    `${indent}@type t :: %__MODULE__{`,
    ...fields.flatMap((field, index) => {
      const end = index < fields.length - 1 ? ',' : ''
      const line = `${indent}        ${field}${end}`
      if (line.length <= ELIXIR_LINE) return [line]
      const [name, ...rest] = field.split(': ')
      return [`${indent}        ${name}:`, `${indent}          ${rest.join(': ')}${end}`]
    }),
    `${indent}      }`,
  ]
}

/** A record's module body. */
function record(type, space, records, indent) {
  const required = type.fields.filter(field => field.required).map(field => `:${fieldName(field.name)}`)
  return [
    ...moduledoc(type, indent),
    '',
    `${indent}use Projections.Record,`,
    `${indent}  fields: [`,
    ...type.fields.flatMap((field, index) => fieldEntry(field, space, records, `${indent}    `, index === type.fields.length - 1)),
    `${indent}  ]${required.length ? ',' : ''}`,
    ...(required.length ? sequence('required: ', '[', required, ']', `${indent}  `) : []),
    '',
    ...structType(type, space, indent),
  ]
}

/** An enum's module body: its values, as the strings they are. */
function enumeration(type, indent) {
  const values = type.values.map(value => elixirString(value))
  const description = type.description ?? `The values of \`${type.name}\`.`
  return [
    ...heredoc('@moduledoc', `${description}\n\nOne of ${type.values.map(value => `\`${JSON.stringify(value)}\``).join(', ')}.`, indent),
    '',
    `${indent}@type t :: String.t()`,
    '',
    ...heredoc('@doc', 'Each value, as the string it is.', indent),
    `${indent}@spec values() :: [t()]`,
    ...sequence('def values, do: ', '[', values, ']', indent),
  ]
}

/**
 * A named type's module at `indent`, in the namespace `space`: named in full at the top level, and by its own name inside
 * its domain's module, which then refers to it by that name.
 */
function declaration(type, space, records, indent) {
  const body = type.kind === 'enum' ? enumeration(type, `${indent}  `) : record(type, space, records, `${indent}  `)
  return [`${indent}defmodule ${indent ? type.name : moduleOf(space, type.name)} do`, ...body, `${indent}end`]
}

/** The names of a model's records, which a field holding one decodes through. */
const recordNames = model => new Set([...model.types.values()].filter(type => type.kind === 'record').map(type => type.name))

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

/** A call's or a spec's head, `name(arguments)` then `end`, broken one argument a line as `mix format` breaks a long one. */
function call(lead, name, items, end, indent) {
  const line = `${indent}${lead}${name}(${items.join(', ')})${end}`
  if (line.length <= ELIXIR_LINE) return [line]
  return [
    `${indent}${lead}${name}(`,
    ...items.map((item, index) => `${indent}        ${item}${index < items.length - 1 ? ',' : ''}`),
    `${indent}      )${end}`,
  ]
}

/**
 * A domain kind's constructor: the item of that kind, its `data` the record given, which its domain's module names by
 * its own name.
 */
function constructor({collection, kind, data}) {
  const entity = collection === 'entities'
  const name = fieldName(kind)
  const parameters = entity ? ['id', 'label'] : ['id', 'from', 'to']
  const item = entity ? 'Projections.Schema.Entity' : 'Projections.Schema.Relationship'
  const builder = entity ? 'entity' : 'relationship'
  const spec = call('@spec ', name, [...parameters.map(() => 'String.t()'), `${data}.t()`], ' ::', '  ')
  return [
    '',
    ...heredoc(
      '@doc',
      `${/^[aeiou]/u.test(kind) ? 'An' : 'A'} \`${kind}\` ${entity ? 'entity' : 'relationship'}, its \`data\` the record given.`,
      '  ',
    ),
    ...spec,
    `          ${item}.t()`,
    `  def ${name}(${[...parameters, `%${data}{} = data`].join(', ')}),`,
    `    do: Projections.Domains.${builder}(${[elixirString(kind), ...parameters, 'data'].join(', ')})`,
  ]
}

/** The file of one domain schema: a module holding its kinds' records and constructors. */
function domainFile({document, model, kinds}) {
  const name = pascal(document.replace(/\/v0\.json$/u, ''))
  const space = `Projections.Domains.${name}`
  const records = recordNames(model)
  const constructors = kinds.flatMap(({collection, kinds: names, data}) => names.map(kind => ({collection, kind, data})))
  return [
    `# ${generatedHeader}`,
    `defmodule ${space} do`,
    ...heredoc(
      '@moduledoc',
      `\`${document.replace(/\.json$/u, '')}\`'s kinds, what their \`data\` holds, and a constructor per kind.`,
      '  ',
    ),
    ...documented(model, kinds).flatMap(type => ['', ...declaration(type, space, records, '  ')]),
    ...constructors.flatMap(entry => constructor(entry)),
    'end',
    '',
  ]
}

/** A file per protocol type, and a file per domain schema that refines kinds. */
export function elixirTypes(protocol, domains) {
  const space = 'Projections.Schema'
  const records = recordNames(protocol)
  return {
    ...Object.fromEntries(
      [...protocol.types.values()].map(type => [
        `${elixirRoot}/schema/${snake(type.name)}.ex`,
        [`# ${generatedHeader}`, ...declaration(type, space, records, ''), ''],
      ]),
    ),
    ...Object.fromEntries(
      domains.map(domain => [`${elixirRoot}/domains/${snake(domain.document.replace(/\/v0\.json$/u, ''))}.ex`, domainFile(domain)]),
    ),
  }
}
