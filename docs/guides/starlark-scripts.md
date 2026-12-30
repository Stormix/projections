# Customize a built-in with a Starlark script

> **Experimental.** Starlark scripts are an experiment
> ([decision 0100](../../.decisions/0100-how-a-built-in-is-customized.md)),
> offered by `openapi-spec`, `kubernetes-resources`, `sql-schema`,
> `graphql-schema` and `terraform-modules`. What a script can call may change in
> any release; the changelog says when it does.

Some built-in extractors read formats that belong to no programming language:
OpenAPI documents, Kubernetes manifests, SQL DDL, GraphQL SDL and Terraform
configuration, and later others such as Dockerfiles. They're bundled with the
CLI, in Rust. Until now, a team that wanted its own conventions on top of one
(leave out internal operations, name the team that owns each one) had to write a
custom extractor in Rust: a toolchain and a build for a few lines of house
rules.

A **Starlark script** does the same in a few lines the CLI runs itself.
[Starlark](https://github.com/bazelbuild/starlark/blob/master/spec.md) is the
small, deterministic dialect of Python that Bazel and Buck2 use for their build
files. A script composes the built-in's pipeline exactly as a custom extractor
in Rust or TypeScript does: it starts from the built-in's `defaults(options)`
and puts stages of its own `before` or `after` one of the built-in's, `replace`s
one or leaves one out (`without`), by the built-in's stage names
([named stages](../../.decisions/0019-extractors-are-stage-pipelines.md)).

## A script

The worked example,
[`examples/extractors/openapi-house-rules`](../../examples/extractors/openapi-house-rules/README.md),
leaves out internal operations, names the team that owns each operation and
warns about a `DELETE` anyone may call:

```python
load("@projections/openapi", "openapi")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    rules = house_rules(include_internal = inputs.get("includeInternal", False))
    return openapi.defaults(options).after(openapi.OPERATIONS, rules)

def house_rules(include_internal):
    def run(context):
        for operation in context.declarations(kind = "operation"):
            if not include_internal and context.object(operation["id"]).get("x-internal") == True:
                context.remove(operation["id"])
    return stage("acme/house-rules", run)
```

The definition names the built-in and the script, a path relative to the
definition's project:

```json
{
  "id": "public-api",
  "title": "Public API",
  "extractor": {"builtin": "openapi-spec", "script": ".github/projections/public-api/extract.star"},
  "renderer": "api",
  "inputs": {"document": "openapi.yaml", "includeInternal": false}
}
```

`inputs` holds the built-in's own inputs, checked as usual, and any the script
reads for its own settings (`includeInternal` here), passed through untouched.

A script runs only with **`--trust`**, like any custom extractor. It's code from
the repository, and the evaluator isn't a security boundary: its maintainers say
it shouldn't be considered secure against malicious code, and its memory
management uses `unsafe` Rust. Running scripts in a sandbox the operating system
enforces is what would let them run without `--trust`
([0053](../../.decisions/0053-a-definition-names-its-script-and-built-in.md)).

## What a script has

- **`pipeline(options, inputs)`**, which the script defines, returns the
  pipeline. `options` are the built-in's own options as it read them (for
  `openapi-spec`, `document` and `extensions`), and `inputs` all of the
  definition's inputs.
