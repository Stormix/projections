// The PHP SDK's protocol and domain types (packages/extractors/sdk-php/src/Schema and …/Domains), from the intermediate
// model: each record a final readonly class whose constructor takes its fields by name, read from decoded JSON by
// `fromJson` (leniently: a field it doesn't know is ignored, and one it can't read as its type is absent) and written
// by `jsonSerialize` (its fields that are set); each named enum a string-backed enum. A field typed by an enum the
// schema doesn't name is a string, its values in its documentation. Per domain schema, a class with a factory per kind
// (`Database::column($id, $label, $data)`) and its kinds' records in a namespace of their own. PHP 8.3, as the SDK
// targets.
import {header, pascal} from '../contract.mjs'
import {phpFile, phpNamespace, phpRoot} from './php.mjs'
import {phpdoc, phpString} from './php-docs.mjs'

const schemaNamespace = `${phpNamespace}\\Schema`
const domainsNamespace = `${phpNamespace}\\Domains`
const generatedHeader = header.replace('contract.json', 'contract.json and the published schemas')

/** The constructor parameter an open record keeps the fields its schema doesn't name in. */
const additional = 'additionalProperties'

/** `name` (`labelFormat`, `foreign-key`) as a PHP method or case name's words: camelCase. */
export function camelName(name) {
  const camel = pascal(name).replace(/^./u, first => first.toLowerCase())
  if (!/^[a-z][A-Za-z0-9]*$/u.test(camel)) throw new Error(`${name} can't be a PHP method's name`)
  return camel
}

/** A field's name as a PHP property: the JSON name, which must be one. */
function propertyName(type, field) {
  if (!/^[A-Z_a-z]\w*$/u.test(field.name)) throw new Error(`${type.name}.${field.name} can't be a PHP property's name`)
  if (field.name === additional) throw new Error(`${type.name}.${field.name} is the name an open record keeps its other fields in`)
  return field.name
}

/** Whether `type` is a named enum of `enums`. */
const isEnum = (type, enums) => type.kind === 'named' && enums.has(type.name)

/** The PHP type a property declares for `type`, without its nullability. */
function phpType(type) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return 'string'
    case 'boolean':
      return 'bool'
    case 'integer':
      return 'int'
    case 'number':
      return 'float'
    case 'json':
      return 'mixed'
    case 'opaque':
    case 'map':
      return 'array|object'
    case 'array':
      return 'array'
    case 'named':
      return type.name
    default:
      throw new Error(`PHP has no type for a ${type.kind}`)
  }
}

/** The type PHPDoc gives `type`: a list's items, an inline enum's values, an object's fields. */
function docType(type) {
  switch (type.kind) {
    case 'enum':
      return type.values.map(phpString).join('|')
    case 'opaque':
    case 'map':
      return 'array<string, mixed>|object'
    case 'array':
      return `list<${docType(type.items)}>`
    default:
      return phpType(type)
  }
}

/**
 * The defaults a record's required fields have, so a constructor leaves them out: an extraction's protocol version and
 * schema are the contract's unless it names another.
 */
const defaults = {
  Extraction: {protocolVersion: 'Contract::PROTOCOL_VERSION', schema: 'Contract::DEFAULT_SCHEMA'},
}

/** A field's default, when its record gives it one. */
const defaultFor = (type, field) => defaults[type.name]?.[field.name]

/** Whether PHPDoc says more of `type` than PHP declares: a list's items, an inline enum's values, an object's fields. */
const documents = type => ['enum', 'opaque', 'map', 'array'].includes(type.kind)

/** Whether a field is optional in its constructor: any but a required one other than a list or one with a default. */
const optional = field => !field.required || field.type.kind === 'array' || field.type.nullable || Boolean(field.default)

/** A property's declared type: nullable when it is optional, a list or JSON aside. */
function declared(field) {
  const spelled = phpType(field.type)
  if (spelled === 'mixed' || !optional(field) || (field.required && (field.type.kind === 'array' || field.default))) return spelled
  else if (spelled.includes('|')) return `${spelled}|null`
  else return `?${spelled}`
}

/** A constructor parameter's default: its record's, an empty list for a required one, null for an optional one. */
function defaultOf(field) {
  if (field.default) return ` = ${field.default}`
  else if (field.required && field.type.kind === 'array') return ' = []'
  else if (optional(field)) return ' = null'
  else return ''
}

