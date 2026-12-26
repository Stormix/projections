"""Running the helper (`helper/python_public_api.py`), which parses the modules with the standard library's `ast` in an
isolated interpreter, and reading what it writes."""

from __future__ import annotations

import json
import os
from typing import Any

from .._failure import Failure, failing
from .._values import WHITESPACE
from .constants import DEFAULT_LAUNCHERS, EXTRACTOR, HELPER_DIRECTORY, HELPER_FILE, PURPOSE, PYTHON_OPTIONS
from .interpreter import InterpreterError, repositories, resolve

# Why the interpreter `inputs.python` names doesn't run: it isn't on PATH, or the repository holds it.
_UNRUNNABLE = (
    "The Python inputs.python names can't run here: name one on PATH or by its absolute path, outside the repository"
)


def run_helper(request: Any, given: dict[str, Any], python: str | None) -> dict[str, Any]:
    """What the helper writes for `given`, run from its own directory, never the repository's: isolated and without
    `site` (`PYTHON_OPTIONS`), the interpreter imports only its standard library. `python` (`Options.python`) names the
    interpreter; without it, the first of `DEFAULT_LAUNCHERS` that runs the helper does (`_runs_python`)."""
    helper = os.path.join(os.path.dirname(os.path.abspath(__file__)), HELPER_DIRECTORY, HELPER_FILE)
    if not os.path.isfile(helper):
        raise Failure(
            "The Python helper that ships with Projections is missing: reinstall Projections",
            f"{EXTRACTOR} requires the Python helper shipped with Projections ({helper}); this distribution is "
            "incomplete",
        )
    stdin = json.dumps(given, ensure_ascii=False, separators=(",", ":"))
    directory = os.path.dirname(helper)
    path = os.environ.get("PATH")
    inside = repositories(request)

    def run(launcher: tuple[str, ...], purpose: str | None) -> str:
        try:
            interpreter = resolve(launcher[0], path, inside)
        except InterpreterError as error:
            # A launcher of the defaults that can't run is one reason in the failure `_first_that_runs` reports.
            if purpose is None:
                raise
            raise failing(_UNRUNNABLE, error) from error
        output = request.run(
            interpreter,
            [*launcher[1:], *PYTHON_OPTIONS, helper],
            purpose=purpose,
            cwd=directory,
            stdin=stdin,
            require_trust=False,
        )
        return output.stdout

    written = _first_that_runs(run) if python is None else run((python,), PURPOSE)
    try:
        return json.loads(written)
    except ValueError as error:
        raise ValueError(f"The Python helper did not write JSON: {error}") from error


def _first_that_runs(run: Any) -> str:
    """What the first of `DEFAULT_LAUNCHERS` that runs the helper writes, else the failure naming why each didn't."""
    reasons = []
    for launcher in DEFAULT_LAUNCHERS:
        try:
            written = run(launcher, None)
        except Exception as error:  # noqa: BLE001 - a launcher's failure is one reason in the failure below
            reasons.append(str(error))
            continue
        if _runs_python(written):
            return written
        reasons.append(f"{' '.join(launcher)} wrote no JSON")
    launchers = ", ".join(" ".join(launcher) for launcher in DEFAULT_LAUNCHERS)
    raise Failure(
        "No Python 3.9 or newer ran the parser: install Python 3, or set inputs.python to one",
        f"{EXTRACTOR} parses the sources with Python 3.9 or newer, but none of {launchers} ran it "
        f"({'; '.join(reasons)}); install Python 3 or name it in inputs.python",
    )


def _runs_python(output: str) -> bool:
    """Whether a launcher ran the helper: it wrote the helper's JSON. Anything else (Windows' Microsoft Store alias for
    `python3`, which only prints where to install Python, or a Python 2 `python`, which can't parse the helper)
    didn't."""
    return output.lstrip(WHITESPACE).startswith("{")
