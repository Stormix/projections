"""`projections_django.schema`'s own tests, which need no Django: its IDs, failures, inputs, reads and helper. Run them
with the SDK and the library on `PYTHONPATH`, as `cargo test -p projections-extractor-django-schema --test library`
does."""

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import projections
from projections import Request, Stage
from projections.testing import fixture_request, isolated
from projections_django._failure import report
from projections_django.schema import (
    FACTS_VERSION,
    Facts,
    FactsError,
    Failure,
    Options,
    build,
    collect,
    column_id,
    constraint_id,
    defaults,
    edge_id,
    options,
    read,
    settings_exist,
    table_id,
)

HELPER = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "projections_django", "schema", "helper"
)


def facts(models):
    """The facts of `models`, as the helper writes them."""
    return Facts.from_value(
        {
            "facts": FACTS_VERSION,
            "django": "5.2",
            "python": "3.12",
            "settings": "shop.settings",
            "backend": "django.db.backends.sqlite3",
            "apps": None,
            "models": models,
            "limitations": [],
        }
    )


def model(label, table):
    """One model with an `id` column, as the helper writes it."""
    return {
        "label": label,
        "app": "shop",
        "name": "Order",
        "table": table,
        "class": "shop.models.Order",
        "bases": [],
        "attributes": [],
        "declared": [],
        "managers": {},
        "managed": True,
        "autoCreated": False,
        "tablespace": None,
        "comment": None,
        "primaryKey": None,
        "uniqueTogether": [],
        "indexTogether": [],
        "indexes": [],
        "constraints": [],
        "relations": [],
        "fields": [
            {
                "name": "id",
                "column": "id",
                "class": "django.db.models.fields.BigAutoField",
                "bases": [],
                "deconstructed": None,
                "primaryKey": True,
                "unique": True,
                "dbIndex": False,
                "data": {"type": "BigAutoField"},
            }
        ],
    }


def failure(error):
    """The `Failure` `error` is or was raised from."""
    while error is not None and not isinstance(error, Failure):
        error = error.__cause__ or error.__context__
    if error is None:
        raise AssertionError("no Failure")
    return error


def raised(call):
    """The error `call()` raises."""
    try:
        call()
    except Exception as error:  # noqa: BLE001 - whichever it raises
        return error
    raise AssertionError("it didn't fail")


def run_python(script, *arguments):
    """This Python running `script` with the helper's directory first on its path, isolated from the caller's."""
    environment = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}
    return subprocess.run(
        [sys.executable, "-c", script, HELPER, *arguments], capture_output=True, text=True, env=environment, check=False
    )


