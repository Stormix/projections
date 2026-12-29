# Conventions

A team's conventions are what it means by its own code: an annotation that names
an owner, a documentation tag that marks personal data, a prefix its ORM puts on
every table. A built-in extractor that adopts them reads them from its
definition's `inputs.conventions`, as options of its own: data, a table of what
the convention is, with no code and no `--trust`.

For what data can't say (a value computed from a tag, a name built from two
others, joins, other files, state), a team writes code in its own language:
stages of its own in a custom extractor, on top of the built-in's library, which
needs `--trust`. Conventions take no expression language: there is one way to
customize beyond data, and it's a stage in the team's own language, or, for a
format with no language of its own, a Starlark script: experimental, run only
with `--trust`, and not implemented yet
([decision 0100](../../.decisions/0100-how-a-built-in-is-customized.md)). See
[built-ins from public parts](../design/built-ins-from-public-parts.md).

Conventions are sugar over code: each convention builds a named stage that the
built-in's library also exports, and each built-in's conformance test checks
that a convention and the stage it stands for give the same extraction. A team
that outgrows a convention moves it into code without changing what is drawn.

Built-ins adopt conventions one at a time. These read them:

| Built-in                                                   | Sections | Notes                                                                         |
| ---------------------------------------------------------- | -------- | ----------------------------------------------------------------------------- |
| [`prisma-schema`](../builtins/extractors/prisma-schema.md) | `fields` | Documentation tags (`/// @pii`); no `naming`, since Prisma applies none       |
| [`go-orm-schema`](../builtins/extractors/go-orm-schema.md) | `naming` | `tables` only: the tables xorm or GORM names, not those a `TableName()` names |

A built-in that reads no conventions rejects `inputs.conventions` when its
definition loads.

## The shape

`inputs.conventions` is an object of sections. A section means the same in every
built-in that reads it, so a team that uses two built-ins writes one vocabulary:

- **Shared sections** every built-in can read: `fields`, data a built-in draws
  on its items.
- **Per-format sections**, shared by the built-ins whose model has them:
  `naming`, for the database built-ins whose ORM derives names.

More shared sections (`groups`, `references`, `exclude`, `mark`) and per-format
ones (`workloads`, `macros`) are added as built-ins adopt them; until then, a
definition that names one fails to load. Sections only ever gain fields.

The schema is published at
`https://schemas.projections.githubnext.com/conventions/v0.json`
([reference](../reference/schemas/conventions.md)). Its root is the union of the
sections. A built-in that adopts conventions adds its own sections as a `$defs`
entry named for it (`prismaSchema`, `goOrmSchema`), which the
[definition schema](../reference/schemas/definition.md) applies to a definition
that names the built-in, so an editor completes and checks them.

### When a definition loads

The CLI checks a built-in's conventions when it loads the definition, before it
extracts anything: in `projections check`, `view`, CI and every other command.
Each problem names where it is, as a JSON pointer into the definition:

- a section the built-in doesn't read (`/inputs/conventions/columns`), and for a
  shared one it declines, why;
- an unknown field, a missing tag, or a kind the built-in draws no data on;
- a data key the built-in already draws on that kind (`type` on a column);
- a CEL hook (`fields.<key>.value`, `naming.<rule>.name`), which built-ins no
  longer take: the problem says to use a stage in your own language instead.

Conventions are part of the definition, so its digest covers them: changing one
makes the extractions it produced incomparable, as changing any input does.

## `fields`

Data a built-in draws on its items. Each entry's key is the data key it sets;
`on` lists the kinds of item it is drawn on, as the extraction names them; and
`tag` gives its value:

```json
{
  "fields": {
    "pii": { "on": ["column"], "tag": "pii" },
    "owner": { "on": ["table", "view"], "tag": "owner" }
  }
}
```

`tag` is a documentation tag, written without its `@`. A documentation line that
starts with `@` and the tag's name carries it: the field is `true` for the tag
alone (`/// @pii`) and the tag's text when it has some (`/// @owner payments` is
`"payments"`). Without the tag, the item has no such field. A tag written twice
keeps its first. A value a tag can't give as written, such as `@retention 30` as
a number of days, is a stage of your own.

A data key is a letter followed by letters, digits, `_`, `-` or `.`. It can't be
one the built-in already draws on that kind. A section holds at most 256 fields.

## `naming`

For the database built-ins whose ORM derives table and column names from names
in code (a GORM `NamingStrategy`, a JPA physical naming strategy, Drizzle's
`casing`). A rule applies only to a name the ORM derives, never to one the
schema states, and after the ORM's own default:

```json
{
  "naming": {
    "tables": { "prefix": "shop_" },
    "columns": { "case": "snake" }
  }
}
```

A rule is `prefix`, `suffix` and `case`: the ORM's name, put in `case` (`snake`,
`camel` or `pascal`) if given, between the prefix and the suffix. Words split at
`_`, `-`, spaces and case changes, and a run of capitals is one word
(`HTTPServer` is `http_server` in snake case). A name these can't give, such as
one that depends on the name in code, is a stage of your own.

Prisma names tables and columns only with `@@map` and `@map`, so `prisma-schema`
doesn't read `naming`.

## CEL hooks, removed

Conventions once took CEL hooks (`fields.<key>.value` and `naming.<rule>.name`).
They're removed: a definition that gives one fails to load, naming where it is
and saying to use a stage in your own language instead. The
[schema](../reference/schemas/conventions.md) still describes them, marked
deprecated, so it stays additive within v0; they leave it before 1.0. CEL stays
the language of [custom comparators](comparisons.md#comparator-files) and
[structural rules](structural-rules.md).
