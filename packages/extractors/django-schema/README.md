---
description: "A Django project's database schema (database/v0)"
---

# Django schema — `database/v0`

Both built-ins return normalized `database/v0` with `table`, `column`,
`constraint` and, for Prisma, `enum` entities. `contains`, `constrains`,
`references`, `foreign-key`, `enum-type`, and `many-to-many` relationships
connect them. Every column has a string `data.type`. These extractors inspect
the frameworks' **desired model**, not the actual database, migrations, drift,
or generated SQL. They do not run migrations, generation, introspection,
queries, or schema writes.

## Django

[`django-migrations`](../django-migrations/README.md) reads the same schema from
the project's committed migrations without Python, and `projections explore`
proposes it wherever a project has migrations. `django-schema` is the opt-in for
a project that wants exactly what Django's model registry builds at runtime, or
has no migrations: explore offers it then, or when asked for
(`projections explore --sweep -p django-schema`,
`projections adopt django-schema`).

It imports the project, so every revision it reads needs the project's Django
and database-backend dependencies installed in a compatible Python environment.
`helper/requirements.txt` declares the helper's Django range (`>=4.2,<6`).
Prefer the project's locked environment for reproducibility; the requirements
range alone is not a lockfile. Declare a prepare step that installs it in the
repository's [environment file](../../../docs/runner/environments.md), which
runs in each revision's workspace (with `--trust`), and point `inputs.python` at
the interpreter it installs:

```json
{
  "format": "projections.environment",
  "version": 0,
  "prepare": [
    {
      "id": "python",
      "run": ["uv", "sync", "--frozen"],
      "key": ["uv.lock", "pyproject.toml"]
    }
  ]
}
```

```json
{
  "id": "database",
  "extractor": "django-schema",
  "renderer": "schema",
  "inputs": {
    "python": "./.venv/bin/python",
    "settings": "myproject.settings",
    "root": "web",
    "apps": ["orders", "catalog"],
    "database": "default"
  },
  "execution": { "timeoutMs": 30000, "environment": ["MYPROJECT_ENV"] }
}
```

- `python`: interpreter executable or path, default `python3` (a bare `python3`
  or `python` runs the machine's Python 3, found as `python` or `py -3` on
  Windows). A relative path (`./.venv/bin/python`) is found from the project's
  root in each revision's workspace. Choose the interpreter/environment matching
  the project and its Python version.
- `settings`: dotted Django settings module. Explicitly overrides an environment
  variable forwarded using `execution.environment`.
- `root`: the directory, relative to the project, that the Django project's
  packages are imported from: the one holding `manage.py`, for a project in a
  subdirectory (`web/manage.py` importing `myproject.settings` from
  `web/myproject/settings.py`). Default the project's root. With it, the
  settings module is looked for only under it.
- `apps`: the app labels whose tables to keep, such as a library's own apps when
  its test settings install test apps too. A key to another app's table names
  its table but links to none, and `metadata.limitations` says so. A label no
  installed app has fails, listing the installed ones.
- Environment values come only from the per-invocation source through the
  declared allowlist. `inputs.env` is rejected so values are never embedded in
  artifact configuration. Ambient environment and `HOME` are not automatically
  inherited; explicitly forward required project variables.
- `database`: configured database alias, default `default`. Selects backend
  **type metadata only**, never connects.
- `--trust` is mandatory for native Django, even when network is disabled.
  Missing settings, missing packages, import/setup errors, unsupported metadata,
  and database access attempted during startup are explicit errors. The helper
  reports a Python without Django, an `inputs.apps` label no installed app has
  and database access during startup itself, as a failure report whose summary
  says what to do; any other error it raises is summarized as the failed Python.

