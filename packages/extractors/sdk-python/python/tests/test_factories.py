"""The factories work as their inputs do: a stage made by hand reads what the definition's inputs would have it read, and
fails as they do."""

import os
import tempfile
import unittest

from projections import Pipeline
from projections.testing import fixture_request, isolated
from projections_python.api import Failure, Options, defaults, extract, modules_stage, options, packages_stage, parse_stage


def failure(raised):
    """The `Failure` a run raised, through the stage that failed."""
    error = raised
    while error is not None and not isinstance(error, Failure):
        error = error.__cause__
    if error is None:
        raise AssertionError(f"{raised!r} holds no failure")
    return (error.summary, error.first)


class FactoriesTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = os.path.realpath(directory.name)

    def write(self, files):
        for path, source in files:
            file = os.path.join(self.root, *path.split("/"))
            os.makedirs(os.path.dirname(file), exist_ok=True)
            with open(file, "w", encoding="utf-8") as written:
                written.write(source)

    def extract(self, pipeline):
        return isolated(lambda: extract(fixture_request(self.root), lambda given: pipeline))

    def test_the_packages_stage_normalizes_its_root_as_inputs_root_is(self):
        self.write(
            [
                ("apps/shop/pyproject.toml", '[project]\nname = "shop"\n'),
                ("apps/shop/shop/__init__.py", "def checkout(cart: list) -> int:\n    return len(cart)\n"),
            ]
        )
        built_in = self.extract(defaults(Options(root="apps/shop")))
        self.assertEqual(built_in["presence"], "present")
        for written in ("apps/./shop", "./apps/shop/", "apps/shop"):
            by_hand = Pipeline([packages_stage(written, []), modules_stage(), parse_stage(None)])
            self.assertEqual(self.extract(by_hand), built_in, written)

    def test_the_packages_stage_rejects_what_inputs_root_rejects(self):
        for written in ("", " ", "../elsewhere", "apps/\0ledger"):
            by_hand = Pipeline([packages_stage(written, []), modules_stage(), parse_stage(None)])
            with self.assertRaises(Exception) as stage:
                self.extract(by_hand)
            with self.assertRaises(Failure) as input:
                options({"inputs": {"root": written}})
            self.assertEqual(failure(stage.exception), failure(input.exception), repr(written))

    def test_the_packages_and_parse_stages_check_their_parts_as_the_inputs_are(self):
        cases = [
            (packages_stage(".", ["my-tool"]), parse_stage(None), {"packages": ["my-tool"]}),
            (packages_stage(".", ["acme", "", "my-tool"]), parse_stage(None), {"packages": ["acme", "", "my-tool"]}),
            (packages_stage(".", ["acme", "my-tool", " "]), parse_stage(None), {"packages": ["acme", "my-tool", " "]}),
            (packages_stage(".", []), parse_stage(""), {"python": ""}),
            (packages_stage(".", []), parse_stage(" "), {"python": " "}),
        ]
        for packages, parse, inputs in cases:
            with self.assertRaises(Exception) as stage:
                self.extract(Pipeline([packages, modules_stage(), parse]))
            with self.assertRaises(Failure) as input:
                options({"inputs": inputs})
            self.assertEqual(failure(stage.exception), failure(input.exception), inputs)


if __name__ == "__main__":
    unittest.main()
