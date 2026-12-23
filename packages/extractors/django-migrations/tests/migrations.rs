//! The migrations reader against a synthetic three-app project
//! (`fixtures/bookshop`): an app label from `apps.py`, a squashed migration,
//! renamed models and fields, a swappable user model, an automatic
//! many-to-many table, state-only operations, opaque SQL, Python and a custom
//! field class, and a test app left out.

use projections_extractor_django_migrations::{ID, collect};
use projections_extractor_sdk::{Failed, Summaries, normalize_extraction, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn bookshop() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/bookshop")
}

fn extract_at(root: &Path, inputs: Value) -> anyhow::Result<Value> {
    let cx = testing::context(root, json!({"id": "database", "extractor": ID, "inputs": inputs}));
    testing::extract(&cx, collect)
}

fn extract(inputs: Value) -> Value {
    let extraction = extract_at(&bookshop(), inputs).unwrap();
    normalize_extraction(&extraction).unwrap();
    extraction
}

fn entities(extraction: &Value) -> BTreeMap<String, Value> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["id"].as_str().unwrap().to_owned(), e.clone()))
        .collect()
}

fn labels(extraction: &Value, kind: &str) -> Vec<String> {
    let mut labels: Vec<String> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == kind)
        .map(|e| e["label"].as_str().unwrap().to_owned())
        .collect();
    labels.sort();
    labels
}

/// A column's `(type, databaseType, nullable)`.
fn column(entities: &BTreeMap<String, Value>, table: &str, name: &str) -> (String, Value, bool) {
    let id = format!("column:table%3A{table}/{name}");
    let data = &entities.get(&id).unwrap_or_else(|| panic!("no {id}"))["data"];
    (
        data["type"].as_str().unwrap().to_owned(),
        data["databaseType"].clone(),
        data["nullable"] == true,
    )
}

fn relationships(extraction: &Value, kind: &str) -> Vec<(String, String)> {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == kind)
        .map(|r| (r["from"].as_str().unwrap().to_owned(), r["to"].as_str().unwrap().to_owned()))
        .collect()
}

