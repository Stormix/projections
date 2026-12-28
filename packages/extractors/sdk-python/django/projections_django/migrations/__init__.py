"""The core of the `django-migrations` built-in, public so a team composes its own conventions on top of it rather than
fork it: the schema a Django project's or library's committed migrations build, read without running Python's import
of the project or a database.

Every Django app commits its migrations, each a module whose `Migration` class lists its dependencies and its
operations (`CreateModel`, `AddField`, `AlterField`, `RenameField`, `AddIndex`, `AddConstraint`, …). They are generated
by `makemigrations`, so they are a small, regular part of Python. This library reads them as text, never importing
them, orders them by their dependencies across apps, and replays their operations into the tables a new database would
have, as Django's own `state_forwards` does. Content it can't read statically (SQL, Python code, custom field classes,
operations it doesn't know) is recorded as opaque, never guessed.

The built-in is `defaults`, a composition of named stages over a `Database`, each made by its factory, the definition's
inputs read once into `Options` (`options`): `STAGE_FILES` (`files`) finds the apps and reads their migrations,
`STAGE_MIGRATIONS` (`migrations_stage`) parses and orders them, `STAGE_STATE` (`state_stage`) replays their operations
with the `Operations` it's given, and `STAGE_ENTITIES` (`entities`) draws the tables. A team's conventions are stages of
its own, or the built-in's made with its own values: an operation class of its own or another library's is an
operation it defines in the operations it gives the state stage, which can replay the Django operations it stands for
(`Op.expand`). `run` runs a composition as an extractor:

    from projections_django.migrations import STAGE_STATE, Operations, defaults, run, state_stage


    def audit_trigger(state, op):
        # `CreateAuditTrigger('entry')` adds the `changed_by` column the trigger fills.
        model = op.call.arg(0, "model_name")
        if model is not None and model.as_str() is not None:
            op.expand(state, f"migrations.AddField({model.as_str()!r}, 'changed_by', models.TextField(null=True))")


    operations = Operations.django().define("shop.migrations.operations.CreateAuditTrigger", audit_trigger)
    run(lambda options: defaults(options).replace(STAGE_STATE, state_stage(options.swappable, operations)))
"""

from __future__ import annotations

import sys
from collections import Counter
from dataclasses import dataclass
from typing import Any, Callable, Optional

from projections import PROTOCOL_VERSION, Pipeline, Stage, StageFailedError

from .._failure import Failure, failing, found, report
from .._values import json_text
from . import loader, python
from ._build import Built, Settings, build, column_id, table_id, value
from ._fields import Backend
from ._lex import ReadError
from .constants import (
    AUTHORITY,
    DEFAULT_EXCLUDE,
    DEFAULT_USER_MODEL,
    EXTRACTOR,
    FRAMEWORK,
    LIMITATIONS,
    MAX_SOURCE_BYTES,
    MIGRATIONS_GLOB,
    SCHEMA,
    STAGE_ENTITIES,
    STAGE_FILES,
    STAGE_MIGRATIONS,
    STAGE_STATE,
)
from .loader import App, Dependency, Migration
from .options import Globs, Options, Swappable, check_swappable, exclusions, fields_of, globs, options, patterns
from .pipeline import defaults, entities, files, migrations_stage, state_stage
from .python import Call, Expr
from .state import Field, Item, Model, Op, Opaque, Operation, Operations, Origin, State

__all__ = [
    "AUTHORITY",
    "DEFAULT_EXCLUDE",
    "DEFAULT_USER_MODEL",
    "EXTRACTOR",
    "FRAMEWORK",
    "LIMITATIONS",
    "SCHEMA",
    "STAGE_ENTITIES",
    "STAGE_FILES",
    "STAGE_MIGRATIONS",
    "STAGE_STATE",
    "App",
    "AppSource",
    "Backend",
    "Built",
    "Call",
    "Database",
    "Dependency",
    "Expr",
    "Failure",
    "Field",
    "Globs",
    "Item",
    "Migration",
    "Model",
    "Op",
    "Opaque",
    "Operation",
    "Operations",
    "Options",
    "Origin",
    "Pipeline",
    "ReadError",
    "Settings",
    "Stage",
    "State",
    "Swappable",
    "app_labels",
    "build",
    "column_id",
    "defaults",
    "discover",
    "entities",
    "extract",
    "files",
    "label",
    "loader",
    "migrations_stage",
    "options",
    "patterns",
    "python",
    "run",
    "state_stage",
    "table_id",
    "value",
]

#: What makes a composition from the definition's `Options`: `defaults`, or a team's on top of it.
Compose = Callable[[Options], Pipeline]


