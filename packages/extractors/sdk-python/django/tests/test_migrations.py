"""`projections_django.migrations`' stages and failures: each stage rejects what its inputs reject, a pipeline made by hand
reads the migrations as the definition does, a migration that doesn't parse fails at its line, and `run` writes the
extraction or the failure report. Run them with the SDK and the library on `PYTHONPATH`, as
`cargo test -p projections-extractor-django-migrations --test library` does."""

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

from projections import Pipeline, Stage
from projections.testing import fixture_request, isolated
from projections_django.migrations import (
    STAGE_MIGRATIONS,
    Backend,
    Failure,
    Operations,
    Options,
    Swappable,
    app_labels,
    defaults,
    entities,
    extract,
    files,
    loader,
    migrations_stage,
    options,
    state_stage,
)

# The fixture project the built-in's own tests read: three apps, one labelled by its `apps.py`, and a test app.
BOOKSHOP = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "django-migrations", "tests", "fixtures", "bookshop"
)

LEDGER = """from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    operations = [
        migrations.CreateModel(name='Entry', fields=[('id', models.BigAutoField(primary_key=True))]),
    ]
"""


def write(root, path, text):
    full = os.path.join(root, *path.split("/"))
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as file:
        file.write(text)


def run(root, inputs, compose=defaults):
    """The extraction `compose` makes of `root` with `inputs`, its notes quiet; or the `Failure`'s words."""
    request = fixture_request(root, inputs=inputs, id="database")
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            return isolated(lambda: extract(request, compose))
    except Failure as failure:
        return str(failure)


def by_hand(given):
    return Pipeline(
        [
            files(given.apps, given.exclude),
            migrations_stage(given.swappable),
            state_stage(given.swappable, Operations.django()),
            entities(given.backend, given.swappable, given.fields),
        ]
    )


def failure(inputs):
    try:
        options({"inputs": inputs})
    except Failure as failed:
        return str(failed)
    raise AssertionError(f"{inputs} were read")


class Stages(unittest.TestCase):
    def test_each_stage_rejects_what_its_inputs_reject_before_reading_anything(self):
        with tempfile.TemporaryDirectory() as empty:
            for given, inputs in [
                (Options(apps=[""]), {"apps": [""]}),
                (Options(exclude=["tests/**", " "]), {"exclude": ["tests/**", " "]}),
                (Options(swappable=Swappable("User")), {"userModel": "User"}),
                (Options(swappable=Swappable("auth.User", {"X": "a.b.c"})), {"swappable": {"X": "a.b.c"}}),
                (Options(fields={"x.Y": "Money"}), {"fields": {"x.Y": "Money"}}),
            ]:
                self.assertEqual(run(empty, {}, lambda _, given=given: by_hand(given)), failure(inputs), inputs)

    def test_a_pipeline_made_by_hand_reads_the_migrations_as_the_definition_does(self):
        for inputs in [
            {},
            {"apps": "./bookshop/catalog/", "backend": "mysql"},
            {"exclude": [], "userModel": "accounts.Customer", "swappable": {"ORDERS_MODEL": "orders.Order"}},
            {"fields": {"bookshop.fields.MoneyField": "DecimalField"}, "backend": "sqlite"},
        ]:
            declared = run(BOOKSHOP, inputs)
            given = options({"inputs": inputs})
            self.assertEqual(run(BOOKSHOP, {}, lambda _, given=given: by_hand(given)), declared, inputs)
        self.assertEqual(Options().backend, Backend.POSTGRESQL)

    def test_a_stage_reorders_the_migrations_with_the_public_orderer(self):
        def reorder(database):
            read = list(reversed(database.migrations))
            database.migrations = loader.order(read, database.notes)

        built_in = run(BOOKSHOP, {})
        self.assertEqual(run(BOOKSHOP, {}, lambda given: defaults(given).after(STAGE_MIGRATIONS, Stage("reorder", reorder))), built_in)

    def test_a_composition_naming_a_stage_it_lacks_fails_before_any_stage_runs(self):
        with self.assertRaises(ValueError) as raised:
            defaults(Options()).after("operations", Stage("mine", lambda _: None))
        self.assertIn("django-migrations/files, django-migrations/migrations", str(raised.exception))


