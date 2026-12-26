---
description: JPA and Hibernate entity mappings as a database schema (database/v0)
---

# JPA schema — `database/v0`

`jpa-schema` describes the database schema that JPA annotations on Java and
Kotlin entity classes map, as `table`, `column`, `constraint` and `enum`
entities joined by `contains`, `constrains`, `references`, `foreign-key` and
`enum-type` relationships: the same shape as `prisma-schema`, `rails-schema`,
`efcore-schema` and `django-schema`, drawn by the `database` renderer. Every
column has a string `data.type`. The extraction is the schema the mapping
describes, not a live database, migrations or generated DDL.

```json
{
  "id": "database",
  "extractor": "jpa-schema",
  "inputs": { "naming": "spring-boot" }
}
```

- `inputs.sources`: a repository-relative file, folder or glob, or an array of
  them, to scan. Without it, every `.java` and `.kt` file is scanned except
  those in test source sets (a `test`, `tests` or `testFixtures` directory, or
  one ending in `Test`, such as `src/integrationTest`).
- `inputs.exclude`: globs of sources to leave out.
- `inputs.naming`: `jpa` (the default) or `spring-boot`; see below.
- `inputs.snapshot`: a pre-exported `database/v0` extraction, read as
  `prisma-schema` reads one.

The built-in is composable: it is the default composition of the public
[`jpa`](../jpa/README.md) library's stages, and this crate only describes it. A
team's own physical naming strategy is a `Naming` it sets in a small custom
extractor; see [Extending](#extending).

## How sources are read

Projections parses the sources itself, in Rust, without a JDK, Kotlin, a build
or the application's dependencies, so extraction needs no trust and every
revision can be read. The parser skims declarations rather than compiling: it
reads packages, imports, classes, interfaces, enums, records, Kotlin objects and
companion objects, their annotations with their arguments, fields, Kotlin
properties and primary constructor properties, and enum constants. Method
bodies, initializers and other expressions are skipped by balancing brackets.
Its lexer knows Java and Kotlin comments (Kotlin's nest), strings, text blocks,
raw strings and string templates, and character literals, so nothing in them is
read as an annotation. A source that names `javax.persistence` or
`jakarta.persistence` and doesn't parse fails the extraction with its file and
line; any other source that doesn't parse is skipped, since it can only
contribute enums and constants.

An annotation is JPA's when it resolves to `javax.persistence` or
`jakarta.persistence`: written qualified, imported by name (or under a Kotlin
alias) or by a wildcard import, which brings in a name only from the package
that declares it, whatever order the imports come in, and only when no type in
scope takes the name first: an enclosing type, a member type of one, or a type
of the file or its package among the scanned sources. An `@Entity` of another
package, such as another data store's, isn't read. Hibernate's `@OnDelete`,
`@ColumnDefault` and `@Formula`, and Bean Validation's `@NotNull`, are
recognized the same way.

Types, superclasses, enums and constants are resolved among the scanned sources
as the compilers resolve them: nested types, an explicit import (which decides
the name even when the sources don't declare what it imports), the file's
package and wildcard imports. A constant used as an annotation argument
(`@Table(name = Tables.ORDERS)`) is followed through `static final` fields
(static imports included), and `const val`s in objects, companion objects (named
or not) and files of the package or an import. Its value is evaluated as Java
and Kotlin evaluate it: integer literals in any radix, `+` adding integers or,
when a string takes part, concatenating, and Kotlin string templates of constant
names (`"${PREFIX}orders"`, `"$PREFIX"`) and character literals. What the
sources don't declare, and an argument this reader can't evaluate
(floating-point arithmetic, a method call, a template of any other expression),
is listed in `metadata.unresolved` instead of being guessed, and the mapping
keeps JPA's default: a relationship whose target isn't a scanned entity maps no
foreign key, and an entity extending a class the sources don't declare is mapped
without what that class maps.

## The mapping

The mapping follows the JPA specification's defaults as Hibernate (6 and 7)
applies them:

- **Entities and tables**: each `@Entity` class maps to `@Table(name)` or its
  entity name (`@Entity(name)`, otherwise the class name), in the namespace of
  `@Table(schema)`, qualified by `catalog`.
- **Attributes**: fields, Kotlin properties with backing fields and `val` or
  `var` constructor parameters, except static, `transient`, `const`, `@Formula`
  and computed or delegated Kotlin properties, and those JPA's or Kotlin's
  `@Transient` marks on the field (not with Kotlin's `@get:`).
  `@MappedSuperclass` attributes are inherited. `@Embedded` and `@Embeddable`
  attributes are flattened, nested ones too, with `@AttributeOverride` and
  `@AssociationOverride` (also on the entity, for inherited attributes).
- **Columns**:
  `@Column(name, nullable, unique, length, precision, scale, columnDefinition)`.
  The type is the declared Java or Kotlin type. A column is `NOT NULL` for an
  identifier, a JVM primitive (Java's `int`, and Kotlin's non-nullable `Int`,
  `Long`, `Boolean` and the like, which compile to one),
  `@Column(nullable = false)`, `@Basic(optional = false)` or Bean Validation's
  `@NotNull` on the field. Kotlin's other non-nullable types are nullable
  columns, as Hibernate, which reads the JVM field, maps them. A `String` has a
  `length` (255 by default), and an enum stored by name or an array the `length`
  it declares, unless `@Lob` or `columnDefinition` replaces it.
- **Identifiers**: `@Id` (several for `@IdClass`), `@EmbeddedId`,
  `@GeneratedValue(strategy)` as `generated`, and derived identities (`@Id` on a
  `@ManyToOne` or `@OneToOne`).
- **Enums**: `@Enumerated` storage (`ORDINAL` by default) as `enumerated`; an
  enum the sources declare becomes an `enum` entity with its constants, linked
  by `enum-type`. An enum stored through `@Convert` isn't linked.
- **Relationships**: `@ManyToOne` and owning `@OneToOne` map join columns
  (`@JoinColumn(s)`, otherwise `<attribute>_<referenced key column>` for each
  key column of the target) with a foreign key; they are required when the
  relationship isn't `optional`, a join column isn't `nullable`, or Bean
  Validation's `@NotNull` is on the field, and a `@OneToOne` also gets a unique
  constraint. `@ManyToMany` and a unidirectional `@OneToMany` without a join
  column map a join table (`@JoinTable`, otherwise
  `<owning table>_<target table>`), whose owner columns are named for the
  inverse attribute when the relationship is bidirectional and for the entity
  otherwise (an inverse counts when its own target is the owner, and
  `mappedBy = ""` is JPA's default, the owning side); a set's join table is
  keyed by both sides, and a one-to-many's target columns are unique. A
  unidirectional `@OneToMany` with `@JoinColumn` puts the foreign key in the
  target's table. `mappedBy` sides map nothing.
- **Element collections**: `@ElementCollection` maps a collection table
  (`@CollectionTable`, otherwise `<entity>_<attribute>`) with a foreign key to
  the owner and the element's column (of `@ElementCollection(targetClass)`, or
  the collection's element type), or an embeddable element's columns and the
  join columns of its `@ManyToOne` and `@OneToOne` attributes. A set of values
  is keyed by every column, and a set of embeddables too when none of their
  columns accepts null, as Hibernate keys it. A collection inside an embeddable
  element isn't mapped, and `metadata.unresolved` says so.
- **Inheritance**: `@Inheritance` single table (the default) maps a hierarchy to
  the root's table, with subclass columns nullable and a discriminator column
  (`@DiscriminatorColumn`, otherwise `DTYPE`); joined maps each class to its own
  table, keyed by the parent's key (`@PrimaryKeyJoinColumn` renames the column
  its `referencedColumnName`, or its position, names) with a foreign key to the
  parent; table per class maps each concrete class to a table with every
  inherited column.
- **Keys and indexes**: primary keys, `@Table(indexes, uniqueConstraints)`, and
  those of `@JoinTable` and `@CollectionTable`; `@Index(columnList)` keeps each
  column's `ASC` or `DESC`, and `@Index(unique = true)` is a `unique` constraint
  with `index: true`. `@ForeignKey(name)` (on `@JoinColumn`, `@JoinColumns`,
  `@JoinTable`, `@CollectionTable`, `@PrimaryKeyJoinColumn` and
  `@PrimaryKeyJoinColumns`) and Hibernate's `@OnDelete` name a foreign key and
  its delete action; `@ForeignKey(ConstraintMode.NO_CONSTRAINT)` keeps the join
  columns without a foreign key constraint.

### Physical names

`naming: "jpa"` keeps JPA's names as they are, as Hibernate's default physical
naming strategy does: an entity's table is `Order`, an attribute's column
`orderDate`. `naming: "spring-boot"` applies Spring Boot's defaults: Hibernate's
`CamelCaseToUnderscoresNamingStrategy` (`PhysicalNamingStrategySnakeCaseImpl` in
Hibernate 7), which lowercases every name, explicit ones included, with an
underscore before an uppercase letter between lowercase letters or digits
(`orderDate` is `order_date`), and `SpringImplicitNamingStrategy`, which names a
join table `<owning table>_<attribute>`. Quoted names (`"\"Order\""` or
``"`Order`"``) are kept as written either way. `projections explore` proposes
`spring-boot` for a project that uses Spring Boot (by its build or a
`@SpringBootApplication` class), unless an active key of its `application`
properties or YAML (`spring.jpa.hibernate.naming.physical-strategy`, in any
relaxed spelling, or `spring.jpa.properties.hibernate.physical_naming_strategy`)
sets a strategy other than the snake_case one. It proposes the extractor only
for sources it discovers (outside test source sets) that declare an entity.

## What the extraction contains

- `table`: identified by namespace and name. Data: `namespace`, `origin`
  (`entity`, `join-table` or `collection-table`).
- `column`: identified by table and name. Data: `type`, `databaseType` (a
  declared `columnDefinition`, otherwise `null`), `nullable`, `primaryKey`,
  `length`, `precision`, `scale`, `generated`, `enumerated`, `default`
  (Hibernate's `@ColumnDefault`), `version`, `lob` and `discriminator`.
- `constraint`: identified by table, type and name, or ordered columns when
  unnamed; foreign keys by their columns and target table. Data: `type`
  (`primary-key`, `unique`, `index` or `foreign-key`), `columns`,
  `databaseName`, `orders`, `index`; foreign keys' `target`, `references`,
  `onDelete` and `onUpdate`.
- `enum`: identified by name (qualified when two scanned enums share it). Data:
  `values`.

Each item's evidence names its source file and line. Metadata records the
framework (`jpa`), the naming, the sources the schema comes from, the
limitations below, and anything unresolved. Without `inputs.sources`, the
subject is the sources that declare an entity: a revision without one (before
the application had any) is `absent`, with `**/*.java` and `**/*.kt` as its
`missingInputs`. Sources `inputs.sources` selects are the subject themselves: a
missing one is a missing input, and when every one is missing the revision is
`absent`; existing ones without an entity are `present` and empty.

## Limitations

- The annotations are the whole input: `orm.xml` and other XML mappings,
  programmatic configuration, schema migrations and the live database aren't
  read.
- Custom physical and implicit naming strategies aren't applied, unless you
  apply them (see [Extending](#extending)).
- Column types are the declared types; dialect SQL types aren't inferred.
- Property access (annotations on getters, or Kotlin's `@get:`) isn't read.
- Annotation arguments are evaluated only from literals, constants the scanned
  sources declare, `+` on strings and integers, and Kotlin templates of constant
  names.
- `@SecondaryTable`, `@OrderColumn`, map keys, `@MapsId`, `@Any`, Hibernate's
  `@NaturalId` and `@Check`, Bean Validation beyond `@NotNull`, collections
  inside an embeddable collection element and generated constraint names aren't
  modeled.

## Extending

Names follow JPA's defaults or Spring Boot's: a `PhysicalNamingStrategy` of your
own, such as one that prefixes every table, isn't applied, since the reader
can't run the Java that implements it. Apply it instead as a `Naming` of your
own, given to the schema stage (`schema_stage(naming)`) in place of the
built-in's. The extension is a custom extractor: a small Rust program that runs
the library's `run` with the default composition and your schema stage. It draws
the built-in's columns, keys and foreign keys, on tables named your way:

```rust
use projections_extractor_jpa::{STAGE_SCHEMA, defaults, schema_stage};

fn main() -> std::process::ExitCode {
    projections_extractor_jpa::run(|options| {
        let base = options.naming.clone();
        let naming = base.clone().tables(move |logical| format!("shop_{}", base.table(logical)));
        defaults(options).replace(STAGE_SCHEMA, schema_stage(naming))
    })
}
```

```json
{
  "id": "database",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/database/Cargo.toml"],
    "sources": ["tools/database"]
  },
  "inputs": { "naming": "spring-boot" },
  "renderer": "database"
}
```

The [`jpa` README](../jpa/README.md) describes the core (the parser, the
mapping, `Naming` and the drawing), the stages, and the example its extension
conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-jpa-schema
```

`tests/fixtures/clinic` is a synthetic veterinary clinic's entities in Java
(`jakarta.persistence` and `javax.persistence`) and Kotlin; its golden
extraction is `tests/fixtures/clinic.expected.json`. `tests/output.rs` pins the
extraction (or failure) the built-in writes for the clinic, scenarios of the
mapping's rules, both namings and invalid inputs in `tests/fixtures/goldens`,
byte for byte. The `jpa` library's unit tests cover the lexer, the parsers and
the mapping.