#[test]
fn replays_every_app_s_migrations_in_dependency_order() {
    let extraction = extract(json!({"userModel": "accounts.User"}));
    testing::golden(&bookshop().with_extension("expected.json"), &extraction);
    assert_eq!(extraction["presence"], "present");
    assert_eq!(
        labels(&extraction, "table"),
        [
            "accounts_user",
            "catalog_book",
            "catalog_book_tags",
            "catalog_tags",
            "catalog_writer",
            "order_lines",
            "shoporders_order"
        ]
    );
    let entities = entities(&extraction);
    // RenameField renamed the column; AlterField widened the price; RemoveField dropped stock.
    assert_eq!(
        column(&entities, "catalog_book", "name"),
        ("CharField".into(), json!("varchar(200)"), false)
    );
    assert_eq!(
        column(&entities, "catalog_book", "price"),
        ("DecimalField".into(), json!("numeric(10, 2)"), false)
    );
    assert_eq!(
        column(&entities, "catalog_book", "isbn"),
        ("CharField".into(), json!("varchar(13)"), true)
    );
    assert!(!entities.contains_key("column:table%3Acatalog_book/stock"));
    assert!(!entities.contains_key("column:table%3Acatalog_book/title"));
    // RenameModel moved the table, and the key that references it.
    assert_eq!(
        column(&entities, "catalog_book", "author_id"),
        ("ForeignKey".into(), json!("bigint"), false)
    );
    let key = &entities["constraint:table%3Acatalog_book/foreign-key/%5B%22author_id%22%5D"]["data"];
    assert_eq!(key["target"], "table:catalog_writer");
    assert_eq!(key["onDelete"], json!({"callable": "django.db.models.deletion.CASCADE"}));
    assert!(relationships(&extraction, "foreign-key").contains(&(
        "column:table%3Acatalog_book/author_id".into(),
        "column:table%3Acatalog_writer/id".into()
    )));
    // The many-to-many table Django creates, with keys to both tables.
    assert_eq!(
        column(&entities, "catalog_book_tags", "book_id"),
        ("ForeignKey".into(), json!("bigint"), false)
    );
    assert_eq!(
        column(&entities, "catalog_book_tags", "tag_id"),
        ("ForeignKey".into(), json!("bigint"), false)
    );
    assert!(entities.contains_key("constraint:table%3Acatalog_book_tags/unique/%5B%22book_id%22%2C%22tag_id%22%5D"));
    assert!(relationships(&extraction, "references").contains(&(
        "constraint:table%3Acatalog_book_tags/foreign-key/%5B%22tag_id%22%5D".into(),
        "table:catalog_tags".into()
    )));
    // unique_together follows the renamed field; the named index keeps its order; the check is deconstructed.
    assert!(entities.contains_key("constraint:table%3Acatalog_book/unique/%5B%22author_id%22%2C%22name%22%5D"));
    let index = &entities["constraint:table%3Acatalog_book/index/catalog_book_recent"]["data"];
    assert_eq!(
        (&index["columns"], &index["orders"]),
        (&json!(["published", "name"]), &json!(["desc", "asc"]))
    );
    let check = &entities["constraint:table%3Acatalog_book/check/price_not_negative"]["data"];
    assert_eq!(
        check["definition"],
        json!({"class": "django.db.models.CheckConstraint", "args": [], "options": {"condition": {"call": "django.db.models.Q", "args": [["price__gte", 0]]}}})
    );
    // The squashed migration, not those it replaces; its key to the swappable user model.
    assert!(!entities.contains_key("column:table%3Ashoporders_order/legacy_reference"));
    assert_eq!(
        entities["column:table%3Ashoporders_order/placed_at"]["data"]["default"],
        json!({"callable": "django.utils.timezone.now"})
    );
    assert!(entities.contains_key("constraint:table%3Ashoporders_order/index/%5B%22status%22%5D"));
    assert!(relationships(&extraction, "foreign-key").contains(&(
        "column:table%3Ashoporders_order/customer_id".into(),
        "column:table%3Aaccounts_user/id".into()
    )));
    // A state-only table rename applies; the custom field is opaque, never guessed.
    let total = &entities["column:table%3Aorder_lines/total"]["data"];
    assert_eq!(
        (&total["type"], &total["databaseType"], &total["custom"]),
        (&json!("bookshop.fields.MoneyField"), &Value::Null, &json!(true))
    );
    let opaque: Vec<(&str, &str)> = extraction["metadata"]["opaque"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| (o["kind"].as_str().unwrap(), o["source"].as_str().unwrap()))
        .collect();
    assert_eq!(
        opaque,
        [
            ("RunPython", "bookshop/catalog/migrations/0002_book_isbn_alter_book_price.py"),
            ("RunSQL", "bookshop/orders/migrations/0003_orderline.py"),
            ("field", "bookshop/orders/migrations/0003_orderline.py"),
        ]
    );
    let apps: Vec<(&str, &str, &str)> = extraction["metadata"]["apps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| {
            (
                a["label"].as_str().unwrap(),
                a["path"].as_str().unwrap(),
                a["latest"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        apps,
        [
            ("accounts", "bookshop/accounts", "0001_initial"),
            ("catalog", "bookshop/catalog", "0003_rename_author_writer"),
            ("shoporders", "bookshop/orders", "0003_orderline"),
        ]
    );
}

#[test]
fn the_user_model_defaults_to_django_s_own_which_links_to_no_table() {
    let extraction = extract(json!({}));
    let entities = entities(&extraction);
    let key = &entities["constraint:table%3Ashoporders_order/foreign-key/%5B%22customer_id%22%5D"]["data"];
    assert_eq!(
        (&key["target"], &key["targetModel"]),
        (&json!("table:auth_user"), &json!("auth.user"))
    );
    assert_eq!(column(&entities, "shoporders_order", "customer_id").1, json!("integer"));
    assert_eq!(extraction["metadata"]["externalModels"], json!(["auth.user"]));
    assert!(
        !relationships(&extraction, "references")
            .iter()
            .any(|(_, to)| to == "table:auth_user")
    );
}

#[test]
fn inputs_choose_the_apps_the_backend_and_custom_field_classes() {
    let catalog = extract(json!({"apps": ["bookshop/catalog"]}));
    assert_eq!(
        labels(&catalog, "table"),
        ["catalog_book", "catalog_book_tags", "catalog_tags", "catalog_writer"]
    );
    // Without the default exclusions, the test app is read too.
    let everything = extract(json!({"exclude": []}));
    assert!(labels(&everything, "table").contains(&"testapp_probe".to_owned()));
    let sqlite = extract(json!({"backend": "sqlite", "fields": {"bookshop.fields.MoneyField": "DecimalField"}}));
    let entities = entities(&sqlite);
    assert_eq!(column(&entities, "catalog_book", "price").1, json!("decimal"));
    assert_eq!(
        column(&entities, "order_lines", "total"),
        ("DecimalField".into(), json!("decimal"), false)
    );
    assert!(
        sqlite["metadata"]["opaque"]
            .as_array()
            .unwrap()
            .iter()
            .all(|o| o["kind"] != "field")
    );
    for (inputs, message) in [
        (json!({"backend": "oracle"}), "inputs.backend must be postgresql, mysql or sqlite"),
        (
            json!({"userModel": "User"}),
            "inputs.userModel must name a model as app_label.ModelName",
        ),
        (
            json!({"fields": {"x.Y": "Money"}}),
            "inputs.fields.x.Y must be a Django field class",
        ),
        (json!({"apps": 3}), "inputs.apps must be an array"),
    ] {
        let error = format!("{:#}", extract_at(&bookshop(), inputs.clone()).unwrap_err());
        assert!(error.contains(message), "{inputs}: {error}");
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn a_revision_without_migrations_is_absent() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "manage.py", "import django\n");
    let extraction = extract_at(&root, json!({})).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["**/migrations/*.py"]));
    assert_eq!(extraction["entities"], json!([]));
    normalize_extraction(&extraction).unwrap();
}

