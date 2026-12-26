# Django schema

This extractor captures the database schema your Django models describe—tables,
columns with their database types, keys, indexes, constraints, and foreign
keys—by reading Django's initialized model registry rather than parsing
`models.py` by hand. Compared across a pull request, it shows how a change
affects the schema your application expects: which tables and columns are added
or removed, and how types, nullability, constraints, and relations shift.

<!-- generated: facts -->

- ID: `django-schema`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: When it runs ecosystem tools or repository code
  (`when-executing-tools`)
- Default timeout: 3 minutes (`execution.timeoutMs` 180000)
- Suggested when the repository has: `**/models.py`, `**/models/__init__.py`

<!-- end generated: facts -->

Where a Django project has migrations, `projections explore` proposes
[`django-migrations`](django-migrations.md), which reads them without Python,
and offers this extractor only when you ask for it
(`projections explore --sweep -p django-schema`, or
`projections adopt django-schema`). It proposes it by itself for a Django
project without migrations (migrations only in test, fixture, example or
vendored apps, which `django-migrations` leaves out, count as none): one with a
`manage.py`, or a Python dependency manifest (`pyproject.toml`, `setup.py`,
`setup.cfg`, `Pipfile` or a `requirements` text file) that names Django.

The proposal sets `inputs.settings` to the settings module that the project's
`manage.py`, `wsgi.py` or `asgi.py` names for `DJANGO_SETTINGS_MODULE`, and
`inputs.root` to the directory it is imported from when that isn't the project's
root (`netbox` for `netbox/manage.py` naming `netbox.settings`). A reusable
library whose only settings are its tests' reads those, with `inputs.apps`
keeping the apps it ships. It sets `inputs.python` to `./.venv/bin/python`
(`./.venv/Scripts/python.exe` on Windows), or to the virtual environment a
declared prepare step installs into, and, until your
[environment file](../../runner/environments.md) declares a prepare step that
installs the project's Python packages, says it needs one and proposes the
steps, in the need's `steps`. Each is an argument list, run directly: for
`uv.lock`, `uv sync --frozen`; for Poetry, Pipenv or pip,
`python3 -m venv .venv` (`python` on Windows) and then the install, which Poetry
(`poetry install`) and Pipenv (`pipenv sync`) make into that `.venv`, since each
uses a project's existing `.venv`, and pip runs as
`.venv/bin/python -m pip install` (`.venv\Scripts\python.exe` on Windows):

```json
{
  "format": "projections.environment",
  "version": 0,
  "prepare": [
    {"id": "venv", "run": ["python3", "-m", "venv", ".venv"], "key": ["poetry.lock", "pyproject.toml", "poetry.toml"]},
    {"id": "python", "run": ["poetry", "install", "--no-root", "--no-interaction"], "key": ["poetry.lock", "pyproject.toml", "poetry.toml"]}
  ]
}
```

The `venv` step creates `.venv` with the first Python 3 on `PATH`. Poetry
refuses an environment whose Python the project's `pyproject.toml` doesn't
allow, so if it needs another, name that one in the step (`python3.12`).

It reads a declared step's argument list and locates the environment only when
its installer's destination is unambiguous: a virtual environment's own `pip` or
Python running it, `uv sync`'s `.venv`, or the `.venv` beside the project's
`pyproject.toml` or `Pipfile` that an earlier step's `python -m venv .venv`
created, for Poetry or Pipenv. When a step could install somewhere else (a `pip`
that isn't the virtual environment's, Poetry or Pipenv with no such `.venv`, a
`poetry.toml` that sets `virtualenvs.in-project` to false, a `Pipfile` whose
`[pipenv] venv_in_project` is false or a `.env` that moves Pipenv's environment,
a creator with `--without-pip`, another directory), or runs a shell script
(`sh -c`, `cmd /c`), which explore doesn't read, it says to set `inputs.python`
instead. For such a Poetry or Pipenv project it proposes no steps. It can't read
your own Poetry configuration: if it sets `virtualenvs.in-project` to false, set
`inputs.python`. Pipenv prefers an environment it made earlier for the same
directory in its `WORKON_HOME` unless the `Pipfile` sets
`[pipenv] venv_in_project = true`, so without it the proposal carries a
non-blocking note saying so. A `.env` may be local to your checkout, so its
opting in isn't relied on. A step that creates `.venv` and is already declared
is reused, and a proposed step whose ID is taken gets another (`python-2`). A
proposal whose settings explore can't find, or whose environment isn't declared
yet, isn't adopted: `projections adopt` says what it needs instead of writing a
definition that can't extract.

## When to use it

