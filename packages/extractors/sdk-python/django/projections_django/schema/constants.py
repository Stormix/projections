"""The library's names and fixed texts."""

#: The built-in this library is the core of; the helper reads its facts whatever the ID of the definition that runs it.
EXTRACTOR = "django-schema"

#: The schema it writes.
SCHEMA = "database/v0"

#: The version of the facts the helper writes (`Facts.version`).
FACTS_VERSION = "django-models/v0"

#: The helper's directory, beside this module.
HELPER_DIRECTORY = "helper"

#: The helper's entry script.
HELPER_FILE = "django_schema.py"

#: What an invalid `inputs.apps` is, in the helper's words.
APPS_PROBLEM = "inputs.apps must be a nonempty list of app labels"

#: The interpreter a definition without `inputs.python` runs the helper with.
DEFAULT_PYTHON = "python3"

# The bare names that run the machine's Python 3, as written in `inputs.python`, the first the default: each tries the
# other, then `PY_LAUNCHER`, when it isn't Python 3 on this machine.
BARE_PYTHONS = ("python3", "python")

# The Windows launcher of Python 3, and its argument.
PY_LAUNCHER = ("py", "-3")

#: What the helper's run is doing, which leads the summary of its failure.
PURPOSE = "Loading the project's Django models"

#: Draws each model's table, its columns and their single-column keys (`tables`).
STAGE_TABLES = "django-schema/tables"
#: Draws each model's composite primary key, `unique_together`, `index_together`, indexes and constraints
#: (`constraints`).
STAGE_CONSTRAINTS = "django-schema/constraints"
#: Draws each model's foreign keys and ORM-only relations, and what they reference (`relations`).
STAGE_RELATIONS = "django-schema/relations"
#: Writes the metadata: the framework, its versions, the settings, the backend and the limitations (`metadata`).
STAGE_METADATA = "django-schema/metadata"

#: How sure the built-in is of every item: Django itself resolved it.
AUTHORITATIVE = "authoritative"

#: The evidence kind of every entity: the model's `_meta`.
EVIDENCE = "django-meta"

#: What the facts are read from.
AUTHORITY = "django.setup / apps.get_models / Model._meta"

#: The framework the metadata names.
FRAMEWORK = "django"

#: The prefix of a table's ID.
TABLE = "table"
#: The prefix of a column's ID.
COLUMN = "column"
#: The prefix of a key's, an index's or a constraint's ID.
CONSTRAINT = "constraint"

#: A table's link to each of its columns and constraints.
CONTAINS = "contains"
#: A constraint's link to each column it constrains.
CONSTRAINS = "constrains"
#: A foreign key's link to the table it references.
REFERENCES = "references"
#: A key the database enforces, and its column links.
FOREIGN_KEY = "foreign-key"
#: A key Django's ORM alone knows (`db_constraint=False`), and its column links.
RELATION = "relation"

#: What every extraction says it is not.
LIMITATIONS = (
    "Desired initialized model registry, not live database state or migration history; no SQL is executed.",
    "ORM connection/cursor access is blocked, including startup hooks. Trusted repository code can still perform "
    "arbitrary non-ORM side effects.",
    "Abstract/proxy/swapped models have no separate table; unmanaged and auto-created many-to-many tables are included.",
    "Database types are backend field metadata; routers, backend feature support, generated SQL names, and "
    "migration-only objects are not inferred.",
    "onDelete describes Django ORM behavior, not a database ON DELETE action. Defaults are serialized, never evaluated.",
    "Constraint expressions use Django deconstruction, retaining framework field references; values with no stable "
    "serialization are recorded as null, never as a memory-address repr.",
)
