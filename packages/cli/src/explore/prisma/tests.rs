use super::*;

fn descriptor() -> Value {
    crate::extractors::catalog()["extractors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == EXTRACTOR)
        .unwrap()
        .clone()
}

const DATASOURCE: &str = "datasource db {\n  provider = \"postgresql\"\n  url = env(\"DATABASE_URL\")\n}\n";

/// Proposals for a repository of `files` (path, contents): every `.prisma` file detected.
fn propose(files: &[(&str, &str)]) -> Vec<Value> {
    let root = tempfile::tempdir().unwrap();
    for (path, contents) in files {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
    let listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
    let matched: Vec<(&str, &String)> = listed
        .iter()
        .filter(|file| file.ends_with(".prisma"))
        .map(|file| ("**/*.prisma", file))
        .collect();
    candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap_or_default()
}

/// Each proposal's ID and what it reads: its `inputs.schema`, or its `inputs.schemas` joined with commas.
fn read(candidates: &[Value]) -> Vec<(String, String)> {
    candidates
        .iter()
        .map(|candidate| {
            let inputs = &candidate["definition"]["inputs"];
            let read = inputs["schema"].as_str().map_or_else(
                || {
                    inputs["schemas"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|file| file.as_str().unwrap())
                        .collect::<Vec<_>>()
                        .join(",")
                },
                str::to_owned,
            );
            (candidate["id"].as_str().unwrap().to_owned(), read)
        })
        .collect()
}

const MODEL: &str = "model User {\n  id Int @id\n}\n";

#[test]
fn prisma_8_schemas_are_not_proposed() {
    let found = propose(&[("contract.prisma", "// use prisma-8\ncapabilities { +postgres18 }\n")]);
    let (candidates, not_proposed) = super::super::not_proposed::split(found);
    assert!(candidates.is_empty());
    assert_eq!(not_proposed.len(), 1);
    assert_eq!(not_proposed[0]["projection"], "prisma-schema");
    assert!(
        not_proposed[0]["reason"]
            .as_str()
            .unwrap()
            .contains("which explore doesn't propose yet")
    );
}

#[test]
fn mixed_prisma_schemas_only_propose_supported_files() {
    let found = propose(&[
        ("package.json", r#"{"prisma":{"schema":"db"}}"#),
        ("db/base.prisma", DATASOURCE),
        ("db/models.prisma", MODEL),
        ("db/contract.prisma", "// use prisma-8\ncapabilities { +postgres18 }\n"),
    ]);
    assert_eq!(
        read(&found),
        [("prisma-schema".to_owned(), "db/base.prisma,db/models.prisma".to_owned())]
    );
    assert_eq!(found[0]["basis"]["count"], 2);
    assert_eq!(found[0]["basis"]["examples"], json!(["db/base.prisma", "db/models.prisma"]));

    // Even without a datasource or manifest, the fallback must not read all files.
    let found = propose(&[
        ("model.prisma", MODEL),
        ("contract.prisma", "// use prisma-8\ncapabilities { +postgres18 }\n"),
    ]);
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "model.prisma".to_owned())]);
}

#[test]
fn named_folders_do_not_read_undetected_prisma_8_files() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("db")).unwrap();
    std::fs::write(root.path().join("package.json"), r#"{"prisma":{"schema":"db"}}"#).unwrap();
    std::fs::write(root.path().join("db/schema.prisma"), DATASOURCE).unwrap();
    std::fs::write(root.path().join("db/contract.prisma"), "// use prisma-8\n").unwrap();
    let listed = ["package.json".to_owned(), "db/schema.prisma".to_owned()];
    let matched = vec![("**/*.prisma", &listed[1])];
    let found = candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap();
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "db/schema.prisma".to_owned())]);
}

