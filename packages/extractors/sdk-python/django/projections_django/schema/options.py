"""The built-in's inputs, read once from the definition (`options`) into the typed `Options` the helper's run and a
composition are made from: the only module that reads `inputs`, so nothing reads them while it runs. It also gives the
helper, which reads its inputs from its request, the inputs those options say (`helper_request`)."""

from __future__ import annotations

import copy
from dataclasses import dataclass

from .._failure import Failure
from .._values import InputError, given, relative_path, text
from .constants import APPS_PROBLEM, DEFAULT_PYTHON

# What to set each input to, when it isn't what it must be.
_INVALID = {
    "snapshot": "inputs.snapshot isn't a file in the project: set it to the pre-exported schema's path",
    "settings": "inputs.settings isn't a module's name: set it to the Django settings module, such as mysite.settings",
    "root": "inputs.root isn't a directory in the project: set it to the directory the Django project's packages are "
    "imported from",
    "apps": "inputs.apps isn't a list of app labels: set it to the labels of the installed apps to keep",
    "database": "inputs.database isn't a database alias: set it to one the project's DATABASES names, such as default",
    "python": "inputs.python isn't an interpreter's name: set it to the Python with the project's dependencies, such as "
    "./.venv/bin/python",
}


@dataclass
class Options:
    """The built-in's inputs, which `read` takes; none of the stages takes a part of them. The default loads the settings
    module the environment names with `python3`, searched for anywhere in the revision."""

    #: `inputs.snapshot`: a pre-exported schema, read in place of running Django.
    snapshot: str | None = None
    #: `inputs.settings`: the Django settings module; `None` takes `DJANGO_SETTINGS_MODULE` from the environment.
    settings: str | None = None
    #: `inputs.root` as written: the import root the settings module is under, relative to the project; `None` finds it
    #: anywhere.
    root: str | None = None
    #: `inputs.apps`: the labels of the apps whose models are kept; `None` keeps every installed app's.
    apps: list[str] | None = None
    #: `inputs.database`: the alias of the database connection whose backend the models are read for; `None` is
    #: Django's `default`.
    database: str | None = None
    #: `inputs.python`: the Python that runs the helper.
    python: str = DEFAULT_PYTHON


def invalid(name: str, error: Exception) -> Failure:
    """The failure of `inputs.<name>` that `error` says is invalid, saying what to set it to."""
    return Failure(_INVALID[name], str(error))


def options(definition: dict) -> Options:
    """The built-in's inputs, read from the definition, failing as the built-in does on an invalid one: `inputs.env`
    (which must not be set), `inputs.settings`, `inputs.root`, `inputs.apps`, `inputs.database`, then `inputs.python`.
    With `inputs.snapshot` the others aren't read."""
    inputs = definition.get("inputs") or {}
    if "snapshot" in inputs:
        try:
            return Options(snapshot=given(definition, "snapshot"))
        except InputError as error:
            raise invalid("snapshot", error) from error
    if "env" in inputs:
        raise Failure(
            "inputs.env can't give the Django environment: name its variables in execution.environment instead",
            "Django environment values must come from the per-invocation source via execution.environment, never "
            "inputs.env",
        )

    def named(name: str) -> str | None:
        if name not in inputs:
            return None
        try:
            return text(inputs[name], f"inputs.{name}")
        except InputError as error:
            raise invalid(name, error) from error

    settings, root = named("settings"), named("root")
    apps = _apps(inputs["apps"]) if "apps" in inputs else None
    database = named("database")
    try:
        python = given(definition, "python", DEFAULT_PYTHON)
    except InputError as error:
        raise invalid("python", error) from error
    read = Options(settings=settings, root=root, apps=apps, database=database, python=python)
    check(read)
    return read


def check(options: Options) -> None:
    """That `options` are what their inputs must be: the settings module, the root, the database and the Python each a
    nonempty string without NULs, the root a directory relative to the project and the apps a nonempty list of labels.
    `read` checks them so too, before it runs anything."""
    try:
        if options.snapshot is not None:
            text(options.snapshot, "inputs.snapshot")
            return
    except InputError as error:
        raise invalid("snapshot", error) from error
    _checked("settings", options.settings)
    if options.root is not None:
        check_root(options.root)
    if options.apps is not None:
        _check_apps(options.apps)
    _checked("database", options.database)
    try:
        text(options.python, "inputs.python")
    except InputError as error:
        raise invalid("python", error) from error


def _checked(name: str, value: str | None) -> None:
    if value is None:
        return
    try:
        text(value, f"inputs.{name}")
    except InputError as error:
        raise invalid(name, error) from error


def check_root(root: str) -> str:
    """That `root` is what `inputs.root` must be: a nonempty string without NULs, relative to the project; returns it as
    a `/`-separated path without `.` segments. `settings_exist` checks it so too."""
    try:
        text(root, "inputs.root")
    except InputError as error:
        raise invalid("root", error) from error
    try:
        return relative_path(root)
    except InputError as error:
        raise invalid("root", InputError(f"inputs.root must be a directory relative to the project: {error}")) from error


def _apps(value: object) -> list[str]:
    """`inputs.apps` read: a nonempty list of app labels, as `_check_apps` checks them."""
    if not isinstance(value, list) or not all(isinstance(label, str) for label in value):
        raise invalid("apps", InputError(APPS_PROBLEM))
    _check_apps(value)
    return list(value)


def _check_apps(apps: list[str]) -> None:
    """That `apps` are what `inputs.apps` must be, as the helper checks them: a nonempty list of labels with text."""
    if not apps or any(not label.strip() for label in apps):
        raise invalid("apps", InputError(APPS_PROBLEM))


def helper_request(request: dict, options: Options) -> dict:
    """The request the helper is given: `request` with the inputs it reads (`inputs.settings`, `inputs.root`,
    `inputs.apps` and `inputs.database`) as those `options` give them, and no others, so it runs with the options
    checked, not the definition's."""
    inputs = {
        name: value
        for name, value in (
            ("settings", options.settings),
            ("root", options.root),
            ("apps", options.apps),
            ("database", options.database),
        )
        if value is not None
    }
    given_request = copy.deepcopy(dict(request))
    projection = given_request.setdefault("projection", {})
    projection.setdefault("definition", {})["inputs"] = inputs
    return given_request
