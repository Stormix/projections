use projections_extractor_drizzle_schema::collect;
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

const DIALECTS: [(&str, usize); 3] = [("postgresql", 3), ("mysql", 2), ("sqlite", 2)];
const FORMATS: [&str; 2] = ["0.x", "1.0"];

// The 0.x journal must end at the same migration as the files we copy.
fn revision(dialect: &str, format: &str, steps: usize, to: &Path) {
    let from = fixtures().join("library").join(dialect).join(format);
    fs::create_dir_all(to).unwrap();
    fs::copy(from.join("drizzle.config.ts"), to.join("drizzle.config.ts")).unwrap();
    let drizzle = from.join("drizzle");
    if format == "1.0" {
        let mut folders: Vec<_> = fs::read_dir(&drizzle).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        folders.sort();
        for folder in folders.into_iter().take(steps) {
            copy(&drizzle.join(&folder), &to.join("drizzle").join(folder));
        }
        return;
    }
    let mut journal: Value = serde_json::from_str(&fs::read_to_string(drizzle.join("meta/_journal.json")).unwrap()).unwrap();
    let entries = journal["entries"].as_array_mut().unwrap();
    entries.truncate(steps);
    for entry in entries {
        let tag = entry["tag"].as_str().unwrap();
        let snapshot = projections_extractor_drizzle::journal::snapshot_of(tag);
        write(
            to,
            &format!("drizzle/{snapshot}"),
            &fs::read_to_string(drizzle.join(&snapshot)).unwrap(),
        );
        let sql = format!("{tag}.sql");
        write(to, &format!("drizzle/{sql}"), &fs::read_to_string(drizzle.join(&sql)).unwrap());
    }
    write(to, "drizzle/meta/_journal.json", &serde_json::to_string_pretty(&journal).unwrap());
}

fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

fn run(root: &Path, inputs: Value) -> (Result<Value, String>, String) {
    let files = repository_files(root).unwrap();
    let definition = json!({"id": "database", "extractor": "drizzle-schema", "inputs": inputs});
    let cx = testing::context(root, definition).with_files(files);
    let extraction = testing::extract(&cx, collect).map_err(|error| format!("{error:#}"));
    (extraction, cx.diagnostics())
}

fn check(name: &str, root: &Path, inputs: Value) -> Option<Value> {
    let goldens = fixtures().join("goldens");
    fs::create_dir_all(&goldens).unwrap();
    let (extraction, diagnostics) = run(root, inputs);
    let extraction = match extraction {
        Ok(extraction) => {
            golden(
                &goldens.join(format!("{name}.json")),
                &format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()),
            );
            Some(extraction)
        }
        Err(error) => {
            golden(&goldens.join(format!("{name}.txt")), &format!("{error:#}\n"));
            None
        }
    };
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
    extraction
}

// The two formats can differ in source locations, migration names and row order.
fn model(extraction: &Value) -> Value {
    let mut model = extraction.clone();
    for list in ["entities", "relationships"] {
        let items = model[list].as_array_mut().unwrap();
        for item in items.iter_mut() {
            item.as_object_mut().unwrap().remove("evidence");
        }
        items.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    }
    let metadata = model["metadata"].as_object_mut().unwrap();
    for key in ["sources", "format", "latest"] {
        metadata.remove(key);
    }
    model
}

#[test]
fn both_formats_produce_the_same_model_after_each_migration() {
    let mut differing: Vec<String> = vec![];
    for (dialect, steps) in DIALECTS {
        for step in 1..=steps {
            let mut models = vec![];
            for format in FORMATS {
                let scratch = tempfile::tempdir().unwrap();
                revision(dialect, format, step, scratch.path());
                let name = format!("{dialect}-{format}-step-{step}");
                let extraction = check(&name, scratch.path(), json!({})).unwrap_or_else(|| panic!("{name} failed"));
                assert_eq!(extraction["presence"], "present", "{name}");
                models.push(model(&extraction));
            }
            if models[0] != models[1] {
                differing.push(format!("{dialect} step {step}"));
            }
        }
    }
    assert!(
        differing.is_empty(),
        "these read differently from drizzle-kit 0.x and 1.0: {}",
        differing.join(", ")
    );
}

fn config(out: &str) -> String {
    format!(
        "import {{ defineConfig }} from \"drizzle-kit\";\n\nexport default defineConfig({{\n  dialect: \"postgresql\",\n  schema: \"./src/db/schema.ts\",\n  out: \"{out}\",\n}});\n"
    )
}

fn relocated(fixture: &str, folder: &str) -> Value {
    let (result, diagnostics) = run(&fixtures().join("library").join(fixture), json!({}));
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let mut expected = result.unwrap();
    expected["metadata"]["migrations"] = json!(folder);
    let relocate = |path: &mut Value| {
        let relative = path.as_str().unwrap().strip_prefix("drizzle/").unwrap();
        *path = json!(format!("{folder}/{relative}"));
    };
    for source in expected["metadata"]["sources"].as_array_mut().unwrap() {
        relocate(source);
    }
    for list in ["entities", "relationships"] {
        for item in expected[list].as_array_mut().unwrap() {
            for evidence in item["evidence"].as_array_mut().unwrap() {
                relocate(&mut evidence["source"]);
            }
        }
    }
    expected
}

