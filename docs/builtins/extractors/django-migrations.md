# Django migrations

This extractor replays the migrations a Django project or reusable library
commits, reading them as text without importing them, and maps out the tables a
new database would have: columns with their database types, keys, indexes,
constraints, and foreign keys. Compared across a pull request, it shows what the
change's migrations do to your schema: which tables and columns are added,
removed or renamed, and how types, nullability, constraints, and relations
shift.

<!-- generated: facts -->

- ID: `django-migrations`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/migrations/0*.py`

<!-- end generated: facts -->

`projections explore` proposes it for every Django project or library that has
migrations: a `migrations/0*.py` file outside test directories, in a project
with a `manage.py` or a Python dependency manifest (`pyproject.toml`,
`setup.py`, `setup.cfg`, `Pipfile` or a `requirements` text file) that names
Django. When the project's settings set `AUTH_USER_MODEL`, the proposal sets
`inputs.userModel` to it.

## When to use it

Use this extractor in any Django project or reusable Django library to review
model changes as an entity-relationship diagram. Every app commits its
migrations, so the schema is already in the repository: Projections reads it
without your project's dependencies, its settings or a database, and without
`--trust`. It runs in seconds, works safely on pull requests from forks, and
reads any commit in your history, even one whose dependencies no longer install.

It needs Python 3.9 or newer on `PATH`, outside the repository: the built-in is
a Python program that reads the migrations as text with Python's standard
library, so you customize it in the language your project already uses. Your CI
job and your machine have Python already for a Django project; Projections never
installs it. Earlier releases needed no Python
([0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).

A library's own apps are read and its test apps left out by default, so the
diagram shows what the library ships. Use `apps` to choose which apps to read.

Keep in mind that it shows the schema the committed migrations build, not a live
database, and not model changes that have no migration yet (Django's
`makemigrations --check` finds those). When you want exactly what Django's model
registry builds at runtime, or the project has no migrations, use
[`django-schema`](django-schema.md) instead: explore offers it where a project
has migrations only when you ask for it (`projections adopt django-schema`).

## What it reads

An app is any directory with a `migrations/` package, labelled as its `apps.py`
`AppConfig` labels it, or by its directory's name. The extractor reads each
migration's imports, dependencies, `replaces` and operations, orders the
migrations by their dependencies across apps (a squashed migration stands in for
the ones it replaces, as on a new database), and replays the operations:

- `CreateModel`, `DeleteModel` and `RenameModel`, with the model's `db_table`,
  `unique_together`, `index_together`, `indexes` and `constraints`.
- `AddField`, `RemoveField`, `AlterField` and `RenameField`.
- `AlterUniqueTogether`, `AlterIndexTogether`, `AddIndex`, `RemoveIndex`,
  `RenameIndex`, `AddConstraint` and `RemoveConstraint`.
- `AlterModelTable`, `AlterModelTableComment`, `AlterModelOptions` and
  `AlterOrderWithRespectTo`.
- `SeparateDatabaseAndState`, whose state operations apply.

A migration's operations may be a list literal or built from the module's own
lists, as Python builds them: a module-level list it names, a concatenation
(`A + B`), a starred item (`*A`) and a list comprehension over a literal tuple
(`*[migrations.AddField(model_name=m, …) for m in MODELS]`), filtered by
comparisons with literals. When a migration builds its operations any other way
(by calling a function, say), the extractor can't read them without running
Python: that migration applies none of its operations and is listed in
`metadata.opaque` with why, the other migrations still apply, and a diagnostic
names it.

Each concrete model becomes a `table`, and each many-to-many field without a
`through` model adds the table Django creates for it. Each `column` records
Django's field type as `data.type` (`CharField`) and the column type Django
writes for `backend` as `databaseType` (`varchar(200)`), along with nullability,
length, precision, defaults and comments. Keys, unique fields, indexes,
constraints and foreign keys become `constraint` entities, and foreign keys
connect their columns to the target table. Defaults are recorded, never called:
`django.utils.timezone.now` is `{"callable": "django.utils.timezone.now"}`. A
field built by one of the migration's own functions that only returns it
(`("id", _uuid_id())`, as Django generates) is read as the field it returns. A
model without a primary key field gets Django's automatic `id` key unless it
declares an `id` field, which is then its key.

`RunSQL` and `RunPython` operations, operations Django doesn't define, and
custom field classes are opaque: they are listed in `metadata.opaque` with their
file and line, and counted in `metadata.limitations`, never guessed. A custom
field's column keeps its name, with its class as its type; name the Django field
class it stands for in `fields` to read it as that class.

`settings.AUTH_USER_MODEL` is `auth.User` unless `userModel` names another
model, and other swappable settings resolve through `swappable`. A library that
makes its models swappable with [swapper](https://pypi.org/project/swapper/)
writes `swapper.get_model_name("app", "Model")`, which is `app.Model` unless
`swappable` names another model for its setting (`APP_MODEL_MODEL`). A foreign
key to a swappable model records the setting as its `swappable`. A key to a
model outside the apps read (Django's own `auth_user`, say) names its table but
links to nothing.

## Options

<!-- generated: inputs -->

| Input       | Meaning                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `apps`      | Globs of the app directories to read (the directories holding migrations/); default every app.  |
| `backend`   | The database backend whose column types are shown: postgresql (default), mysql or sqlite.       |
| `exclude`   | Globs of app directories to leave out; default test, fixture, example and vendored directories. |
| `fields`    | Custom field classes' Django field classes, as {"package.fields.MoneyField": "DecimalField"}.   |
| `swappable` | Other swappable settings' models, as {"SETTING": "app_label.ModelName"}.                        |
| `userModel` | The model settings.AUTH_USER_MODEL names, as app_label.ModelName; default auth.User.            |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public Python library
[`projections_django.migrations`](../../../packages/extractors/sdk-python/django/README.md#migrations).
When your migrations use operation classes Django doesn't define (your project's
own, such as one that installs an audit trigger and adds its column, or another
library's), teach the reader each one: say what it does to the schema, usually
by naming the Django operations it stands for. You write this in a few lines of
Python, run as a custom extractor, without forking the built-in; it keeps every
table, column and key the built-in draws, under the same IDs. See
[Extending](../../../packages/extractors/django-migrations/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each table as a card
listing its columns, keys, and indexes, with foreign keys drawn as links from
the dependent row to the principal one.

- **Tables and columns** that were added, removed, or modified.
- **Column changes**, such as a type change (`numeric(8, 2)` to
  `numeric(10, 2)`) or `null=True` added or removed, shown as made optional or
  made required.
- **Keys, indexes, constraints, and foreign keys** that were added, removed, or
  modified.

Table and column IDs come from database names (`db_table`, the column name), as
[`django-schema`](django-schema.md)'s do, so the two extractors' extractions of
one schema line up. A `RenameField` or `RenameModel` changes those names, so it
appears as a removal and an addition unless you map the old ID in the
definition's `correspondence`.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "django-migrations",
  "id": "django-migrations",
  "renderer": "database",
  "title": "Django migrations"
}
```