#[test]
fn a_many_to_many_between_equally_named_models_keys_from_and_to() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "inventory/migrations/__init__.py", "");
    write(
        &root,
        "inventory/migrations/0001_initial.py",
        "from django.db import migrations, models\n\nclass Migration(migrations.Migration):\n    initial = True\n    operations = [\n        migrations.CreateModel(name='Product', fields=[('id', models.AutoField(primary_key=True))]),\n    ]\n",
    );
    write(&root, "sales/migrations/__init__.py", "");
    write(
        &root,
        "sales/migrations/0001_initial.py",
        "from django.db import migrations, models\n\nclass Migration(migrations.Migration):\n    initial = True\n    dependencies = [('inventory', '0001_initial')]\n    operations = [\n        migrations.CreateModel(name='Product', fields=[\n            ('id', models.AutoField(primary_key=True)),\n            ('stock', models.ManyToManyField(to='inventory.product')),\n        ]),\n    ]\n",
    );
    let extraction = extract_at(&root, json!({})).unwrap();
    let entities = entities(&extraction);
    column(&entities, "sales_product_stock", "from_product_id");
    column(&entities, "sales_product_stock", "to_product_id");
    normalize_extraction(&extraction).unwrap();
}

#[test]
fn two_apps_with_one_label_and_malformed_migrations_fail_naming_them() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let initial = "from django.db import migrations\n\nclass Migration(migrations.Migration):\n    operations = []\n";
    for app in ["shop/core", "blog/core"] {
        write(&root, &format!("{app}/migrations/__init__.py"), "");
        write(&root, &format!("{app}/migrations/0001_initial.py"), initial);
    }
    let error = format!("{:#}", extract_at(&root, json!({})).unwrap_err());
    assert!(
        error.contains("The apps in blog/core and shop/core are both labelled core"),
        "{error}"
    );
    write(
        &root,
        "blog/core/migrations/0002_broken.py",
        "class Migration:\n    operations = [migrations.AddField('post', 'x', models.CharField(max_length=3)\n",
    );
    let error = extract_at(&root, json!({"apps": "blog/*"})).unwrap_err();
    assert!(format!("{error:#}").contains("blog/core/migrations/0002_broken.py:"), "{error:#}");
    // Its summary is the built-in's own words; what doesn't parse is the first error, at the migration's line.
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "A migration doesn't parse as the Python this extractor reads: fix it, or leave its app out with inputs.exclude"
    );
    let first = failed.first.unwrap();
    assert_eq!(first.path.as_deref(), Some("blog/core/migrations/0002_broken.py"), "{first:?}");
    assert!(first.line.is_some() && !first.message.starts_with("blog/"), "{first:?}");
}