`projections explore` proposes these inputs: `settings` is the module the
project's `manage.py`, `wsgi.py` or `asgi.py` names, imported from the project's
root, or else from the nearest directory above the naming file that holds it
(`root`). A library whose only settings are its tests' (`mylib/test/manage.py`)
reads those, and keeps the apps it ships, those with migrations outside test
directories (`apps`, also read from migrations `.gitattributes` marks
generated). Until the environment file declares a prepare step that installs
Python packages, the proposal needs one (an `environment` need, with the steps
it proposes in `steps` for the project's `uv.lock`, `poetry.lock`,
`Pipfile.lock`, requirements or own package, each an argument list keyed on
every requirements file a `-r` could include: `uv sync --frozen`, or
`python3 -m venv .venv` and then `poetry install`, `pipenv sync` or
`.venv/bin/python -m pip install`), and `python` is those steps'
`./.venv/bin/python` (`./.venv/Scripts/python.exe` on Windows). Once one is
declared, `python` is the interpreter of the virtual environment the first such
step that explore can locate installs into (`.venv` for `uv sync`, the directory
whose `pip` or Python installs, or, for Poetry or Pipenv, the `.venv` beside the
project's manifest that an earlier `python -m venv .venv` step created, in the
step's directory, read from its argument list); if none can be located (a shell
script, which explore doesn't read, an environment outside the project), the
proposal needs `inputs.python` set. Asked for by name where explore found no
models, `django-schema` is prepared the same way. Only test directories (`test`,
`tests`, `testing`) are searched for a library's settings, never examples,
fixtures or vendored code. A proposal whose settings or interpreter explore
can't find, or whose environment isn't declared, needs them: `projections adopt`
doesn't write it until they are met.

The extractor is the default composition of the public Python library
[`projections_django.schema`](../sdk-python/django/README.md), run by its
program,
[`sdk-python/cmd/django-schema/main.py`](../sdk-python/cmd/django-schema/main.py),
as a team's own extractor runs it. This crate describes the built-in, reads a
pre-exported snapshot itself, and runs the program with the machine's Python 3.9
or newer through the interim bridge
[`python-support`](../python-support/README.md)
([0102](../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)).
The library's helper, `projections_django/schema/helper/django_schema.py`,
receives one `ExtractorRequest` JSON object on stdin and writes the registry's
facts (`django-models/v0`) on stdout, and the library's stages draw the
`database/v0` extraction from them. The helper imports its sibling modules
(`projections_django_values.py`, stable values, and
`projections_django_facts.py`, the facts) before the target repository root is
inserted into `sys.path`, so the repository's modules cannot shadow them; the
helper need not be copied into the target project. The executable embeds the
library with its helper and the program, and unpacks them to
`helpers/python-extractors` in its per-user helper cache on first use. The
project's root, or the directory `inputs.root` names, joins `sys.path` after
them. Model initialization output is redirected to stderr to preserve the
protocol. Direct usage from a source checkout, which writes the facts:

```sh
/path/to/project/.venv/bin/python /path/to/projections/packages/extractors/sdk-python/django/projections_django/schema/helper/django_schema.py < collector-input.json
```

The helper calls `django.setup()` and
`apps.get_models(include_auto_created=True)`, inspecting `_meta` rather than
source declarations. This includes actual implicit primary keys and automatic
many-to-many intermediary tables, local concrete/inherited-parent link fields,
field and compound uniqueness, explicit indexes, deconstructed check/unique
constraints, and foreign-key column pairs. Django 5.2 composite primary keys are
supported through their registry field names. Unmanaged models are included and
marked; abstract, proxy, and swapped-out models do not add tables.

Defaults are **never evaluated**. Importable functions, including methods of
built-in classes such as `datetime.date.today`, are stored by import path
(`{"callable": "datetime.date.today"}`); lambdas and local functions by module
and qualified name (`{"callable": "app.models.Event.<lambda>"}`); and objects
with `__call__` by their class (`{"callableInstance": "app.defaults.Next"}`).
These names never include memory addresses, so unchanged code records the same
name in every run and revision. Lazy translation strings (`gettext_lazy`, for
example in a constraint's `violation_error_message`) are recorded as their
untranslated text, whatever language is active; other lazy values are never
evaluated. Partials, deconstructible expressions, decimals, UUIDs, dates,
durations, bytes, collections, and JSON values have stable serialization. A
value with no stable serialization, such as an opaque object, never fails the
extraction: it is recorded as `null`, and `metadata.limitations` names the model
and field, index or constraint
(`app.Ticket.opaque default was recorded as null: …`); an error your code raises
while a value is serialized is named only by its type. Generated expressions and
persistence are recorded when exposed by Django.

### Django boundaries and safety

`data.type` is Django's internal field type; `databaseType` (the `database/v0`
column's native database type, which viewers prefer) and field checks come from
`db_parameters` for the selected backend. This does not prove that the backend
will create or enforce every declared index or constraint. Database-generated
SQL names, routers, migration-only objects, and actual database state are not
inferred. Generic relations do not create foreign keys. `onDelete` records the
**ORM callable**, not a SQL `ON DELETE` clause.

The helper blocks Django's base connection/cursor entry points before setup,
including queries attempted in startup hooks. It does not call schema editors or
migrations. This is not a sandbox: trusted settings, custom backends, fields, or
`AppConfig.ready()` can execute arbitrary code and non-ORM I/O. Use a trusted
inspection settings module with safe startup behavior; network capability
metadata alone does not sandbox Python.

## Extending

The built-in draws what Django knows. A team's own conventions are often where a
change's meaning is: a custom field type that stores ciphertext
(`EncryptedTextField`), a soft-delete mixin whose tables keep deleted rows, or a
rule for naming tables. Django builds those models like any other, so the
built-in draws their tables and columns, but it can't know what the field class
or the mixin means.

Encode the convention as a stage of your own. The helper records the facts
conventions are made of: each model's class and bases (its mixins), the names of
its plain class attributes and of the `Meta` options it declares itself (so an
explicit `db_table` is told from a derived one), its managers, and each field's
class, bases and the names of its options. They are structural: never a value,
which a running project can take from its settings, environment or secrets. A
stage reads them without running Django again. The extension is a custom
extractor: a small Python program that runs the library's `run` with the default
composition and your stage. It draws every item the built-in draws, under the
same IDs, plus what your stage adds:

```python
from projections import Stage
from projections_django.schema import STAGE_TABLES, column_id, defaults, run, table_id


def conventions(schema):
    for model in schema.facts.models:
        # `EncryptedTextField`: the column holds ciphertext.
        for field in model.fields:
            column = schema.graph.entity(column_id(model.table, field.column))
            if field.is_a("shop.fields.EncryptedTextField") and column is not None:
                column["data"]["encrypted"] = True
        # `SoftDeleteModel` rows are stamped `deleted_at`, never deleted.
        table = schema.graph.entity(table_id(model.table))
        if model.inherits("shop.models.SoftDeleteModel") and table is not None:
            table["data"]["softDelete"] = {"column": "deleted_at"}


run(lambda options: defaults(options).after(STAGE_TABLES, Stage("conventions", conventions)))
```

```json
{
  "id": "schema",
  "extractor": {
    "command": ["python3", "tools/schema/extract.py"],
    "sources": ["tools/schema"]
  },
  "renderer": "database",
  "inputs": { "settings": "shop.settings", "python": "./.venv/bin/python" }
}
```

The program runs with a Python 3.9 or newer that has the library installed; the
[`projections_django` README](../sdk-python/django/README.md) says how to
install it, and describes the facts, the stages and the drawing utilities, and
the complete example its extension conformance test runs: an encrypted field
type, a soft-delete mixin and a table naming rule.

## Identity, provenance, and pre-exported extractions

IDs use a kind prefix and percent-encoded database-semantic components:

- Prisma table: database namespace plus `@@map` name (otherwise model name).
- Django table: `_meta.db_table`; both extractors' columns use physical column
  names and parent table identity.
- Named constraints/indexes: parent table, constraint kind, database name.
  Unnamed constraints: kind plus ordered database columns; foreign keys also
  identify their target (Django groups by local columns).
- Prisma enums: database namespace (when multiSchema's `@@schema` names one)
  plus database name; mapped values are retained. Prisma views are `view`
  entities identified like tables.

Source locations are evidence, not IDs. Moving/reformatting model files does not
change semantics. Renaming a model/field while retaining its database mapping
preserves table/column IDs. No rename inference or `previousIds` is invented for
actual database renames. Django deconstructed expressions retain framework
lookup names, so changing those references may change expression metadata even
when mapped columns are unchanged. Callable import-path changes likewise change
default metadata. Ambiguous physical identities fail validation.

Nodes carry authoritative framework evidence; metadata states the authority,
framework version, and limitations. Django also records Python version and
backend. These are separate from the runtime's collection provenance/cache
policy.

Either extractor accepts `inputs.snapshot`, a repository-relative, pre-exported
`database/v0` extraction JSON file. This bypasses native execution, requires no
trust, validates graph structure and column types, and labels its authority
`pre-exported database schema`. A pre-exported file's freshness/claims are the
producer's responsibility; it is not relabeled as a fresh framework inspection.

## Tests and CI setup

`cargo test -p projections-cli --test extractors` reads the self-contained
Django extraction (`tests/fixtures/django.extraction.json`), which was exported
from the real Django fixture in `tests/fixtures/django`, not a custom
Python-source parser.
`cargo test -p projections-extractor-django-schema --test library` runs the
library's own tests with Python 3: it checks that the helper is valid Python
without importing Django, and composes the extension conformance test over the
facts the helper wrote for `tests/fixtures/thistledown`. To additionally execute
the helper against the real fixtures:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r packages/extractors/sdk-python/django/projections_django/schema/helper/requirements.txt
PROJECTIONS_DJANGO_PYTHON="$PWD/.venv/bin/python" \
  cargo test -p projections-cli --test native_tools native_django
PROJECTIONS_DJANGO_PYTHON="$PWD/.venv/bin/python" \
  cargo test -p projections-extractor-django-schema --test output
```

`tests/output.rs` pins what the built-in writes for each fixture and input, byte
for byte, in `tests/fixtures/goldens`, and the facts the conformance test reads;
its goldens are Django 5.2's (with another Django it checks nothing, and says
so). Set `PROJECTIONS_UPDATE_GOLDEN=1` to accept a change.

Do not commit the environment. CI must explicitly provision it and set
`PROJECTIONS_NATIVE_TESTS=1`; `PROJECTIONS_DJANGO_PYTHON` chooses the executable
(otherwise `python3`). Setting the executable variable also enables this suite
for targeted local runs. Selected native mode fails on missing executables or
dependencies; it never silently skips. Those tests cover file moves/formatting,
mapped field renames, changed semantics, safe default handling, setup failure,
and rejection of database access.