<!-- end generated: definition -->

## Limitations

- It shows what the committed migrations build on a new database, not a live
  database or model changes without a migration.
- `RunSQL` and `RunPython` changes aren't applied: a table a `RunSQL` creates or
  alters doesn't appear, unless the migration also declares it in
  `state_operations`.
- Operations Django doesn't define aren't applied, unless you teach the reader
  them (see [Extending](#extending-it-with-your-conventions)).
- A migration whose operations are built by code, rather than from the module's
  own lists, applies none of them.
- Custom field classes have no database type unless `fields` maps them.
- `MIGRATION_MODULES`, database routers and settings aren't read.
- An automatic many-to-many table's key has the class of its model's automatic
  key.

## Related

- [`database`](../renderers/database.md) is the renderer that draws these
  schemas.
- [`django-schema`](django-schema.md) reads the same schema from Django's model
  registry, running the project.
- [`rails-schema`](rails-schema.md), [`prisma-schema`](prisma-schema.md) and
  [`efcore-schema`](efcore-schema.md) provide the same model for other
  frameworks.
- [The default comparator](../comparators/default.md) determines what changed
  between revisions.

## How it works

See the
[package README](../../../packages/extractors/django-migrations/README.md) for
how migrations are read and ordered, and how the extraction is shaped.

## Build your own

Consider writing a custom extractor when committed migrations aren't the view
you need:

- **The migration graph itself**, such as which migrations a pull request adds
  and what each depends on.
- **The live database**, to see deployed state or schema drift.
- **Facts Django doesn't track**, like which app or team owns each table or
  which columns hold personal data.

Try the lighter options first: `apps` and `exclude` choose which apps to read,
`fields` reads custom field classes, and a comparator file can flag destructive
changes such as a dropped column or a field made required without a default.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**, keep the `database` renderer:

```sh
projections init <id> --language python --renderer database
```

An extractor can be any program that prints an extraction. Test it as you go
with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the
[`database/v0` schema](../../reference/schemas/database.md) documents the fields
the `database` renderer expects.
