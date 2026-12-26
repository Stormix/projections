"""The extension conformance test (docs/design/built-ins-from-public-parts.md): a project's own migration operation composed
on top of `django-migrations`' default composition, through the public library alone, without changing the built-in. Its
operation is the example the README's "Extending" section shows. Run it with the SDK and the library on `PYTHONPATH`, as
`cargo test -p projections-extractor-django-migrations --test library` does."""

import contextlib
import io
import os
import tempfile
import unittest

from projections.testing import fixture_request, isolated
from projections_django.migrations import STAGE_STATE, Failure, Operations, ReadError, defaults, extract, state_stage

INITIAL = """from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    operations = [
        migrations.CreateModel(
            name='Entry',
            fields=[
                ('id', models.BigAutoField(primary_key=True)),
                ('memo', models.CharField(max_length=200)),
            ],
        ),
    ]
"""

AUDIT = """from django.db import migrations
from shop.migrations.operations import CreateAuditTrigger


class Migration(migrations.Migration):
    dependencies = [('ledger', '0001_initial')]
    operations = [
        CreateAuditTrigger('entry'),
    ]
"""

# A migration's own operation class that shares its name with one of Django's.
LOCAL = """from django.db import migrations, models


class AddField(migrations.operations.base.Operation):
    def state_forwards(self, app_label, state):
        stage


class Migration(migrations.Migration):
    dependencies = [('ledger', '0001_initial')]
    operations = [
        AddField('entry', 'note', models.TextField()),
    ]
"""


def audit_trigger(state, op):
    """The project's operation: `CreateAuditTrigger('model')` installs a trigger that records who last changed a row, in
    the `changed_by` column it adds."""
    model = op.call.arg(0, "model_name")
    if model is not None and model.as_str() is not None:
        op.expand(state, f"migrations.AddField({model.as_str()!r}, 'changed_by', models.TextField(null=True))")


def compose(options):
    """The operation on top of the built-in: its state stage made with the project's operations."""
    operations = Operations.django().define("shop.migrations.operations.CreateAuditTrigger", audit_trigger)
    return defaults(options).replace(STAGE_STATE, state_stage(options.swappable, operations))


def extraction(migration, composition):
    """The extraction `composition` makes of the ledger app with `migration` after its first."""
    with tempfile.TemporaryDirectory() as root:
        for path, text in [
            ("ledger/migrations/__init__.py", ""),
            ("ledger/migrations/0001_initial.py", INITIAL),
            ("ledger/migrations/0002_more.py", migration),
        ]:
            full = os.path.join(root, *path.split("/"))
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w", encoding="utf-8") as file:
                file.write(text)
        request = fixture_request(root, id="database")
        with contextlib.redirect_stderr(io.StringIO()):
            return isolated(lambda: extract(request, composition))


def by_id(extracted):
    return {entity["id"]: entity for entity in extracted["entities"]}


class Extending(unittest.TestCase):
    def test_a_projects_own_operation_composes_on_the_default(self):
        built_in = extraction(AUDIT, defaults)
        extended = extraction(AUDIT, compose)
        # The built-in can't know the operation: it lists it as opaque. The extension replays what it stands for.
        self.assertEqual(
            built_in["metadata"]["opaque"],
            [
                {
                    "kind": "operation",
                    "detail": "shop.migrations.operations.CreateAuditTrigger",
                    "source": "ledger/migrations/0002_more.py",
                    "line": 8,
                }
            ],
        )
        self.assertEqual(extended["metadata"]["opaque"], [])
        built_in, extended = by_id(built_in), by_id(extended)
        changed_by = next(entity for id, entity in extended.items() if id.endswith("/changed_by"))
        self.assertEqual(changed_by["evidence"][0]["location"]["line"], 8)
        self.assertTrue(changed_by["data"]["nullable"])
        # Everything else is as the built-in draws it.
        self.assertEqual(len(extended), len(built_in) + 1)
        for id, entity in built_in.items():
            self.assertEqual(extended[id], entity, id)

    def test_an_operation_that_stands_for_unreadable_python_fails_naming_it(self):
        def broken(state, op):
            op.expand(state, "migrations.AddField(")

        def composition(options):
            operations = Operations.django().define("shop.migrations.operations.CreateAuditTrigger", broken)
            return defaults(options).replace(STAGE_STATE, state_stage(options.swappable, operations))

        with self.assertRaises(Exception) as raised:
            extraction(AUDIT, composition)
        cause = raised.exception
        while cause is not None and not isinstance(cause, ReadError):
            cause = cause.__cause__
        self.assertIn("ledger/migrations/0002_more.py", str(cause))
        self.assertNotIsInstance(raised.exception, Failure)

    def test_a_migrations_own_class_named_like_djangos_stays_opaque(self):
        extracted = extraction(LOCAL, defaults)
        self.assertEqual(
            extracted["metadata"]["opaque"],
            [{"kind": "operation", "detail": "AddField", "source": "ledger/migrations/0002_more.py", "line": 12}],
        )
        self.assertFalse(any(id.endswith("/note") for id in by_id(extracted)))


if __name__ == "__main__":
    unittest.main()
