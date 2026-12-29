# JPA schema

This extractor reads the JPA and Hibernate annotations on your Java and Kotlin
entity classes to capture the database schema they map: tables, columns with
their types and nullability, primary keys, indexes, unique constraints, foreign
keys, join tables, and the enums columns store. Compared across a pull request,
it shows which entities, columns, and relationships a change adds or removes,
and how column types, nullability, and keys change.

<!-- generated: facts -->

- ID: `jpa-schema`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/*.java`, `**/*.kt`

<!-- end generated: facts -->

## When to use it

Use this extractor in a Java or Kotlin application that maps its data with JPA
(`jakarta.persistence` or `javax.persistence`), such as a Spring Boot, Quarkus,
Micronaut, or Jakarta EE application using Hibernate, when you want to review
entity changes as an entity-relationship diagram instead of a diff of annotated
classes. Projections parses the sources itself with a Java program of its own,
so it needs no Gradle or Maven build, no database, and no `--trust`: it runs
none of your code. It needs Java 17 or newer (a JDK or a JRE) on `PATH`, outside
the repository, which runs that program; Projections never installs it, and
`projections doctor` says when it's missing. A Java project's CI machines and
dev boxes usually have one
([decision 0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
Until it moved to Java, this extractor needed no Java. It is safe on any pull
request, including forks. Reformatting sources, editing comments, or renaming a
field while keeping its `@Column(name)` produces no diff. `projections explore`
proposes it only when a Java or Kotlin source it scans (outside test source
sets) declares a JPA `@Entity`, not for every file the patterns above match.

Keep in mind that this models what your annotations declare, not a live
database. It never connects, runs migrations, or detects drift against
production, and it doesn't read `orm.xml` mappings. For EF Core use
[`efcore-schema`](efcore-schema.md), for Django use
[`django-schema`](django-schema.md), and for Prisma use
[`prisma-schema`](prisma-schema.md).

## What it reads

- Every `.java` and `.kt` file in the repository except test sources (files in a
  `test`, `tests` or `testFixtures` directory, or in one ending in `Test`, such
  as `src/integrationTest`), unless `sources` selects files, folders, or globs
  (each relative to the project, without `..`); `exclude` leaves globs out.
- Classes annotated `@Entity`, `@MappedSuperclass`, and `@Embeddable`, with the
  annotations that shape the schema: `@Table`, `@Column`, `@Id`, `@EmbeddedId`,
  `@IdClass`, `@GeneratedValue`, `@Enumerated`, `@Lob`, `@Version`,
  `@Transient`, `@Embedded`, `@AttributeOverride`, `@AssociationOverride`,
  `@ManyToOne`, `@OneToOne`, `@OneToMany`, `@ManyToMany`, `@JoinColumn`,
  `@JoinTable`, `@ElementCollection`, `@CollectionTable`, `@Inheritance`,
  `@DiscriminatorColumn`, `@PrimaryKeyJoinColumn`, `@Index`, and
  `@UniqueConstraint`, along with Hibernate's `@OnDelete`, `@ColumnDefault`, and
  `@Formula`, and Bean Validation's `@NotNull`.

Annotations count only when they come from the persistence package, written
qualified or imported, so an `@Entity` from another library isn't read.
Constants used as annotation arguments, such as `@Table(name = Tables.ORDERS)`,
are followed through `static final` fields and Kotlin `const val`s (in string
templates such as `"${PREFIX}orders"` too), and evaluated as Java and Kotlin
evaluate them. Anything the scanned sources don't declare, such as a
relationship to an entity or a superclass in another module, and any argument
the extractor can't evaluate, is listed in the extraction's
`metadata.unresolved` rather than guessed. A foreign key declared with
`@ForeignKey(ConstraintMode.NO_CONSTRAINT)` keeps its join columns but no
constraint.

Names follow JPA's defaults as Hibernate applies them: an entity's table is
named for the entity, a column for its attribute, a foreign key column
`<attribute>_<referenced column>`, and a join table
`<owning table>_<target table>`. Set `naming` to `spring-boot` for Spring Boot's
defaults, which convert every name to snake_case (`orderDate` becomes
`order_date`) and name join tables `<owning table>_<attribute>`.
`projections explore` sets it for Spring Boot projects whose `application`
configuration doesn't set another physical naming strategy.

Each table becomes a `table`, each mapped column a `column` with `data.type`
holding the declared Java or Kotlin type (and `databaseType` any declared
`columnDefinition`), with nullability, length, precision, scale, and generation
strategy. Primary keys, indexes, unique constraints, and foreign keys become
`constraint` entities, and each enum the sources declare becomes an `enum`
listing its constants.

If you prefer, pass `snapshot` to read a previously exported `database/v0`
extraction instead, which needs no Java. Snapshot files are read from each
revision being extracted, so every compared revision needs its own.

On macOS and Windows, Projections gives the program a copy of the revision's
files with no links in it, which it reads instead of following a link
([how](../../runner/link-free.md#built-ins)); a link or special file left out of
the copy reads as missing, and the extraction's limitations name it.

## Options

<!-- generated: inputs -->

| Input      | Meaning                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| `exclude`  | Globs of sources to leave out.                                                                                |
| `naming`   | Physical names: jpa (default) keeps JPA's names; spring-boot converts them to snake_case as Spring Boot does. |
| `snapshot` | Pre-exported effective schema.                                                                                |
| `sources`  | Java or Kotlin files, folders or globs to scan; otherwise every .java and .kt file outside test sources.      |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public Java
[`jpa`](../../../packages/extractors/sdk-java/jpa/README.md) library. When your
application names tables and columns with a `PhysicalNamingStrategy` of its own,
such as one that prefixes every table or keeps a legacy naming for one schema,
describe that strategy as the library's `Naming`: how it names tables, columns,
schemas and join tables, on top of `jpa` or `spring-boot`. You write this in a
small Java program, run as a custom extractor, without forking the built-in; it
keeps every column, key and foreign key the built-in maps, on tables named your
way. See
[Extending](../../../packages/extractors/jpa-schema/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each table as a card
with its columns, keys, and indexes, each enum as a card listing its values, and
each foreign key as a link from the dependent row to the principal one. Columns
storing an enum connect to that enum card with a dotted line.

- **Tables and enums** highlight additions, removals, and modifications, along
  with columns added or removed inside them. Join tables and collection tables
  appear as tables of their own.
- **Column changes** call out type changes (`Integer` to `Long`) and nullability
  shifts, such as a column made required by `nullable = false` or a primitive
  type.
- **Keys, indexes, and foreign keys** track additions, removals, and edits, such
  as a new `@Index`, a unique constraint, or a relationship that now points at
  another entity.
- **Enum values** highlight constants added or removed.

Because IDs come from table and column names, renaming an entity or a field
without an explicit `@Table(name)` or `@Column(name)` appears as a removal and
an addition. Declare the old ID in `correspondence` in your definition to track
it as a rename instead.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "jpa-schema",
  "id": "jpa-schema",
  "renderer": "database",
  "title": "JPA schema"
}
```

