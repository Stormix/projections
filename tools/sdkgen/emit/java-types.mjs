// The Java SDK's protocol and domain types (packages/extractors/sdk-java/extractor/src/main/java/com/githubnext/
// projections/extractor/schema and …/domains), from the intermediate model: each record a final class over a JSON
// object (`JsonRecord`), with a getter and a fluent setter per field, so decoding is lenient and exact: a field this SDK
// doesn't know is kept, a document is written back as it was read, and a field typed by an enum is a string, with the
// enum's values as constants. Per domain schema, a class holds its kinds' records and a factory per kind
// (`Database.column(id, label, data)`). Java 17, as the SDK targets.
import {header, pascal, screaming} from '../contract.mjs'
import {javadoc} from './java-docs.mjs'
import {javaPackage, javaRoot} from './java.mjs'

const schemaPackage = `${javaPackage}.schema`
const domainsPackage = `${javaPackage}.domains`
const generatedHeader = header.replace('contract.json', 'contract.json and the published schemas')

/** Java's reserved words, and the names `JsonRecord` and `Object` already give a no-argument method. */
const reserved = new Set(
  [
    'abstract assert boolean break byte case catch char class const continue default do double else enum extends final',
    'finally float for goto if implements import instanceof int interface long native new package private protected',
    'public return short static strictfp super switch synchronized this throw throws transient try void volatile while',
    'true false null var record yield sealed permits non-sealed',
    'json getClass hashCode toString clone finalize notify notifyAll wait',
  ]
    .join(' ')
    .split(' '),
)

/** `name` (`labelFormat`, `foreign-key`) as a Java method: camelCase, with `_` after a reserved word (`volatile_`). */
export function methodName(name) {
  const camel = pascal(name).replace(/^./u, first => first.toLowerCase())
  if (!/^[a-z][A-Za-z0-9]*$/u.test(camel)) throw new Error(`${name} can't be a Java method's name`)
  if (reserved.has(camel)) return `${camel}_`
  return camel
}

/** The Java type a getter answers for `type`: a named enum is a string, as every enum is. */
function javaType(type, enums) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return 'String'
    case 'boolean':
      return 'Boolean'
    case 'integer':
      return 'Long'
    case 'number':
      return 'Double'
    case 'json':
      return 'JsonValue'
    case 'opaque':
      return 'JsonObject'
    case 'map':
      if (type.values.kind !== 'json') throw new Error(`Java has no spelling for a map of ${type.values.kind}`)
      return 'JsonObject'
    case 'array':
      if (type.items.kind === 'array') throw new Error('Java has no spelling for an array of arrays')
      return `List<${javaType(type.items, enums)}>`
    case 'named':
      return enums.has(type.name) ? 'String' : type.name
    default:
      throw new Error(`Java has no spelling for a ${type.kind}`)
  }
}

/** The codec that reads and writes `type` (or an array's items). */
function codec(type, enums) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return 'Codec.STRING'
    case 'boolean':
      return 'Codec.BOOLEAN'
    case 'integer':
      return 'Codec.LONG'
    case 'number':
      return 'Codec.DOUBLE'
    case 'json':
      return 'Codec.JSON'
    case 'opaque':
    case 'map':
      return 'Codec.OBJECT'
    case 'array':
      return codec(type.items, enums)
    case 'named':
      return enums.has(type.name) ? 'Codec.STRING' : `${type.name}.CODEC`
    default:
      throw new Error(`Java has no codec for a ${type.kind}`)
  }
}

/** The primitive a numeric field's setter also takes, so `line(3)` compiles: an `int` widens to it, but boxes to no `Long`. */
const primitives = {integer: 'long', number: 'double'}