def discover(files: list[str]) -> dict[str, list[str]]:
    """The apps in `files`, by directory: each directory holding a `migrations/` package, and the migration modules in
    it (not `__init__.py`, nor modules Django skips: those starting with `_` or `~`)."""
    listed = set(files)
    apps: dict[str, list[str]] = {}
    for file in files:
        if "/" not in file:
            continue
        package, module = file.rsplit("/", 1)
        if "/" in package:
            directory, last = package.rsplit("/", 1)
            if last != "migrations":
                continue
        elif package == "migrations":
            directory = ""
        else:
            continue
        if not module.endswith(".py") or module.startswith(("_", "~")) or not directory:
            continue
        if f"{package}/__init__.py" not in listed:
            continue
        apps.setdefault(directory, []).append(file)
    return dict(sorted(apps.items()))


def label(directory: str, apps_py: Optional[tuple[str, str]]) -> str:
    """The label an app's `apps.py` (its path and text) gives it (an `AppConfig`'s `label`, the `default = True` one's
    when several do), else its directory's name. `ReadError` for an `apps.py` that doesn't parse."""
    name = directory.rsplit("/", 1)[-1]
    if apps_py is None:
        return name
    module = python.parse(apps_py[1], apps_py[0], directory.replace("/", "."))
    labelled = []
    for cls in module.classes:
        written = cls.get("label")
        if written is None or written.as_str() is None:
            continue
        default = cls.get("default")
        labelled.append((written.as_str(), default is not None and default.as_bool() is True))
    chosen = next((written for written, default in labelled if default), None)
    if chosen is None and labelled:
        chosen = labelled[0][0]
    return name if chosen is None else chosen


def app_labels(files: list[str], read: Callable[[str], Optional[str]]) -> list[str]:
    """The labels of the apps among `files` (sorted) that this extractor reads by default, outside test, fixture, example
    and vendored directories, each as its `apps.py` labels it; `read` gives an `apps.py`'s text."""
    exclude = Globs(list(DEFAULT_EXCLUDE))
    listed = set(files)
    labels = set()
    for directory in discover(files):
        if exclude.matches(directory):
            continue
        apps_py = f"{directory}/apps.py"
        source = read(apps_py) if apps_py in listed else None
        try:
            labels.add(label(directory, None if source is None else (apps_py, source)))
        except (ReadError, RecursionError):
            continue
    return sorted(labels)


@dataclass
class AppSource:
    """One app to read: its label and directory, and its migration modules as paths and contents."""

    label: str
    directory: str
    migrations: list[tuple[str, str]]