#[cfg(unix)]
#[test]
fn prisma_discovery_does_not_read_or_propose_symlinks_or_oversized_files() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("contract.prisma"), "// use prisma-8\n").unwrap();
    std::fs::create_dir(root.path().join("db")).unwrap();
    std::fs::write(root.path().join("db/schema.prisma"), DATASOURCE).unwrap();
    symlink(outside.path().join("contract.prisma"), root.path().join("db/link.prisma")).unwrap();
    let large = std::fs::File::create(root.path().join("db/large.prisma")).unwrap();
    large.set_len(super::super::constants::MAX_PRISMA_DISCOVERY_FILE_BYTES + 1).unwrap();
    std::fs::write(root.path().join("package.json"), r#"{"prisma":{"schema":"db"}}"#).unwrap();
    let listed = [
        "package.json".to_owned(),
        "db/schema.prisma".to_owned(),
        "db/link.prisma".to_owned(),
        "db/large.prisma".to_owned(),
    ];
    let matched: Vec<_> = listed
        .iter()
        .filter(|file| file.ends_with(".prisma"))
        .map(|file| ("**/*.prisma", file))
        .collect();
    let found = candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap();
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "db/schema.prisma".to_owned())]);
    assert_eq!(found[0]["basis"]["examples"], json!(["db/schema.prisma"]));

    std::fs::write(root.path().join("db/schema.prisma"), MODEL).unwrap();
    let listed = ["db/schema.prisma".to_owned(), "db/link.prisma".to_owned()];
    let matched: Vec<_> = listed.iter().map(|file| ("**/*.prisma", file)).collect();
    let found = candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap();
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "db/schema.prisma".to_owned())]);

    let matched = vec![("**/*.prisma", &listed[1])];
    assert!(candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap().is_empty());
}

#[test]
fn a_folder_names_a_schema_only_when_it_holds_no_other() {
    // An example's schema inside the main one's folder: the main one is named by its files, so neither merges in.
    let found = propose(&[
        ("db/schema.prisma", DATASOURCE),
        ("db/models.prisma", MODEL),
        ("db/example/schema.prisma", DATASOURCE),
    ]);
    assert_eq!(
        read(&found),
        [
            ("prisma-schema-db".to_owned(), "db/models.prisma,db/schema.prisma".to_owned()),
            ("prisma-schema-example".to_owned(), "db/example/schema.prisma".to_owned()),
        ]
    );
    // Nor merges in a schema explore leaves out (an example's), which the extractor would read in the folder.
    let root = tempfile::tempdir().unwrap();
    for (path, contents) in [
        ("db/schema.prisma", DATASOURCE),
        ("db/models.prisma", MODEL),
        ("db/examples/schema.prisma", DATASOURCE),
    ] {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
    let listed = ["db/models.prisma".to_owned(), "db/schema.prisma".to_owned()];
    let matched: Vec<(&str, &String)> = listed.iter().map(|file| ("**/*.prisma", file)).collect();
    let found = candidates(&descriptor(), root.path(), &listed, &matched, &[]).unwrap();
    assert_eq!(
        read(&found),
        [("prisma-schema".to_owned(), "db/models.prisma,db/schema.prisma".to_owned())]
    );
    // At the root, its companions stay with it.
    let found = propose(&[("base.prisma", DATASOURCE), ("models.prisma", MODEL)]);
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "base.prisma,models.prisma".to_owned())]);
    // A model's field named datasource is no second schema.
    let found = propose(&[
        ("prisma/base.prisma", DATASOURCE),
        ("prisma/models.prisma", "model Job {\n  id Int @id\n  datasource String\n}\n"),
    ]);
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "prisma".to_owned())]);
}

