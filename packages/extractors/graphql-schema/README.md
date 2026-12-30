---
description: "The types, fields, arguments and directives a committed GraphQL schema declares (api/v0)"
---

# GraphQL schema — `api/v0`

`graphql-schema` reads the schema a repository's committed GraphQL SDL files
define: every type, field, argument, enum value and directive. It runs nothing
(no server, no code generator, no network) and needs no `--trust`. It is drawn
by the [api renderer](../../renderers/api/README.md), and its template names the
[`api-compatibility`](../../comparators/api-compatibility/README.md) comparator,
whose GraphQL rules mark the changes that break clients.

```json
{
  "id": "graphql-schema",
  "title": "GraphQL schema",
  "extractor": "graphql-schema",
  "renderer": "api",
  "inputs": { "paths": ["api/schema/*.graphql"] },
  "comparator": "api-compatibility"
}
```

## Inputs

| Input     | Meaning                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `paths`   | Globs selecting the SDL files that make up the schema; default every `.graphql`, `.graphqls` and `.gql` file |
| `exclude` | Globs to skip                                                                                                |

The selected files are one schema, as a GraphQL server reads them: a type
defined in one file and extended (`extend type Query { … }`) in another is one
type. A type that is only ever extended, as in a federated subgraph, is read
from its extensions. Files with only operations and fragments, such as a
client's queries, are skipped, as are the operations and fragments in a schema
file. A file that doesn't parse fails the extraction, naming the file and line.

## What is extracted

- **Types.** Each object, interface, union, enum, input and scalar type is a
  declaration labelled with its name, its signature its definition's first line:
  `type User implements Node & Entity`, `union SearchResult = User | Post`.
- **Members.** Each field (`posts(first: Int = 10, after: String): [Post!]!`),
  input field (`status: Status = DRAFT`) and enum value is a declaration its
  type contains. A field's arguments are in its signature, so a changed argument
  marks its change in place.
- **Directives.** Each directive definition is a declaration
  (`@auth(requires: Role = ADMIN) repeatable on OBJECT | FIELD_DEFINITION`). The
  directives applied to a declaration are its attributes: `@deprecated` as
  `deprecated` with its reason, every other one by its name with its arguments
  (`@key` `fields: "id"`). A directive applied more than once is one attribute
  holding each application's arguments (`(fields: "id") (fields: "sku")`), and
  the declaration's `data.directives` lists every application in order (an
  argument's, `data.arguments.<name>.directives`), so moving one among the
  others shows. `@deprecated(reason: null)` reads as an empty reason, unlike
  `@deprecated`'s default. An argument's directives are attributes of the field
  that declares it (`first deprecated`).
- **The schema.** The `schema` declaration lists the root operation types
  (`schema { query: Query, mutation: Mutation }`), those a schema definition
  names or else the types named `Query`, `Mutation` and `Subscription`, with any
  an `extend schema` names in their place.
- **Descriptions** are each declaration's `data.description`, and its arguments'
  are `data.arguments.<name>.description`, so a change to one shows on its
  declaration without crowding its signature.
- **IDs** are `type:<Name>` for a type of any kind, so a type that changes kind
  is one modified declaration, `type:<Name>.<member>` for its members,
  `directive:<name>` and `schema`.
- **Contract facts** (`data.contract`) are what the `api-compatibility`
  comparator's GraphQL rules read: each declaration's kind (`term`: `object`,
  `field`, `input-field`, `enum-value`, …), a field's type and arguments, an
  input field's optionality, a union's members, the interfaces a type implements
  and, in `native`, an input field's default, a directive's locations and
  repeatability and the schema's roots. The rules read applied directives from
  the attributes, so a change to one shows once. Arguments, union members,
  interfaces and directive locations are listed by name, since GraphQL ignores
  their order, so reordering them in the source changes only the signature,
  which the rules read as presentation. The extraction declares
  `metadata.ecosystem: "graphql"`.

## Extending

A team's conventions, such as an `@internal` directive on what it doesn't
publish or an owner named in a type's description, are stages of its own on top
of this built-in, in a small custom extractor: see
[Extending](../graphql/README.md#extending) in the library's README.

**Without Rust (experimental):** the same stages can be a
[Starlark script](../../../docs/guides/starlark-scripts.md#graphql-schemas) the
CLI runs itself, with no toolchain or build. The definition names the built-in
and the script, and runs with `--trust`. A script reads the directives applied
to each declaration, with their arguments:

```python
load("@projections/graphql", "graphql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return graphql.defaults(options).after(graphql.DIRECTIVES, stage("acme/conventions", conventions))

def conventions(context):
    for declaration in context.declarations():
        internal = [d for d in declaration["directives"] if d["name"] == "internal"]
        if internal and context.declaration(declaration["id"]):
            context.remove(declaration["id"])
    for declaration in context.declarations():
        for line in declaration["data"].get("description", "").splitlines():
            if line.startswith("Owner: "):
                context.attribute(declaration["id"], "owner", line[len("Owner: "):])
```

```json
{
  "id": "graphql",
  "extractor": { "builtin": "graphql-schema", "script": ".github/projections/graphql/extract.star" },
  "renderer": "api"
}
```

[`tests/script.rs`](tests/script.rs) checks that a script's conventions give
exactly the extraction the same stage in Rust does.

## Tests

```sh
cargo test -p projections-extractor-graphql-schema
```

`tests/fixtures/storefront` is a storefront's schema, split across files beside
a file of its own queries, at two revisions; their extractions are goldens
(`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them).
