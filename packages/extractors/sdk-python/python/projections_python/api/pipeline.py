"""Stages: the steps that turn a project's Python packages into the extraction. `defaults` is the `python-public-api`
built-in; an extension is the defaults with stages of its own put before or after a named one, or one replaced."""

from __future__ import annotations

from projections import Pipeline, Stage

from .constants import STAGE_MODULES, STAGE_PACKAGES, STAGE_PARSE
from .options import Options


def packages_stage(root: str = ".", names: list[str] | None = None) -> Stage:
    """The packages stage (`STAGE_PACKAGES`): the manifest in `root`, and the packages `names` names or it publishes
    (`Options.root`, `Options.packages`)."""
    named = list(names or [])
    return Stage(STAGE_PACKAGES, lambda api: api.find_packages(root, named))


def modules_stage() -> Stage:
    """The modules stage (`STAGE_MODULES`): each package's modules and their sources."""
    return Stage(STAGE_MODULES, lambda api: api.read_modules())


def parse_stage(python: str | None = None) -> Stage:
    """The parse stage (`STAGE_PARSE`): the helper parses the modules with the interpreter `python` names
    (`Options.python`), else the first default launcher that runs it."""
    return Stage(STAGE_PARSE, lambda api: api.parse(python))


def defaults(options: Options | None = None) -> Pipeline:
    """The `python-public-api` built-in: its stages, in order, each given its part of `options` (the default
    `Options()`)."""
    options = Options() if options is None else options
    return Pipeline(
        [packages_stage(options.root, options.packages), modules_stage(), parse_stage(options.python)]
    )