<!-- end generated: definition -->

## Limitations

- Only the annotations are read: `orm.xml` and other XML mappings, programmatic
  configuration, and schema migrations are not.
- Custom physical or implicit naming strategies aren't applied; choose `jpa` or
  `spring-boot` for the closest match, or apply your own (see
  [Extending](#extending-it-with-your-conventions)).
- Column types are the declared Java or Kotlin types, not the SQL types a
  particular database dialect would use.
- Annotations on getters (property access) aren't read.
- `@SecondaryTable`, `@OrderColumn`, map key columns, `@MapsId`, `@Any`,
  Hibernate's `@NaturalId` and `@Check`, Bean Validation constraints other than
  `@NotNull`, and collections inside an embeddable collection element aren't
  modeled, and constraint names Hibernate generates aren't predicted.
- Annotation arguments are read from literals and the constants your sources
  declare; one computed any other way is reported in `metadata.unresolved`, and
  JPA's default applies.
- Large schemas open at a readable scale (text at least 8 px) and scroll instead
  of shrinking to fit the viewport.

## Related

- [`database`](../renderers/database.md) is the renderer that draws these
  schemas.
- [`efcore-schema`](efcore-schema.md), [`django-schema`](django-schema.md),
  [`prisma-schema`](prisma-schema.md), and [`rails-schema`](rails-schema.md)
  provide the same model for other frameworks.
- [The default comparator](../comparators/default.md) determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/jpa-schema/README.md) for
details on how it runs, the parser, the mapping rules, and the extraction model.

## Build your own

Consider writing a custom extractor when the annotations are not the model you
want to review:

- **Another Java data layer**, such as jOOQ, MyBatis, Spring Data JDBC, or
  hand-written SQL migrations with Flyway or Liquibase.
- **The live database instead of the mapping**, including deployed state, schema
  drift, or what Hibernate's schema generation actually writes for your dialect.
- **Facts the mapping does not track**, like table ownership by team, columns
  holding personal data, or row counts from an internal inventory.

Try the lighter options first: `sources` and `exclude` pick one module out of
several, `naming` matches Spring Boot's names, and `snapshot` reads a schema
exported by your own tooling. To change the visual layout, keep this extractor
and write a custom renderer; to flag destructive changes (such as a dropped
column or a column made required), add a comparator file.

**In VS Code**, open the Projections view, choose **+ New Projection…**, and
select **Write a custom extractor, renderer or comparator** › **Custom
extractor** (or **Custom extractor and renderer**). Pick a language to scaffold
the definition and a starter extractor (`extract.mjs`, `extract.py`, or
`extract.go`) under `.github/projections/<id>/`, paired with the built-in graph
renderer. Emit a `database/v0` extraction and set the definition's renderer to
`database` to get the same diagram view. You can also choose **Ask an agent to
write it** and describe what you want to see.

**With the CLI**, scaffold a new extractor while keeping the `database`
renderer:

```sh
projections init <id> --language node --renderer database
```

An extractor is any program that prints an extraction. Run
`projections show -p <id> --trust` while you iterate—an open projection tab
picks up your uncommitted edits ("Your edits") and flags stale results, and the
Testing view runs your projection's checks. Walk through
[Write your first extractor](../../guides/first-extractor.md) to get started,
check [Extraction schema](../../guides/schemas.md#extraction-schema) for the
output format, and see the
[`database/v0` schema](../../reference/schemas/database.md) for the fields the
`database` renderer expects.