/** The expression that reads `type` from `raw`, a decoded JSON value, or null when it can't. */
function reader(type, raw, enums) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return `Json::string(${raw})`
    case 'boolean':
      return `Json::bool(${raw})`
    case 'integer':
      return `Json::int(${raw})`
    case 'number':
      return `Json::float(${raw})`
    case 'json':
      return raw
    case 'opaque':
    case 'map':
      return `Json::object(${raw})`
    case 'array':
      return `Json::list(${raw}, ${itemReader(type.items, enums)})`
    case 'named':
      return enums.has(type.name) ? `Json::enum(${raw}, ${type.name}::class)` : `Json::record(${raw}, ${type.name}::fromJson(...))`
    default:
      throw new Error(`PHP has no reader for a ${type.kind}`)
  }
}

/** The callable that reads a list's item, or null when it can't: an item that isn't one is left out. */
function itemReader(type, enums) {
  const scalars = {string: 'string', enum: 'string', boolean: 'bool', integer: 'int', number: 'float'}
  if (scalars[type.kind]) return `Json::${scalars[type.kind]}(...)`
  if (type.kind === 'named' && !enums.has(type.name)) return `${type.name}::fromJson(...)`
  if (type.kind === 'array') throw new Error('PHP has no reader for a list of lists')
  return `static fn (mixed $item): mixed => ${reader(type, '$item', enums)}`
}

/** What a required field a decoded object lacks is: its type's zero value. */
function zero(type, enums) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return "''"
    case 'boolean':
      return 'false'
    case 'integer':
      return '0'
    case 'number':
      return '0.0'
    case 'opaque':
    case 'map':
      return 'new \\stdClass()'
    case 'array':
      return '[]'
    case 'named':
      return isEnum(type, enums) ? `${type.name}::cases()[0]` : `${type.name}::fromJson(null)`
    default:
      return 'null'
  }
}

/** A field's argument to the constructor in `fromJson`. */
function argument(field, enums) {
  const read = reader(field.type, `$fields[${phpString(field.name)}] ?? null`, enums)
  const fallback = field.required && field.type.kind !== 'json' ? ` ?? ${field.default ?? zero(field.type, enums)}` : ''
  return `${field.name}: ${read}${fallback},`
}

/** A field's value as `jsonSerialize` writes it: an object's fields as an object, even when there are none. */
function written(field) {
  const value = `$this->${field.name}`
  return field.type.kind === 'map' || field.type.kind === 'opaque' ? `Json::asObject(${value})` : value
}

/** A field's description, saying it is required. */
const described = field => `${field.description ?? `The \`${field.name}\` field.`}${field.required ? ' Required.' : ''}`

/** A named record: a final readonly class, its constructor taking every field by name. */
function record(type, enums) {
  const open = type.open && type.fields.length > 0
  const fields = type.fields.map(field => ({...field, property: propertyName(type, field), default: defaultFor(type, field)}))
  const ordered = [...fields.filter(field => !optional(field)), ...fields.filter(field => optional(field))]
  const parameters = ordered.map(field => {
    const spelled = declared(field)
    const nullable = spelled.startsWith('?') || spelled.endsWith('|null')
    return [
      // A type PHP declares in full needs no `@var`.
      ...phpdoc(described(field), '        ', documents(field.type) ? [`@var ${docType(field.type)}${nullable ? '|null' : ''}`] : []),
      `        public ${spelled} $${field.property}${defaultOf(field)},`,
    ]
  })
  if (open) {
    parameters.push([
      ...phpdoc("The fields the schema doesn't name, which this record keeps.", '        ', ['@var array<string, mixed>']),
      `        public array $${additional} = [],`,
    ])
  }
  const known = fields.map(field => phpString(field.name)).join(', ')
  return [
    ...phpdoc(type.description ?? `The ${type.name} record.`, ''),
    `final readonly class ${type.name} implements \\JsonSerializable`,
    '{',
    `    public function __construct(`,
    ...parameters.flat(),
    '    ) {}',
    '',
    ...phpdoc(
      `The ${type.name} decoded JSON holds (\`json_decode\`'s object, or an array), read leniently: a field it doesn't name is ${
        open ? 'kept' : 'ignored'
      }, one it can't read as its type is absent, and a required one it lacks is its type's zero value.`,
      '    ',
    ),
    '    public static function fromJson(mixed $json): self',
    '    {',
    '        $fields = Json::fields($json);',
    '',
    '        return new self(',
    ...fields.map(field => `            ${argument(field, enums)}`),
    ...(open ? [`            ${additional}: Json::others($fields, [${known}]),`] : []),
    '        );',
    '    }',
    '',
    ...phpdoc(`This ${type.name} as JSON: its fields that are set${open ? ", then those the schema doesn't name" : ''}.`, '    '),
    '    public function jsonSerialize(): object',
    '    {',
    `        return Json::set([`,
    ...fields.map(field => `            ${phpString(field.name)} => ${written(field)},`),
    `        ]${open ? `, $this->${additional}` : ''});`,
    '    }',
    '}',
  ]
}

