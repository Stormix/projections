---
description: "Django for Projections extractors: the core of django-schema and django-migrations, public so a team composes its own conventions on top"
---

# Django for Projections extractors

`githubnext-projections-django`, imported as `projections_django`, is the
library of the Django built-ins, public so a team can encode its own conventions
on top of them rather than fork them. Its module `projections_django.schema` is
the core of the [`django-schema`](../../django-schema/README.md) built-in, and
`projections_django.migrations` the core of
[`django-migrations`](../../django-migrations/README.md)
([Migrations](#migrations)). Each built-in is its module's default composition,
run by the built-in's program
([`cmd/django-schema/main.py`](../cmd/django-schema/main.py)):

```python
from projections_django.schema import defaults, run

run(defaults)
```

An extension is a custom extractor in Python: the same composition with stages
of its own, run as an extractor process by `run`:

```python
run(lambda options: defaults(options).after(STAGE_TABLES, Stage("encrypted", encrypted)))
```

It needs Python 3.9 or newer, and uses the
[Python extractor SDK](../../../cli/python/README.md), `projections`, at exactly
its own version. Neither is on PyPI yet: until they are, the CLI bundles both to
run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
and an extension installs both from the release of the Projections that runs it.
Each release attaches their wheels, each with its `.sha256` and the release
approval's attestation: download and verify them as
[the SDK's guide](../../../cli/python/README.md#install-it-from-a-release) does,
then install the library from that directory alone (`--no-index`), which brings
the SDK from it too:

```sh
python3 -m pip install --no-index --find-links wheels "githubnext-projections-django==<version>"
```

Or install both from this repository at the release's tag:

```sh
python3 -m pip install \
  "githubnext-projections @ git+https://github.com/githubnext/projections@v<version>#subdirectory=packages/cli/python" \
  "githubnext-projections-django @ git+https://github.com/githubnext/projections@v<version>#subdirectory=packages/extractors/sdk-python/django"
```

## The core

The helper, `projections_django/schema/helper/django_schema.py`, runs with the
interpreter `inputs.python` names, through the SDK's tool runner and only with
`--trust`. It imports the settings module, blocks Django's database connections
and cursors, calls `django.setup()` and reads `apps.get_models()`. Whatever your
own code adds to the registry (a mixin's fields, a third-party app's models, an
automatic many-to-many table) is already there, because it ran. It writes
`Facts` (`django-models/v0`):

- `Model`: each concrete model of the apps the inputs keep, in the registry's
  order. It holds its `label` (`shop.Order`), `app`, `name` and `table`, its
  `managed`, `auto_created`, `tablespace` and `comment`, and the convention
  facts:
  - `class_` and `bases`: the model class's qualified name and its bases in
    method resolution order (`inherits(class_)`), so a mixin or abstract model
    is named, such as `shop.models.SoftDeleteModel`;
  - `attributes`: the names of the plain public class attributes of the model
    and its bases (constants and collections) whose nearest declaration is
    plain, such as `retention_days` (`has_attribute(name)`);
  - `declared`: the names of the `Meta` options the model's own `Meta` declares
    (`declares(option)`), so an explicit `db_table` is told from the one Django
    derives;
  - `managers`: each manager's name and class.
- `Field`: each field with a column, in declaration order. It holds its `name`,
  `column`, `class_` and `bases` (`is_a(class_)`: a custom field type such as
  `shop.fields.EncryptedTextField`), how it `deconstructed`, as migrations write
  it (its `path` and the names of its `options`; `has_option(name)`), its
  `primary_key`, `unique` and `db_index`, and the column `data` the built-in
  draws.
- The keys a model declares, as Django resolves them to columns: its composite
  `primary_key`, `unique_together`, `index_together`, its `Index`es and
  `Constraint`s with their deconstructed definitions.
- `Relation`: each foreign key and one-to-one field, with its columns, the
  columns it references (`pairs`), its `Target` model and table (and whether the
  inputs keep its app, `selected`), whether the database enforces it and what
  the ORM does on delete.
- The environment: the Django and Python versions, the settings, the backend,
  the apps kept, and each value recorded as null because it has no stable form
  (`limitations`).

The convention facts are an allowlist of structural facts: class names, method
resolution orders, and the names of class attributes, declared `Meta` options
and field options, never their values. A running project can set any value from
its settings, environment or secrets, and an extraction never holds such a value
unless a tool marks it safe or the definition opts in. The column `data` the
built-in draws is serialized as it always has been: defaults are never
evaluated, a callable is named by its import path, and a value with no stable
form is null.

`read(request, options)` runs the helper for the definition `request` runs: it
returns a `Read` whose `facts` the helper wrote, or whose `extraction` is a
pre-exported `inputs.snapshot` or the empty one of a revision without the
settings module, which need no drawing. `Facts.from_value` reads facts,
`build(facts, pipeline)` draws an extraction from them,
`extract(request, compose)` does both as the built-in does, and `run(compose)`
runs the composition as an extractor process. A failure the library reports
itself is a `Failure`, whose `summary` says in its own words what went wrong and
what to do, and `run` reports it with the SDK's `fail`.

## Stages

A `Stage` is the SDK's named step, here over the `Schema` stages share: the
`facts`, the `graph` drawn so far (`entities` and `relationships`, by ID) and
the `metadata`. `defaults(options)` is, in order:

| Stage                                             | What it does                                                                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `django-schema/tables` (`STAGE_TABLES`)           | Draws each model's table, its columns, and each column's own primary key, unique key or index                    |
| `django-schema/constraints` (`STAGE_CONSTRAINTS`) | Draws each model's composite primary key, `unique_together` and `index_together` groups, indexes and constraints |
| `django-schema/relations` (`STAGE_RELATIONS`)     | Draws each foreign key (`foreign-key`, or `relation` without `db_constraint`) and what it references             |
| `django-schema/metadata` (`STAGE_METADATA`)       | Writes the framework, its versions, the settings, the backend and the limitations                                |

Each stage has a factory that makes it: `tables_stage()`, `constraints_stage()`,
`relations_stage()` and `metadata_stage()`; none takes a setting.
`options(definition)` reads the definition's inputs once into `Options`, which
say how `read(request, options)` runs the helper (checking them as the inputs
are, before anything runs): it reads the snapshot they name, and gives the
helper the settings, root, apps and database they say in place of the
definition's. And `defaults(options)` builds the pipeline from the factories.

Compose with the SDK's `Pipeline` methods `before`, `after`, `replace` and
`without`, by stage name. A composition that names a stage it doesn't have, or
has two stages with one name, fails, naming the stages it has. Each default
stage is a public function too (`tables`, `constraints`, `relations`,
`metadata`), and so are the steps they draw with (`table`, `column`).

The graph draws as the built-in does, so an extension's items read alike:
`Graph.add_entity` draws an entity with the model's evidence (an ID drawn
already fails, as two models sharing a table do), `Graph.link` a relationship
once, `Graph.constraint` a key with its links, and `Graph.entity` finds one to
change. `table_id`, `column_id`, `constraint_id` and `edge_id` write the
built-in's IDs, each part percent-encoded and the parts joined with `/`:

- a table: `table:<table>`;
- a column: `column:<table ID>/<column>`;
- a key, index or constraint: `constraint:<table ID>/<type>/<name>`, or, without
  a name, its type and the JSON list of its columns;
- a relationship: `<kind>:<from>/<to>/<discriminator>` (`contains`,
  `constrains`, `references`, and a foreign key's column links, which name it).

Items an extension adds use kinds and ID prefixes of their own, so they never
collide with these.

## Extending

A team's conventions are stages. One after `tables` annotates tables and
columns; one after `metadata` can add limitations. This one is an invented
company's: Thistledown encrypts some columns with a custom field type, keeps
deleted rows with a soft-delete mixin, and names each table after its app:

```python
from projections import Stage
from projections_django.schema import STAGE_METADATA, STAGE_TABLES, column_id, defaults, run, table_id


def encrypted(schema):
    """Marks each encrypted column, and whether it names a key of its own (`key_id`)."""
    for model in schema.facts.models:
        for field in model.fields:
            column = schema.graph.entity(column_id(model.table, field.column))
            if field.is_a("ledger.fields.EncryptedTextField") and column is not None:
                column["data"]["encrypted"] = {"ownKey": field.has_option("key_id")}


def soft_delete(schema):
    """Marks each soft-deleted table with the column that stamps a deleted row, and whether it says how long such rows
    are kept (`retention_days`)."""
    for model in schema.facts.models:
        table = schema.graph.entity(table_id(model.table))
        if model.inherits("ledger.models.SoftDeleteModel") and table is not None:
            table["data"]["softDelete"] = {"column": "deleted_at", "retention": model.has_attribute("retention_days")}


def naming(schema):
    """Each table a model names itself must start with its app's label."""
    for model in schema.facts.models:
        table = schema.graph.entity(table_id(model.table))
        if model.declares("db_table") and not model.table.startswith(f"{model.app}_") and table is not None:
            table["data"]["namingViolation"] = f"expected a name starting {model.app}_"


run(
    lambda options: defaults(options)
    .after(STAGE_TABLES, Stage("encrypted", encrypted), Stage("soft-delete", soft_delete))
    .after(STAGE_METADATA, Stage("naming", naming))
)
```

Every other item is the built-in's, under the same ID, so a comparison with the
built-in's extraction lines up. `tests/test_extend.py` is this extension's
conformance test: it composes these stages over the facts the helper wrote for
[`django-schema/tests/fixtures/thistledown`](../../django-schema/tests/fixtures/thistledown),
checks what they add and that everything the built-in draws is unchanged, and
that stages are replaced and left out by name, and a pipeline naming a stage it
lacks fails.

## Tests

`cargo test -p projections-extractor-django-schema --test library` runs the
conformance test and the library's own (`tests/`) with Python 3, the SDK and the
library on `PYTHONPATH`, and checks that the helper is valid Python without
importing Django:

```sh
PYTHONPATH=packages/cli/python:packages/extractors/sdk-python/django \
  python3 -m unittest discover -s packages/extractors/sdk-python/django/tests
```

The facts the conformance test reads are pinned by
`django-schema/tests/output.rs`, which runs real Django (see the
[`django-schema` README](../../django-schema/README.md#tests-and-ci-setup)).

## Migrations

`projections_django.migrations` is the core of
[`django-migrations`](../../django-migrations/README.md), which is its default
composition, run by
[`cmd/django-migrations/main.py`](../cmd/django-migrations/main.py):
`run(defaults)`. It reads a project's committed migrations as text, never
importing them or the project, so it needs only Python 3.9 or newer and its
standard library, and no `--trust`. It reads them as the Rust built-in did
before it, with a reader of its own rather than `ast`, so a migration reads the
same on every Python and one it can't read fails with the same words.

- `discover(files)` finds the apps (directories with a `migrations/` package)
  and their migration modules, `label` an app's label (its `apps.py`
  `AppConfig`'s, else its directory's), and `options(definition)` reads the
  inputs once into `Options`: the apps and exclusions, the `Backend`, the
  swappable models (a `Swappable`: the user model and other settings' models)
  and the custom field classes.
- Each `Migration` is read with its dependencies and its operations, every name
  in them resolved through the module's imports to a dotted path (a `Call` of a
  `Name`), and ordered by its dependencies across apps. Both are public for a
  stage to reuse: `python.parse` reads a module's imports, assignments and
  classes into a `Module` of `Expr`s, `loader.read` a migration from its source,
  and `loader.order` orders migrations again after a stage changes them.
- A `State` is what the migrations build, as Django's `state_forwards` builds
  it: each `Model` with its `Field`s, options and `Item`s (indexes and
  constraints), the extensions created, and what is `Opaque` (SQL, Python code,
  operations it doesn't know).
- `Operations` is how calls are replayed into the state: `Operations.django()`
  is Django's operations and its PostgreSQL extensions', by class name; a
  project's own or another library's is defined by its dotted path
  (`define(name, operation)`; a migration's own class named like one of Django's
  stays opaque). An operation is a function of the `State` and an `Op` (its
  `call`, the `app`, the `migration`, its `origin`): it uses the state's own
  replays (`create_model`, `add_field`, `add_item`, …), or stands for Django
  operations: `op.expand(state, python)` replays the operations `python` writes
  (a list's items, with `migrations` and `models` imported from `django.db`) at
  the operation's line. A call `operations` lacks is listed in
  `metadata.opaque`.

A `Stage` here is a named step over the `Database` stages share: the `request`,
the `apps`, the ordered `migrations`, the `state`, and the `entities` and
`relationships` drawn (in the order they are drawn), `opaque` content,
`external` models, `notes` and more `metadata`, with the `backend` and
`user_model` they were drawn with. `defaults(options)` is, in order:

| Stage                                               | What it does                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `django-migrations/files` (`STAGE_FILES`)           | Finds the apps `inputs.apps` and `inputs.exclude` choose and their migrations.                   |
| `django-migrations/migrations` (`STAGE_MIGRATIONS`) | Parses the migrations and orders them by their dependencies; two apps with one label fail.       |
| `django-migrations/state` (`STAGE_STATE`)           | Replays their operations, in order, with the `Operations` it's given (Django's in the built-in). |
| `django-migrations/entities` (`STAGE_ENTITIES`)     | Draws each table, its columns, keys, indexes and constraints, and the keys between them.         |

Each stage has a factory that makes it: `files(apps, exclude)`,
`migrations_stage(swappable)`, `state_stage(swappable, operations)` and
`entities(backend, swappable, fields)`. `defaults(options)` builds the pipeline
from them, giving each stage its part of `Options` and the state stage
`Operations.django()`; no stage reads the inputs while it runs. Each stage
checks what it's given as its input is checked before it reads anything.
`extract(request, compose)` runs a composition over a request and returns the
extraction, its notes on stderr; `run(compose)` runs it as an extractor process.
Compose with the SDK's `Pipeline` methods, as for `django-schema`. Make the
state stage with operations of your own; change the state after it, or the
entities after `entities`.

### Extending

A project's own operation class, or another library's, is opaque to the
built-in: its migrations' changes are lost. The state stage made with these
operations teaches the reader one: `CreateAuditTrigger('model')` installs a
trigger that records who last changed a row, in the `changed_by` column it adds:

```python
from projections_django.migrations import STAGE_STATE, Operations, defaults, run, state_stage


def audit_trigger(state, op):
    model = op.call.arg(0, "model_name")
    if model is not None and model.as_str() is not None:
        op.expand(state, f"migrations.AddField({model.as_str()!r}, 'changed_by', models.TextField(null=True))")


operations = Operations.django().define("shop.migrations.operations.CreateAuditTrigger", audit_trigger)
run(lambda options: defaults(options).replace(STAGE_STATE, state_stage(options.swappable, operations)))
```

`tests/test_migrations_extend.py` is the built-in's extension conformance test:
it composes this operation on top of the default and checks that the column is
added at the operation's line, that the operation is no longer opaque, and that
every entity the built-in draws is unchanged.
`cargo test -p projections-extractor-django-migrations --test library` runs it
and the module's other tests (`tests/test_migrations*.py`, the Rust reader's
unit tests, ported with it) with Python 3:

```sh
PYTHONPATH=packages/cli/python:packages/extractors/sdk-python/django \
  python3 -m unittest discover -s packages/extractors/sdk-python/django/tests -p 'test_migrations*.py'
```
