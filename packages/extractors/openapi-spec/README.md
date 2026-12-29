---
description: An OpenAPI 3.x or Swagger 2.0 document's operations, schemas, shared parameters and responses, and security schemes (api/v0)
---

# OpenAPI — `api/v0`

`openapi-spec` describes the HTTP API a committed OpenAPI 3.x or Swagger 2.0
document declares, JSON or YAML: one `operation` per operation, one `schema` per
named schema with a `property` for each property it declares (or a `value` for
each value an enum allows), one `parameter`, `request-body` or `response` per
shared one, and one `security-scheme` per security scheme. The
[`api`](../../renderers/api/README.md) renderer lists them, each with a
signature that reads like a declaration in code.

```json
{
  "id": "api",
  "extractor": "openapi-spec",
  "inputs": {"document": "api/openapi.yaml"}
}
```

- `inputs.document`: the document's path. Explore proposes one projection per
  API it finds: a file named `openapi` or `swagger` (`.json`, `.yaml`, `.yml`),
  or any JSON or YAML file whose top level declares `openapi: 3.x` or
  `swagger: "2.0"`, outside tests, fixtures, examples, vendored code and
  scaffolding templates. Documents with the same title and operations (each
  method and path, under its base path) are one API, such as a Swagger 2.0
  source and the OpenAPI 3 document generated from it: explore proposes the
  source (Swagger 2.0 first, then one outside generated or build output, then
  the shorter path) and names the others in `basis.sameApi`. A document whose
  path items are `$ref`s, which explore doesn't follow, is proposed on its own.
- `inputs.extensions`: the `x-` extensions to keep as attributes, each a name
  (`x-permission`) or a prefix ending in `*` (`x-acme-*`); none by default.

