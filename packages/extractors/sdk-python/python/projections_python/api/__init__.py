"""The core of the `python-public-api` built-in, public so a team composes its own conventions on top of it rather than
fork it: a Python package's public modules, functions, classes and constants, read statically, as `api/v0`.

It finds the packages a project publishes from its `pyproject.toml` (`layout`), reads their modules (`modules`) and has
the helper (`helper/python_public_api.py`) parse them with the standard library's `ast` module, in an isolated
interpreter that imports nothing of the project. No code of the examined repository runs.

The built-in is `defaults`, a composition of named stages over an `Api`, each made by its factory: `packages_stage`
(`STAGE_PACKAGES`) finds the packages, `modules_stage` (`STAGE_MODULES`) reads their modules and `parse_stage`
(`STAGE_PARSE`) parses them into the declarations. Each is given its part of `Options`, the definition's inputs read
once. A team's convention is a stage of its own before or after them: a subpackage that ships but isn't the API yet, a
decorator that marks a declaration internal. `run` runs a composition as an extractor:

    from projections import Stage
    from projections_python.api import STAGE_MODULES, STAGE_PARSE, defaults, run


    def experimental(api):
        # The modules of every `experimental` subpackage ship, but aren't the API yet.
        api.modules = [module for module in api.modules if "experimental" not in module.name.split(".")]


    def internal(api):
        # Declarations decorated `@internal` are hidden, with what they contain.
        api.retain(lambda declaration: "@internal" not in declaration["data"].get("contract", {}).get("attributes", []))


    run(
        lambda options: defaults(options)
        .after(STAGE_MODULES, Stage("experimental", experimental))
        .after(STAGE_PARSE, Stage("internal", internal))
    )
"""

from __future__ import annotations

from typing import Any, Callable

from projections import Pipeline, Stage

from .._failure import Failure, report
from .constants import (
    ANALYSIS,
    CONTAINS,
    DEFAULT_LAUNCHERS,
    ECOSYSTEM,
    EXTRACTOR,
    PYPROJECT,
    SCHEMA,
    STAGE_MODULES,
    STAGE_PACKAGES,
    STAGE_PARSE,
)
from .extraction import Api, Module
from .layout import Package
from .modules import ModuleFile
from .options import Options, options
from .pipeline import defaults, modules_stage, packages_stage, parse_stage

__all__ = [
    "ANALYSIS",
    "CONTAINS",
    "DEFAULT_LAUNCHERS",
    "ECOSYSTEM",
    "EXTRACTOR",
    "PYPROJECT",
    "SCHEMA",
    "STAGE_MODULES",
    "STAGE_PACKAGES",
    "STAGE_PARSE",
    "Api",
    "Failure",
    "Module",
    "ModuleFile",
    "Options",
    "Package",
    "Pipeline",
    "Stage",
    "defaults",
    "extract",
    "modules_stage",
    "options",
    "packages_stage",
    "parse_stage",
    "run",
]

#: What makes a composition from the definition's `Options`: `defaults`, or a team's on top of it.
Compose = Callable[[Options], Pipeline]

# An extraction's fields besides its schema, entities and relationships, which `result()` writes as given.
_FIELDS = ("metadata", "missingInputs", "presence", "vocabularies", "volatile")


def extract(request: Any, compose: Compose = defaults) -> dict[str, Any]:
    """The extraction `compose(options)` builds from the revision `request` examines, the definition's inputs read into
    `Options` first."""
    pipeline = compose(options(request.definition))
    api = Api(request)
    pipeline.run(api)
    return api.extraction()


def run(compose: Compose = defaults) -> None:
    """Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout,
    or the failure report a `Failure` says. The built-in is `run(defaults)`."""
    import projections

    try:
        extraction = extract(projections.request, compose)
    except Exception as error:  # noqa: BLE001 - a failure the library reports is its own; any other, the SDK's
        report(error)
        return
    fields = {name: extraction[name] for name in _FIELDS if name in extraction}
    projections.result(extraction["entities"], extraction["relationships"], schema=extraction["schema"], **fields)
