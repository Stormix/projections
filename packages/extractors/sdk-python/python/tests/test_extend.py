"""The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's conventions composed on top of
the built-in's default composition, through the public library alone, without changing the built-in. Its stages are the
example the README's "Extending" section shows.

It parses with this machine's Python 3, as an extraction does. Run it with the SDK and the library on `PYTHONPATH`, as
`cargo test -p projections-extractor-python-public-api --test library` does."""

import os
import tempfile
import unittest

from projections import Stage
from projections.testing import fixture_request, isolated
from projections_python.api import STAGE_MODULES, STAGE_PARSE, defaults, extract

INIT = """from .experimental import preview
from .markers import internal

__all__ = ['Client', 'Debugger', 'search', 'rebuild_index', 'preview']


def search(query: str) -> list[str]: ...


@internal
def rebuild_index() -> None: ...


class Client:
    def get(self, key: str) -> str: ...

    @internal
    def dump(self) -> dict: ...


@internal
class Debugger:
    def attach(self) -> None: ...
"""

MARKERS = """def internal(declaration):
    return declaration
"""

PREVIEW = """def preview(query: str) -> list[str]: ...
"""

# What the built-in shows that the conventions hide.
HIDDEN = [
    "python:acme.experimental",
    "python:acme.preview",
    "python:acme.rebuild_index",
    "python:acme.Client.dump",
    "python:acme.Debugger",
    "python:acme.Debugger.attach",
]


def experimental(api):
    """Leaves out the modules of every `experimental` subpackage: they ship, but aren't the API yet."""
    api.modules = [module for module in api.modules if "experimental" not in module.name.split(".")]


def internal(api):
    """Hides the declarations decorated `@internal`, and what they contain."""
    api.retain(lambda declaration: "@internal" not in declaration["data"].get("contract", {}).get("attributes", []))


def conventions(options=None):
    """The conventions on top of the built-in."""
    return (
        defaults(options)
        .after(STAGE_MODULES, Stage("experimental", experimental))
        .after(STAGE_PARSE, Stage("internal", internal))
    )


def ids(extraction):
    return [entity["id"] for entity in extraction["entities"]]


class ExtendTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = os.path.realpath(directory.name)
        for path, source in (
            ("pyproject.toml", '[project]\nname = "acme"\n'),
            ("acme/__init__.py", INIT),
            ("acme/markers.py", MARKERS),
            ("acme/experimental/__init__.py", PREVIEW),
        ):
            file = os.path.join(self.root, *path.split("/"))
            os.makedirs(os.path.dirname(file), exist_ok=True)
            with open(file, "w", encoding="utf-8") as written:
                written.write(source)

    def extract(self, pipeline):
        return isolated(lambda: extract(fixture_request(self.root), lambda options: pipeline))

    def test_a_teams_conventions_compose_on_the_built_in(self):
        built_in = self.extract(defaults())
        for id in HIDDEN:
            self.assertIn(id, ids(built_in))

        extended = self.extract(conventions())
        for id in HIDDEN:
            self.assertNotIn(id, ids(extended))
        for relationship in extended["relationships"]:
            self.assertIn(relationship["from"], ids(extended))
            self.assertIn(relationship["to"], ids(extended))
        # Everything else is the built-in's, as it draws it.
        shown = [entity for entity in built_in["entities"] if entity["id"] not in HIDDEN]
        self.assertEqual(extended["entities"], shown)
        self.assertIn("python:acme.Client.get", ids(extended))
        # What the package re-exports from a module left out isn't API either: not a re-export of an unknown module.
        self.assertNotIn("experimental", str(extended["entities"]))
        self.assertEqual(extended["metadata"], built_in["metadata"])

    def test_a_composition_naming_a_missing_stage_fails_naming_its_stages(self):
        with self.assertRaises(ValueError) as raised:
            defaults().after("imports", Stage("internal", internal))
        self.assertIn(
            "a stage after `imports`, which it doesn't have; its stages are python-public-api/packages, "
            "python-public-api/modules, python-public-api/parse",
            str(raised.exception),
        )
        with self.assertRaises(ValueError) as raised:
            defaults().replace("nope", Stage("mine", lambda api: None))
        self.assertIn("a stage in place of `nope`, which it doesn't have", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
