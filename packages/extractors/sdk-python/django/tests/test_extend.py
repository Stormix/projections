"""The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's conventions composed on top of
the built-in's default composition, through the public library alone, without changing the built-in. Its stages are the
example the README's "Extending" section shows.

The facts are the helper's of an invented company's ledger, `django-schema/tests/fixtures/thistledown`, as
`django-schema/tests/output.rs` pins them, so this test needs no Django. Run it with the SDK and the library on
`PYTHONPATH`, as `cargo test -p projections-extractor-django-schema --test library` does."""

import copy
import json
import os
import unittest

from projections import Stage
from projections_django.schema import (
    STAGE_CONSTRAINTS,
    STAGE_METADATA,
    STAGE_RELATIONS,
    STAGE_TABLES,
    Facts,
    build,
    column_id,
    defaults,
    table_id,
)

# Thistledown's encrypted field: the column holds ciphertext, under a key of its own when it names one (`key_id`).
ENCRYPTED = "ledger.fields.EncryptedTextField"

# Thistledown's soft-delete mixin: rows are stamped `deleted_at`, never deleted, and a model can say how long they're
# kept (`retention_days`).
SOFT_DELETE = "ledger.models.SoftDeleteModel"

FACTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "thistledown.facts.json")


def encrypted(schema):
    """Marks each encrypted column, and whether it names a key of its own."""
    for model in schema.facts.models:
        for field in model.fields:
            column = schema.graph.entity(column_id(model.table, field.column))
            if field.is_a(ENCRYPTED) and column is not None:
                column["data"]["encrypted"] = {"ownKey": field.has_option("key_id")}


def soft_delete(schema):
    """Marks each soft-deleted table with the column that stamps a deleted row, and whether it says how long such rows
    are kept."""
    for model in schema.facts.models:
        table = schema.graph.entity(table_id(model.table))
        if model.inherits(SOFT_DELETE) and table is not None:
            table["data"]["softDelete"] = {"column": "deleted_at", "retention": model.has_attribute("retention_days")}


def naming(schema):
    """Thistledown names each table after its app (`ledger_…`): one a model names otherwise breaks the rule. A table
    Django names itself (`ledger_invoice`) always keeps it."""
    broken = []
    for model in schema.facts.models:
        if model.declares("db_table") and not model.table.startswith(f"{model.app}_"):
            broken.append(model.table)
            table = schema.graph.entity(table_id(model.table))
            if table is not None:
                table["data"]["namingViolation"] = f"expected a name starting {model.app}_"
    if broken:
        schema.metadata.setdefault("limitations", []).append(
            f"Tables named against Thistledown's rule: {', '.join(broken)}."
        )


def facts():
    with open(FACTS, encoding="utf-8") as file:
        return Facts.from_value(json.load(file))


def thistledown():
    """Thistledown's conventions on top of the built-in."""
    return (
        defaults()
        .after(STAGE_TABLES, Stage("encrypted", encrypted), Stage("soft-delete", soft_delete))
        .after(STAGE_METADATA, Stage("naming", naming))
    )


def entity(extraction, id):  # noqa: A002 - the item's `id`, as the protocol names it
    found = [entity for entity in extraction["entities"] if entity["id"] == id]
    if not found:
        raise AssertionError(f"no {id}")
    return found[0]


def without_conventions(extraction):
    """`extraction` without what Thistledown's stages add to it."""
    extraction = copy.deepcopy(extraction)
    for item in extraction["entities"]:
        for key in ("encrypted", "softDelete", "namingViolation"):
            (item.get("data") or {}).pop(key, None)
    limitations = extraction["metadata"]["limitations"]
    limitations[:] = [limitation for limitation in limitations if "Thistledown" not in limitation]
    return extraction


class ExtendTest(unittest.TestCase):
    def test_a_team_composes_its_conventions_on_the_built_in(self):
        built_in = build(facts(), defaults())
        extended = build(facts(), thistledown())

        self.assertEqual(entity(extended, column_id("ledger_accounts", "tax_id"))["data"]["encrypted"], {"ownKey": True})
        self.assertEqual(entity(extended, column_id("ledger_invoice", "memo"))["data"]["encrypted"], {"ownKey": True})
        self.assertNotIn("encrypted", entity(extended, column_id("ledger_accounts", "name"))["data"])
        # The facts name the attribute, inherited or declared again, never its value.
        for table in ("ledger_accounts", "ledger_invoice"):
            self.assertEqual(
                entity(extended, table_id(table))["data"]["softDelete"], {"column": "deleted_at", "retention": True}
            )
        self.assertNotIn("softDelete", entity(extended, table_id("audit"))["data"])
        # `audit` is declared against the rule; `ledger_accounts` is declared by it, and `ledger_invoice` derived.
        self.assertEqual(
            entity(extended, table_id("audit"))["data"]["namingViolation"], "expected a name starting ledger_"
        )
        self.assertNotIn("namingViolation", entity(extended, table_id("ledger_accounts"))["data"])
        self.assertIn("Tables named against Thistledown's rule: audit.", extended["metadata"]["limitations"])
        # Every item the built-in draws is there, unchanged, under the same ID.
        self.assertEqual(without_conventions(extended), built_in)

    def test_a_model_declares_only_the_meta_options_of_its_own_meta(self):
        read = facts()
        self.assertTrue(read.model("ledger.Account").declares("db_table"))
        # `Invoice` has no Meta of its own: what Django copies from its abstract parent's isn't its declaration.
        self.assertEqual(read.model("ledger.Invoice").declared, [])
        self.assertFalse(read.model("ledger.Account").declares("abstract"))

    def test_stages_are_replaced_and_left_out_by_name(self):
        # Without relations, no foreign key is drawn; everything else is.
        keyless = build(facts(), defaults().without(STAGE_RELATIONS))
        types = [(item.get("data") or {}).get("type") for item in keyless["entities"]]
        self.assertNotIn("foreign-key", types)
        self.assertIn("primary-key", types)

        # Thistledown's models declare no keys, indexes or constraints of their own, so without that stage it draws the
        # same.
        replaced = build(facts(), defaults().replace(STAGE_CONSTRAINTS, Stage("none", lambda schema: None)))
        self.assertEqual(replaced, build(facts(), defaults()))

        with self.assertRaises(ValueError) as raised:
            defaults().before("views", Stage("naming", naming))
        self.assertIn("`views`", str(raised.exception))
        self.assertIn(
            "django-schema/tables, django-schema/constraints, django-schema/relations, django-schema/metadata",
            str(raised.exception),
        )


if __name__ == "__main__":
    unittest.main()