#[test]
fn a_manifest_may_name_a_schema_above_its_folder() {
    let found = propose(&[
        ("packages/app/package.json", r#"{"prisma": {"schema": "../../database"}}"#),
        ("database/config/base.prisma", DATASOURCE),
        ("database/models/user.prisma", MODEL),
    ]);
    assert_eq!(read(&found), [("prisma-schema".to_owned(), "database".to_owned())]);
}

#[test]
fn adopting_one_schema_leaves_the_others_proposed() {
    let files = [
        ("packages/prisma/schema.prisma", DATASOURCE),
        ("apps/example/prisma/schema.prisma", DATASOURCE),
    ];
    let root = tempfile::tempdir().unwrap();
    for (path, contents) in files {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }
    let listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
    let matched: Vec<(&str, &String)> = listed.iter().map(|file| ("**/*.prisma", file)).collect();
    let data = json!({"id": "data", "extractor": EXTRACTOR, "inputs": {"schemas": ["./packages/prisma/schema.prisma"]}});
    let found = candidates(&descriptor(), root.path(), &listed, &matched, &[&data]).unwrap();
    let adopted: Vec<&Value> = found.iter().map(|candidate| &candidate["adopted"]).collect();
    assert_eq!(adopted, [&Value::Null, &json!("data")]);
    assert_eq!(target(&json!({})), Value::Null);
    assert_eq!(target(&json!({"schema": "a/", "schemas": ["./b", "a"]})), json!(["a", "b"]));
}

#[test]
fn a_proposal_reads_only_the_schema_it_was_proposed_for() {
    // The schema explore found, named, so another .prisma file elsewhere (one explore leaves out) isn't merged in.
    let found = propose(&[("packages/prisma/schema.prisma", DATASOURCE), ("package.json", "{}")]);
    assert_eq!(
        read(&found),
        [("prisma-schema".to_owned(), "packages/prisma/schema.prisma".to_owned())]
    );
    assert_eq!(found[0]["basis"]["examples"], json!(["packages/prisma/schema.prisma"]));
}

#[test]
fn independent_schemas_are_each_proposed_on_their_own() {
    let found = propose(&[
        ("packages/prisma/schema.prisma", DATASOURCE),
        ("apps/example/prisma/schema.prisma", DATASOURCE),
    ]);
    assert_eq!(
        read(&found),
        [
            (
                "prisma-schema-example-prisma".to_owned(),
                "apps/example/prisma/schema.prisma".to_owned()
            ),
            (
                "prisma-schema-packages-prisma".to_owned(),
                "packages/prisma/schema.prisma".to_owned()
            ),
        ]
    );
    assert_eq!(found[1]["title"], "Prisma schema: packages/prisma/schema.prisma");
}

#[test]
fn a_schema_folder_is_one_schema() {
    // Multi-file schemas: the folder a package.json names, and a folder around the file with the datasource.
    let found = propose(&[
        ("packages/db/package.json", r#"{"prisma": {"schema": "./prisma/schema"}}"#),
        ("packages/db/prisma/schema/main.prisma", DATASOURCE),
        ("packages/db/prisma/schema/user.prisma", "model User {\n  id Int @id\n}\n"),
        (
            "services/billing/schema/base.prisma",
            &format!("// datasource is below\n{DATASOURCE}"),
        ),
        (
            "services/billing/schema/models/invoice.prisma",
            "model Invoice {\n  id Int @id\n}\n",
        ),
    ]);
    assert_eq!(
        read(&found),
        [
            ("prisma-schema-prisma-schema".to_owned(), "packages/db/prisma/schema".to_owned()),
            ("prisma-schema-billing-schema".to_owned(), "services/billing/schema".to_owned()),
        ]
    );
    assert_eq!(found[1]["basis"]["count"], 2);
}

#[test]
fn without_a_datasource_the_extractor_reads_every_file_as_before() {
    assert!(propose(&[("models.prisma", "model User {\n  id Int @id\n}\n")]).is_empty());
    assert!(!declares_datasource("// datasource db {\nmodel A {\n  id Int @id\n}\n"));
    assert!(declares_datasource("  datasource\tdb {\n"));
    assert!(declares_datasource("\u{feff}datasource db {\n"));
}