/** A named enum's case name for `value` (`working-tree` is `WorkingTree`). */
function caseName(type, value) {
  const name = pascal(value)
  if (!/^[A-Z][A-Za-z0-9]*$/u.test(name)) throw new Error(`${type.name}'s value ${value} can't be a PHP case's name`)
  return name
}

/** A named enum: a string-backed enum, a case per value. */
function enumeration(type) {
  return [
    ...phpdoc(type.description ?? `The values of ${type.name}.`, ''),
    `enum ${type.name}: string`,
    '{',
    ...type.values.flatMap((value, index) => [
      ...(index ? [''] : []),
      ...phpdoc(`\`${value}\`.`, '    '),
      `    case ${caseName(type, value)} = ${phpString(value)};`,
    ]),
    '}',
  ]
}

/** Each `use` a generated file may need, and what in its body uses it. */
const imports = [
  [`${phpNamespace}\\Json`, /\bJson::/u],
  [`${schemaNamespace}\\Entity`, /\bnew Entity\(/u],
  [`${schemaNamespace}\\Relationship`, /\bnew Relationship\(/u],
]

/** A generated file in `space` declaring `body`, with the `use`s its body needs. */
function generatedFile(space, body, extra = []) {
  const text = body.join('\n')
  const used = [...imports.filter(([, uses]) => uses.test(text)).map(([name]) => name), ...extra]
    .filter(name => name.slice(0, name.lastIndexOf('\\')) !== space)
    .toSorted()
    .map(name => `use ${name};`)
  return phpFile(space, [...used, ...(used.length ? [''] : []), ...body], generatedHeader)
}

/** A named type's file. */
const typeFile = (space, type, enums) =>
  generatedFile(
    space,
    type.kind === 'enum' ? enumeration(type) : record(type, enums),
    defaults[type.name] ? [`${phpNamespace}\\Contract`] : [],
  )

/** A domain kind's factory: the item of that kind, its `data` the record. */
function factory({collection, kind, data}) {
  const entity = collection === 'entities'
  const parameters = entity ? ['string $id', 'string $label'] : ['string $id', 'string $from', 'string $to']
  const item = entity ? 'Entity' : 'Relationship'
  const ends = entity ? 'label: $label' : 'from: $from, to: $to'
  return [
    ...phpdoc(`A \`${kind}\` ${entity ? 'entity' : 'relationship'}, its \`data\` the record given.`, '    '),
    `    public static function ${camelName(kind)}(${[...parameters, `${data} $data`].join(', ')}): ${item}`,
    '    {',
    `        return new ${item}(id: $id, kind: ${phpString(kind)}, ${ends}, data: $data);`,
    '    }',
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

/** A domain schema's files: a class with a factory per kind, and its records in a namespace of their own. */
function domainFiles({document, model, kinds}) {
  const name = pascal(document.replace(/\/v0\.json$/u, ''))
  const space = `${domainsNamespace}\\${name}`
  const enums = new Set([...model.types.values()].filter(type => type.kind === 'enum').map(type => type.name))
  const factories = kinds.flatMap(({collection, kinds: names, data}) => names.map(kind => ({collection, kind, data})))
  const records = [...new Set(kinds.map(({data}) => `${space}\\${data}`))]
  return {
    [`${phpRoot}/Domains/${name}.php`]: generatedFile(
      domainsNamespace,
      [
        ...phpdoc(`\`${document.replace(/\.json$/u, '')}\`'s kinds: a factory per kind, its \`data\` the kind's record.`, ''),
        `final class ${name}`,
        '{',
        ...factories.flatMap(entry => [...factory(entry), '']),
        '    private function __construct() {}',
        '}',
      ],
      records,
    ),
    ...Object.fromEntries(
      documented(model, kinds).map(type => [`${phpRoot}/Domains/${name}/${type.name}.php`, typeFile(space, type, enums)]),
    ),
  }
}

/** A file per protocol type, and per domain schema that refines kinds, a factory class and a file per record. */
export function phpTypes(protocol, domains) {
  const enums = new Set([...protocol.types.values()].filter(type => type.kind === 'enum').map(type => type.name))
  return {
    ...Object.fromEntries(
      [...protocol.types.values()].map(type => [`${phpRoot}/Schema/${type.name}.php`, typeFile(schemaNamespace, type, enums)]),
    ),
    ...Object.assign({}, ...domains.map(domainFiles)),
  }
}