#[test]
fn migration_discovery_respects_explicit_inputs() {
    let monorepo = tempfile::tempdir().unwrap();
    let api = "apps/api/db/migrations";
    copy(&fixtures().join("library/postgresql/1.0/drizzle"), &monorepo.path().join(api));
    write(monorepo.path(), "apps/api/drizzle.config.ts", &config("./db/migrations"));
    write(
        monorepo.path(),
        "package.json",
        "{\"private\": true, \"workspaces\": [\"apps/*\"]}\n",
    );
    let expected = (Ok(relocated("postgresql/1.0", api)), String::new());
    for inputs in [json!({}), json!({"out": api}), json!({"config": "apps/api/drizzle.config.ts"})] {
        assert_eq!(run(monorepo.path(), inputs), expected);
    }

    revision("sqlite", "0.x", 2, &monorepo.path().join("apps/worker"));
    check("several", monorepo.path(), json!({}));
    assert_eq!(
        run(monorepo.path(), json!({"config": "apps/worker/drizzle.config.ts"})),
        (Ok(relocated("sqlite/0.x", "apps/worker/drizzle")), String::new())
    );

    let bare = tempfile::tempdir().unwrap();
    revision("mysql", "0.x", 2, bare.path());
    let expected = run(bare.path(), json!({}));
    assert_eq!(expected.0.as_ref().unwrap()["presence"], "present");
    fs::remove_file(bare.path().join("drizzle.config.ts")).unwrap();
    assert_eq!(run(bare.path(), json!({})), expected);

    let unborn = tempfile::tempdir().unwrap();
    write(unborn.path(), "drizzle.config.ts", &config("./drizzle"));
    let absent = check("no-migrations", unborn.path(), json!({})).unwrap();
    for inputs in [json!({"config": "drizzle.config.ts"}), json!({"out": "drizzle"})] {
        let (result, diagnostics) = run(unborn.path(), inputs);
        assert!(diagnostics.is_empty(), "{diagnostics}");
        assert_eq!(result.unwrap(), absent);
    }
    let missing = run(unborn.path(), json!({"config": "other.config.ts"})).0.unwrap();
    assert_eq!(missing["presence"], "absent");
    assert_eq!(missing["missingInputs"], json!(["other.config.ts"]));
    let empty = tempfile::tempdir().unwrap();
    check("empty", empty.path(), json!({}));

    check("inputs-out-outside", empty.path(), json!({"out": "../elsewhere"}));
}

#[test]
fn postgres_renames_update_keys_indexes_and_references() {
    let (result, diagnostics) = run(&fixtures().join("rename"), json!({}));
    assert!(diagnostics.is_empty(), "{diagnostics}");
    let extraction = result.unwrap();
    let entities = extraction["entities"].as_array().unwrap();
    let data = |label: &str| &entities.iter().find(|item| item["label"] == label).unwrap()["data"];
    assert_eq!(data("title_id")["table"], "table:public/titles");
    assert_eq!(data("title_id")["primaryKey"], true);
    assert_eq!(data("books_id_idx")["columns"], json!(["title_id"]));
    assert_eq!(data("loans_book_fk")["target"], "table:public/titles");
    assert_eq!(data("loans_book_fk")["references"], json!(["title_id"]));
    assert!(!entities.iter().any(|item| item["id"] == "table:public/books"));
}

#[test]
fn custom_sql_changes_the_model_only_when_a_snapshot_records_it() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let custom = "drizzle/20990101000000_custom_sql";
    write(root, "drizzle.config.ts", &config("./drizzle"));
    write(root, &format!("{custom}/migration.sql"), "ALTER TABLE books ADD COLUMN notes text;");
    let extract = || run(root, json!({})).0.unwrap();
    assert_eq!(extract()["presence"], "absent");

    revision("postgresql", "1.0", 1, root);
    let before = extract();
    assert_eq!(before["presence"], "present");
    let source = before["metadata"]["sources"][0].as_str().unwrap();
    let parent: Value = serde_json::from_str(&fs::read_to_string(root.join(source)).unwrap()).unwrap();

    // drizzle-kit 1.0.0-rc.6 generate --custom writes a PostgreSQL diff with no deltas.
    let snapshot = json!({
        "type": "diff", "version": "10", "dialect": "postgres", "id": "custom",
        "prevIds": [parent["id"]], "footprints": [], "deltas": []
    });
    write(root, &format!("{custom}/snapshot.json"), &snapshot.to_string());
    let after = extract();
    assert_eq!(after["metadata"]["latest"], "20990101000000_custom_sql");
    assert_eq!(model(&before), model(&after));
}

#[test]
fn incomplete_or_outdated_snapshots_report_diagnostics() {
    let stale = tempfile::tempdir().unwrap();
    revision("postgresql", "1.0", 2, stale.path());
    let expected = run(stale.path(), json!({})).0.unwrap();
    copy(
        &fixtures().join("library/postgresql/0.x/drizzle/meta"),
        &stale.path().join("drizzle/meta"),
    );
    let (result, diagnostics) = run(stale.path(), json!({}));
    assert_eq!(result.unwrap(), expected);
    golden(&fixtures().join("goldens/both-formats.diagnostics.txt"), &diagnostics);

    let missing = tempfile::tempdir().unwrap();
    revision("postgresql", "0.x", 2, missing.path());
    fs::remove_file(missing.path().join("drizzle/meta/0001_snapshot.json")).unwrap();
    check("journal-snapshot-missing", missing.path(), json!({}));

    let old = tempfile::tempdir().unwrap();
    revision("postgresql", "0.x", 1, old.path());
    let path = old.path().join("drizzle/meta/0000_snapshot.json");
    let text = fs::read_to_string(&path)
        .unwrap()
        .replace("\"version\": \"7\"", "\"version\": \"5\"");
    fs::write(&path, text).unwrap();
    check("journal-old-version", old.path(), json!({}));

    let broken = tempfile::tempdir().unwrap();
    revision("postgresql", "1.0", 3, broken.path());
    let mut folders: Vec<_> = fs::read_dir(broken.path().join("drizzle"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    folders.sort();
    fs::remove_dir_all(&folders[1]).unwrap();
    check("folders-parent-missing", broken.path(), json!({}));
}