class Failures(unittest.TestCase):
    def test_two_apps_with_one_label_and_a_malformed_migration_fail_naming_them(self):
        with tempfile.TemporaryDirectory() as root:
            initial = "from django.db import migrations\n\nclass Migration(migrations.Migration):\n    operations = []\n"
            for app in ["shop/core", "blog/core"]:
                write(root, f"{app}/migrations/__init__.py", "")
                write(root, f"{app}/migrations/0001_initial.py", initial)
            self.assertIn("The apps in blog/core and shop/core are both labelled core", run(root, {}))
            write(
                root,
                "blog/core/migrations/0002_broken.py",
                "class Migration:\n    operations = [migrations.AddField('post', 'x', models.CharField(max_length=3)\n",
            )
            request = fixture_request(root, inputs={"apps": "blog/*"}, id="database")
            with self.assertRaises(Failure) as raised:
                isolated(lambda: extract(request))
            # Its summary is the built-in's own words; what doesn't parse is the first error, at the migration's line.
            self.assertEqual(
                raised.exception.summary,
                "A migration doesn't parse as the Python this extractor reads: fix it, or leave its app out with "
                "inputs.exclude",
            )
            self.assertEqual(
                raised.exception.first,
                {"message": "unclosed bracket at the end of the file", "path": "blog/core/migrations/0002_broken.py", "line": 3},
            )

    def test_an_invalid_input_fails_in_the_built_in_s_words(self):
        self.assertEqual(
            failure({"backend": "oracle"}),
            "inputs.backend isn't a backend this extractor knows: set it to postgresql, mysql or sqlite. First: "
            "inputs.backend must be postgresql, mysql or sqlite, not oracle",
        )
        self.assertIn("inputs.apps must be an array", failure({"apps": 3}))
        # An object's members are read in the order of their names.
        self.assertIn("inputs.swappable.A must name a model", failure({"swappable": {"B": "x", "A": "y"}}))


class Main(unittest.TestCase):
    def test_main_writes_the_extraction_with_its_notes_on_stderr(self):
        with tempfile.TemporaryDirectory() as root:
            write(root, "ledger/migrations/__init__.py", "")
            write(root, "ledger/migrations/0001_initial.py", LEDGER)
            write(root, "ledger/migrations/0002_none.py", "X = 1\n")
            result = self.main(root, {})
            self.assertEqual(result.returncode, 0, result.stderr)
            extraction = json.loads(result.stdout)
            self.assertEqual(extraction["presence"], "present")
            ids = [entity["id"] for entity in extraction["entities"]]
            self.assertIn("table:ledger_entry", ids)
            self.assertIn("column:table%3Aledger_entry/id", ids)
            self.assertEqual(result.stderr, "ledger/migrations/0002_none.py has no Migration class\n")

    def test_main_writes_the_failure_report(self):
        with tempfile.TemporaryDirectory() as root:
            result = self.main(root, {"backend": "oracle"})
            report = json.loads(result.stdout)
            self.assertEqual(
                report["failure"]["summary"],
                "inputs.backend isn't a backend this extractor knows: set it to postgresql, mysql or sqlite",
            )

    def main(self, root, inputs):
        library = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        program = os.path.join(library, "..", "cmd", "django-migrations", "main.py")
        request = dict(fixture_request(root, inputs=inputs, id="database"))
        return subprocess.run(
            [sys.executable, program],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            encoding="utf-8",
            env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)},
            check=False,
        )


class Absent(unittest.TestCase):
    def test_a_revision_without_migrations_is_absent_as_the_built_in_writes_it_without_python(self):
        # `django-migrations` writes this extraction itself for such a revision, so it needs no Python: the two agree.
        selected = {
            "apps": ["shop/**"],
            "exclude": "legacy/*",
            "backend": "mysql",
            "userModel": "accounts.User",
            "swappable": {"PAGES_PAGE_MODEL": "cms.Page"},
        }
        for name, inputs in [("absent", {}), ("absent-selected", selected)]:
            golden = os.path.join(BOOKSHOP, "..", "goldens", f"{name}.json")
            with open(golden, encoding="utf-8") as file:
                expected = json.load(file)
            with tempfile.TemporaryDirectory() as root:
                write(root, "README.md", "No Django yet\n")
                self.assertEqual(run(root, inputs), expected, name)
        # Only a package's initializer and modules Django skips, a test app, and modules outside a package: no app read.
        initializers = os.path.join(BOOKSHOP, "..", "initializers")
        with open(os.path.join(BOOKSHOP, "..", "goldens", "absent-initializers.json"), encoding="utf-8") as file:
            self.assertEqual(run(initializers, {}), json.load(file))


class AppLabels(unittest.TestCase):
    def test_labels_are_those_the_apps_py_give_outside_test_directories(self):
        listed = sorted(
            [
                "shop/core/apps.py",
                "shop/core/migrations/__init__.py",
                "shop/core/migrations/0001_initial.py",
                "blog/migrations/__init__.py",
                "blog/migrations/0001_initial.py",
                "tests/testapp/migrations/__init__.py",
                "tests/testapp/migrations/0001_initial.py",
            ]
        )
        sources = {"shop/core/apps.py": "class Core(AppConfig):\n    label = 'shopcore'\n"}
        self.assertEqual(app_labels(listed, sources.get), ["blog", "shopcore"])


if __name__ == "__main__":
    unittest.main()
