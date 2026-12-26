"""A Python package's public API, read from its source with the standard library's `ast` module.

The `python-public-api` extractor runs this file with `python -I -S -B`, giving it the package's modules on stdin
(`{"packages": [...], "modules": [{"name", "path", "package", "source"}]}`, and `"excluded"`: the packages' modules
an extension leaves out, whose names aren't API). It parses each module and never imports
or runs any of them, so no code of the examined repository runs. It writes `{"entities", "relationships",
"warnings"}` in the `api/v0` model on stdout, or `{"error": {...}}` when a module can't be parsed.

What is public follows the rules Python's users and type checkers share (the typing specification's "Library
interface"), each a named function below:

- `public_modules`: every module whose dotted path has no part starting with `_`, outside test packages.
- `public_names`: a module's `__all__` when it declares one statically; otherwise the names it binds that don't start
  with `_`, without the names it only imports (`is_reexport`).
- `canonical_path`: a declaration reached by several public paths (`flask.Flask` and `flask.app.Flask`) is written
  once, at the shortest, with every path in `native.paths`.

Only the standard library is used, and only what Python 3.9 has.
"""

from __future__ import annotations

import json
import os
import sys

# Run isolated (`-I`), Python doesn't put the script's directory on the path; the helper's other modules are beside it.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from python_api_rules import MINIMUM_PYTHON, ParseFailure  # noqa: E402
from python_api_modules import Package  # noqa: E402
from python_api_extraction import Extraction  # noqa: E402


def main():
    if sys.version_info < MINIMUM_PYTHON:
        json.dump(
            {
                "error": {
                    "message": "python-public-api needs Python {}.{} or newer to parse, but {} is {}.{}".format(
                        MINIMUM_PYTHON[0], MINIMUM_PYTHON[1], sys.executable, *sys.version_info[:2]
                    )
                }
            },
            sys.stdout,
        )
        return
    # The request is UTF-8 whatever the locale, which a text stdin on Windows decodes with its code page.
    request = json.loads(sys.stdin.buffer.read())
    try:
        package = Package(request["packages"], request["modules"], request.get("excluded", ()))
    except ParseFailure as failure:
        json.dump(
            {
                "error": {
                    "message": "{} isn't valid Python {}.{}: {}".format(failure.path, *sys.version_info[:2], failure.message),
                    "path": failure.path,
                    "line": failure.line,
                    # The extractor tells a project that requires a newer Python by these.
                    "python": {
                        "executable": sys.executable,
                        "version": "{}.{}.{}".format(*sys.version_info[:3]),
                    },
                }
            },
            sys.stdout,
        )
        return
    json.dump(Extraction(package).build(), sys.stdout, sort_keys=True)


if __name__ == "__main__":
    main()