Use this extractor in a Django project when you want to review the schema
exactly as Django's model registry builds it at runtime, or when the project has
no migrations; otherwise [`django-migrations`](django-migrations.md) reads the
same schema with no setup. Because it queries Django directly, it sees the
effective schema your models produce—implicit primary keys, automatic
many-to-many join tables, inherited fields, `Meta` indexes and constraints, and
fields added by third-party apps. Moving or reformatting model files produces no
noise.

Keep in mind that this models what your code expects, not a live database. It
never runs migrations, opens a database connection, or detects drift against
production. For EF Core use [`efcore-schema`](efcore-schema.md), and for Prisma
use [`prisma-schema`](prisma-schema.md).

## What it reads

The extractor runs a small Python helper using **your** interpreter (`python`,
which defaults to `python3` and also checks `python` or `py -3` on Windows).
Your project's version of Django (4.2 or 5) and its database backend need to be
installed in that environment—ideally the project's locked virtual environment.
The extractor itself is a Python program that Projections ships and runs with
the machine's Python 3.9 or newer on `PATH` (`python3`, `python` or `py -3`),
never an interpreter inside the repository; it needs nothing installed. The
helper imports your settings module (`settings`, or a granted
`DJANGO_SETTINGS_MODULE`), calls `django.setup()`, and inspects every model's
`_meta`. Because that imports and runs project code (settings, apps, and
`AppConfig.ready()`), it requires `--trust`. Database connections and cursors
are blocked before setup, so startup code that queries the database will fail
the extraction rather than hitting a live server, though other side effects are
not blocked.

