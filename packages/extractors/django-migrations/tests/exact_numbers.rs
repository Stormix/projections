//! A migration's defaults past JavaScript's safe-integer range (#1781, with its reporter's fields): each is an exact
//! number the Engine accepts, through the Python program and this built-in's own writer, and every default within the
//! range stays a number.

use projections_extractor_django_migrations::{ID, collect};
use projections_extractor_sdk::{Context, repository_files, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

const INITIAL: &str = "from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True
    dependencies = []
    operations = [
        migrations.CreateModel(
            name=\"Limit\",
            fields=[
                (\"id\", models.BigAutoField(primary_key=True, serialize=False)),
                (\"cap\", models.FloatField(default=1e308)),
                (\"ratio\", models.FloatField(default=1.5)),
                (\"ceiling\", models.BigIntegerField(default=9223372036854775807)),
                (\"floor\", models.BigIntegerField(default=-9223372036854775808)),
                (\"unsafe\", models.BigIntegerField(default=9007199254740992)),
                (\"safe\", models.BigIntegerField(default=9007199254740991)),
                (\"wide\", models.DecimalField(max_digits=20, decimal_places=0, default=18_446_744_073_709_551_615)),
                (\"label\", models.JSONField(default=dict({\"exactNumber\": \"12\"}))),
            ],
        ),
    ]
";

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[test]
fn defaults_past_javascripts_safe_integer_range_are_exact_numbers() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path().canonicalize().unwrap();
    write(&root, "shop/__init__.py", "");
    write(&root, "shop/migrations/__init__.py", "");
    write(&root, "shop/migrations/0001_initial.py", INITIAL);
    let definition = json!({"id": "database", "extractor": ID, "inputs": {}});
    // Only the search path, on which the built-in finds the machine's Python to run its program.
    let path = std::env::var("PATH").unwrap_or_default();
    let cx = Context::new(ID, testing::request(&root, definition, false))
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_files(repository_files(&root).unwrap());
    let extraction = testing::extract(&cx, collect).unwrap();
    projections_extractor_sdk::normalize_extraction(&extraction).unwrap();
    let default = |column: &str| -> Value {
        let id = format!("column:table%3Ashop_limit/{column}");
        let entity = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["id"] == id.as_str());
        entity.unwrap_or_else(|| panic!("no {id}"))["data"]["default"].clone()
    };
    let exact = |text: &str| json!({"exactNumber": text});
    assert_eq!(default("cap"), exact("1e+308"));
    assert_eq!(default("ceiling"), exact("9223372036854775807"));
    assert_eq!(default("floor"), exact("-9223372036854775808"));
    assert_eq!(default("unsafe"), exact("9007199254740992"));
    assert_eq!(default("wide"), exact("18446744073709551615"));
    assert_eq!(default("ratio"), json!(1.5));
    assert_eq!(default("safe"), json!(9_007_199_254_740_991_u64));
}
