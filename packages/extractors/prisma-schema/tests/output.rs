//! prisma-schema's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and
//! input, byte for byte, so a change to how it is built can prove its output unchanged.

use projections_extractor_prisma_schema::collect;
use projections_extractor_sdk::{repository_files, testing};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        // Prisma 8 contracts are pinned on their own (`prisma_8_contract_output_is_pinned`).
        if entry.file_name() == "goldens" || entry.file_name() == "expected" || entry.file_name() == "contracts" {
            continue;
        }
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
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

/// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`),
/// and its diagnostics as `<name>.diagnostics.txt` when it has any. Returns the extraction.
fn check(name: &str, root: &Path, inputs: Value) -> Option<Value> {
    check_in(&fixtures().join("goldens"), name, root, inputs)
}

/// [`check`], with the goldens in `goldens`.
fn check_in(goldens: &Path, name: &str, root: &Path, inputs: Value) -> Option<Value> {
    fs::create_dir_all(goldens).unwrap();
    let files = repository_files(root).unwrap();
    let definition = json!({"id": "database", "extractor": "prisma-schema", "inputs": inputs});
    let cx = testing::context(root, definition).with_files(files);
    let extraction = match testing::extract(&cx, collect) {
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
    let diagnostics = cx.diagnostics();
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
    extraction
}

const INVALID: &[(&str, &str)] = &[
    ("model Nope { unknown syntax }", "schema.prisma:1"),
    ("model A {\n  id Int @id\n  b Missing\n}", "unknown type Missing"),
    ("model A {\n  id Int @id\n  id String\n}", "repeats field id"),
    ("model A {\n  id Int @id @primary\n}", "unknown or misplaced attribute @primary"),
    ("model A {\n  id Int @id @map(\"a\") @map(\"b\")\n}", "repeated"),
    ("model A {\n  id Int @id\n  @@index([missing])\n}", "unknown field A.missing"),
    ("model A {\n  id Int @id\n  @@index([id], name: \"a\", map: \"b\")\n}", "not both"),
    (
        "model A {\n  id Int @id\n  @@index([id], sorting: Desc)\n}",
        "no argument `sorting`",
    ),
    ("model A {\n  id Int\n}", "needs a unique criterion"),
    ("model A {\n  id Int @id\n  @@id([id])\n}", "more than one primary key"),
    ("model A {\n  id Int @id @default(\"x\")\n}", "requires a Int value"),
    ("model A {\n  id Int @id @default(seq())\n}", "unknown @default function seq()"),
    ("model A {\n  id DateTime @id @default(\"yesterday\")\n}", "RFC 3339"),
    ("enum E {\n  A\n  A\n}", "repeats value A"),
    (
        "enum E {\n  A\n}\nmodel M {\n  id Int @id\n  e E @default(B)\n}",
        "a value of enum E",
    ),
    (
        "datasource a {\n  provider = \"sqlite\"\n}\ndatasource b {\n  provider = \"sqlite\"\n}",
        "only one datasource",
    ),
    ("datasource a {\n  url = \"x\"\n}", "requires a provider"),
    ("model String {\n  id Int @id\n}", "reserved type name"),
    (
        "model A {\n  id Int @id\n  b B @relation(fields: [bId], references: [id])\n  bId Int\n}\nmodel B {\n  id Int @id\n}",
        "needs exactly two relation fields",
    ),
    (
        "model A {\n  id Int @id\n  b B @relation(fields: [missing], references: [id])\n}\nmodel B {\n  id Int @id\n  a A[]\n}",
        "references unknown field missing",
    ),
    (
        "model A {\n  id Int @id\n  b B @relation(fields: [id], references: [id, x])\n}\nmodel B {\n  id Int @id\n  a A[]\n}",
        "same number of fields and references",
    ),
    (
        "model A {\n  id Int @id\n  b B @relation(fields: [id], references: [id], onDelete: Explode)\n}\nmodel B {\n  id Int @id\n  a A[]\n}",
        "onDelete must be one of",
    ),
    (
        "type T {\n  a String\n}\nmodel A {\n  id Int @id\n  t T\n  @@index([t.a])\n}",
        "composite type is not supported",
    ),
];

/// A schema documented with `///` comments, which a team's conventions often annotate, and plain `//` comments.
const DOCUMENTED: &str = "datasource db {\n  provider = \"postgresql\"\n  url      = env(\"DATABASE_URL\")\n}\n\n/// A customer of the shop.\n/// @audited\nmodel Customer {\n  id    Int    @id @default(autoincrement())\n  /// @pii\n  email String @unique // login\n  /// Where orders ship.\n  address String?\n  orders Order[]\n}\n\n/// @audited\nmodel Order {\n  id         Int      @id @default(autoincrement())\n  customer   Customer @relation(fields: [customerId], references: [id])\n  customerId Int\n  /// @deprecated use placedAt\n  created    DateTime @default(now())\n}\n\n/// Order states.\nenum Status {\n  /// Not yet paid.\n  OPEN\n  PAID\n}\n";

#[test]
fn prisma_schema_output_is_pinned() {
    let scratch = tempfile::tempdir().unwrap();
    let tree = scratch.path().join("fixtures");
    copy(&fixtures(), &tree);
    check("schema", &tree, json!({"schema": "schema.prisma"}));
    for case in [
        "composite",
        "compound",
        "defaults",
        "mysql-options",
        "relations",
        "self-relations",
        "sqlserver-options",
        "views",
    ] {
        check(case, &tree, json!({"schema": format!("cases/{case}.prisma")}));
    }
    for provider in ["mysql", "postgresql", "sqlserver"] {
        check(
            &format!("providers-{provider}"),
            &tree,
            json!({"schema": format!("providers/{provider}.prisma")}),
        );
    }
    check("folder", &tree, json!({"schema": "cases/folder"}));
    check(
        "folder-listed",
        &tree,
        json!({"schemas": ["cases/folder/", "cases/folder/post.prisma"]}),
    );
    check("folder-empty", &tree, json!({"schema": "providers/missing/"}));
    check("not-a-folder-of-schemas", &tree, json!({"schema": "cases"}));
    check("discovered-everything", &tree, json!({}));
    check("missing", &tree, json!({"schema": "packages/api/prisma/schema.prisma"}));
    check("missing-one", &tree, json!({"schemas": ["schema.prisma", "packages/api/prisma/"]}));
    check("none", &tree, json!({"schemas": []}));
    check("outside", &tree, json!({"schema": "../schema.prisma"}));

    let single = scratch.path().join("single");
    write(&single, "prisma/schema.prisma", DOCUMENTED);
    write(&single, "README.md", "A shop\n");
    let documented = check("documented", &single, json!({})).unwrap();
    write(&single, "schema.json", &serde_json::to_string(&documented).unwrap());
    check("snapshot", &single, json!({"snapshot": "schema.json"}));
    check("snapshot-missing", &single, json!({"snapshot": "exported/schema.json"}));

    let empty = scratch.path().join("empty");
    write(&empty, "README.md", "No schema yet\n");
    check("absent", &empty, json!({}));

    for (index, (schema, _)) in INVALID.iter().enumerate() {
        let at = scratch.path().join(format!("invalid-{index:02}"));
        write(&at, "schema.prisma", schema);
        check(&format!("invalid-{index:02}"), &at, json!({}));
    }
}

/// A Prisma 8 project's committed contract (`tests/fixtures/contracts`, see tests/contract.rs), read for its schema marked
/// `// use prisma-8`; and one without its contract, or with a MongoDB one, refused.
#[test]
fn prisma_8_contract_output_is_pinned() {
    let contracts = fixtures().join("contracts");
    let goldens = contracts.join("goldens");
    for case in ["expression-indexes", "mongo", "mysql", "qualified-indexes", "sorted-indexes"] {
        check_in(&goldens, case, &contracts.join(case), json!({}));
    }
    let scratch = tempfile::tempdir().unwrap();
    write(scratch.path(), "prisma/contract.prisma", "// use prisma-8\n");
    check_in(&goldens, "missing", scratch.path(), json!({}));
}