Because it imports the project, every revision it reads needs Python with the
project's dependencies. When a sweep or comparison reads a commit other than
your working tree, the prepare steps of your environment file install them in
that commit's workspace; point `python` at the interpreter they install
(`./.venv/bin/python` is found from the project's root in each workspace).

For a Django project in a subdirectory, `root` names the directory its packages
are imported from (the one holding `manage.py`). `apps` keeps only the tables of
the app labels it lists, such as a library's own apps when its test settings
install test apps too; a key to another app's table names that table but links
to none.

The `database` option selects which configured database alias determines column
types (default `default`). It only looks up backend type metadata and never
connects.

Each concrete model becomes a `table`, including unmanaged models (marked
`managed: false`) and automatic through tables created for many-to-many fields;
abstract, proxy, and swapped-out models do not produce tables. Each `column`
records Django's field type as `data.type` (`CharField`) and the backend type as
`databaseType` (`varchar(200)`), along with nullability, length, precision,
defaults, and comments. Primary keys, uniqueness rules, indexes, check and
unique constraints, and foreign keys become `constraint` entities with their
`data.type`, and foreign keys also connect their columns to the target table.
Defaults are never called—a callable default is recorded by its import path.
Because IDs are built from database names (`db_table`, `db_column`), renaming a
Python model or field without changing its database mapping shows no change.

If you prefer not to run Python, pass `snapshot` to read a previously exported
`database/v0` extraction with no `--trust` required. Snapshot files are read
from each revision being extracted, so every compared revision needs its own.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `apps` | The app labels whose tables to keep; default every installed app. |
| `database` | Database alias whose backend gives column types; default default. |
| `python` | Python interpreter with the project's dependencies, such as ./.venv/bin/python; default python3. |
| `root` | The directory the Django project's packages are imported from, relative to the project (the one holding manage.py, for a project in a subdirectory); default the project's root. |
| `settings` | Django settings module. |
| `snapshot` | Pre-exported effective schema. |

<!-- end generated: inputs -->

Environment variables are passed to the helper only if you explicitly allow them
in `execution.environment` (such as a variable your settings module reads to
select a configuration). `inputs.env` is rejected so secret values never end up
committed in a definition.

## Extending it with your conventions

The built-in is composable: it is composed from the public Python library
[`projections_django`](../../../packages/extractors/sdk-python/django/README.md)
(`projections_django.schema`). When your models follow conventions Django knows
nothing about (a custom field type that stores ciphertext, a soft-delete mixin
whose tables keep deleted rows, a rule for naming tables), encode each one as a
pass that reads the facts the helper records: each model's class and mixins, the
names of its class attributes and of the `Meta` options it declares, and each
field's class and the names of its options (never their values). You write this
in a small Python program, run as a custom extractor, without forking the
built-in; it keeps every table, column and key the built-in draws, under the
same IDs. See
[Extending](../../../packages/extractors/django-schema/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each table as a card
listing its columns, keys, and indexes, with foreign keys drawn as links from
the dependent row to the principal one.

- **Tables and columns** highlight any tables added, removed, or modified, along
  with columns added or removed inside them.
- **Column changes** call out database type changes (such as `varchar(120)` to
  `varchar(200)`, with the Django field type shown in the tooltip) and
  nullability changes—adding or removing `null=True` appears as made optional or
  made required.
- **Keys, indexes, constraints, and foreign keys** track additions, removals,
  and modifications, such as a new `UniqueConstraint`, an index gaining a field,
  or a foreign key changing its `on_delete` behavior.

The summary bar counts tables, columns, constraints, and foreign keys along with
their deltas (`5 tables +1 · 24 columns +8 ~2`), then calls out higher-level
shifts: changed column types, columns made required or optional, and renames.
Clicking any item filters down to the affected rows.

Because IDs come from database names (`db_table`, `db_column`), changing a
table's or column's database name looks like a removal and an addition. Declare
the old ID in `correspondence` in your definition to show it as a rename
instead.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "django-schema",
  "id": "django-schema",
  "inputs": {
    "settings": "app.settings"
  },
  "renderer": "database",
  "title": "Django schema"
}
```

<!-- end generated: definition -->

## Limitations

- This reflects the model registry rather than the live database, so routers,
  migration-only operations, database-generated constraint names, and whether
  the backend actually enforces a declared constraint are not captured.
- `on_delete` reflects Django ORM behavior (`django.db.models.deletion.CASCADE`)
  rather than a SQL `ON DELETE` clause.
- Generic relations do not produce foreign keys.
- Callable defaults are recorded by name, never called. Functions, including
  methods of built-in classes such as `datetime.date.today`, are recorded by
  import path (`{"callable": "datetime.date.today"}`); lambdas and local
  functions by their qualified name
  (`{"callable": "app.models.Event.<lambda>"}`); and objects with `__call__` by
  their class (`{"callableInstance": "app.defaults.NextNumber"}`). The same code
  records the same name in every run, but moving a lambda or class to another
  module changes it.
- Lazy translation strings (`gettext_lazy`, `pgettext_lazy`, `ngettext_lazy`,
  and `format_lazy` over them), such as a constraint's
  `violation_error_message`, are recorded as their untranslated text. Other lazy
  values (`lazy()` of any other function) are never evaluated.
- A value with no stable representation (an arbitrary object or a lazy value
  that isn't a translation, for example) is recorded as `null` rather than
  failing the extraction, and `metadata.limitations` names its model and field
  or constraint (`app.Ticket.opaque default was recorded as null: …`). When your
  code raises an error while the value is serialized (in `deconstruct()`, for
  example), the limitation names only the error's type.
- Importing your project executes its code with your user's privileges—blocking
  ORM queries is not a sandbox. Use a settings module with safe startup behavior
  and only trust repositories you have reviewed.
- Large schemas open at a readable scale (text at least 8 px) and scroll instead
  of shrinking to fit the viewport.

## Related

- [`database`](../renderers/database.md) is the renderer that draws these
  schemas.
- [`django-migrations`](django-migrations.md) reads the same schema from the
  project's committed migrations, without Python or `--trust`.
- [`efcore-schema`](efcore-schema.md) and [`prisma-schema`](prisma-schema.md)
  provide the same model for EF Core and Prisma.
- [The default comparator](../comparators/default.md) determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/django-schema/README.md)
for details on the Python helper, entity IDs, and how values are serialized.

## Build your own

Consider writing a custom extractor when Django's model registry is not the
schema you want to review:

- **Another Python data layer**, such as SQLAlchemy or SQLModel models, Alembic
  migrations, or raw SQL.
- **The live database instead of models**, including deployed state, schema
  drift, or the migration graph and which migrations a pull request adds.
- **Facts Django does not track**, like which app or team owns each table, which
  columns hold personal data, or row counts from an internal inventory.

Try the lighter options first: `settings` paired with a granted environment
variable lets you pick a safe inspection configuration, `database` chooses which
backend's column types to show, and `snapshot` reads a schema exported by your
own tooling. To change the visual layout, keep this extractor and write a custom
renderer; to flag destructive changes (such as a dropped column or a field made
required without a default), add a comparator file.

**In VS Code**, open the Projections view, choose **+ New Projection…**, and
select **Write a custom extractor, renderer or comparator** › **Custom
extractor** (or **Custom extractor and renderer**). Pick a language to scaffold
the definition and a starter extractor (`extract.mjs`, `extract.py`, or
`extract.go`) under `.github/projections/<id>/`, paired with the built-in graph
renderer. Emit a `database/v0` extraction and set the definition's renderer to
`database` to get the same diagram view. You can also choose **Ask an agent to
write it** and describe what you want to see.

**With the CLI**, scaffold a Python extractor while keeping the `database`
renderer:

```sh
projections init <id> --language python --renderer database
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