- **`load("@projections/openapi", "openapi")`** gives the built-in's module:
  - `openapi.defaults(options)`, the built-in's pipeline.
  - The stage names: `openapi.EXTENSIONS`, `openapi.OPERATIONS`,
    `openapi.SHARED`, `openapi.SCHEMAS` and `openapi.SECURITY`
    (`"openapi-spec/operations"` and so on).
  - A factory for each stage: `openapi.extensions(patterns)`,
    `openapi.operations()`, `openapi.shared()`, `openapi.schemas()` and
    `openapi.security()`, to rebuild one with other options:
    `openapi.defaults(options).replace(openapi.EXTENSIONS, openapi.extensions(["x-acme-*"]))`.
  - `openapi.VERSION`, the version of this module (`0` while it's experimental).
    `load("@projections/openapi@0", "openapi")` fails before the script runs
    when the CLI's is another.
- **`load("@projections/sdk/extractor", "stage")`** gives `stage(name, run)`: a
  stage named `name` (stable and namespaced, such as `"acme/house-rules"`) that
  calls `run(context)`.
- **A pipeline** has `before(name, *stages)`, `after(name, *stages)`,
  `replace(name, stage)`, `without(name)` and `names()`. Naming a stage the
  pipeline doesn't have, or adding a second stage with a name it has, fails
  where the script calls it, listing the stages it has.

### The context

A stage's `run(context)` reads and changes what the built-in's stages share.
What it reads are plain dicts and lists, copies: changing one changes nothing
until the script writes it back through a method.

| Method                            | What it does                                                                                                                                                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `declarations(kind = None)`       | The declarations read so far, in order, each an `api/v0` entity (`id`, `kind`, `label`, `data`, `evidence`). With `kind`, only those of it: `operation`, `webhook`, `type`, `member`, …                                      |
| `declaration(id)`                 | One declaration, or `None`.                                                                                                                                                                                                  |
| `object(id)`                      | The object of the document a declaration was read from (an operation, a parameter, a schema), where a convention such as `x-internal` is written; `{}` for one without its own.                                              |
| `remove(id)`                      | Removes a declaration, the members it contains and every relationship to them, so nothing is left pointing at it.                                                                                                            |
| `attribute(id, name, value)`      | Adds an attribute to a declaration, where the built-in writes the `x-` extensions it keeps.                                                                                                                                  |
| `add(entity, evidence_from = [])` | Adds a declaration: a dict with at least `id`, `kind` and `label`. Use an ID prefix of your own (`team:`). Its evidence is that of the declarations `evidence_from` names, then the script's line; its confidence `derived`. |
| `relate(kind, source, target)`    | Relates two declarations, such as `"contains"`.                                                                                                                                                                              |
| `warn(message, at = None)`        | Reports one of the extraction's warnings, at the declaration `at` names (where the document declares it), else at the script's line.                                                                                         |

An operation's or webhook's dict also has `security`: what it requires, as
OpenAPI writes it (its own `security`, else the document's). It's a list of
alternatives, each a dict from a scheme's name to its scopes, such as
`[{"petstore_auth": ["read:pets"]}]`; `{}` is an alternative anyone meets, `[]`
requires nothing, and `None` means the document declares no security. It isn't
part of the extraction, where the `security` attribute says the same as text.

A method given an ID no declaration has fails, so a misspelled ID can't pass
silently.

What a script writes is JSON: `None`, bools, `int`s of any size, finite
`float`s, strings, lists and dicts with string keys, nested at most 48 deep. An
added declaration's `data` is a dict. Anything else, such as a `struct`,
`float("inf")` or a list that contains itself, fails at the script's line rather
than being written differently. An ID is never shared: `add` and `relate` fail
on one a declaration or relationship already has.

## Kubernetes manifests

`kubernetes-resources` offers the same, as `@projections/kubernetes`:
`"extractor": {"builtin": "kubernetes-resources", "script": "<path>.star"}`. Its
`options` are `paths`, `exclude`, `renderedManifestsPath`, `namespace` and
`helm`, as the built-in read them.

- **`load("@projections/kubernetes", "kubernetes")`** gives
  `kubernetes.defaults(options)`; the stage names `kubernetes.NAMESPACES`,
  `kubernetes.NETWORKING`, `kubernetes.WORKLOADS`, `kubernetes.SCALING` and
  `kubernetes.ACCESS` (`"kubernetes-resources/workloads"` and so on); a factory
  for each (`kubernetes.workloads()`, …); and `kubernetes.VERSION`.
- **The context** reads and changes the resources:

| Method                            | What it does                                                                                                                                                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resources(type = None)`          | The resources read so far, in order, each an `architecture/v0` entity. With `type`, only those of it, as their `data["type"]` says: `apps/Deployment`, `Service`, `networking.k8s.io/Ingress`, …                                                    |
| `resource(id)`                    | One resource, or `None`.                                                                                                                                                                                                                            |
| `object(id)`                      | The object of the manifest a resource was read from, where a convention such as an owner label is written; `{}` for a namespace no manifest declares. A Secret's values, and its `last-applied-configuration` annotation, read `(sensitive value)`. |
| `remove(id)`                      | Removes a resource, what it contains when it's a namespace, and every relationship to them.                                                                                                                                                         |
| `value(id, name, value)`          | Sets one of a resource's values (`data["values"][name]`), where the built-in writes the object's fields: a string, number, bool or `None`.                                                                                                          |
| `add(entity, evidence_from = [])` | Adds a resource: a dict with at least `id`, `kind` and `label`, as for OpenAPI.                                                                                                                                                                     |
| `refer(source, target, field)`    | Refers one resource to another through a field, as the built-in's stages do: references between two resources are one `references` relationship that lists their fields.                                                                            |
| `relate(kind, source, target)`    | Relates two resources with any other kind, such as `"contains"`.                                                                                                                                                                                    |
| `warn(message, at = None)`        | Reports a warning, at the resource `at` names (where its manifest declares it), else at the script's line.                                                                                                                                          |

A team's conventions for its cluster, which name each Deployment's team, warn
about a container without a CPU limit and leave out ServiceAccounts:

```python
load("@projections/kubernetes", "kubernetes")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return kubernetes.defaults(options).after(kubernetes.ACCESS, rules(inputs["team"]))

def rules(team):
    def run(context):
        for deployment in context.resources(type = "apps/Deployment"):
            context.value(deployment["id"], "team", team)
            containers = context.object(deployment["id"])["spec"]["template"]["spec"]["containers"]
            for container in containers:
                if "cpu" not in container.get("resources", {}).get("limits", {}):
                    context.warn("{} has no CPU limit".format(container["name"]), at = deployment["id"])
        for account in context.resources(type = "ServiceAccount"):
            context.remove(account["id"])
    return stage("acme/house-rules", run)
```

`kubernetes-resources`'
[`tests/script.rs`](../../packages/extractors/kubernetes-resources/tests/script.rs)
runs it on a shop's manifests.

## SQL schemas

`sql-schema` offers the same, as `@projections/sql`:
`"extractor": {"builtin": "sql-schema", "script": "<path>.star"}`. Its `options`
are `schema`, `migrations`, `layout`, `dialect`, `exclude` and `types`, as the
built-in read them.

- **`load("@projections/sql", "sql")`** gives `sql.defaults(options)`; the stage
  names `sql.FILES`, `sql.DIALECT`, `sql.APPLY`, `sql.TYPES` and `sql.TABLES`
  (`"sql-schema/files"` and so on); a factory for each, which takes its inputs
  as named arguments and checks them as the definition's are
  (`sql.files(schema = None, migrations = None, layout = None)`,
  `sql.dialect(name = None)`, `sql.apply(exclude = [])`,
  `sql.types(names = [])`, `sql.tables()`); and `sql.VERSION`.
- **The context** reads the schema the apply stage built and writes to it, so a
  team's stage goes after `sql.APPLY`. The tables stage draws the schema as it
  finds it: a stage after `sql.TABLES` can read it, but changing it there fails.

| Method                                       | What it does                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables()`                                   | The tables and views, in the order they were created, each a dict: `name`, `view`, `comments` (the lines above its `CREATE`), `columns` (each with `name`, `type`, `nullable`, `primaryKey`, `default`, `comments` and `options`), `constraints`, `data` and `origin`. |
| `table(name)`                                | One table or view, or `None`.                                                                                                                                                                                                                                          |
| `foreign_keys()`                             | The foreign keys: `from`, `to`, `columns`, `references`, `name`, `onDelete`, `onUpdate`, `data` and `origin`.                                                                                                                                                          |
| `dialect()`                                  | The dialect the schema is read in: `postgresql`, `mysql`, `sqlite`, `sqlserver` or `oracle`.                                                                                                                                                                           |
| `value(table, name, value, column = None)`   | Sets one of a table's values (its entity's `data[name]`), or with `column` one of that column's: a string, number, bool or `None`. A value the built-in draws from the SQL itself, such as a column's `type`, isn't a script's to set.                                 |
| `remove(table)`                              | Leaves out a table or view, and every foreign key from or to it.                                                                                                                                                                                                       |
| `warn(message, table = None, column = None)` | Reports a warning, at the table's or column's line in its SQL file, else at the script's line.                                                                                                                                                                         |

A team's tags, `-- @owner <team>` above a table and `-- @pii` beside a column,
which the `sql-schema` README writes as a Rust stage too:

```python
load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.APPLY, stage("acme/tags", tags))

def tags(context):
    for table in context.tables():
        for comment in table["comments"]:
            if comment.startswith("@owner "):
                context.value(table["name"], "owner", comment[len("@owner "):])
        for column in table["columns"]:
            if "@pii" in column["comments"]:
                context.value(table["name"], "pii", True, column = column["name"])
```

`sql-schema`'s
[`tests/script.rs`](../../packages/extractors/sql-schema/tests/script.rs) checks
that it gives exactly the extraction the Rust stage does.

## GraphQL schemas

`graphql-schema` offers the same, as `@projections/graphql`:
`"extractor": {"builtin": "graphql-schema", "script": "<path>.star"}`. Its
`options` are `paths` and `exclude`, as the built-in read them.

- **`load("@projections/graphql", "graphql")`** gives
  `graphql.defaults(options)`; the stage names `graphql.SCHEMA`, `graphql.TYPES`
  and `graphql.DIRECTIVES` (`"graphql-schema/types"` and so on); a factory for
  each (`graphql.types()`, …); and `graphql.VERSION`.
- **The context** has the methods [OpenAPI's](#the-context) has, except
  `object`: `declarations(kind = None)`, `declaration(id)`, `remove(id)`,
  `attribute(id, name, value)`, `add(entity, evidence_from = [])`,
  `relate(kind, source, target)` and `warn(message, at = None)`. A type's kind
  is `object`, `interface`, `union`, `enum`, `input` or `scalar`; a member's
  `field` or `value`; and the others are `directive` and `schema`.

A GraphQL convention is written in a directive or a description, so each
declaration's dict also has `directives`: those the schema applies to it, in
order, each a dict of its `name` (without `@`) and its `arguments`, from each
argument's name to its value (an enum value as its name, an `Int` of any size
exact). It isn't part of the extraction. A description is the declaration's
`data["description"]`.

The library's conventions, which leave out what's marked `@internal` and name a
type's owner from an `Owner:` line of its description:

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

Removing a type removes its fields too, so the script checks that a declaration
is still there before removing it. `graphql-schema`'s
[`tests/script.rs`](../../packages/extractors/graphql-schema/tests/script.rs)
checks that it gives exactly the extraction the library's Rust stage does.

## Terraform modules

`terraform-modules` offers the same, as `@projections/terraform`:
`"extractor": {"builtin": "terraform-modules", "script": "<path>.star"}`. Its
`options` are `include` and `exclude`, as the built-in read them.

- **`load("@projections/terraform", "terraform")`** gives
  `terraform.defaults(options)`; the stage names `terraform.FILES`,
  `terraform.CONFIGURATION` and `terraform.GRAPH` (`"terraform-modules/graph"`
  and so on); a factory for each (`terraform.files(include = [], exclude = [])`,
  `terraform.configuration(secrets = [])`, `terraform.graph()`); and
  `terraform.VERSION`.
- **Secrets are data.** The configuration stage replaces a string written out in
  full under a name that holds a secret (`password`, `client_secret`, …) with
  `(sensitive value)`. `terraform.configuration(secrets = ["*_dsn"])` adds the
  names a glob matches, as written, to the built-in's rule. Nothing a script
  writes runs while the files are read.
- **The context** reads the modules and declarations the graph stage draws, so a
  team's stage goes after `terraform.GRAPH`; before it, the context fails.

| Method                               | What it does                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entities(kind = None, type = None)` | The modules and declarations, each an `architecture/v0` entity, its arguments as written in `data["values"]`, secrets already replaced. `kind` is `module` (a module's directory or a module call), `resource`, `data-source`, `variable`, `output` or `local`; `type` a resource's or data source's type, such as `aws_s3_bucket`. |
| `entity(id)`                         | One module or declaration, or `None`.                                                                                                                                                                                                                                                                                               |
| `remove(id)`                         | Removes a module or declaration, what a module's directory contains, and every relationship to them.                                                                                                                                                                                                                                |
| `value(id, name, value)`             | Sets one of an entity's values (`data[name]`): a string, number, bool or `None`. A value the graph stage draws from the files, such as `type` or `values`, isn't a script's to set.                                                                                                                                                 |
| `add(entity, evidence_from = [])`    | Adds an entity: a dict with at least `id`, `kind` and `label`, as for OpenAPI.                                                                                                                                                                                                                                                      |
| `relate(kind, source, target)`       | Relates two entities with a relationship of `kind`.                                                                                                                                                                                                                                                                                 |
| `warn(message, at = None)`           | Reports a warning, at the declaration `at` names (where its file declares it), else at the script's line.                                                                                                                                                                                                                           |

The `terraform-modules` README's rule, that a name ending in `_dsn` holds a
secret too:

```python
load("@projections/terraform", "terraform")

def pipeline(options, inputs):
    return terraform.defaults(options).replace(terraform.CONFIGURATION, terraform.configuration(secrets = ["*_dsn"]))
```

`terraform-modules`'
[`tests/script.rs`](../../packages/extractors/terraform-modules/tests/script.rs)
checks that it gives exactly the extraction the README's Rust stage does.

## What a script can't do

A script is deterministic: the same script, inputs and revision give the same
extraction on every machine, so its extractions are cached like the built-in's.

- **No files, network, processes, clock, randomness or environment.** It loads
  only the bundled modules above, and has no `print`. It reads the revision only
  through the context.
- **Bounded.** A script has an execution budget (ten million steps, each a
  function call or loop iteration) across its whole run, and a call depth of
  100, and it runs in the built-in's own process under its memory ceiling and
  timeout. A script that runs past them fails its extraction, the same way on
  every machine.
- **Standard Starlark.** No `while`, no classes, no `try`; strings aren't
  iterable (use `.elems()`). Type annotations and keyword-only arguments are
  allowed, and `struct`, `json` and `set` are there besides the standard
  library.

## When it fails

A script's failure is the extraction's, with its first diagnostic at the
script's line and column and a code that says what kind it is:

| Code              | When                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- |
| `script/syntax`   | It doesn't parse.                                                                      |
| `script/load`     | It loads a module the CLI doesn't bundle, or a version of one it doesn't have.         |
| `script/pipeline` | It defines no `pipeline`, returns something else, or names a stage the pipeline lacks. |
| `script/runtime`  | It fails while it runs: a missing key, a wrong type, a misspelled name, `fail()`.      |
| `script/limit`    | It ran past its budget or call depth.                                                  |

The script is checked when it loads, before anything runs: a misspelled name of
a module it loads (`openapi.defualts`) fails there, even in a function no stage
calls yet. A misspelled key of a declaration (`operation["data"]["verb"]`) fails
when the stage reads it. `projections check -p <id> --trust` runs the
projection's extraction, so it shows either before CI does.

## Where it fits

- **Options first.** If the built-in has an input for what you want (for
  `openapi-spec`, `extensions` keeps `x-` extensions as attributes), use it.
- **A script** when a convention needs code: a loop, a lookup table, a decision
  across declarations.
- **A custom extractor** when a script isn't enough, in Rust on the
  [`openapi`](../../packages/extractors/openapi/README.md) library, or in any
  language if you read the document yourself.

A single expression in an option (a predicate, a value) is CEL's job where an
extractor offers it; anything that needs a stage is code
([0039](../../.decisions/0039-cel-and-starlark-boundary.md)). The
[proposal](../design/proposals/embedded-transform-language.md) explains why
Starlark, and what's still open.