/** A field's getter and setters. */
function accessors(type, field, enums, indent) {
  const method = methodName(field.name)
  const spelled = javaType(field.type, enums)
  const read = codec(field.type, enums)
  const name = JSON.stringify(field.name)
  const described = `${field.description ?? `The \`${field.name}\` field.`}${field.required ? ' Required.' : ''}`
  const array = field.type.kind === 'array'
  const lines = [
    '',
    ...javadoc(`${described} Null when it is absent${array ? "; otherwise the record's own list, which writes it" : ''}.`, indent),
    `${indent}public ${spelled} ${method}() {`,
    `${indent}    return ${array ? 'list' : 'get'}(${name}, ${read});`,
    `${indent}}`,
    '',
    ...javadoc(`Sets ${described.replace(/^./u, first => first.toLowerCase())} Null removes it.`, indent),
    `${indent}public ${type.name} ${method}(${array ? `List<? extends ${javaType(field.type.items, enums)}>` : spelled} value) {`,
    `${indent}    ${array ? 'setList' : 'set'}(${name}, value, ${read});`,
    `${indent}    return this;`,
    `${indent}}`,
  ]
  const primitive = primitives[field.type.kind]
  if (primitive) {
    lines.push(
      '',
      ...javadoc(`Sets ${described.replace(/^./u, first => first.toLowerCase())}`, indent),
      `${indent}public ${type.name} ${method}(${primitive} value) {`,
      `${indent}    return ${method}((${spelled}) value);`,
      `${indent}}`,
    )
  }
  return lines
}

/** A named record: a final class over a JSON object, its required arrays made empty when it's made new. */
function record(type, indent, enums, modifiers) {
  for (const field of type.fields) {
    if (methodName(field.name) === type.name) throw new Error(`${type.name}.${field.name} would be named as its class`)
  }
  const arrays = type.fields.filter(field => field.required && field.type.kind === 'array')
  return [
    ...javadoc(type.description ?? `The ${type.name} record.`, indent),
    `${indent}public ${modifiers}final class ${type.name} extends JsonRecord {`,
    ...javadoc(`Reads and writes a JSON object as this record.`, `${indent}    `),
    `${indent}    public static final Codec<${type.name}> CODEC = Codec.record(${type.name}::of);`,
    '',
    ...javadoc(`A new ${type.name}${arrays.length ? ', its required arrays empty' : ''}.`, `${indent}    `),
    `${indent}    public ${type.name}() {`,
    `${indent}        super(new JsonObject());`,
    ...arrays.map(field => `${indent}        json().put(${JSON.stringify(field.name)}, new JsonArray());`),
    `${indent}    }`,
    '',
    `${indent}    private ${type.name}(JsonObject json) {`,
    `${indent}        super(json);`,
    `${indent}    }`,
    '',
    `${indent}    /**`,
    `${indent}     * The ${type.name} {@code json} holds, which reads and writes it.`,
    `${indent}     *`,
    `${indent}     * @param json the object`,
    `${indent}     * @return the record over it`,
    `${indent}     */`,
    `${indent}    public static ${type.name} of(JsonObject json) {`,
    `${indent}        return new ${type.name}(json);`,
    `${indent}    }`,
    ...type.fields.flatMap(field => accessors(type, field, enums, `${indent}    `)),
    `${indent}}`,
  ]
}

/** A named enum: the values a string field takes, as constants. */
function enumeration(type, indent, modifiers) {
  const constants = type.values.map(value => {
    const name = screaming(value)
    if (!/^[A-Z][A-Z0-9_]*$/u.test(name)) throw new Error(`${type.name}'s value ${value} can't be a Java constant's name`)
    return [...javadoc(`\`${value}\`.`, `${indent}    `), `${indent}    public static final String ${name} = ${JSON.stringify(value)};`]
  })
  return [
    ...javadoc(type.description ?? `The values of ${type.name}.`, indent),
    `${indent}public ${modifiers}final class ${type.name} {`,
    ...constants.flatMap((lines, index) => [...(index ? [''] : []), ...lines]),
    '',
    `${indent}    private ${type.name}() {}`,
    `${indent}}`,
  ]
}