class Database:
    """What stages share: the revision they read (`request`), its apps and their migrations, the state they build, and
    the entities, relationships and metadata drawn, with the backend and user model they were drawn with."""

    def __init__(self, request: Any) -> None:
        #: The extractor's request: the revision's files.
        self.request = request
        #: The apps read, each with its migration modules, by `STAGE_FILES`.
        self.apps: list[AppSource] = []
        #: The migrations, in the order they apply, by `STAGE_MIGRATIONS`.
        self.migrations: list[Migration] = []
        #: What the migrations build, by `STAGE_STATE`.
        self.state = State()
        #: Each app's latest migration applied, by `STAGE_STATE`.
        self.latest: dict[str, str] = {}
        #: The extraction's entities and relationships, in the order they were drawn, by `STAGE_ENTITIES`.
        self.entities: list[dict[str, Any]] = []
        self.relationships: list[dict[str, Any]] = []
        #: What drawing found opaque (custom field classes, swappable models no input names) and the models outside the
        #: apps read that keys reference, by `STAGE_ENTITIES`.
        self.opaque: list[Opaque] = []
        self.external: list[str] = []
        #: What was passed over (a dependency on a migration that doesn't exist, an operation on a model no migration
        #: creates), written to stderr, the run's log.
        self.notes: list[str] = []
        #: More metadata of the extraction, beside its framework, backend, apps, extensions, external models, opaque
        #: content and limitations.
        self.metadata: dict[str, Any] = {}
        #: The backend whose column types were drawn, by `STAGE_ENTITIES`: the extraction's `metadata.backend`.
        self.backend = Backend.POSTGRESQL
        #: The user model the keys to it were drawn to, by `STAGE_ENTITIES`: the extraction's `metadata.userModel`.
        self.user_model = DEFAULT_USER_MODEL
        #: Whether the revision has a migration of the apps read, by `STAGE_FILES`: one without has no tables.
        self.present: Optional[bool] = None

    def finish(self) -> None:
        """Called by the pipeline after its last stage: the extraction is drawn already."""

    def read_source(self, relative: str) -> str:
        """`relative`, a UTF-8 file of the revision of at most 32 MiB, as text."""
        data = self.request.read_bytes(relative, MAX_SOURCE_BYTES)
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError as error:
            raise OSError(f"Cannot read UTF-8 extractor input {relative}") from error

    def read_files(self, apps: Optional[list[str]], exclude: Optional[list[str]]) -> None:
        """The files stage: the apps the globs `apps` select (every app without them) but those `exclude` leaves out
        (`DEFAULT_EXCLUDE` without it), each with its label and its migration modules (`Options.apps`,
        `Options.exclude`, checked as their inputs are)."""
        include = None if apps is None else globs(apps, "inputs.apps")
        excluded = exclusions(exclude)
        listed = self.request.files()
        present = set(listed)
        kept = [
            (directory, modules)
            for directory, modules in discover(listed).items()
            if (include is None or include.matches(directory)) and not excluded.matches(directory)
        ]
        # A revision before the project had migrations has no tables.
        self.present = any(modules for _, modules in kept)
        for directory, modules in kept:
            apps_py = f"{directory}/apps.py"
            source = None
            if apps_py in present:
                try:
                    source = self.read_source(apps_py)
                except Exception as error:  # noqa: BLE001 - any error reading it fails the extraction, naming the file
                    summary = (
                        "An app's apps.py can't be read: save it as UTF-8, at most 32 MiB, or leave the app out with "
                        "inputs.exclude"
                    )
                    raise failing(summary, error, apps_py) from error
            try:
                named = label(directory, None if source is None else (apps_py, source))
            except (ReadError, RecursionError) as error:
                summary = "An app's apps.py doesn't parse: fix its syntax, or leave the app out with inputs.exclude"
                raise _in_file(summary, apps_py, error) from error
            migrations = []
            for file in modules:
                try:
                    migrations.append((file, self.read_source(file)))
                except Exception as error:  # noqa: BLE001 - any error reading it fails the extraction, naming the file
                    summary = (
                        "A migration can't be read: save it as UTF-8, at most 32 MiB, or leave its app out with "
                        "inputs.exclude"
                    )
                    raise failing(summary, error, file) from error
            self.apps.append(AppSource(named, directory, migrations))

    def read_migrations(self, swappable: Swappable) -> None:
        """The migrations stage: each app's migrations parsed, their operations with every name resolved (a swappable
        setting's model by `swappable`, checked as its inputs are), in the order their dependencies apply them. Two apps
        with one label fail."""
        check_swappable(swappable)
        labels: dict[str, str] = {}
        for app in self.apps:
            if app.label in labels:
                raise Failure(
                    "Two apps have one label: select one with inputs.apps or inputs.exclude",
                    f"The apps in {labels[app.label]} and {app.directory} are both labelled {app.label}",
                )
            labels[app.label] = app.directory
        read = []
        for app in self.apps:
            for file, source in app.migrations:
                name = _without_suffix(file.rsplit("/", 1)[-1], ".py")
                try:
                    migration = loader.read(
                        App(app.label, app.directory), name, file, source, swappable.model, self.notes
                    )
                except ReadError as error:
                    summary = (
                        "A migration doesn't parse as the Python this extractor reads: fix it, or leave its app out "
                        "with inputs.exclude"
                    )
                    raise _in_file(summary, file, error) from error
                if migration is None:
                    self.notes.append(f"{file} has no Migration class")
                else:
                    read.append(migration)
        try:
            self.migrations = loader.order(read, self.notes)
        except ValueError as error:
            summary = "The migrations' dependencies form a cycle: fix the dependencies of the migrations the first error names"
            raise failing(summary, error) from error

    def replay(self, swappable: Swappable, operations: Operations) -> None:
        """The state stage: each migration's operations replayed, in order, with `operations` (Django's, or a team's), a
        swappable setting's model by `swappable`, checked as its inputs are."""
        check_swappable(swappable)
        for migration in self.migrations:
            self.state.apply(migration, swappable.model, operations)
            self.latest[migration.app] = migration.name
        self.notes.extend(self.state.notes)
        self.state.notes = []

    def draw(self, backend: Backend, swappable: Swappable, fields: dict[str, str]) -> None:
        """The entities stage: each table, its columns, keys, indexes and constraints, and the keys between them, with
        `backend`'s column types, a swappable setting's model by `swappable`, and the Django field class each custom
        field class in `fields` stands for (`Options.backend`, `Options.swappable`, `Options.fields`, checked as their
        inputs are). `Database.backend` and `Database.user_model` record what they were drawn with."""
        check_swappable(swappable)
        known = fields_of(fields)
        self.backend = backend
        self.user_model = swappable.user_model
        built = build(self.state, Settings(backend, known, swappable.model))
        self.entities.extend(built.entities)
        self.relationships.extend(built.relationships)
        self.opaque.extend(built.opaque)
        self.external.extend(built.external)

    def extraction(self) -> dict[str, Any]:
        """The `database/v0` extraction drawn: its entities and relationships in the order they were drawn, and its
        metadata."""
        opaque = [*self.state.opaque, *self.opaque]
        limitations = list(LIMITATIONS)
        counts = Counter(item.kind for item in opaque)
        if counts:
            counted = ", ".join(f"{counts[kind]} {kind}" for kind in sorted(counts))
            limitations.append(f"Opaque content, listed in metadata.opaque: {counted}.")
        metadata = dict(self.metadata)
        metadata.update(
            {
                "framework": FRAMEWORK,
                "authority": AUTHORITY,
                "backend": self.backend.value,
                "userModel": self.user_model,
                "apps": [
                    {
                        "label": app.label,
                        "path": app.directory,
                        "migrations": len(app.migrations),
                        "latest": self.latest.get(app.label),
                    }
                    for app in self.apps
                ],
                "extensions": [
                    {"name": name, "source": origin.path, "line": origin.line} for name, origin in self.state.extensions
                ],
                "externalModels": list(self.external),
                "opaque": [
                    {"kind": item.kind, "detail": item.detail, "source": item.origin.path, "line": item.origin.line}
                    for item in opaque
                ],
                "limitations": limitations,
            }
        )
        for entity in self.entities:
            if entity["kind"] == "column":
                kind = entity["data"].get("type")
                if not isinstance(kind, str) or not kind.strip() or "\0" in kind:
                    raise ValueError(f"Database column {json_text(entity['id'])} data.type must be a nonempty string")
        document: dict[str, Any] = {
            "protocolVersion": PROTOCOL_VERSION,
            "schema": SCHEMA,
            "entities": self.entities,
            "relationships": self.relationships,
            "metadata": metadata,
        }
        if self.present is not None:
            document["presence"] = "present" if self.present else "absent"
            if not self.present:
                document["missingInputs"] = [MIGRATIONS_GLOB]
        return document