const INITIAL: &str = "from django.db import migrations, models\n\nclass Migration(migrations.Migration):\n    initial = True\n    operations = [\n        migrations.CreateModel(name='Region', fields=[('id', models.AutoField(primary_key=True)), ('lft', models.IntegerField()), ('rght', models.IntegerField())]),\n        migrations.CreateModel(name='Site', fields=[('id', models.AutoField(primary_key=True)), ('lft', models.IntegerField()), ('rght', models.IntegerField())]),\n        migrations.CreateModel(name='Rack', fields=[('id', models.AutoField(primary_key=True)), ('lft', models.IntegerField()), ('rght', models.IntegerField())]),\n    ]\n";

/// Operations a migration builds from its module's lists: starred list
/// comprehensions over module-level tuples, filtered and nested, and a
/// concatenation of module-level lists.
const PATHS: &str = "from django.db import migrations, models\n\nTREE_MODELS = (\n    'region', 'site', 'rack',\n)\nLEGACY_FIELDS = ('lft', 'rght')\n\n\nclass Migration(migrations.Migration):\n    dependencies = [('regions', '0001_initial')]\n    operations = [\n        *[\n            migrations.AddField(model_name=m, name='path', field=models.TextField(default=''))\n            for m in TREE_MODELS\n        ],\n        *[migrations.AddField(model_name=m, name='sort_path', field=models.TextField(default='')) for m in TREE_MODELS if m != 'rack'],\n        migrations.RunPython(migrations.RunPython.noop),\n        *[\n            migrations.RemoveField(model_name=m, name=f)\n            for m in TREE_MODELS for f in LEGACY_FIELDS\n        ],\n    ]\n";

const CONCATENATED: &str = "from django.db import migrations, models\n\nADD_CODES = [\n    migrations.AddField('region', 'code', models.CharField(max_length=8, null=True)),\n]\nADD_NOTES = [migrations.AddField('site', 'notes', models.TextField(blank=True))]\n\n\nclass Migration(migrations.Migration):\n    dependencies = [('regions', '0002_paths')]\n    operations = (\n        ADD_CODES\n        + ADD_NOTES\n    )\n";

#[test]
fn operations_built_from_the_module_s_lists_apply() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "regions/migrations/__init__.py", "");
    write(&root, "regions/migrations/0001_initial.py", INITIAL);
    write(&root, "regions/migrations/0002_paths.py", PATHS);
    write(&root, "regions/migrations/0003_codes.py", CONCATENATED);
    let extraction = extract_at(&root, json!({})).unwrap();
    normalize_extraction(&extraction).unwrap();
    let entities = entities(&extraction);
    for table in ["regions_region", "regions_site", "regions_rack"] {
        assert_eq!(column(&entities, table, "path").0, "TextField");
        for legacy in ["lft", "rght"] {
            assert!(!entities.contains_key(&format!("column:table%3A{table}/{legacy}")));
        }
    }
    column(&entities, "regions_region", "sort_path");
    column(&entities, "regions_site", "sort_path");
    assert!(!entities.contains_key("column:table%3Aregions_rack/sort_path"));
    assert_eq!(
        column(&entities, "regions_region", "code"),
        ("CharField".into(), json!("varchar(8)"), true)
    );
    column(&entities, "regions_site", "notes");
    let opaque: Vec<&str> = extraction["metadata"]["opaque"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["kind"].as_str().unwrap())
        .collect();
    assert_eq!(opaque, ["RunPython"]);
}