class Scratch(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="projections-django-")
        self.addCleanup(shutil.rmtree, self.root, True)

    def write(self, path, text=""):
        path = os.path.join(self.root, path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as file:
            file.write(text)


class DrawingTest(unittest.TestCase):
    def test_ids_are_the_parts_percent_encoded_as_python_quotes_them(self):
        self.assertEqual(table_id("shop order/1"), "table:shop%20order%2F1")
        self.assertEqual(column_id("orders", "naïve"), "column:table%3Aorders/na%C3%AFve")
        self.assertEqual(
            constraint_id("orders", "unique", ["a", "b"]), "constraint:table%3Aorders/unique/%5B%22a%22%2C%22b%22%5D"
        )
        self.assertEqual(edge_id("contains", "a", "b", ""), "contains:a/b/")

    def test_two_models_with_one_table_fail_naming_it(self):
        error = raised(lambda: build(facts([model("shop.Order", "orders"), model("shop.Copy", "orders")]), defaults()))
        # Its summary is the built-in's own words; the table is the first error.
        said = failure(error)
        self.assertEqual(
            said.summary,
            "Two models declare one table, column or key: give each its own name, or keep one's app out with "
            "inputs.apps",
        )
        self.assertEqual(said.first, "shop.Copy: Ambiguous database identity table:orders")

    def test_a_composition_naming_a_missing_stage_fails_listing_its_stages(self):
        with self.assertRaises(ValueError) as caught:
            defaults().after("views", Stage("noop", print))
        self.assertIn("after `views`, which it doesn't have", str(caught.exception))
        self.assertIn(
            "its stages are django-schema/tables, django-schema/constraints, django-schema/relations, "
            "django-schema/metadata",
            str(caught.exception),
        )

    def test_facts_of_another_version_fail(self):
        with self.assertRaises(FactsError) as caught:
            Facts.from_value({"facts": "django-models/v9"})
        self.assertIn("can't read", str(caught.exception))


class ReportTest(unittest.TestCase):
    def reported(self, error):
        """The summary and first error `report(error)` ends the extractor with, and what it writes to stderr."""
        stderr = io.StringIO()
        with mock.patch("projections_django._failure.fail") as fail, mock.patch("sys.stderr", stderr):
            report(error)
        (summary, *first), _ = fail.call_args
        return summary, first[0] if first else None, stderr.getvalue()

    def test_an_error_nothing_reported_is_the_extractor_failing_its_whole_text_on_stderr(self):
        try:
            json.loads("loaded\n{}")
        except ValueError as error:
            summary, first, stderr = self.reported(error)
        # As the Rust built-ins say it: the shared words, never the error's type or message.
        self.assertEqual((summary, first), ("The extractor failed", None))
        self.assertIn("JSONDecodeError", stderr)

    def test_a_failure_the_library_reports_is_in_its_own_words(self):
        try:
            raise ValueError("inner")
        except ValueError as inner:
            wrapped = RuntimeError("outer")
            wrapped.__cause__ = Failure("Reading the models failed: fix them", "inner")
            wrapped.__cause__.__cause__ = inner
        summary, first, _ = self.reported(wrapped)
        self.assertEqual((summary, first), ("Reading the models failed: fix them", "inner"))


class CollectTest(Scratch):
    def test_a_revision_without_the_settings_module_is_absent_and_runs_nothing(self):
        # The interpreter doesn't exist, so reaching Python would fail.
        inputs = {"settings": "shop.settings", "python": os.path.join(self.root, "missing-python")}

        def absent():
            found = collect(fixture_request(self.root, inputs=inputs, trusted=True))
            return projections.extraction(found["entities"], found["relationships"], schema=found["schema"])

        extraction = isolated(absent)
        self.assertEqual(extraction["presence"], "absent")
        self.assertEqual(extraction["missingInputs"], ["**/shop/settings.py", "**/shop/settings/__init__.py"])
        # A package of settings in a `src/` layout is there: Python runs.
        self.write("src/shop/settings/__init__.py")
        request = fixture_request(self.root, inputs=inputs, trusted=True)
        self.assertTrue(isolated(lambda: settings_exist(request, "shop.settings")))
        # With inputs.root, only the module under it counts.
        self.assertTrue(isolated(lambda: settings_exist(request, "shop.settings", "src")))
        self.assertTrue(isolated(lambda: settings_exist(request, "shop.settings", "./src/.")))

        def elsewhere():
            exists = settings_exist(request, "shop.settings", "web")
            return exists, projections.extraction()["missingInputs"]

        self.assertEqual(isolated(elsewhere), (False, ["web/shop/settings.py", "web/shop/settings/__init__.py"]))

    def test_a_settings_module_alternative_outside_the_scope_is_left_out(self):
        # The scope lists only the module file: its package alternative isn't checked, and the revision is absent.
        request = fixture_request(self.root, inputs={"settings": "shop.settings", "root": "src"})
        request["repository"]["scope"] = ["src/shop/settings.py"]

        def scoped():
            exists = settings_exist(request, "shop.settings", "src")
            return exists, projections.extraction()["missingInputs"]

        self.assertEqual(isolated(scoped), (False, ["src/shop/settings.py"]))

    def test_a_missing_stage_fails_before_the_snapshot_loads(self):
        # The snapshot isn't JSON: loading it fails, but the composition's failure comes first.
        self.write("schema.json", "not JSON")
        request = fixture_request(self.root, inputs={"snapshot": "schema.json"})
        loaded = str(isolated(lambda: raised(lambda: collect(request))))
        self.assertNotIn("which it doesn't have", loaded)
        error = isolated(
            lambda: raised(lambda: collect(request, lambda read: defaults(read).after("views", Stage("noop", print))))
        )
        self.assertIn("`views`", str(error))


class ReadTest(Scratch):
    def test_read_rejects_what_the_inputs_reject_before_running_anything(self):
        request = fixture_request(self.root, inputs={"settings": "settings"}, trusted=True)
        for given, inputs in [
            (Options(settings=""), {"settings": ""}),
            (Options(settings="settings", root="../site"), {"settings": "settings", "root": "../site"}),
            (Options(settings="settings", root=" "), {"settings": "settings", "root": " "}),
            (Options(settings="settings", python=""), {"settings": "settings", "python": ""}),
            (Options(settings="settings", apps=[]), {"settings": "settings", "apps": []}),
            (Options(settings="settings", apps=[" "]), {"settings": "settings", "apps": [" "]}),
            (Options(settings="settings", database=""), {"settings": "settings", "database": ""}),
        ]:
            with self.subTest(inputs=inputs):
                rejected = raised(lambda: options({"inputs": inputs}))
                self.assertEqual(str(isolated(lambda: raised(lambda: read(request, given)))), str(rejected))

    def test_settings_exist_rejects_a_root_inputs_root_rejects(self):
        request = fixture_request(self.root)
        for directory in ["", "../site"]:
            with self.subTest(directory=directory):
                rejected = raised(lambda: options({"inputs": {"settings": "settings", "root": directory}}))
                failed = isolated(lambda: raised(lambda: settings_exist(request, "settings", directory)))
                self.assertEqual(str(failed), str(rejected))

    def test_read_reads_the_snapshot_it_is_given(self):
        def schema(name):
            return (
                '{"protocolVersion": 0, "schema": "database/v0", '
                f'"entities": [{{"id": "{name}", "kind": "table", "label": "{name}"}}], "relationships": []}}'
            )

        self.write("given.json", schema("table:given"))
        self.write("declared.json", schema("table:declared"))
        request = fixture_request(self.root, inputs={"snapshot": "declared.json"})
        extraction = isolated(lambda: read(request, Options(snapshot="given.json"))).extraction
        self.assertEqual(extraction["metadata"]["snapshot"], "given.json")
        self.assertEqual(extraction["entities"][0]["id"], "table:given")
        # With a byte order mark, as the Rust reader takes it.
        self.write("marked.json", "\ufeff" + schema("table:marked"))
        for version in ["false", "0.0"]:
            self.write(f"{version}.json", schema("table:odd").replace('"protocolVersion": 0', f'"protocolVersion": {version}'))
        request = fixture_request(self.root)
        extraction = isolated(lambda: read(request, Options(snapshot="marked.json"))).extraction
        self.assertEqual(extraction["entities"][0]["id"], "table:marked")
        # A protocol version Python counts equal to 0, but isn't the integer 0, is no database/v0 extraction.
        for version in ["false", "0.0"]:
            with self.subTest(version=version):
                failed = isolated(lambda: raised(lambda: read(request, Options(snapshot=f"{version}.json"))))
                self.assertIn("export it again as database/v0", str(failed))

    def test_the_helper_runs_with_the_options_it_is_given(self):
        self.write("site/shop/settings.py")
        inputs = {"settings": "declared", "root": "elsewhere", "apps": ["orders"], "database": "replica", "env": {}}
        request = fixture_request(self.root, inputs=inputs, trusted=True)
        sent = []

        def run(self, program, arguments, **given):
            if arguments[-1:] == ["--version"]:
                return mock.Mock(stdout="Python 3.12.0\n", stderr="")
            # The helper echoes the request it's given, which `read` returns as the facts.
            sent.append(given["stdin"])
            return mock.Mock(stdout=given["stdin"], stderr="")

        given = Options(settings="shop.settings", root="./site/", apps=["billing"])
        with mock.patch.object(Request, "run", run):
            facts = isolated(lambda: read(request, given)).facts
        self.assertEqual(len(sent), 1)
        self.assertEqual(
            facts["projection"]["definition"]["inputs"], {"settings": "shop.settings", "root": "./site/", "apps": ["billing"]}
        )


class HelperTest(Scratch):
    def test_the_helper_is_valid_python_without_importing_django_or_running_target_code(self):
        checked = run_python(
            "import sys; from pathlib import Path\n"
            "for p in sorted(Path(sys.argv[1]).glob('*.py')): compile(p.read_text(), str(p), 'exec')"
        )
        self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_callable_defaults_are_named_by_their_qualified_name_without_being_called(self):
        checked = run_python(
            "import datetime, sys, uuid\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "from projections_django_values import serialize\n"
            "assert serialize(datetime.date.today) == {'callable': 'datetime.date.today'}, serialize(datetime.date.today)\n"
            "assert serialize(datetime.datetime.now) == {'callable': 'datetime.datetime.now'}\n"
            "assert serialize(uuid.uuid4) == {'callable': 'uuid.uuid4'}\n"
            "class Next:\n    def __call__(self):\n        raise AssertionError('never called')\n"
            "assert serialize(Next()) == {'callableInstance': '__main__.Next'}, serialize(Next())\n"
            "assert serialize(lambda: None) == {'callable': '__main__.<lambda>'}, serialize(lambda: None)"
        )
        self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_class_attributes_are_named_by_their_nearest_declaration_without_their_values(self):
        checked = run_python(
            "import sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "from projections_django_facts import attributes\n"
            "class Base:\n    retention_days = 30\n    cache = []\n    label = 'kept'\n"
            "Base.cache.append(Base.cache)\n"
            "class Child(Base):\n    @property\n    def retention_days(self):\n        return 1\n"
            "assert attributes(Child) == ['cache', 'label'], attributes(Child)"
        )
        self.assertEqual(checked.returncode, 0, checked.stderr)

    def test_a_failure_the_helper_reports_is_summarized_in_its_words(self):
        # The project's root is imported first, so its `django` stands in for one that isn't installed.
        self.write("django/__init__.py", "raise ImportError(\"No module named 'django'\")\n")
        self.write("settings.py")
        request = fixture_request(self.root, inputs={"settings": "settings"}, trusted=True)
        given = Options(settings="settings", python=sys.executable)
        with mock.patch("sys.stderr"):
            said = failure(isolated(lambda: raised(lambda: read(request, given))))
        self.assertEqual(
            said.summary,
            "Loading the project's Django models failed: Django isn't installed in the Python that loads the models: "
            "set inputs.python to the one with the project's dependencies, such as ./.venv/bin/python",
        )
        self.assertEqual(said.first["message"], "No module named 'django'")

    def test_a_bare_python3_runs_python_when_python3_is_missing(self):
        # As on Windows: no python3 on the search path, only python.
        self.write("django/__init__.py", "raise ImportError(\"No module named 'django'\")\n")
        self.write("settings.py")
        bin_directory = os.path.join(self.root, "..", os.path.basename(self.root) + "-bin")
        os.makedirs(bin_directory)
        self.addCleanup(shutil.rmtree, bin_directory, True)
        try:
            os.symlink(sys.executable, os.path.join(bin_directory, "python"))
        except (OSError, NotImplementedError):
            self.skipTest("this system can't link")
        request = fixture_request(self.root, inputs={"settings": "settings"}, trusted=True)
        with mock.patch.dict(os.environ, {"PATH": bin_directory}), mock.patch("sys.stderr"):
            said = failure(isolated(lambda: raised(lambda: read(request, Options(settings="settings")))))
        # The helper ran, with python, and found no Django.
        self.assertEqual(said.first["message"], "No module named 'django'")


if __name__ == "__main__":
    unittest.main()
