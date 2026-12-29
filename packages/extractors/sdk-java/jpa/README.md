---
description: "jpa-schema's library in Java: the JPA mapping parser, its options and the named stages a team composes its schema conventions on"
---

# JPA

The `jpa-schema` built-in's library, on the [Java extractor SDK](../README.md):
the database schema that JPA (`javax.persistence` or `jakarta.persistence`) and
Hibernate annotations on Java and Kotlin entity classes describe, read
statically and drawn as `database/v0`, as named stages a team composes its own
schema conventions on rather than fork it. It parses Java and Kotlin itself, so
extraction needs no build, no compiled classes and no trust. Its package is
`com.githubnext.projections.extractors.jpa`, and it depends on the SDK and the
JDK alone, from Java 17.

It isn't published to a Maven repository yet; when it is, its artifact will be
`com.githubnext.projections:projections-jpa`
([the Java SDK's names](../README.md#why-it-is-built-this-way)).

The `jpa-schema` built-in is this library's default composition: its program,
[`cmd/jpa-schema`](../cmd/jpa-schema), is `JpaSchema.run(JpaSchema::defaults)`,
which the CLI embeds as a jar (`../scripts/publish.mjs`) and runs with the
machine's Java, needing no trust ([`jpa-schema`](../../jpa-schema/README.md)
describes the built-in). It draws exactly what the built-in's Rust
implementation drew before it moved here, byte for byte: `GoldenTest` holds it
to that output.

## The core

- `JpaSchemaOptions.read(request)` (or `read(definition)`) reads the
  definition's inputs once (`snapshot`, `sources`, `exclude`, `naming`), failing
  as the built-in does on an invalid one; it's the only class that reads them.
  `JpaSchemaOptions.defaults()` are a definition's without inputs: every source
  outside test sources discovered, and JPA's names kept.
- `JpaSchema.parse(sources)` parses Java and Kotlin sources (each a path and its
  text) into `Source`s (a path and its `Unit`): the package, `Import`s and
  `TypeDeclaration`s, each of a `TypeKind` with its `Annotation`s (their `Arg`s
  and `Expr` values), its `Supertype`s, its `Field`s (with their `TypeRef`s) and
  its nested types. A stage can read them, or add to them before `schema` maps
  them. A source that names the persistence package and doesn't parse fails; any
  other is skipped.
- `JpaSchema.schema(sources, naming)` maps their JPA annotations, following
  JPA's defaults as Hibernate applies them, to a `Schema`: its `Table`s (each
  with a `TableKey` of namespace and name, its `Origin`, `Column`s, `Key`s of a
  `KeyKind` and `Foreign` keys), the `Enumeration`s columns store, and what
  wasn't resolved. Each item's `Span` is its source and line.
- `JpaSchema.entities(schema, sources)` draws a schema as `database/v0` entities
  and relationships (`SchemaItems`), and
  `JpaSchema.extractSources(sources, naming)` runs all three on sources in
  memory.
- `JpaSchema.select(request, files, sources, exclude)` picks the sources the
  selections and exclusions name (`inputs.sources` and `inputs.exclude`, checked
  as those are), `JpaSchema.declaresEntity(path, source)` says whether a source
  declares an entity, and `JpaSchema.discovers(path)` whether the extractor
  scans a file when its inputs don't select sources.
- `JpaSchema.extract(request, compose)` is the whole extractor: it reads the
  options, then runs `compose(options)`. A pre-exported snapshot
  (`inputs.snapshot`) is the extraction as it is, without the stages. Without
  `inputs.sources`, the subject is the sources that declare an entity, so a
  revision without one is absent. `JpaSchema.run(compose)` runs it as an
  extractor process.

### Naming

`Naming` is a physical naming strategy: the physical name of each table, column
and namespace (schema or catalog) a mapping names, and a join table's implicit
name. `Naming.jpa()` keeps JPA's names, as Hibernate's default strategy does,
and names a join table `<owning table>_<other table>`; `Naming.springBoot()` is
Spring Boot's (`Naming.snakeCase` for every name, and
`<owning table>_<attribute>` for a join table); `Naming.fromInput(value)` is the
one `inputs.naming` names. A strategy of your own, as a `PhysicalNamingStrategy`
of your own applies it, is one of these with `tables`, `columns`, `namespaces`
or `joinTables` (a `JoinTableNaming`) replaced, and `named` for the name
`metadata.naming` reports; each returns a new strategy. As in Hibernate, the
table naming applies to every table: a join table's implicit name, built from
the owning and other tables' physical names, is then named by `tables` too. A
quoted name never reaches it: it is kept as written.

