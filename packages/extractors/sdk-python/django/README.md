---
description: "Django's model registry for Projections extractors: the core of django-schema, public so a team composes its own conventions on top"
---

# Django for Projections extractors

`githubnext-projections-django`, imported as `projections_django`, is the
library of the Django built-ins, public so a team can encode its own conventions
on top of them rather than fork them. Its module `projections_django.schema` is
the core of the [`django-schema`](../../django-schema/README.md) built-in, which
is its default composition, run by the built-in's program
([`cmd/django-schema/main.py`](../cmd/django-schema/main.py)):

```python
from projections_django.schema import defaults, main

main(defaults)
```

An extension is a custom extractor in Python: the same composition with stages
of its own, run as an extractor process by `main`:

```python
main(lambda options: defaults(options).after(STAGE_TABLES, Stage("encrypted", encrypted)))
```

It needs Python 3.9 or newer, and uses the
[Python extractor SDK](../../../cli/python/README.md), `projections`. Neither is
on PyPI yet: until they are, the CLI bundles both to run the built-in
([0061](../../../../.decisions/0061-python-extractors-bundled-until-pypi.md)),
and an extension installs them from this repository at the release of the
Projections that runs it:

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
`collect(request, compose)` does both as the built-in does, and `main(compose)`
runs the composition as an extractor process. A failure the library reports
itself is a `Failure`, whose `summary` says in its own words what went wrong and
what to do, and `main` reports it with the SDK's `fail`.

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
from projections_django.schema import STAGE_METADATA, STAGE_TABLES, column_id, defaults, main, table_id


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


main(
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
