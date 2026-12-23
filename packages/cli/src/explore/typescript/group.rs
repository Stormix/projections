//! One `typescript-public-api` proposal for the packages that can share a picture: the extractor reads several at once,
//! so a monorepo's packages are one extraction per revision rather than one each.

use serde_json::{Value, json};
use std::collections::BTreeSet;

use super::super::{EXAMPLES, candidate};
use super::{EXTRACTOR, timeout};

/// The most sources (the files their tsconfigs include) the packages of one grouped proposal may have together.
const MOST_GROUPED_SOURCES: usize = 1_000;
/// The most sources a package grouped with others may have: a larger one keeps its own proposal. Read together, the
/// packages' programs hold every one's dependencies' declarations at once, which outgrows Node's heap sooner than the
/// largest package does alone, and a package that large gains little from sharing an extraction.
const MOST_SOURCES_GROUPED: usize = MOST_GROUPED_SOURCES / 4;

/// A package's proposal, with what grouping it with others needs: its package's name, its entry points' sources
/// (subpath and file) and how many sources its tsconfig includes.
pub(super) struct Proposed {
    pub proposal: Value,
    pub name: String,
    pub entries: Vec<(String, String)>,
    pub sources: usize,
}

/// The packages' proposals, those that can share one picture as one proposal: the extractor reads several packages at
/// once (`inputs.tsconfigs`, with one subpath map per package in `inputs.entrypoints` when any needs entry points), so
/// a monorepo's packages are one extraction per revision rather than one each. A package that is adopted, needs
/// configuration or a build first (output or generated code no revision has, which would fail the whole extraction),
/// has no entry points to name, shares another's name or is large itself (more than [`MOST_SOURCES_GROUPED`] sources)
/// keeps its own proposal, and so does every package when
/// together they are too large one program (more than [`MOST_GROUPED_SOURCES`] sources).
pub(super) fn group(descriptor: &Value, proposed: Vec<Proposed>) -> Vec<Value> {
    let (left, proposed): (Vec<_>, Vec<_>) = proposed
        .into_iter()
        .partition(|item| item.proposal[super::super::not_proposed::MARK] == true);
    let left = left.into_iter().map(|item| item.proposal);
    let mut names = BTreeSet::new();
    let grouped: Vec<bool> = proposed
        .iter()
        .map(|item| {
            let ready = item.proposal["needs"]
                .as_array()
                .into_iter()
                .flatten()
                .all(|need| need["kind"] != "configuration" && need["kind"] != "build");
            item.proposal["adopted"].is_null()
                && ready
                && !item.entries.is_empty()
                && item.sources <= MOST_SOURCES_GROUPED
                && names.insert(item.name.clone())
        })
        .collect();
    // Read together, the packages are one program: past a size, it outgrows a machine's memory and the time an
    // extraction has, though each package alone extracts, so each keeps its own proposal.
    let sources: usize = proposed
        .iter()
        .zip(&grouped)
        .filter(|(_, grouped)| **grouped)
        .map(|(item, _)| item.sources)
        .sum();
    if grouped.iter().filter(|grouped| **grouped).count() < 2 || sources > MOST_GROUPED_SOURCES {
        return proposed.into_iter().map(|item| item.proposal).chain(left).collect();
    }
    let (members, rest): (Vec<_>, Vec<_>) = proposed.into_iter().zip(grouped).partition(|(_, grouped)| *grouped);
    let members: Vec<Proposed> = members.into_iter().map(|(item, _)| item).collect();
    fn inputs(item: &Proposed) -> &Value {
        &item.proposal["definition"]["inputs"]
    }
    let tsconfigs: Vec<&Value> = members.iter().map(|item| &inputs(item)["tsconfig"]).collect();
    // Without entry points the extractor finds each package's own, as each package's proposal would; with any, each
    // package names its own, since entry points replace finding them. A root package's tsconfig selects every package
    // its program reaches, so it names them too.
    let explicit = members
        .iter()
        .any(|item| inputs(item).get("entrypoints").is_some() || item.proposal["basis"]["project"] == "");
    let mut definition = descriptor["template"].clone();
    definition["id"] = json!(EXTRACTOR);
    definition["title"] = json!(format!(
        "{}: {} packages",
        descriptor["title"].as_str().unwrap_or(EXTRACTOR),
        members.len()
    ));
    definition["inputs"] = json!({"tsconfigs": tsconfigs});
    if explicit {
        // A package that names its entry points keeps its own map (its condition branches labelled); the others name
        // each subpath's sources.
        let entrypoints: Vec<Value> = members
            .iter()
            .flat_map(|item| match inputs(item).get("entrypoints") {
                Some(map @ Value::Object(_)) => vec![map.clone()],
                _ => maps(&item.entries),
            })
            .collect();
        definition["inputs"]["entrypoints"] = json!(entrypoints);
    }
    if let Some(timeout) = timeout(members.iter().map(|item| item.sources).sum()) {
        definition["execution"]["timeoutMs"] = json!(timeout);
    }
    let manifests: Vec<&Value> = members.iter().map(|item| &item.proposal["basis"]["file"]).collect();
    let basis = json!({
        "pattern": "**/package.json",
        "count": members.len(),
        "examples": manifests.iter().take(EXAMPLES).collect::<Vec<_>>(),
        "packages": members.iter().map(|item| json!({"name": item.name, "project": item.proposal["basis"]["project"]})).collect::<Vec<_>>(),
    });
    let mut proposal = candidate(descriptor, EXTRACTOR, basis, None, definition);
    let mut needs: Vec<Value> = Vec::new();
    for need in members
        .iter()
        .flat_map(|item| item.proposal["needs"].as_array().into_iter().flatten())
    {
        if !needs.contains(need) {
            needs.push(need.clone());
        }
    }
    proposal["needs"] = json!(needs);
    std::iter::once(proposal)
        .chain(rest.into_iter().map(|(item, _)| item.proposal))
        .chain(left)
        .collect()
}