## Stages

Stages run in order over a shared `JpaDatabase`: the `request` whose revision
they read, the parsed `sources()`, the `naming()` the schema was mapped with,
the mapped `schema()`, whether the sources were `discovered()`, and the
`entities()`, `relationships()` and more `metadata()` drawn so far.

| Stage                 | Constant         | What it does                                                                                   |
| --------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `jpa-schema/files`    | `STAGE_FILES`    | Reads and parses the selected sources.                                                         |
| `jpa-schema/schema`   | `STAGE_SCHEMA`   | Maps the sources' annotations to tables, columns, keys and enums, with the naming's names.     |
| `jpa-schema/entities` | `STAGE_ENTITIES` | Draws each table, its columns, keys and indexes, the foreign keys between them, and the enums. |

Each stage has a factory on `JpaSchema` that makes it:
`files(sources, exclude)`, `schemaStage(naming)` and `entitiesStage()`.
`JpaSchema.defaults(options)` is the built-in, built from them: it gives the
files stage the selections and exclusions and the schema stage the naming of the
options; no stage reads the inputs while it runs. The files stage and `select`
check the selections and exclusions as the inputs are checked, and the files
stage records whether it discovered the sources, which decides presence as a
definition without `inputs.sources` does. `JpaSchema.defaults()` is the built-in
for a definition without inputs.

The SDK's `Pipeline` has `before`, `after`, `replace` and `without`; naming a
stage the composition lacks, or two stages with one name, fails as it's
composed, naming the stages it has, before any stage runs or a snapshot is read.
Make the schema stage with a naming of your own; change the tables mapped after
it, or the entities after `entities`.

## Extending

A team whose `PhysicalNamingStrategy` prefixes every table (`shop_orders`) draws
the wrong names with either built-in naming. The schema stage made with it
applies it, on top of the naming `inputs.naming` selects:

```java
static Naming shopNaming(Naming base) {
    return base.tables(logical -> "shop_" + base.table(logical)).named("shop");
}

static Pipeline<JpaDatabase> compose(JpaSchemaOptions options) {
    return JpaSchema.defaults(options)
            .replace(JpaSchema.STAGE_SCHEMA, JpaSchema.schemaStage(shopNaming(options.naming())));
}

public static void main(String[] args) {
    JpaSchema.run(Conventions::compose);
}
```

Entity, join and collection tables are all prefixed, and foreign keys follow
them. A join table's implicit name is built from its owner's prefixed name and
then prefixed again (`shop_shop_purchase_order_applied_coupons`), as Hibernate
names it under such a strategy.

[`ExtendTest`](src/test/java/com/githubnext/projections/extractors/jpa/extend/ExtendTest.java)
is the extension conformance test: it composes this naming on top of the
defaults, through this library alone, and holds it to the extension conformance
harness, `projections-extractor-testing`'s `Preservation.compose`. With the
prefix taken out of every name, every item the built-in draws is there, as the
built-in draws it, and nothing more; and the composition is deterministic.

## Tests

```sh
java packages/extractors/sdk-java/Build.java test     # the SDK's tests, this library's among them
java packages/extractors/sdk-java/Build.java test GoldenTest
```

`GoldenTest` runs each case of
[`fixtures/cases.json`](src/test/resources/jpa/fixtures/cases.json) (the
revision it examines and the definition's inputs) and compares what the library
writes with the output of the built-in's Rust implementation for the case
([`fixtures/goldens`](src/test/resources/jpa/fixtures/goldens)), in canonical
JSON. Items in order of ID, which the Java SDK writes them in and the Rust
built-in doesn't, and a failure the SDKs summarize in their own words (an anchor
outside the repository) are the documented exceptions; the
[fixtures' README](src/test/resources/jpa/fixtures/README.md) says more.