def _without_suffix(text: str, suffix: str) -> str:
    """`text` without every `suffix` it ends with."""
    while text.endswith(suffix):
        text = text[: -len(suffix)]
    return text


def _in_file(summary: str, file: str, error: BaseException) -> Failure:
    """`failing` for an error about `file` whose message starts with it, and a line of it when it names one
    (`shop/migrations/0002_price.py:4: unterminated string`): located there, its message the rest."""
    message = str(error)
    held = found(error)
    if held is not None or not message.startswith(f"{file}:"):
        return failing(summary, error, file)
    rest = message[len(file) + 1 :]
    line, separator, said = rest.partition(": ")
    if separator and line and line.isascii() and line.isdigit():
        return Failure(summary, {"message": said, "path": file, "line": int(line)})
    return Failure(summary, {"message": rest.lstrip(), "path": file})


def extract(request: Any, compose: Compose = defaults) -> dict[str, Any]:
    """The extraction `compose(options)` makes of the revision `request` examines, the definition's inputs read into
    `Options` first: the built-in's, for `defaults`. What was passed over is written to stderr, the run's log."""
    pipeline = compose(options(request.definition))
    database = Database(request)
    try:
        pipeline.run(database)
    except StageFailedError as error:
        held = found(error)
        if held is not None:
            raise held from error
        raise
    extraction = database.extraction()
    for note in database.notes:
        sys.stderr.write(f"{note}\n")
    return extraction


# The extraction's optional fields, which `result()` writes as they are.
_FIELDS = ("metadata", "missingInputs", "presence")


def run(compose: Compose = defaults) -> None:
    """Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction with the
    SDK's `result()`, so a number past JavaScript's safe-integer range is an exact number, or the failure report a
    `Failure` says. The built-in is `run(defaults)`."""
    import projections  # noqa: PLC0415 - reading the request reads stdin

    try:
        extraction = extract(projections.request, compose)
    except Exception as error:  # noqa: BLE001 - a failure the library reports is its own; any other, the SDK's
        report(error)
        return
    fields = {name: extraction[name] for name in _FIELDS if name in extraction}
    projections.result(extraction["entities"], extraction["relationships"], schema=extraction["schema"], **fields)