The built-in is composable: it is the default composition of the public
[`openapi`](../openapi/README.md) library's stages, and this crate only
describes it. A convention of your own, such as leaving out the operations your
document marks `x-internal`, is a stage a small custom extractor adds on top;
see [Extending](#extending).

## How the document is read

Statically, and only the document: no generator, toolchain, network or trust, so
it is quick and works on every revision. The input is also the projection's
[scope](../../../docs/runner/execution.md#scopes), so a commit that doesn't
touch the document reuses its extraction.

- JSON is parsed with every number as it is written: unlike the Engine's reader,
  which holds numbers to JavaScript's safe-integer range, it reads an `int64`
  bound such as `9223372036854775807` exactly, and keeps an integer past 64 bits
  as its digits. YAML is parsed by the SDK's `parse_yaml` (YAML 1.2's core
  schema, so YAML's unquoted `swagger: 2.0` reads as Swagger 2.0).
- A local `$ref` to a schema or to a shared parameter, request body or response
  is not followed: it reads as its name, `Pet` or `NotFound`, so a change to it
  shows once, on its own declaration, not on every operation (or other shared
  declaration) that uses it. In Swagger 2.0 an operation whose own `produces` or
  `consumes` differ from the document's writes them after a shared response or
  body it uses, `404: NotFound (application/xml)`, as the shared one is written
  with the document's. Other local `$ref`s (a path item in
  `#/components/pathItems`, a security scheme) are followed, up to 16 in a
  chain.
- A `$ref` to another file (`common.yaml#/components/schemas/Error`) reads as
  the name it points at and isn't followed; a diagnostic names it, as it does a
  local `$ref` that points at nothing.

## What the extraction contains

Swagger 2.0 and OpenAPI 3.x read alike: `definitions` are schemas as
`components.schemas` are, `securityDefinitions` security schemes, and a Swagger
`in: body` parameter or its `formData` fields the request body.

- `operation`: identified by its `operationId`, `operation:listPets`, so moving
  it to another path is a modification, not a removal and an addition. An
  operation without an `operationId`, or whose `operationId` another operation
  shares (with a diagnostic), is identified by method and path,
  `operation:GET /pets/{petId}`. Its label is its method and path. Its signature
  is its `operationId`, its parameters by name and its request body, then its
  responses:

  ```text
  listPets(limit, status) → 200: Pet[], default: Error
  ```

  Parameters are listed by location (path, in the order the path names them,
  then query, header and cookie, each by name); the path item's parameters
  apply, and the operation's own override them. The body is `body` (`body?` when
  it is optional). Media types are written after a type unless they are only
  `application/json`: `body: NewPet (application/json, application/xml)`.
  Responses are listed by status code, ranges (`5XX`) then `default` after
  numbers, each with its content's type. An object a body or response declares
  in place, with properties of its own, reads `{…}` and what else it says, as a
  named object schema does (`{…}(additionalProperties: false) | null`): its
  properties are members (below). `deprecated` precedes a deprecated operation.
  Data: `signature`, `method`, `path`, `operationId`, `tags` and `attributes`
  (see below), each left out when it would be empty.

  An operation contains what it declares in place, each a member of its own, so
  a change to one is one row rather than a highlight in a long signature, and a
  comparator can classify it:

  - `parameter`: each of its own parameters (a shared one is a declaration of
    its own), identified by the operation's ID, its location and its name,
    `operation:listPets query status`. Its signature has its location, `?` when
    it is optional (a path parameter never is), its type and its default:
    `query status?: Status`. `deprecated` precedes a deprecated one.
  - `property`: each property of an object its request body or a response
    declares in place, identified by the operation's ID, where it is declared
    (`body`, or the response's status code) and its name,
    `operation:register 200 queue_id`; the media type follows the place when
    several media types declare different members there (a description or an
    example doesn't make them different). A Swagger 2.0 form field is a property
    of the body. Its signature is a member, as a schema's property's is:
    `caption?: string(maxLength: 140)`.

- `webhook`: an OpenAPI 3.1 webhook, as an operation, identified by its name and
  method, `webhook:newPet POST`, with `webhook` in place of `path`.
- `schema`: identified by its name, `schema:Pet`. An object schema with
  properties reads `object`, with its constraints, what additional properties it
  allows and the schemas it extends, those its `allOf` references
  (`object extends Pet`), and contains its properties. An enum schema (one with
  `enum` and no properties) reads `enum` and the type of its values,
  `enum(string)` or `enum(string | null)`, and contains its values. Any other
  schema is its type expression: `Cat | Dog`, `Pet[]`. A discriminator is
  written after it: `discriminated by petType`.
- `property`: identified by its schema's ID, a space and its name,
  `schema:Pet id`, so a schema's properties follow it. Its signature is a
  member, `readonly id: integer`, `tag?: string`, `indoor?: boolean = true`. The
  properties of an `allOf`'s inline members are the schema's own; a referenced
  member's are that schema's.
- `value`: a value an enum schema allows, identified by its schema's ID, a space
  and the value as JSON, `schema:Status "sold"`, so an enum's values follow it,
  each once in the order the enum lists them. Its label is the value (a string
  unquoted) and its signature the value as JSON, `"sold"`. A value added to or
  removed from an enum is an added or removed row, and the enum itself is
  unchanged.
- `parameter`, `request-body` and `response`: a shared one
  (`components.parameters`, `components.requestBodies`, `components.responses`,
  or Swagger's top-level `parameters` and `responses`), identified by its kind
  and name, `parameter:limit`, `response:NotFound`. Its signature is the
  parameter as an operation would list it
  (`query limit?: integer(minimum: 1) = 20`), or the body's or response's type.
- `security-scheme`: identified by its name, `security:petstore_auth`; its
  signature is its type and how it is used: `apiKey in header X-API-Key`,
  `http bearer (JWT)`, `oauth2 implicit(read:pets, write:pets)`.

A declaration's `data.attributes` are what its contract says beside its
signature, each a `name` and a `value`, in order: an operation's `security`, the
requirements it is under (its own, else the document's), its alternatives joined
with `|`, each its schemes joined with `+` and `anonymous` for an empty one;
each header its responses declare in place, named for the status code and header
(`500 header X-Correlation-Id`), its value its type after `deprecated` and
`required` when it is (`required string`), a header described by its `content`
with its media type unless only JSON (`string (text/plain)`), one in another
file by the name its last reference points at, sorted by name without case and
leaving out `Content-Type` (a shared response lists its own,
`header Retry-After`, so a header added to it shows once); the `x-` extensions
`inputs.extensions` keeps, each its value as text (a string as itself unless it
would read as JSON, `"true"`, which is quoted; anything else as JSON); then its
types' `format` and `pattern`, marked `quiet` (named for where they are: a media
type when there are several, `body.text/plain pattern`, a composition member,
`oneOf[1] pattern`, or `not pattern`; an operation's own parameter and a
property it declares in place have their own, on their member), which the api
renderer draws muted so a changed pattern doesn't outweigh its row. A
declaration without attributes has no `data.attributes`.

Types are written as type expressions: a reference is the schema's name;
validation keywords follow the type, `string(maxLength: 36)` (`format` and
`pattern` are quiet attributes); an array is its item type and `[]`; an inline
enum or `const` its literals joined with `|`; `oneOf` a union, `allOf` an
intersection (`&`) and `anyOf` `anyOf(Cat, Dog)`; `nullable`, `x-nullable` and a
`null` type or alternative add `| null`; an inline object is its members,
`{ id: integer, tag?: string }` (`{…}` beyond three levels), and a map
`{[key: string]: Pet}`.

Every item's evidence names the document, at the line of the key that declares
it: an operation's method under its path or webhook, or a schema's, property's,
shared component's or security scheme's name (a property an inline `allOf`
member declares, at its name there). An operation of a path item a `$ref` names
is at the path's key. So a structural rule's violation lands on that line of a
pull request's diff, and since the default comparator ignores evidence, an item
that moves within the document is no change. Metadata records the document, the
specification and its version, the API's title and version, and the extraction's
limitations.

## What it leaves out

Summaries, descriptions, examples and extensions (`x-*`) other than those
`inputs.extensions` keeps aren't extracted, so editing documentation changes
nothing. Neither are servers, callbacks, links and parameter serialization
(`style`, `explode`), nor response headers' descriptions. Declarations carry no
`data.contract`, so the
[`api-compatibility`](../../comparators/api-compatibility/README.md) comparator
doesn't classify their changes.

It reads what the document says, not what the code serves. A NestJS
application's routes, as its controllers declare them, are
[`nestjs-routes`](../nestjs-routes/README.md)'; the two can disagree (a handler
added without updating the document, or a document `@nestjs/swagger` generates
at run time that isn't committed), and keeping both projections shows the drift.

## Extending

`inputs.extensions` keeps an `x-` extension as it is written. A convention says
more: an operation marked `x-internal: true` isn't part of the published API, or
an `x-audience` should read as who may use a declaration. Write it as a stage of
your own on top of the built-in. The extension is a custom extractor: a small
Rust program that runs the library's `run` with the default composition and your
stage. Each declaration keeps the object of the document it was read from, so
the stage reads the convention there, then removes the declaration (with its
members) or adds an attribute. It writes every other declaration as the built-in
does, under the same IDs:

```rust
use projections_extractor_openapi::{STAGE_SECURITY, Stage, defaults};

fn main() -> std::process::ExitCode {
    let internal = Stage::new("internal", |api| {
        let hidden: Vec<String> = api
            .declarations
            .iter()
            .filter(|declaration| declaration.object.is_some_and(|object| object["x-internal"] == true))
            .map(|declaration| declaration.id().to_owned())
            .collect();
        for id in hidden {
            api.remove(&id);
        }
        Ok(())
    });
    projections_extractor_openapi::run(|options| defaults(options).after(STAGE_SECURITY, [internal]))
}
```

```json
{
  "id": "api",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/api/Cargo.toml"],
    "sources": ["tools/api"]
  },
  "renderer": "api",
  "inputs": { "document": "api/openapi.yaml" }
}
```

The [`openapi` README](../openapi/README.md) describes the core (`Document`, the
`Api` stages share, `Declaration`), the stages, and the complete example its
extension conformance test runs.

**Without Rust (experimental):** the same stage can be a
[Starlark script](../../../docs/guides/starlark-scripts.md) the CLI runs itself,
with no toolchain or build. The definition names the built-in and the script,
and runs with `--trust`:

```python
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return openapi.defaults(options).after(openapi.SECURITY, stage("acme/internal", internal))

def internal(context):
    hidden = [d["id"] for d in context.declarations() if context.object(d["id"]).get("x-internal") == True]
    for id in hidden:
        context.remove(id)
```

```json
{
  "id": "api",
  "extractor": { "builtin": "openapi-spec", "script": ".github/projections/api/extract.star" },
  "renderer": "api",
  "inputs": { "document": "api/openapi.yaml" }
}
```

[`tests/script.rs`](tests/script.rs) checks that a script's conventions give
exactly the extraction the same stage in Rust does, and runs the worked example,
[`examples/extractors/openapi-house-rules`](../../../examples/extractors/openapi-house-rules/README.md).

## Tests

```sh
cargo test -p projections-extractor-openapi-spec
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte; `PROJECTIONS_UPDATE_GOLDEN=1` rewrites them.

`tests/fixtures/petstore` is an OpenAPI 3.0 YAML document at two revisions;
their extractions are goldens and the api renderer's OpenAPI scenario
(`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them). `tests/fixtures/swagger` is a
Swagger 2.0 JSON document.