/** A named type's declaration. */
const declaration = (type, indent, enums, modifiers = '') =>
  type.kind === 'enum' ? enumeration(type, indent, modifiers) : record(type, indent, enums, modifiers)

/** Each import a generated file may need, and what in its body uses it. */
const imports = [
  [`${javaPackage}.json.Codec`, /\bCodec\b/u],
  [`${javaPackage}.json.JsonArray`, /\bJsonArray\b/u],
  [`${javaPackage}.json.JsonObject`, /\bJsonObject\b/u],
  [`${javaPackage}.json.JsonRecord`, /\bJsonRecord\b/u],
  [`${javaPackage}.json.JsonValue`, /\bJsonValue\b/u],
  [`${schemaPackage}.Entity`, /\bnew Entity\(\)/u],
  [`${schemaPackage}.Relationship`, /\bnew Relationship\(\)/u],
  ['java.util.List', /\bList</u],
]

/** A generated file: the header, its package, the imports its body needs, and its body. */
function generatedFile(space, body) {
  const text = body.join('\n')
  const used = imports.filter(([, uses]) => uses.test(text)).map(([name]) => `import ${name};`)
  return [`// ${generatedHeader}`, `package ${space};`, '', ...used, ...(used.length ? [''] : []), ...body, '']
}

/** A domain kind's factory: the item of that kind, its `data` the record. */
function factory({collection, kind, data}, indent) {
  const entity = collection === 'entities'
  const parameters = entity ? 'String id, String label' : 'String id, String from, String to'
  const item = entity ? 'Entity' : 'Relationship'
  const ends = entity ? '.label(label)' : '.from(from).to(to)'
  return [
    `${indent}/**`,
    `${indent} * A {@code ${kind}} ${entity ? 'entity' : 'relationship'}, its {@code data} the record given.`,
    `${indent} *`,
    `${indent} * @param id its ID`,
    ...(entity
      ? [`${indent} * @param label its label`]
      : [`${indent} * @param from the ID it starts at`, `${indent} * @param to the ID it ends at`]),
    `${indent} * @param data its data`,
    `${indent} * @return the ${entity ? 'entity' : 'relationship'}`,
    `${indent} */`,
    `${indent}public static ${item} ${methodName(kind)}(${parameters}, ${data} data) {`,
    `${indent}    return new ${item}().id(id).kind(${JSON.stringify(kind)})${ends}.data(data.json());`,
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

/** The file of one domain schema: a final class holding its kinds' records and factories. */
function domainFile({document, model, kinds}) {
  const name = pascal(document.replace(/\/v0\.json$/u, ''))
  const enums = new Set([...model.types.values()].filter(type => type.kind === 'enum').map(type => type.name))
  const factories = kinds.flatMap(({collection, kinds: names, data}) => names.map(kind => ({collection, kind, data})))
  const types = documented(model, kinds)
  return generatedFile(domainsPackage, [
    ...javadoc(`\`${document.replace(/\.json$/u, '')}\`'s kinds, what their \`data\` holds, and a factory per kind.`, ''),
    `public final class ${name} {`,
    `    private ${name}() {}`,
    ...types.flatMap(type => ['', ...declaration(type, '    ', enums, 'static ')]),
    ...factories.flatMap(entry => ['', ...factory(entry, '    ')]),
    '}',
  ])
}

/** A file per protocol type, and a file per domain schema that refines kinds. */
export function javaTypes(protocol, domains) {
  const enums = new Set([...protocol.types.values()].filter(type => type.kind === 'enum').map(type => type.name))
  return {
    ...Object.fromEntries(
      [...protocol.types.values()].map(type => [
        `${javaRoot}/schema/${type.name}.java`,
        generatedFile(schemaPackage, declaration(type, '', enums)),
      ]),
    ),
    ...Object.fromEntries(
      domains.map(domain => [`${javaRoot}/domains/${pascal(domain.document.replace(/\/v0\.json$/u, ''))}.java`, domainFile(domain)]),
    ),
  }
}