#[test]
fn a_migration_whose_operations_can_t_be_read_is_opaque_and_the_rest_apply() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "regions/migrations/__init__.py", "");
    write(&root, "regions/migrations/0001_initial.py", INITIAL);
    write(
        &root,
        "regions/migrations/0002_generated.py",
        "from django.db import migrations\n\nfrom regions.operations import build_operations\n\n\nclass Migration(migrations.Migration):\n    dependencies = [('regions', '0001_initial'), helper()]\n    operations = build_operations() + [migrations.RunPython(migrations.RunPython.noop)]\n",
    );
    write(
        &root,
        "regions/migrations/0003_label.py",
        "from django.db import migrations, models\n\n\nclass Migration(migrations.Migration):\n    dependencies = [('regions', '0002_generated')]\n    operations = [migrations.AddField('rack', 'label', models.CharField(max_length=20))]\n",
    );
    let cx = testing::context(&root, json!({"id": "database", "extractor": ID, "inputs": {}}));
    let extraction = testing::extract(&cx, collect).unwrap();
    normalize_extraction(&extraction).unwrap();
    let entities = entities(&extraction);
    column(&entities, "regions_rack", "label");
    column(&entities, "regions_rack", "lft");
    let opaque = &extraction["metadata"]["opaque"];
    assert_eq!(
        opaque,
        &json!([{
            "kind": "operations",
            "detail": "build_operations() isn't a list",
            "source": "regions/migrations/0002_generated.py",
            "line": 6,
        }])
    );
    assert!(
        extraction["metadata"]["limitations"]
            .as_array()
            .unwrap()
            .contains(&json!("Opaque content, listed in metadata.opaque: 1 operations."))
    );
    let diagnostics = cx.diagnostics();
    assert!(
        diagnostics.contains(
            "regions/migrations/0002_generated.py:6: dependencies lists helper(), not an (app, migration) pair; it is passed over"
        ),
        "{diagnostics}"
    );
    assert!(
        diagnostics.contains("regions/migrations/0002_generated.py:6: operations can't be read without running Python: build_operations() isn't a list; none of its operations apply"),
        "{diagnostics}"
    );
}

#[test]
fn swapper_references_resolve_to_their_default_model_or_the_one_an_input_names() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "pages/migrations/__init__.py", "");
    write(
        &root,
        "pages/migrations/0001_initial.py",
        "from django.db import migrations, models\nimport swapper\n\n\nclass Migration(migrations.Migration):\n    initial = True\n    operations = [\n        migrations.CreateModel(\n            name='Page',\n            fields=[('id', models.AutoField(primary_key=True))],\n            options={'swappable': swapper.swappable_setting('pages', 'Page')},\n        ),\n    ]\n",
    );
    write(&root, "links/migrations/__init__.py", "");
    write(
        &root,
        "links/migrations/0001_initial.py",
        "from django.db import migrations, models\nimport django.db.models.deletion\nimport swapper\n\n\nclass Migration(migrations.Migration):\n    initial = True\n    dependencies = [swapper.dependency('pages', 'Page')]\n    operations = [\n        migrations.CreateModel(\n            name='Link',\n            fields=[\n                ('id', models.AutoField(primary_key=True)),\n                ('page', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to=swapper.get_model_name('pages', 'Page'))),\n            ],\n        ),\n    ]\n",
    );
    let extraction = extract_at(&root, json!({})).unwrap();
    normalize_extraction(&extraction).unwrap();
    let entities = entities(&extraction);
    let key = &entities["constraint:table%3Alinks_link/foreign-key/%5B%22page_id%22%5D"]["data"];
    assert_eq!(
        (&key["target"], &key["targetModel"], &key["swappable"]),
        (&json!("table:pages_page"), &json!("pages.page"), &json!("PAGES_PAGE_MODEL"))
    );
    assert_eq!(column(&entities, "links_link", "page_id").1, json!("integer"));
    assert!(
        relationships(&extraction, "foreign-key")
            .contains(&("column:table%3Alinks_link/page_id".into(), "column:table%3Apages_page/id".into()))
    );
    assert_eq!(extraction["metadata"]["opaque"], json!([]));
    // An input that swaps the model out: its table is gone, and the key names the model it swaps in.
    let swapped = extract_at(&root, json!({"swappable": {"PAGES_PAGE_MODEL": "cms.Page"}})).unwrap();
    let entities = self::entities(&swapped);
    assert!(!entities.contains_key("table:pages_page"));
    let key = &entities["constraint:table%3Alinks_link/foreign-key/%5B%22page_id%22%5D"]["data"];
    assert_eq!(key["targetModel"], "cms.page");
    assert_eq!(swapped["metadata"]["externalModels"], json!(["cms.page"]));
}

