"""The library's names, limits and fixed texts."""

#: The built-in this library is the core of, which `run` reports its failures under.
EXTRACTOR = "django-migrations"

#: The schema it writes.
SCHEMA = "database/v0"

#: Finds the apps and reads their migration modules (`files`).
STAGE_FILES = "django-migrations/files"
#: Parses the migrations and orders them by their dependencies (`migrations_stage`).
STAGE_MIGRATIONS = "django-migrations/migrations"
#: Replays the migrations' operations into the state they build (`state_stage`).
STAGE_STATE = "django-migrations/state"
#: Draws each table, its columns, keys, indexes and constraints, and the keys between them, as entities (`entities`).
STAGE_ENTITIES = "django-migrations/entities"

#: App directories `inputs.exclude` leaves out when it isn't set.
DEFAULT_EXCLUDE = (
    "**/test/**",
    "**/tests/**",
    "**/testing/**",
    "**/fixtures/**",
    "**/examples/**",
    "**/vendor/**",
    "**/site-packages/**",
    "**/node_modules/**",
)

#: The user model when `inputs.userModel` doesn't name one: Django's own.
DEFAULT_USER_MODEL = "auth.User"

#: The subject's anchor: a revision without a migration has no tables.
MIGRATIONS_GLOB = "**/migrations/*.py"

#: The framework and the authority the extraction's metadata names.
FRAMEWORK = "django"
AUTHORITY = "Django migrations, replayed by Projections"

#: What every extraction says it is not.
LIMITATIONS = (
    "The schema the committed migrations build on a new database, replayed without Python or a database: not a live "
    "database, and not model changes that have no migration yet (makemigrations --check finds those).",
    "RunSQL and RunPython operations, operations Django doesn't define, custom field classes and operations lists built "
    "by code are listed in metadata.opaque, never interpreted. A custom field's column keeps the field's name and its "
    "class as its type, unless inputs.fields names the Django field class it stands for.",
    "type is Django's internal field type; databaseType is the column type Django's schema editor writes for "
    "inputs.backend, or null where it depends on more than the migration says.",
    "Keys to models outside the apps read link to no table: Django's own auth, contenttypes, sites, sessions, admin, "
    "flatpages and redirects tables are named, and other models are listed in metadata.externalModels.",
    "An app's label is the label its apps.py AppConfig declares, else its directory's name; MIGRATION_MODULES, routers "
    "and settings are not read.",
    "An automatic many-to-many table's key has the class of its model's automatic key.",
)

#: The most a migration module or `apps.py` may hold, in bytes.
MAX_SOURCE_BYTES = 32 * 1024 * 1024

#: Helpers inlined inside one another (`_key()` returning `_id()`), at most; a deeper call stays a call.
HELPER_DEPTH = 32

#: Expression nodes one migration's helper inlining visits, at most; past it, the call being inlined and the migration's
#: later helper calls stay calls.
HELPER_BUDGET = 100_000

#: Nested names, concatenations and comprehensions a list is read through, at most.
LIST_DEPTH = 32

#: Items a list is read to, at most.
LIST_LIMIT = 10_000

#: Steps (items read, a comprehension's bindings tried) reading a list takes, at most.
LIST_BUDGET = 100_000

#: A key's targets followed through keys to keys, at most, for the column type it takes.
KEY_DEPTH = 8

#: The width a tab indents to a multiple of.
TAB_WIDTH = 8

#: The most digits an octal escape (`\\0`, `\\177`) has.
OCTAL_ESCAPE_DIGITS = 3

#: The hexadecimal digits each escape of a code point has (`\\xFF`, `\\uFFFF`, `\\UFFFFFFFF`).
ESCAPE_WIDTHS = {"x": 2, "u": 4, "U": 8}

#: The largest integer a float holds exactly, beyond which an integer and a float aren't compared.
EXACT_FLOAT_INTEGER = 1 << 53

#: The range of an integer a literal reads as (a 128-bit signed integer), and of a value written as a JSON integer (a
#: 64-bit one); others are read as a float.
LITERAL_INTEGER_BITS = 128
JSON_INTEGER_BITS = 64

#: The range of an integer literal a drawn value (a default, an option) keeps exactly, which the SDK's writer writes as
#: an exact number past JavaScript's safe-integer range. Every finite float is below 2^1024, so a literal past this
#: range is no finite float either and is kept as its text.
EXACT_INTEGER_BITS = 1025
