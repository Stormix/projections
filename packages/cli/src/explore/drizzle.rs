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