/// A package's entry points as subpath maps: as few as name each of a subpath's sources once.
fn maps(entries: &[(String, String)]) -> Vec<Value> {
    let mut maps: Vec<serde_json::Map<String, Value>> = Vec::new();
    for (subpath, file) in entries {
        match maps.iter_mut().find(|map| !map.contains_key(subpath)) {
            Some(map) => {
                map.insert(subpath.clone(), json!(file));
            }
            None => maps.push(std::iter::once((subpath.clone(), json!(file))).collect()),
        }
    }
    maps.into_iter().map(Value::Object).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::explore::typescript::tests::{descriptor, repository};

    #[test]
    fn packages_that_can_share_a_picture_are_one_proposal() {
        let compiler = r#"{"compilerOptions": {"outDir": "dist", "rootDir": "src"}}"#;
        let mut files = vec![
            // Found by the extractor itself, from its exports.
            (
                "packages/plain/package.json",
                r#"{"name": "@acme/plain", "exports": {".": "./src/index.ts"}}"#,
            ),
            ("packages/plain/tsconfig.json", "{}"),
            ("packages/plain/src/index.ts", "export const plain = 1;"),
            // Needs its entry points named, as unbuilt output, with a second subpath.
            (
                "packages/built/package.json",
                r#"{"name": "@acme/built", "exports": {".": "./dist/index.js", "./extra": "./dist/extra.js"}}"#,
            ),
            ("packages/built/tsconfig.json", compiler),
            ("packages/built/src/index.ts", "export const built = 1;"),
            ("packages/built/src/extra.ts", "export const extra = 1;"),
            // Needs configuration first, so it keeps its own proposal.
            ("packages/lost/package.json", r#"{"name": "lost", "types": "./dist/index.d.ts"}"#),
            ("packages/lost/tsconfig.json", r#"{"include": ["lib"]}"#),
            ("packages/lost/lib/main.ts", ""),
        ];
        let (root, mut listed) = repository(&files);
        listed.sort();
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        assert_eq!(ids, [EXTRACTOR, "typescript-public-api-lost"]);
        let group = &found[0];
        assert_eq!(group["title"], "TypeScript public API: 2 packages");
        // Each package names its own entry points, since naming any replaces finding the others'.
        assert_eq!(
            group["definition"]["inputs"],
            json!({
                "tsconfigs": ["packages/built/tsconfig.json", "packages/plain/tsconfig.json"],
                "entrypoints": [
                    {".": "packages/built/src/index.ts", "./extra": "packages/built/src/extra.ts"},
                    {".": "packages/plain/src/index.ts"},
                ],
            })
        );
        assert_eq!(
            group["basis"]["packages"],
            json!([{"name": "@acme/built", "project": "packages/built"}, {"name": "@acme/plain", "project": "packages/plain"}])
        );
        assert_eq!(group["needs"], json!([]));
        assert!(crate::explore::text(&found).contains("2 packages in one picture"));

        // Packages the extractor finds by itself are read from their tsconfigs alone.
        files.retain(|(path, _)| !path.starts_with("packages/built"));
        files.push((
            "packages/other/package.json",
            r#"{"name": "@acme/other", "types": "./src/main.ts"}"#,
        ));
        files.push(("packages/other/tsconfig.json", "{}"));
        files.push(("packages/other/src/main.ts", "export const other = 1;"));
        let (root, mut listed) = repository(&files);
        listed.sort();
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        assert_eq!(
            found[0]["definition"]["inputs"],
            json!({"tsconfigs": ["packages/other/tsconfig.json", "packages/plain/tsconfig.json"]})
        );

        // An adopted package keeps its own proposal, leaving one package, which isn't a group.
        // However its definition names the tsconfig (`tsconfigs` too).
        for inputs in [
            json!({"tsconfig": "packages/plain/tsconfig.json"}),
            json!({"tsconfigs": ["packages/plain/tsconfig.json"]}),
        ] {
            let adopted = json!({"id": "plain", "extractor": EXTRACTOR, "inputs": inputs});
            let found = super::super::candidates(
                root.path(),
                &descriptor(),
                &listed,
                &listed,
                &super::super::Committed::working_tree(root.path()),
                &[&adopted],
                "**/tsconfig.json",
                3,
            );
            let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
            assert_eq!(
                ids,
                [
                    "typescript-public-api-lost",
                    "typescript-public-api-other",
                    "typescript-public-api-plain"
                ],
                "{inputs}"
            );
            assert_eq!(found[2]["adopted"], "plain");
        }
    }

    #[test]
    fn a_package_whose_api_imports_generated_code_keeps_its_own_proposal() {
        // Two packages with nothing to generate, and one whose public API reaches a Prisma client that `prisma generate`
        // writes to a gitignored directory: generated in the working tree, missing at every revision.
        let files = [
            (
                "packages/auth/package.json",
                r#"{"name": "@acme/auth", "exports": {".": "./src/index.ts"}}"#,
            ),
            ("packages/auth/tsconfig.json", "{}"),
            ("packages/auth/src/index.ts", "export * from './errors';\nexport const auth = 1;"),
            ("packages/auth/src/errors.ts", "export const AuthError = 'auth';"),
            (
                "packages/ui/package.json",
                r#"{"name": "@acme/ui", "exports": {".": "./index.ts"}}"#,
            ),
            ("packages/ui/tsconfig.json", "{}"),
            ("packages/ui/index.ts", "import './styles.css';\nexport const ui = 1;"),
            (
                "packages/prisma/package.json",
                r#"{"name": "@acme/prisma", "exports": {".": "./index.ts"}, "scripts": {"prisma:generate": "prisma generate"}}"#,
            ),
            ("packages/prisma/tsconfig.json", "{}"),
            ("packages/prisma/index.ts", "export * from './client';"),
            ("packages/prisma/client.ts", "export type { User } from './generated/types.js';"),
            ("packages/prisma/.gitignore", "generated/\n"),
        ];
        let (root, mut listed) = repository(&files);
        listed.sort();
        let generated = root.path().join("packages/prisma/generated/types.ts");
        std::fs::create_dir_all(generated.parent().unwrap()).unwrap();
        std::fs::write(&generated, "export type User = {id: string};").unwrap();
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        assert_eq!(ids, [EXTRACTOR, "typescript-public-api-prisma"]);
        assert_eq!(
            found[0]["definition"]["inputs"],
            json!({"tsconfigs": ["packages/auth/tsconfig.json", "packages/ui/tsconfig.json"]})
        );
        assert_eq!(found[0]["needs"], json!([]));
        let needs = found[1]["needs"].as_array().unwrap();
        assert_eq!(needs.len(), 1, "{needs:?}");
        assert_eq!(needs[0]["kind"], "build");
        let message = needs[0]["message"].as_str().unwrap();
        assert!(
            message.starts_with(concat!(
                "its public API imports packages/prisma/generated/types.js (from packages/prisma/client.ts), which Git doesn't list, generated only in this working tree: no revision a sweep or comparison reads has it, so packages/prisma gets its own proposal, ",
                "and needs a prepare step that generates it (its prisma:generate script, `run: [\"npm\",\"run\",\"prisma:generate\"]`, `directory: packages/prisma`) in "
            )),
            "{message}"
        );
        // Not generated at all, it says so; listed by Git (committed), it needs nothing.
        std::fs::remove_dir_all(generated.parent().unwrap()).unwrap();
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        assert!(
            found[1]["needs"][0]["message"]
                .as_str()
                .unwrap()
                .contains("which Git doesn't list, not generated yet:")
        );
        listed.push("packages/prisma/generated/types.ts".to_owned());
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0]["basis"]["packages"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn a_package_that_imports_an_unbuilt_package_keeps_its_own_proposal() {
        // @acme/app's public API imports @acme/core, whose types are build output no revision has.
        let files = [
            (
                "packages/core/package.json",
                r#"{"name": "@acme/core", "types": "./dist/index.d.ts"}"#,
            ),
            (
                "packages/ui/package.json",
                r#"{"name": "@acme/ui", "exports": {".": "./src/index.ts"}}"#,
            ),
            ("packages/ui/tsconfig.json", "{}"),
            ("packages/ui/src/index.ts", "export const ui = 1;"),
            (
                "packages/web/package.json",
                r#"{"name": "@acme/web", "exports": {".": "./src/index.ts"}}"#,
            ),
            ("packages/web/tsconfig.json", "{}"),
            ("packages/web/src/index.ts", "export const web = 1;"),
            (
                "packages/app/package.json",
                r#"{"name": "@acme/app", "exports": {".": "./src/index.ts"}, "dependencies": {"@acme/core": "*"}}"#,
            ),
            ("packages/app/tsconfig.json", "{}"),
            ("packages/app/src/index.ts", "export type { Core } from '@acme/core';"),
        ];
        let (root, mut listed) = repository(&files);
        listed.sort();
        let found = super::super::candidates(
            root.path(),
            &descriptor(),
            &listed,
            &listed,
            &super::super::Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            3,
        );
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        assert_eq!(ids, [EXTRACTOR, "typescript-public-api-app"]);
        assert_eq!(
            found[0]["definition"]["inputs"],
            json!({"tsconfigs": ["packages/ui/tsconfig.json", "packages/web/tsconfig.json"]})
        );
        assert_eq!(found[1]["needs"][0]["kind"], "build");
    }

    #[test]
    fn packages_too_large_to_read_together_keep_their_own_proposals() {
        let proposed = |sources: &[usize]| -> Vec<Proposed> {
            sources
                .iter()
                .enumerate()
                .map(|(index, sources)| Proposed {
                    proposal: json!({
                        "id": format!("{EXTRACTOR}-p{index}"),
                        "adopted": null,
                        "needs": [],
                        "basis": {"file": format!("p{index}/package.json"), "project": format!("p{index}")},
                        "definition": {"inputs": {"tsconfig": format!("p{index}/tsconfig.json")}},
                    }),
                    name: format!("p{index}"),
                    entries: vec![(".".to_owned(), format!("p{index}/index.ts"))],
                    sources: *sources,
                })
                .collect()
        };
        let ids = |found: Vec<Value>| -> Vec<String> { found.iter().map(|proposal| proposal["id"].as_str().unwrap().to_owned()).collect() };
        assert_eq!(group(&descriptor(), proposed(&[250, 250, 250, 250])).len(), 1);
        assert_eq!(
            ids(group(&descriptor(), proposed(&[250, 250, 250, 250, 1]))),
            [
                "typescript-public-api-p0",
                "typescript-public-api-p1",
                "typescript-public-api-p2",
                "typescript-public-api-p3",
                "typescript-public-api-p4"
            ]
        );
        // A package large itself keeps its own proposal, and the small ones are still read together.
        assert_eq!(
            ids(group(&descriptor(), proposed(&[440, 20, 30, 70]))),
            ["typescript-public-api", "typescript-public-api-p0"]
        );
    }

    #[test]
    fn a_subpath_with_several_sources_takes_as_many_maps() {
        let entries = [(".", "a.ts"), ("./x", "x.ts"), (".", "b.ts")].map(|(subpath, file)| (subpath.to_owned(), file.to_owned()));
        assert_eq!(maps(&entries), [json!({".": "a.ts", "./x": "x.ts"}), json!({".": "b.ts"})]);
    }
}