/// Django's generated helpers: each field is a call to a function of the
/// migration's own module that returns it.
const HELPERS: &str = r#"import django.db.models.deletion
from django.db import migrations, models


def _uuid_id() -> models.UUIDField:
    """The key every model shares."""
    return models.UUIDField(editable=False, primary_key=True, serialize=False)


def _scanner() -> models.ForeignKey:
    return models.ForeignKey(
        db_index=False, on_delete=django.db.models.deletion.CASCADE, related_name="+", to="vision.scanner"
    )


class Migration(migrations.Migration):
    initial = True
    operations = [
        migrations.CreateModel(name="Scanner", fields=[("id", _uuid_id())]),
        migrations.CreateModel(
            name="FeedGroup",
            fields=[
                ("id", _uuid_id()),
                ("scanner", _scanner()),
            ],
        ),
    ]
"#;

#[test]
fn a_field_a_helper_of_the_migration_returns_is_read_as_that_field() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "vision/migrations/__init__.py", "");
    write(&root, "vision/migrations/0001_initial.py", HELPERS);
    let extraction = extract_at(&root, json!({})).unwrap();
    normalize_extraction(&extraction).unwrap();
    let entities = entities(&extraction);
    for table in ["vision_scanner", "vision_feedgroup"] {
        assert_eq!(column(&entities, table, "id"), ("UUIDField".into(), json!("uuid"), false));
        let id = &entities[&format!("column:table%3A{table}/id")];
        assert_eq!(id["data"]["primaryKey"], true);
    }
    // The key takes its target's type, and its evidence is the line that calls the helper.
    assert_eq!(
        column(&entities, "vision_feedgroup", "scanner_id"),
        ("ForeignKey".into(), json!("uuid"), false)
    );
    let key = &entities["column:table%3Avision_feedgroup/scanner_id"];
    assert_eq!(key["evidence"][0]["location"]["line"], 24, "{key}");
    assert_eq!(extraction["metadata"]["opaque"], json!([]));
}

#[test]
fn an_id_built_by_a_function_the_migration_can_t_read_is_the_model_s_key() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    write(&root, "vision/migrations/__init__.py", "");
    write(
        &root,
        "vision/migrations/0001_initial.py",
        &HELPERS
            .replace(
                "from django.db import migrations, models\n",
                "from django.db import migrations, models\nfrom vision.fields import uuid_id as _uuid_id\n",
            )
            .replace("def _uuid_id()", "def _unused()")
            .replace(r#"("id", _uuid_id())]"#, r#"("id", _uuid_id(db_column="uuid"))]"#),
    );
    let extraction = extract_at(&root, json!({})).unwrap();
    normalize_extraction(&extraction).unwrap();
    let entities = entities(&extraction);
    for (table, column) in [("vision_scanner", "uuid"), ("vision_feedgroup", "id")] {
        let data = &entities[&format!("column:table%3A{table}/{column}")]["data"];
        assert_eq!(data["fieldClass"], "vision.fields.uuid_id");
        assert_eq!(data["custom"], true);
        assert_eq!(data["primaryKey"], true);
    }
    // A declared `id` keeps its own column, and its key names that column.
    assert!(entities.contains_key("constraint:table%3Avision_scanner/primary-key/%5B%22uuid%22%5D"));
    assert!(entities.contains_key("constraint:table%3Avision_feedgroup/primary-key/%5B%22id%22%5D"));
    let opaque: Vec<&str> = extraction["metadata"]["opaque"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["detail"].as_str().unwrap())
        .collect();
    assert_eq!(
        opaque,
        [
            "vision.FeedGroup.id: vision.fields.uuid_id",
            "vision.Scanner.id: vision.fields.uuid_id"
        ]
    );
}
