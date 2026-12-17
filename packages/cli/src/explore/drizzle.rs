use super::policies::{Match, Outcome, Policy};
use projections_extractor_catalog::candidacy::{drizzle_migrations, is_drizzle_config};
use projections_extractor_sdk::parent;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const EXTRACTOR: &str = "drizzle-schema";

pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| own(matched, scan.detectable))
    .propose(|scan, matched| {
        let found = candidates(scan.descriptor, scan.listing.every, &matched, scan.authored);
        Outcome::or_template(found, matched)
    })];

fn own<'a>(matched: Vec<Match<'a>>, files: &[String]) -> Vec<Match<'a>> {
    matched
        .into_iter()
        .filter(|(_, file)| is_drizzle_config(file) || drizzle_migrations(file, files).is_some())
        .collect()
}

fn candidates(descriptor: &Value, files: &[String], matched: &[Match], authored: &[&Value]) -> Option<Vec<Value>> {
    let mut configs = BTreeMap::new();
    let mut folders = BTreeMap::new();
    for &(pattern, file) in matched {
        if is_drizzle_config(file) {
            configs.insert(file.as_str(), (pattern, file));
        } else if let Some(folder) = drizzle_migrations(file, files) {
            folders.entry(folder).or_insert((pattern, file));
        }
    }
    // A fixture skipped by explore can still make discovery ambiguous during extraction.
    let other_folders = || {
        files
            .iter()
            .filter_map(|file| drizzle_migrations(file, files))
            .any(|folder| !folders.contains_key(folder))
    };
    if configs.len() <= 1 && folders.len() <= 1 && !other_folders() {
        return None;
    }
    let (input, targets) = if configs.len() > 1 || folders.is_empty() {
        ("config", configs)
    } else {
        ("out", folders)
    };

    let several = targets.len() > 1;
    let mut seen = BTreeSet::new();
    let mut candidates = Vec::new();
    for (path, (pattern, file)) in targets {
        let mut definition = descriptor["template"].clone();
        let id = if several {
            definition["title"] = json!(format!("{} · {path}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
            id(if input == "config" { parent(path) } else { path }, &mut seen)
        } else {
            EXTRACTOR.to_owned()
        };
        definition["id"] = json!(id);
        definition["inputs"] = json!({input: path});
        let adopted = super::named::adopted_among(authored, &id, EXTRACTOR, &definition["inputs"]);
        let basis = json!({"pattern":pattern, "count":1, "examples":[file], "file":file});
        candidates.push(super::candidate(descriptor, &id, basis, adopted.as_str(), definition));
    }
    Some(candidates)
}

// Use paths so adding a package doesn't renumber existing projections.
fn id(directory: &str, seen: &mut BTreeSet<String>) -> String {
    let base = format!("{EXTRACTOR}-{}", super::slug(if directory == "." { "root" } else { directory }));
    std::iter::once(base.clone())
        .chain((2..).map(|counter| format!("{base}-{counter}")))
        .find(|id| seen.insert(id.clone()))
        .expect("numbered IDs are distinct")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adopting_one_config_leaves_the_other_available() {
        let descriptor = json!({"id": EXTRACTOR, "template": {"extractor": EXTRACTOR}});
        let files = ["api/drizzle.config.ts".to_owned(), "worker/drizzle.config.ts".to_owned()];
        let configs = files.each_ref().map(|file| ("**/drizzle.config.*", file));
        let mut candidates = candidates(&descriptor, &files, &configs, &[]).unwrap();
        let authored = json!({"id":"schema", "extractor":EXTRACTOR, "inputs":{"config":files[0]}});
        super::super::named::recount(&mut candidates, &[authored]);
        assert_eq!(candidates[0]["id"], "drizzle-schema-api");
        assert_eq!(candidates[0]["adopted"], "schema");
        assert_eq!(candidates[1]["definition"]["id"], "drizzle-schema-worker");
        assert_eq!(candidates[1]["definition"]["inputs"]["config"], files[1]);
        assert_eq!(candidates[1]["adopted"], Value::Null);
    }

    #[test]
    fn several_folders_with_zero_or_one_config_get_one_proposal_each() {
        let descriptor = json!({"id": EXTRACTOR, "template": {"extractor": EXTRACTOR}});
        let files = [
            "db/0001_init/migration.sql",
            "db/0001_init/snapshot.json",
            "db/0002_books/migration.sql",
            "db/0002_books/snapshot.json",
            "drizzle.config.ts",
            "meta/_journal.json",
        ]
        .map(str::to_owned);
        let authored = json!({"id":"schema", "extractor":EXTRACTOR, "inputs":{"out":"./db/"}});
        for with_config in [false, true] {
            let matched: Vec<_> = files
                .iter()
                .filter(|file| !file.ends_with(".sql") && (with_config || !is_drizzle_config(file)))
                .map(|file| ("**/*", file))
                .collect();
            let found = candidates(&descriptor, &files, &matched, &[&authored]).unwrap();
            assert_eq!(found.len(), 2);
            assert_eq!(found[0]["id"], "drizzle-schema-root");
            assert_eq!(found[0]["definition"]["inputs"], json!({"out":"."}));
            assert_eq!(found[0]["adopted"], Value::Null);
            assert_eq!(found[1]["definition"]["inputs"], json!({"out":"db"}));
            assert_eq!(found[1]["adopted"], "schema");
        }
    }

    #[test]
    fn a_fixture_does_not_make_the_only_proposal_ambiguous() {
        let descriptor = json!({"id": EXTRACTOR, "template": {"extractor": EXTRACTOR}});
        let files = ["db/meta/_journal.json", "fixtures/db/meta/_journal.json"].map(str::to_owned);
        let matched = [("**/meta/_journal.json", &files[0])];
        let found = candidates(&descriptor, &files, &matched, &[]).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["id"], EXTRACTOR);
        assert_eq!(found[0]["definition"]["inputs"], json!({"out":"db"}));
        assert!(candidates(&descriptor, &files[..1], &matched, &[]).is_none());
    }

    #[test]
    fn only_projects_with_drizzle_files_are_proposed() {
        let files = [
            "apps/worker/drizzle/meta/_journal.json",
            "db/0001_init/migration.sql",
            "db/0001_init/snapshot.json",
            "drizzle.config.bak",
            "drizzle.config.ts",
            "node_modules/some-kit/drizzle.config.ts",
            "tests/snapshot.json",
        ]
        .map(str::to_owned);
        let matched = files
            .iter()
            .filter(|file| !file.ends_with(".sql"))
            .map(|file| ("**/*", file))
            .collect();
        let kept = own(matched, &files);
        assert_eq!(
            kept.iter().map(|(_, file)| file.as_str()).collect::<Vec<_>>(),
            [
                "apps/worker/drizzle/meta/_journal.json",
                "db/0001_init/snapshot.json",
                "drizzle.config.ts"
            ]
        );
    }
}
