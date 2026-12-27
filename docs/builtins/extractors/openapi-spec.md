# OpenAPI

This extractor reads a committed OpenAPI 3.x or Swagger 2.0 document, JSON or
YAML, and lists the HTTP API it declares: every operation with its parameters,
request body and responses, every named schema with its properties, every shared
parameter, request body and response, and every security scheme. When you
compare two revisions in a pull request, it answers one question: how does this
change the API's contract?

<!-- generated: facts -->

- ID: `openapi-spec`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/openapi.json`, `**/openapi.yaml`,
  `**/openapi.yml`, `**/swagger.json`, `**/swagger.yaml`, `**/swagger.yml`,
  `**/*.json`, `**/*.yaml`, `**/*.yml`

<!-- end generated: facts -->

## When to use it

Use this extractor in any repository that commits an OpenAPI or Swagger
document, whether written by hand or generated from code (ASP.NET's Swashbuckle,
FastAPI, springdoc, NSwag and the like) and checked in. A raw diff of a
generated document is thousands of reordered lines; this lists the operations
and schemas that actually changed, each as a signature.

It reads only the document at each revision: no generator, no toolchain, no
network and no `--trust`, so it is quick on any commit in your history. It shows
what the document says, so a generated document has to be regenerated and
committed for a code change to show up.

What the document says and what the code serves can disagree. In a NestJS
application, [`nestjs-routes`](nestjs-routes.md) lists the routes the
controllers' decorators declare: a handler added without updating a hand-written
document shows there and not here, and a document `@nestjs/swagger` generates
when the application runs, and never commits, shows only there. A repository
with both can keep both projections to see the drift.

## What it reads

Point `document` at the file. `projections explore` proposes one projection per
API: any JSON or YAML file whose top level declares `openapi: 3.x` or
`swagger: "2.0"`, whatever it's named, skipping GitHub Actions workflows (an
`openapi.yml` under `.github/workflows/` is one), tests, fixtures, examples,
vendored code and scaffolding templates. Test fixtures include directories such
as `test-fixtures/` and `testdata/`, named in any case (`testData/`,
`Fixtures/`). Documents with the same title and operations (each method and
path, under its base path) describe the same API, such as a Swagger 2.0 source
and the OpenAPI 3 document generated from it: explore proposes the source
(Swagger 2.0 before OpenAPI 3, then one outside generated or build output) and
names the others. The document is also the projection's scope, so commits that
don't touch it reuse the previous extraction.

Each operation is a row labeled with its method and path (`GET /pets`). Its
signature reads like a function: its `operationId`, its parameters (each with
its location, type and default) and request body, then its responses by status
code:

```text
listPets(query limit?: integer(minimum: 1, maximum: 100) = 20) → 200: Pet[], default: Error
```

An operation's own parameters, and the properties of an object its request body
or a response declares in place (a multipart form's fields included), are
entities the operation contains. The [`api`](../renderers/api.md) renderer draws
them inside the operation's row, under **Parameters** or **Parameters and
properties**, never as routes of their own.

Each named schema (`components.schemas`, or Swagger's `definitions`) is a row
too. An object schema contains a row for each of its properties
(`readonly id: integer`, `tag?: string`) and says which schemas it extends
through `allOf`. An enum schema reads `enum(string)` and contains a row for each
of its values (`"available"`, `"pending"`), so a value added to an enum of
dozens is a row of its own. Other schemas are their type, such as `Pet[]` or
`Cat | Dog discriminated by petType`. Security schemes are rows such as
`oauth2 implicit(read:pets, write:pets)`.

Shared parameters, request bodies and responses (`components.parameters`,
`components.requestBodies` and `components.responses`, or Swagger's top-level
`parameters` and `responses`) are rows of their own, such as `NotFound` reading
`Error`. Wherever the document references a schema, or a shared parameter,
request body or response, with `$ref`, it reads as its name, so a change to it
shows once, on its own row.

After a row's signature come its attributes: an operation's `security` (the
requirements it is under, alternatives joined with `|`), each header its
responses declare (`500 header X-Correlation-Id` reading `required string`; a
shared response lists its own headers), the `x-` extensions the `extensions`
input keeps (each a name or a prefix ending in `*`, such as
`["x-permission", "x-acme-*"]`), and, muted so they never outweigh the row, its
types' `format` and `pattern`. A changed attribute marks its change in place, as
a signature does.

## Options

<!-- generated: inputs -->

| Input        | Meaning                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `document`   | Path of the OpenAPI 3.x or Swagger 2.0 document, JSON or YAML.                                                  |
| `extensions` | Array of x- extension names to keep as attributes, each exact or a prefix ending in * (x-acme-*); default none. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public
[`openapi`](../../../packages/extractors/openapi/README.md) library. When your
document follows a convention of its own, such as `x-internal` on the operations
you don't publish or an `x-audience` that says who may use a declaration, write
it as a pass of your own and assemble it with the built-in's components in a
small typed program, run as a custom extractor, without forking the built-in.
Each declaration keeps the part of the document it was read from, so the pass
reads your convention there. See
[Extending](../../../packages/extractors/openapi-spec/README.md#extending).

## What a comparison shows

The [`api`](../renderers/api.md) renderer lists operations, then schemas with
their properties, then security schemes.

- **Added or removed operations**, schemas, properties and security schemes.
- **Modified operations**: a parameter added, removed, renamed or retyped, a
  constraint or default changed, a request body or response changed, an
  operation deprecated or put under different security, a response header added,
  removed, retyped or made required, a kept extension changed. Changed parts of
  the signature and attributes are struck through and underlined in place.
- **Modified shared parameters, request bodies and responses**, once each,
  rather than on every operation that uses them.
- **Modified schemas and properties**: a property retyped or made required, a
  schema extending another.
- **Added or removed enum values**, each its own row under its enum.

Operations are identified by their `operationId`, so moving one to a new path
shows as a modification rather than a removal and an addition. Because schemas
read as their names, a change to a shared schema such as `Pet` shows once, on
`Pet` and its properties, not again on every operation that returns a `Pet`; the
same goes for shared parameters, request bodies and responses.

The summary bar shows the total count and changes (`25 declarations +4 −1 ~3`).

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "openapi-spec",
  "id": "openapi-spec",
  "inputs": {
    "document": "openapi.yaml"
  },
  "renderer": "api",
  "title": "OpenAPI"
}
```

<!-- end generated: definition -->

## Limitations

- Only the document itself is read. A `$ref` to another file reads as the name
  it points at, and isn't followed; a diagnostic names it.
- Summaries, descriptions, examples and `x-` extensions (other than those the
  `extensions` input names) aren't extracted, so documentation-only edits show
  no change.
- Servers, callbacks, links and parameter serialization (`style`, `explode`)
  aren't described, nor are response headers' descriptions, as documentation.
- Changes aren't classified as breaking or compatible: the
  [`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
  comparator has no rules for HTTP APIs.
- The `api` renderer displays up to 500 declarations, though always every change
  with the declarations containing it; the host's table view shows all of them.

## Related

- [`api`](../renderers/api.md) — the renderer that lists the operations and
  schemas.
- [`rails-routes`](rails-routes.md) — a Rails application's routes, read from
  `config/routes.rb`.
- [`nestjs-routes`](nestjs-routes.md) — a NestJS application's routes, read from
  its controllers rather than a document.
- [The default comparator](../comparators/default.md) — determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/openapi-spec/README.md)
for how the document is read, how types are written and how the extraction is
structured.

## Build your own

Consider writing a custom extractor if the committed document doesn't capture
what you need:

- **An API that isn't committed as a document**, generated at build time by
  running the application or its generator with `--trust`. Comparing history
  then needs an environment that can build each revision.
- **Several documents as one API**, such as one per service or one split across
  files with `$ref`s between them, merged before listing.
- **Breaking-change rules for your API**, a comparator file classifying each
  change by your own compatibility policy.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**:

```sh
projections init <id> --language node --renderer api
```

An extractor can be any program that prints an extraction. Test your changes as
you go with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the [`api/v0` schema](../../reference/schemas/api.md)
documents the fields the `api` renderer expects.
