use super::*;

#[test]
fn every_proposal_has_its_own_id() {
    let mut seen = std::collections::BTreeSet::new();
    let ids: Vec<String> = [("sdk", "a"), ("sdk", "b"), ("b", "c"), ("b", "c")]
        .iter()
        .map(|(name, directory)| unique(&mut seen, (*name).to_owned(), directory))
        .collect();
    assert_eq!(
        ids,
        [
            "typescript-public-api-sdk",
            "typescript-public-api-b",
            "typescript-public-api-c",
            "typescript-public-api-c-2"
        ]
    );
}

#[test]
fn a_package_that_declares_its_api_beside_a_tsconfig_is_proposed_with_it() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write("package.json", r#"{"name": "repo", "private": true}"#);
    write("tsconfig.json", "{}");
    write(
        "packages/sdk/package.json",
        r#"{"name": "@acme/sdk", "exports": {".": "./src/index.js"}}"#,
    );
    write("packages/sdk/tsconfig.json", "{}");
    write("packages/sdk/src/index.ts", "export const sdk = 1;");
    write("packages/app/package.json", r#"{"name": "app"}"#);
    write("packages/app/tsconfig.json", "{}");
    write("node_modules/typescript/package.json", "{}");
    let files: Vec<String> = [
        "package.json",
        "tsconfig.json",
        "packages/sdk/package.json",
        "packages/sdk/tsconfig.json",
        "packages/sdk/src/index.ts",
        "packages/app/package.json",
        "packages/app/tsconfig.json",
    ]
    .map(str::to_owned)
    .into();
    let descriptor = crate::extractors::catalog()["extractors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == EXTRACTOR)
        .unwrap()
        .clone();
    let found = candidates(
        root.path(),
        &descriptor,
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[],
        "**/tsconfig.json",
        3,
    );
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], "typescript-public-api-sdk");
    assert_eq!(found[0]["definition"]["inputs"], json!({"tsconfig": "packages/sdk/tsconfig.json"}));
    assert_eq!(found[0]["needs"], json!([]));
    // Without TypeScript installed it says so; without a declared API, it needs configuration.
    std::fs::remove_dir_all(root.path().join("node_modules")).unwrap();
    let found = candidates(
        root.path(),
        &descriptor,
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[],
        "**/tsconfig.json",
        3,
    );
    assert_eq!(found[0]["needs"][0]["kind"], "install");
    assert_eq!(
        found[0]["needs"][0]["message"],
        "the repository's own TypeScript isn't installed: run npm install"
    );
    let bare: Vec<String> = files.iter().filter(|file| !file.contains("sdk")).cloned().collect();
    let found = candidates(
        root.path(),
        &descriptor,
        &bare,
        &bare,
        &Committed::working_tree(root.path()),
        &[],
        "**/tsconfig.json",
        2,
    );
    assert_eq!(found[0]["id"], EXTRACTOR);
    let kinds: Vec<&Value> = found[0]["needs"].as_array().unwrap().iter().map(|need| &need["kind"]).collect();
    assert_eq!(kinds, [&json!("configuration"), &json!("install")]);
    // No manifest declares a public API, so every extraction of the working tree fails; adopting it still works.
    assert_eq!(found[0]["needs"][0]["fails"], true);
    assert!(found[0]["needs"][0].get("blocking").is_none());
}

/// A repository of `files` (path and text) in a temporary directory, with TypeScript installed.
pub(super) fn repository(files: &[(&str, &str)]) -> (tempfile::TempDir, Vec<String>) {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files
        .iter()
        .chain(&[("node_modules/typescript/package.json", r#"{"version": "5.9.3"}"#)])
    {
        let path = root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let listed = files.iter().map(|(path, _)| (*path).to_owned()).collect();
    (root, listed)
}

pub(super) fn descriptor() -> Value {
    crate::extractors::catalog()["extractors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == EXTRACTOR)
        .unwrap()
        .clone()
}

/// Each package's own proposal, before [`group`] makes those that can share one picture one; else the extractor's
/// own proposal, as [`candidates`] makes it.
fn proposals(root: &Path, files: &[String]) -> Vec<Value> {
    let (proposed, empty) = packages(root, &descriptor(), files, files, &Committed::working_tree(root), &[]);
    if proposed.is_empty() && empty == 0 {
        return candidates(
            root,
            &descriptor(),
            files,
            files,
            &Committed::working_tree(root),
            &[],
            "**/tsconfig.json",
            1,
        );
    }
    proposed.into_iter().map(|item| item.proposal).collect()
}

#[test]
fn manifests_and_tsconfigs_with_a_byte_order_mark_read_as_node_reads_them() {
    let (root, files) = repository(&[
        (
            "packages/sdk/package.json",
            "\u{feff}{\"name\": \"@acme/sdk\", \"exports\": {\".\": \"./src/index.ts\"}}",
        ),
        ("packages/sdk/tsconfig.json", "\u{feff}{\"include\": [\"src\"]}"),
        ("packages/sdk/src/index.ts", "export const sdk = 1;"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], "typescript-public-api-sdk");
    assert_eq!(found[0]["definition"]["inputs"], json!({"tsconfig": "packages/sdk/tsconfig.json"}));
}

#[test]
fn the_tsconfig_that_includes_the_entry_points_is_chosen() {
    let options = r#""compilerOptions": {"strict": true}"#;
    let scripts = format!(r#"{{{options}, "include": ["scripts"]}}"#);
    let build = r#"{ // the build
        "extends": "./tsconfig.base.json", "include": ["src"], "exclude": ["src/**/*.test.ts"],}"#;
    let (root, files) = repository(&[
        (
            "packages/api/package.json",
            r#"{"name": "@acme/api", "exports": {".": "./src/index.ts"}}"#,
        ),
        ("packages/api/tsconfig.json", &scripts),
        ("packages/api/tsconfig.base.json", r#"{"compilerOptions": {"strict": true}}"#),
        ("packages/api/tsconfig.build.json", build),
        ("packages/api/src/index.ts", "export const api = 1;"),
        ("packages/api/src/index.test.ts", ""),
        ("packages/api/scripts/release.ts", ""),
        // A solution tsconfig stands for the projects it references.
        ("packages/web/package.json", r#"{"name": "web", "types": "./src/main.ts"}"#),
        (
            "packages/web/tsconfig.json",
            r#"{"files": [], "references": [{"path": "./tsconfig.lib.json"}, {"path": "./tsconfig.spec.json"}]}"#,
        ),
        (
            "packages/web/tsconfig.lib.json",
            r#"{"include": ["src/**/*.ts"], "exclude": ["src/**/*.spec.ts"]}"#,
        ),
        ("packages/web/tsconfig.spec.json", r#"{"include": ["src/**/*.spec.ts"]}"#),
        ("packages/web/src/main.ts", "export const web = 1;"),
        ("packages/web/src/main.spec.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    let inputs: Vec<&Value> = found.iter().map(|proposal| &proposal["definition"]["inputs"]).collect();
    assert_eq!(
        inputs,
        [
            &json!({"tsconfig": "packages/api/tsconfig.build.json"}),
            &json!({"tsconfig": "packages/web/tsconfig.lib.json"}),
        ]
    );
    assert!(found.iter().all(|proposal| proposal["needs"] == json!([])), "{found:?}");
}

#[test]
fn unbuilt_entry_points_are_traced_to_their_sources_or_needed() {
    let (root, files) = repository(&[
        // The tsconfig builds `dist` from `src`: the extractor maps it.
        (
            "packages/mapped/package.json",
            r#"{"name": "mapped", "exports": {".": {"types": "./dist/index.d.mts"}, "./package.json": "./package.json"}}"#,
        ),
        (
            "packages/mapped/tsconfig.json",
            r#"{"compilerOptions": {"outDir": "dist", "rootDir": "src"}}"#,
        ),
        ("packages/mapped/src/index.ts", ""),
        // A bundler builds it: the source is where convention puts it, named for the person adopting it to check.
        (
            "packages/bundled/package.json",
            r#"{"name": "bundled", "exports": {".": {"types": "./dist/types/index.d.ts"}, "./client": "./dist/client.mjs"}}"#,
        ),
        ("packages/bundled/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/bundled/src/index.ts", ""),
        ("packages/bundled/src/client.ts", "export const client = 1;"),
        // Nothing says where it comes from.
        ("packages/lost/package.json", r#"{"name": "lost", "types": "./dist/index.d.ts"}"#),
        ("packages/lost/tsconfig.json", r#"{"include": ["lib"]}"#),
        ("packages/lost/lib/main.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    let by = |id: &str| found.iter().find(|proposal| proposal["id"] == id).unwrap();
    assert_eq!(
        by("typescript-public-api-mapped")["definition"]["inputs"],
        json!({"tsconfig": "packages/mapped/tsconfig.json", "entrypoints": {".": "packages/mapped/src/index.ts"}})
    );
    assert_eq!(
        by("typescript-public-api-bundled")["definition"]["inputs"],
        json!({"tsconfig": "packages/bundled/tsconfig.json", "entrypoints": {
            ".": "packages/bundled/src/index.ts", "./client": "packages/bundled/src/client.ts"}})
    );
    let lost = by("typescript-public-api-lost");
    assert_eq!(lost["definition"]["inputs"], json!({"tsconfig": "packages/lost/tsconfig.json"}));
    assert_eq!(lost["needs"][0]["kind"], "configuration");
    assert!(
        lost["needs"][0]["message"]
            .as_str()
            .unwrap()
            .contains("packages/lost/dist/index.d.ts"),
        "{lost:?}"
    );
}

#[test]
fn entry_points_are_named_only_when_one_file_stands_for_each() {
    let (root, files) = repository(&[
        // A committed script and its typed source: the source the tsconfig includes is the entry point.
        (
            "packages/both/package.json",
            r#"{"name": "both", "exports": {".": "./index.js", "./extra": "./dist/extra.d.ts"}}"#,
        ),
        ("packages/both/tsconfig.json", r#"{"include": ["*.ts", "src"]}"#),
        ("packages/both/index.js", ""),
        ("packages/both/index.ts", "export const index = 1;"),
        ("packages/both/src/extra.ts", "export const extra = 1;"),
        // Two conditions with their own sources can't be one entry point.
        (
            "packages/dual/package.json",
            r#"{"name": "dual", "exports": {".": {"import": "./dist/esm.mjs", "require": "./dist/cjs.cjs"}}}"#,
        ),
        ("packages/dual/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/dual/src/esm.mts", "export const esm = 1;"),
        ("packages/dual/src/cjs.cts", "export const cjs = 1;"),
        // A `typesVersions` table for other compilers maps nothing.
        (
            "packages/versioned/package.json",
            r#"{"name": "versioned", "types": "./dist/index.d.ts", "typesVersions": {"<4.0": {"*": ["lib/*"]}}}"#,
        ),
        ("packages/versioned/tsconfig.json", r#"{"include": ["lib"]}"#),
        ("packages/versioned/lib/index.ts", ""),
        // A pattern of output that no committed file matches.
        (
            "packages/pattern/package.json",
            r#"{"name": "pattern", "exports": {"./*": "./dist/*.js"}}"#,
        ),
        ("packages/pattern/tsconfig.json", r#"{"include": ["lib"]}"#),
        ("packages/pattern/lib/one.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    let by = |id: &str| found.iter().find(|proposal| proposal["id"] == id).unwrap();
    assert_eq!(
        by("typescript-public-api-both")["definition"]["inputs"]["entrypoints"],
        json!({".": "packages/both/index.ts", "./extra": "packages/both/src/extra.ts"})
    );
    for (id, words) in [
        ("dual", "has several sources"),
        ("versioned", "isn't committed"),
        ("pattern", "matches no committed source"),
    ] {
        let proposal = by(&format!("typescript-public-api-{id}"));
        assert!(proposal["definition"]["inputs"].get("entrypoints").is_none(), "{proposal}");
        assert!(proposal["needs"][0]["message"].as_str().unwrap().contains(words), "{proposal}");
    }
}

#[test]
fn proposals_name_entry_points_the_extractor_would_not_find_by_itself() {
    let src = r#"{"include": ["src"]}"#;
    let (root, files) = repository(&[
        // `typesVersions` outranks the `src/` convention.
        (
            "versions/package.json",
            r#"{"name": "versions", "types": "./dist/index.d.ts", "typesVersions": {"^5.0": {"dist/index.d.ts": ["lib/public.ts"]}}}"#,
        ),
        ("versions/tsconfig.json", r#"{"include": ["lib", "src"]}"#),
        ("versions/lib/public.ts", ""),
        ("versions/src/index.ts", ""),
        // One condition without a source is a need, not a partial map.
        (
            "partial/package.json",
            r#"{"name": "partial", "exports": {".": {"import": "./src/esm.ts", "require": "./dist/cjs.cjs"}}}"#,
        ),
        ("partial/tsconfig.json", src),
        ("partial/src/esm.ts", ""),
        // A data export the extractor would read, and a declaration name only an entry point maps to its source.
        (
            "data/package.json",
            r#"{"name": "data", "types": "./src/index.d.ts", "exports": {".": "./src/index.d.ts", "./package.json": "./package.json"}}"#,
        ),
        ("data/tsconfig.json", src),
        ("data/src/index.ts", ""),
        // A pattern of sources the tsconfig includes needs nothing; one of output is expanded.
        ("pattern/package.json", r#"{"name": "pattern", "exports": {"./*": "./src/*.ts"}}"#),
        ("pattern/tsconfig.json", r#"{"include": ["scripts"]}"#),
        ("pattern/tsconfig.build.json", src),
        ("pattern/src/one.ts", "export const one = 1;"),
        ("pattern/scripts/release.ts", ""),
        ("output/package.json", r#"{"name": "output", "exports": {"./*": "./src/*.js"}}"#),
        ("output/tsconfig.json", src),
        ("output/src/one.ts", "export const one = 1;"),
        ("output/src/global.d.ts", "interface Window { custom: string }"),
        // Matches each only one condition reaches are unlabelled, as the extractor labels them from the export.
        (
            "conditioned/package.json",
            r#"{"name": "conditioned", "exports": {"./*": {"browser": "./src/browser/*.ts", "default": "./src/node/*.ts"}, "./package.json": "./package.json"}}"#,
        ),
        ("conditioned/tsconfig.json", src),
        ("conditioned/src/browser/two.ts", "export const two = 2;"),
        ("conditioned/src/node/one.ts", "export const one = 1;"),
        // A composite project's output mirrors its own directory.
        (
            "composite/package.json",
            r#"{"name": "composite", "types": "./dist/src/index.d.ts"}"#,
        ),
        (
            "composite/tsconfig.json",
            r#"{"compilerOptions": {"composite": true, "outDir": "dist"}, "include": ["src"]}"#,
        ),
        ("composite/src/index.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    let by = |id: &str| {
        found
            .iter()
            .find(|proposal| proposal["id"] == format!("typescript-public-api-{id}"))
            .unwrap()
    };
    let entrypoints = |id: &str| by(id)["definition"]["inputs"]["entrypoints"].clone();
    assert_eq!(entrypoints("versions"), json!({".": "versions/lib/public.ts"}));
    assert!(
        by("partial")["needs"][0]["message"]
            .as_str()
            .unwrap()
            .contains("names partial/dist/cjs.cjs, which has no source")
    );
    assert_eq!(entrypoints("data"), json!({".": "data/src/index.ts"}));
    assert_eq!(
        by("pattern")["definition"]["inputs"],
        json!({"tsconfig": "pattern/tsconfig.build.json"})
    );
    // A pattern of output is its sources' pattern, which the extractor expands.
    assert_eq!(entrypoints("output"), json!({"./*": "output/src/*.ts"}));
    // Here one pattern entry per condition would label `./two` with `browser`, so the matches are listed instead.
    assert_eq!(
        entrypoints("conditioned"),
        json!({"./one": "conditioned/src/node/one.ts", "./two": "conditioned/src/browser/two.ts"})
    );
    assert_eq!(entrypoints("composite"), json!({".": "composite/src/index.ts"}));
    assert!(
        ["versions", "data", "pattern", "output", "conditioned", "composite"]
            .iter()
            .all(|id| by(id)["needs"] == json!([])),
        "{found:?}"
    );
}

#[test]
fn a_written_pattern_keeps_out_data_exports_and_null_patterns_overlapping_it() {
    let (root, files) = repository(&[
        // `./types/private.js` is JSON, and `./types/internal/*` shares `./types/internal/secret.js` with
        // `./types/*.js` without being under it: Node resolves each through the more specific key.
        (
            "p/package.json",
            r#"{"name": "p", "exports": {"./types/*.js": "./src/*.js", "./types/private.js": "./metadata.json", "./types/internal/*": null, "./unrelated/*": null}}"#,
        ),
        ("p/tsconfig.json", r#"{"include": ["src"]}"#),
        ("p/metadata.json", r#"{"data": true}"#),
        ("p/src/public.ts", "export const api = 1;"),
        ("p/src/private.ts", "export const hidden = 1;"),
        ("p/src/internal/secret.ts", "export const secret = 1;"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"]["entrypoints"],
        json!({"./types/*.js": "p/src/*.ts", "./types/private.js": null, "./types/internal/*": null})
    );
}

#[test]
fn a_labelled_pattern_keeps_out_what_an_unlabelled_export_takes() {
    let (root, files) = repository(&[
        // Under `browser`, `./private` is the exact export's (whose sources don't differ by condition), not the pattern's.
        (
            "p/package.json",
            r#"{"name": "p", "exports": {"./*": {"browser": "./src/browser/*.js", "default": "./src/node/*.js"}, "./private": "./src/private.js"}}"#,
        ),
        ("p/tsconfig.json", r#"{"include": ["src"]}"#),
        ("p/src/private.ts", "export const private_ = 1;"),
        ("p/src/browser/one.ts", "export const one = 1;"),
        ("p/src/browser/private.ts", "export const hidden = 1;"),
        ("p/src/node/one.ts", "export const one = 2;"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"]["entrypoints"],
        json!({"./*": "p/src/node/*.ts", "./* (browser)": "p/src/browser/*.ts", "./private": "p/src/private.ts", "./private (browser)": null})
    );
}

#[test]
fn a_pattern_whose_matches_are_all_excluded_needs_nothing_and_reads_none() {
    let (root, files) = repository(&[
        // Every match of `./internal/*` is excluded, and the one that imports an unbuilt package isn't read for it.
        (
            "packages/p/package.json",
            r#"{"name": "@acme/p", "exports": {".": "./src/index.js", "./internal/*": "./src/internal/*.js", "./internal/private/*": null}, "dependencies": {"@acme/core": "1"}}"#,
        ),
        ("packages/p/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/p/src/index.ts", "export const index = 1;"),
        ("packages/p/src/internal/private/secret.ts", "export {core} from '@acme/core';"),
        (
            "packages/core/package.json",
            r#"{"name": "@acme/core", "types": "./dist/index.d.ts"}"#,
        ),
    ]);
    let found = proposals(root.path(), &files);
    let p = found.iter().find(|proposal| proposal["id"] == "typescript-public-api-p").unwrap();
    assert_eq!(p["needs"], json!([]), "{p}");
}

#[test]
fn a_package_whose_exclusions_leave_no_entry_point_needs_them_named() {
    let (root, files) = repository(&[
        (
            "p/package.json",
            r#"{"name": "p", "exports": {"./*": "./src/*.ts", "./internal/*": null}}"#,
        ),
        ("p/tsconfig.json", r#"{"include": ["src"]}"#),
        ("p/src/internal/secret.ts", "export const secret = 1;"),
    ]);
    let found = proposals(root.path(), &files);
    let message = found[0]["needs"][0]["message"].as_str().unwrap_or_default();
    assert!(
        message.starts_with("its package.json excludes every module its pattern exports match"),
        "{found:?}"
    );
}

#[test]
fn a_pattern_proposal_keeps_what_the_manifest_excludes_with_null_out() {
    let src = r#"{"include": ["src"]}"#;
    let (root, files) = repository(&[
        // A pattern written as one entry carries the exclusion under it; one listed leaves the excluded matches out.
        (
            "written/package.json",
            r#"{"name": "written", "exports": {"./internal/*": null, "./*": "./src/*.js", "./other/*": null}}"#,
        ),
        ("written/tsconfig.json", src),
        ("written/src/one.ts", "export const one = 1;"),
        ("written/src/internal/hidden.ts", "export const hidden = 1;"),
        (
            "listed/package.json",
            r#"{"name": "listed", "exports": {"./*": {"browser": "./src/browser/*.ts", "default": "./src/node/*.ts"}, "./internal/*": null, "./package.json": "./package.json"}}"#,
        ),
        ("listed/tsconfig.json", src),
        ("listed/src/browser/two.ts", "export const two = 2;"),
        ("listed/src/node/one.ts", "export const one = 1;"),
        ("listed/src/node/internal/hidden.ts", "export const hidden = 1;"),
    ]);
    let found = proposals(root.path(), &files);
    let entrypoints = |id: &str| {
        found
            .iter()
            .find(|proposal| proposal["id"] == format!("typescript-public-api-{id}"))
            .unwrap()["definition"]["inputs"]["entrypoints"]
            .clone()
    };
    assert_eq!(
        entrypoints("written"),
        json!({"./*": "written/src/*.ts", "./internal/*": null, "./other/*": null})
    );
    assert_eq!(
        entrypoints("listed"),
        json!({"./one": "listed/src/node/one.ts", "./two": "listed/src/browser/two.ts"})
    );
}

#[test]
fn a_tsconfig_broader_than_the_entry_points_gets_them_named() {
    let (root, files) = repository(&[
        // Its tests, which explore doesn't list, may not compile with its options.
        ("tested/package.json", r#"{"name": "tested", "types": "./src/index.ts"}"#),
        (
            "tested/tsconfig.json",
            r#"{"compilerOptions": {"lib": ["es5"]}, "include": ["src", "test"]}"#,
        ),
        ("tested/src/index.ts", ""),
        // Its build scripts sit beside the sources.
        ("scripted/package.json", r#"{"name": "scripted", "types": "./src/index.ts"}"#),
        ("scripted/tsconfig.json", "{}"),
        ("scripted/src/index.ts", ""),
        ("scripted/build.ts", ""),
        // One that holds only the sources needs nothing more.
        ("exact/package.json", r#"{"name": "exact", "types": "./src/index.ts"}"#),
        ("exact/tsconfig.json", r#"{"include": ["src"]}"#),
        ("exact/src/index.ts", ""),
        ("exact/src/util.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    let inputs = |id: &str| {
        found
            .iter()
            .find(|proposal| proposal["id"] == format!("typescript-public-api-{id}"))
            .unwrap()["definition"]["inputs"]
            .clone()
    };
    assert_eq!(inputs("tested")["entrypoints"], json!({".": "tested/src/index.ts"}));
    assert_eq!(inputs("scripted")["entrypoints"], json!({".": "scripted/src/index.ts"}));
    assert_eq!(inputs("exact"), json!({"tsconfig": "exact/tsconfig.json"}));
}

#[test]
fn private_packages_are_proposed_only_when_the_repository_depends_on_them() {
    let (root, files) = repository(&[
        (
            "apps/web/package.json",
            r#"{"name": "web", "private": true, "types": "./index.ts", "dependencies": {"internal": "*"}}"#,
        ),
        ("apps/web/tsconfig.json", "{}"),
        ("apps/web/index.ts", ""),
        (
            "packages/internal/package.json",
            r#"{"name": "internal", "private": true, "types": "./index.ts"}"#,
        ),
        ("packages/internal/tsconfig.json", "{}"),
        ("packages/internal/index.ts", ""),
    ]);
    let ids: Vec<Value> = proposals(root.path(), &files)
        .iter()
        .map(|proposal| proposal["id"].clone())
        .collect();
    assert_eq!(ids, [json!("typescript-public-api-internal")]);
    // A private package nothing depends on isn't proposed, but declares an API the extractor reads: it may extract.
    let (root, files) = repository(&[
        ("package.json", r#"{"name": "app", "private": true, "types": "./index.ts"}"#),
        ("tsconfig.json", "{}"),
        ("index.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found[0]["id"], EXTRACTOR, "{found:?}");
    assert_eq!(found[0]["needs"][0]["kind"], "configuration");
    assert!(found[0]["needs"][0].get("fails").is_none(), "{found:?}");
}

#[test]
fn a_tsconfig_is_chosen_by_the_sources_of_unbuilt_entry_points() {
    let (root, files) = repository(&[
        ("package.json", r#"{"name": "app", "types": "./dist/index.d.ts"}"#),
        ("tsconfig.json", r#"{"include": ["scripts"]}"#),
        ("tsconfig.build.json", r#"{"include": ["src"]}"#),
        ("scripts/release.ts", ""),
        ("src/index.ts", ""),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"],
        json!({"tsconfig": "tsconfig.build.json", "entrypoints": {".": "src/index.ts"}})
    );
}

#[test]
fn a_tsconfig_whose_paths_map_the_package_importing_itself_is_chosen() {
    // As trpc's packages/server: every tsconfig includes `src`, but only the one extending the root tsconfig maps the
    // package's imports of itself back to its sources; the build and benchmark ones exclude the tests and don't.
    let (root, files) = repository(&[
        (
            "tsconfig.json",
            r#"{"extends": "./tsconfig.build.json", "exclude": [],
                "compilerOptions": {"paths": {"@acme/server": ["./packages/server/src"], "@acme/server/*": ["./packages/server/src/*"]}}}"#,
        ),
        (
            "tsconfig.build.json",
            r#"{"compilerOptions": {"outDir": "./dist"}, "exclude": ["**/*.test.ts"]}"#,
        ),
        (
            "packages/server/package.json",
            r#"{"name": "@acme/server", "exports": {".": {"import": {"types": "./dist/index.d.mts", "default": "./dist/index.mjs"}}}}"#,
        ),
        (
            "packages/server/tsconfig.json",
            r#"{"extends": "../../tsconfig.json", "include": ["src"]}"#,
        ),
        (
            "packages/server/tsconfig.build.json",
            r#"{"extends": "../../tsconfig.build.json", "include": ["src"]}"#,
        ),
        (
            "packages/server/tsconfig.benchmark.json",
            r#"{"extends": "./tsconfig.build.json", "include": ["src"]}"#,
        ),
        ("packages/server/src/index.ts", "export * from './stream';\n"),
        (
            "packages/server/src/stream.ts",
            "import { isPlainObject } from '@acme/server/vendor/is-plain-object';\nexport const stream = isPlainObject;\n",
        ),
        ("packages/server/src/vendor/is-plain-object.ts", "export const isPlainObject = 1;\n"),
        ("packages/server/src/stream.test.ts", "import { stream } from './stream';\n"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(
        found[0]["definition"]["inputs"]["tsconfig"], "packages/server/tsconfig.json",
        "{found:?}"
    );
    // A manifest with a byte order mark names the package as well.
    let manifest = root.path().join("packages/server/package.json");
    let text = std::fs::read_to_string(&manifest).unwrap();
    std::fs::write(&manifest, format!("\u{feff}{text}")).unwrap();
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"]["tsconfig"], "packages/server/tsconfig.json",
        "{found:?}"
    );
    // Listed as explore lists them, detection leaves the vendor directory out; the import still reaches the file there.
    let found = detected(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"]["tsconfig"], "packages/server/tsconfig.json",
        "{found:?}"
    );
    // However many files of the package sort before its sources, the program its entry points start is read first.
    let mut files = files;
    for index in 0..imports::MOST_READ {
        let file = format!("packages/server/fixtures/case-{index:04}.ts");
        std::fs::create_dir_all(root.path().join("packages/server/fixtures")).unwrap();
        std::fs::write(root.path().join(&file), "export {};\n").unwrap();
        files.push(file);
    }
    files.sort();
    let found = detected(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"]["tsconfig"], "packages/server/tsconfig.json",
        "{found:?}"
    );
}

/// Each package's own proposal, its files listed as explore lists them: detection leaves out the files in directories it
/// ignores by name (`vendor`, `test`), which every file Git lists, `tracked`, still has.
fn detected(root: &Path, tracked: &[String]) -> Vec<Value> {
    let files: Vec<String> = tracked.iter().filter(|file| !crate::explore::ignored(file)).cloned().collect();
    let (proposed, _) = packages(root, &descriptor(), &files, tracked, &Committed::working_tree(root), &[]);
    proposed.into_iter().map(|item| item.proposal).collect()
}

#[test]
fn a_tsconfig_whose_paths_map_a_workspace_dependency_to_its_sources_outranks_one_that_needs_it_built() {
    // A sibling of the server package: its tsconfig.json extends the root one, whose paths map the server to its
    // sources; its build tsconfig excludes the tests but reads the server's types from build output that isn't
    // committed.
    let (root, files) = repository(&[
        (
            "tsconfig.json",
            r#"{"extends": "./tsconfig.build.json", "exclude": [],
                "compilerOptions": {"paths": {"@acme/server": ["./packages/server/src"], "@acme/server/*": ["./packages/server/src/*"]}}}"#,
        ),
        (
            "tsconfig.build.json",
            r#"{"compilerOptions": {"outDir": "./dist"}, "exclude": ["**/*.test.ts"]}"#,
        ),
        (
            "packages/server/package.json",
            r#"{"name": "@acme/server", "exports": {".": {"types": "./dist/index.d.mts", "default": "./dist/index.mjs"}}}"#,
        ),
        (
            "packages/server/tsconfig.json",
            r#"{"extends": "../../tsconfig.json", "include": ["src"]}"#,
        ),
        ("packages/server/src/index.ts", "export const server = 1;\n"),
        (
            "packages/client/package.json",
            r#"{"name": "@acme/client", "exports": {".": {"types": "./dist/index.d.mts", "default": "./dist/index.mjs"}},
                "peerDependencies": {"@acme/server": "workspace:*"}}"#,
        ),
        (
            "packages/client/tsconfig.json",
            r#"{"extends": "../../tsconfig.json", "include": ["src"]}"#,
        ),
        (
            "packages/client/tsconfig.build.json",
            r#"{"extends": "../../tsconfig.build.json", "include": ["src"]}"#,
        ),
        (
            "packages/client/src/index.ts",
            "import { server } from '@acme/server';\nexport const client = server;\n",
        ),
        ("packages/client/src/index.test.ts", "import { client } from './index';\n"),
    ]);
    let client = |found: Vec<Value>| {
        found
            .into_iter()
            .find(|proposal| proposal["id"] == "typescript-public-api-client")
            .unwrap()
    };
    let found = client(detected(root.path(), &files));
    assert_eq!(
        found["definition"]["inputs"]["tsconfig"], "packages/client/tsconfig.json",
        "{found}"
    );
    assert_eq!(found["needs"], json!([]), "{found}");
    // An unbuilt package only a test imports is no part of the program its entry points start, which is all the
    // extractor needs to compile; one a vendored source they import imports is, though detection leaves it out.
    let mut files = files;
    for (file, text) in [
        (
            "packages/other/package.json",
            r#"{"name": "@acme/other", "types": "./dist/index.d.ts"}"#,
        ),
        ("packages/client/src/index.test.ts", "import { other } from '@acme/other';\n"),
    ] {
        std::fs::create_dir_all(root.path().join(file).parent().unwrap()).unwrap();
        std::fs::write(root.path().join(file), text).unwrap();
        files.push(file.to_owned());
    }
    let manifest = root.path().join("packages/client/package.json");
    let text = std::fs::read_to_string(&manifest).unwrap();
    std::fs::write(
        &manifest,
        text.replace(r#""peerDependencies": {"#, r#""peerDependencies": {"@acme/other": "1", "#),
    )
    .unwrap();
    let found = client(detected(root.path(), &files));
    assert_eq!(
        found["definition"]["inputs"]["tsconfig"], "packages/client/tsconfig.json",
        "{found}"
    );
    assert_eq!(found["needs"], json!([]), "{found}");
    std::fs::create_dir_all(root.path().join("packages/client/src/vendor")).unwrap();
    std::fs::write(
        root.path().join("packages/client/src/vendor/shim.ts"),
        "export { other } from '@acme/other';\n",
    )
    .unwrap();
    files.push("packages/client/src/vendor/shim.ts".to_owned());
    std::fs::write(
        root.path().join("packages/client/src/index.ts"),
        "import { server } from '@acme/server';\nexport { other } from './vendor/shim';\nexport const client = server;\n",
    )
    .unwrap();
    let found = client(detected(root.path(), &files));
    let needs = found["needs"].as_array().unwrap();
    assert_eq!(needs.len(), 1, "{found}");
    assert!(
        needs[0]["message"].as_str().unwrap().starts_with("its sources import @acme/other,"),
        "{found}"
    );
    std::fs::write(
        root.path().join("packages/client/src/index.ts"),
        "import { server } from '@acme/server';\nexport const client = server;\n",
    )
    .unwrap();
    // A mapping whose targets aren't committed (the server's build output) leaves the server to be built, so it is no
    // reason to read the tests.
    let root_config = root.path().join("tsconfig.json");
    let text = std::fs::read_to_string(&root_config).unwrap();
    std::fs::write(&root_config, text.replace("./packages/server/src", "./packages/server/dist")).unwrap();
    let found = client(detected(root.path(), &files));
    assert_eq!(
        found["definition"]["inputs"]["tsconfig"], "packages/client/tsconfig.build.json",
        "{found}"
    );
    assert!(
        found["needs"][0]["message"]
            .as_str()
            .unwrap()
            .starts_with("its sources import @acme/server,"),
        "{found}"
    );
    std::fs::write(&root_config, text).unwrap();
    // A declared prepare step that builds the server meets the build tsconfig's need, which then excludes the tests.
    std::fs::create_dir_all(root.path().join(".github/projections")).unwrap();
    std::fs::write(
        root.path().join(".github/projections/environment.json"),
        r#"{"format": "projections.environment", "version": 0, "prepare": [{"id": "build", "run": ["npm", "run", "build"], "key": ["package-lock.json"]}]}"#,
    )
    .unwrap();
    let found = client(detected(root.path(), &files));
    assert_eq!(
        found["definition"]["inputs"]["tsconfig"], "packages/client/tsconfig.build.json",
        "{found}"
    );
    assert_eq!(found["needs"], json!([]), "{found}");
}

#[test]
fn the_nearest_tsconfig_above_an_entry_point_source_is_a_candidate() {
    // As vite's packages/vite: beside the manifest, a build-scripts tsconfig and a base one that selects everything but
    // can't resolve the package's import of itself; src/node/tsconfig.json, nearest the entry point, maps it.
    let (root, files) = repository(&[
        (
            "packages/vite/package.json",
            r#"{"name": "vite", "exports": {".": "./dist/node/index.js"}}"#,
        ),
        (
            "packages/vite/tsconfig.json",
            r#"{"extends": "./tsconfig.base.json", "include": ["rolldown.config.ts", "scripts"]}"#,
        ),
        (
            "packages/vite/tsconfig.base.json",
            r#"{"compilerOptions": {"rootDir": ".", "noEmit": true}}"#,
        ),
        (
            "packages/vite/src/node/tsconfig.json",
            r#"{"extends": "../../tsconfig.base.json", "include": ["./", "../module-runner"], "exclude": ["**/__tests__"],
                "compilerOptions": {"paths": {"vite/module-runner": ["../module-runner"]}}}"#,
        ),
        (
            "packages/vite/src/module-runner/tsconfig.json",
            r#"{"extends": "../../tsconfig.base.json", "include": ["./", "../node"], "exclude": ["../**/__tests__"]}"#,
        ),
        ("packages/vite/rolldown.config.ts", "export default {};\n"),
        ("packages/vite/scripts/release.ts", "export {};\n"),
        ("packages/vite/src/node/index.ts", "export { createServer } from './server';\n"),
        (
            "packages/vite/src/node/server.ts",
            "import { ModuleRunner } from 'vite/module-runner';\nexport const createServer = () => new ModuleRunner();\n",
        ),
        (
            "packages/vite/src/node/__tests__/server.spec.ts",
            "import { createServer } from '../server';\n",
        ),
        ("packages/vite/src/module-runner/index.ts", "export class ModuleRunner {}\n"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(
        found[0]["definition"]["inputs"],
        json!({"tsconfig": "packages/vite/src/node/tsconfig.json", "entrypoints": {".": "packages/vite/src/node/index.ts"}}),
        "{found:?}"
    );
    assert_eq!(found[0]["needs"], json!([]));
}

#[test]
fn any_tsconfig_file_suggests_the_extractor() {
    let descriptor = crate::extractors::catalog()["extractors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == EXTRACTOR)
        .unwrap()
        .clone();
    let detects: Vec<&str> = descriptor["detects"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    let matched = |file: &str| detects.iter().any(|pattern| super::super::glob(pattern).unwrap().is_match(file));
    assert!(matched("packages/a/tsconfig.build.json") && matched("tsconfig.lib.json") && matched("tsconfig.json"));
}

#[test]
fn a_larger_package_gets_longer() {
    // Within the extractor's default, a proposal leaves the timeout to it.
    assert_eq!(timeout(0), None);
    assert_eq!(timeout(600), None);
    assert_eq!(timeout(1234), Some(244_000));
    assert_eq!(timeout(5000), Some(300_000));
    let (root, files) = repository(&[
        ("package.json", r#"{"name": "app", "types": "./index.ts"}"#),
        ("tsconfig.json", "{}"),
        ("index.ts", ""),
    ]);
    assert!(proposals(root.path(), &files)[0]["definition"]["execution"]["timeoutMs"].is_null());
}

#[test]
fn a_package_whose_entry_point_only_says_it_is_a_module_is_not_proposed() {
    let (root, files) = repository(&[
        // Consumers import its files by deep paths; its index exports nothing.
        ("packages/deep/package.json", r#"{"name": "deep", "types": "./src/index.ts"}"#),
        ("packages/deep/tsconfig.json", "{}"),
        (
            "packages/deep/src/index.ts",
            "// Import the files under src directly.\nexport {};\n",
        ),
        ("packages/deep/src/button.ts", "export const button = 1;"),
        ("packages/sdk/package.json", r#"{"name": "sdk", "types": "./src/index.ts"}"#),
        ("packages/sdk/tsconfig.json", "{}"),
        ("packages/sdk/src/index.ts", "export {};\nexport const sdk = 1;\n"),
    ]);
    let ids: Vec<Value> = proposals(root.path(), &files)
        .iter()
        .map(|proposal| proposal["id"].clone())
        .collect();
    assert_eq!(ids, [json!("typescript-public-api-sdk")]);
    // Alone, it proposes nothing: not even the extractor's own proposal, which says no package declares an API.
    let deep: Vec<String> = files.iter().filter(|file| !file.contains("sdk")).cloned().collect();
    assert_eq!(proposals(root.path(), &deep), Vec::<Value>::new());
}

#[test]
fn a_placeholder_package_does_not_reserve_another_packages_id() {
    let (root, files) = repository(&[
        ("a/package.json", r#"{"name":"@a/foo","types":"./index.ts"}"#),
        ("a/tsconfig.json", "{}"),
        ("a/index.ts", "export {};"),
        ("b/package.json", r#"{"name":"@b/foo","types":"./index.ts"}"#),
        ("b/tsconfig.json", "{}"),
        ("b/index.ts", "export const foo = 1;"),
    ]);
    let authored = json!({
        "id":"typescript-public-api-foo",
        "extractor":EXTRACTOR,
        "inputs":{"tsconfig":"b/tsconfig.json","entrypoints":{".":"b/index.ts"}}
    });
    let found = candidates(
        root.path(),
        &descriptor(),
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[&authored],
        "**/tsconfig.json",
        2,
    );
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["id"], "typescript-public-api-foo");
    assert_eq!(found[0]["adopted"], "typescript-public-api-foo");
}

#[test]
fn non_module_javascript_exports_are_left_out_but_modules_are_kept() {
    let (root, files) = repository(&[
        (
            "package.json",
            r#"{"name":"svelte","exports":{".":{"types":"./index.d.ts"},"./internal":"./internal.js","./javascript":"./public.js"}}"#,
        ),
        (
            "tsconfig.json",
            r#"{"compilerOptions":{"allowJs":true},"include":["*.js","*.d.ts"]}"#,
        ),
        ("index.d.ts", "export declare const value: string;"),
        ("internal.js", "// private module\nthrow new Error(`imported module`);"),
        ("public.js", "export const value = 1;"),
    ]);
    let found = candidates(
        root.path(),
        &descriptor(),
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[],
        "**/tsconfig.json",
        1,
    );
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(
        found[0]["definition"]["inputs"]["entrypoints"],
        json!({".":"index.d.ts","./javascript":"public.js"})
    );
    assert_eq!(found[0]["needs"], json!([]));
}

#[test]
fn a_package_of_only_non_module_exports_is_listed_as_not_proposed() {
    let (root, files) = repository(&[
        ("package.json", r#"{"name":"private-script","exports":{".":"./index.js"}}"#),
        ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true}}"#),
        ("index.js", "throw new Error('not public');"),
    ]);
    let found = candidates(
        root.path(),
        &descriptor(),
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[],
        "**/tsconfig.json",
        1,
    );
    let (candidates, left) = super::super::not_proposed::split(found);
    assert!(candidates.is_empty());
    assert_eq!(left.len(), 1);
    assert_eq!(left[0]["projection"], "typescript-public-api-private-script");
    assert!(left[0]["reason"].as_str().unwrap().contains("no module syntax"));
}

#[test]
fn non_module_typescript_and_pattern_exports_are_not_proposed() {
    for (manifest, source, path) in [
        (
            r#"{"name":"sdk","exports":{".":"./index.ts"}}"#,
            "throw new Error('private');",
            "index.ts",
        ),
        (
            r#"{"name":"sdk","exports":{"./*":"./src/*.js"}}"#,
            "throw new Error('private');",
            "src/internal.js",
        ),
    ] {
        let (root, files) = repository(&[
            ("package.json", manifest),
            ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true}}"#),
            (path, source),
        ]);
        let found = candidates(
            root.path(),
            &descriptor(),
            &files,
            &files,
            &Committed::working_tree(root.path()),
            &[],
            "**/tsconfig.json",
            1,
        );
        let (candidates, left) = super::super::not_proposed::split(found);
        assert!(candidates.is_empty(), "{candidates:?}");
        assert_eq!(left.len(), 1, "{left:?}");
    }
}

#[test]
fn patterns_find_script_only_sources_through_rewrites_and_output_layouts() {
    for (target, options) in [
        ("./src/*.js", r#""include":["src","index.d.ts"]"#),
        (
            "./dist/*.js",
            r#""compilerOptions":{"rootDir":"src","outDir":"dist"},"include":["src","index.d.ts"]"#,
        ),
    ] {
        let manifest = format!(r#"{{"name":"sdk","exports":{{".":{{"types":"./index.d.ts"}},"./internal/*":"{target}"}}}}"#);
        let config = format!("{{{options}}}");
        let (root, files) = repository(&[
            ("package.json", &manifest),
            ("tsconfig.json", &config),
            ("index.d.ts", "export declare const value: string;"),
            ("src/one.ts", "throw new Error('private');"),
        ]);
        let found = proposals(root.path(), &files);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0]["needs"], json!([]));
        assert_eq!(found[0]["definition"]["inputs"]["entrypoints"], json!({".":"index.d.ts"}));
    }
}

#[test]
fn non_module_detection_preserves_declarations_and_compiler_forced_modules() {
    for (manifest, config, declarations) in [
        (
            r#"{"name":"sdk","exports":{".":"./index.js"}}"#,
            r#"{"compilerOptions":{"allowJs":true}}"#,
            true,
        ),
        (
            r#"{"name":"sdk","exports":{".":{"types":"./index.js","default":"./index.js"}}}"#,
            r#"{"compilerOptions":{"allowJs":true}}"#,
            false,
        ),
        (
            r#"{"name":"sdk","exports":{".":"./index.js"}}"#,
            r#"{"compilerOptions":{"allowJs":true,"moduleDetection":"force"}}"#,
            false,
        ),
        (
            r#"{"name":"sdk","exports":{".":"./index.js"}}"#,
            r#"{"compilerOptions":{"allowJs":true,"module":"NodeNext"}}"#,
            false,
        ),
        (
            r#"{"name":"sdk","exports":{".":"./index.js"},"typesVersions":{"*":{"*":["types/*"]}}}"#,
            r#"{"compilerOptions":{"allowJs":true}}"#,
            false,
        ),
    ] {
        let mut input = vec![
            ("package.json", manifest),
            ("tsconfig.json", config),
            ("index.js", "throw new Error('not public');"),
        ];
        if declarations {
            input.push(("index.d.ts", "export declare const value: string;"));
        }
        let (root, files) = repository(&input);
        let found = proposals(root.path(), &files);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_ne!(found[0][super::super::not_proposed::MARK], true);
    }
}

#[test]
fn explicitly_module_flavored_files_are_not_suppressed() {
    for extension in ["mjs", "cjs", "mts", "cts"] {
        let target = format!("index.{extension}");
        let manifest = format!(r#"{{"name":"sdk","exports":{{".":"./{target}"}}}}"#);
        let (root, files) = repository(&[
            ("package.json", &manifest),
            ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true,"module":"esnext"}}"#),
            (&target, "throw new Error('module');"),
        ]);
        let found = proposals(root.path(), &files);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_ne!(found[0][super::super::not_proposed::MARK], true);
    }
}

#[test]
fn an_oversized_entrypoint_is_kept_when_it_cannot_be_read_whole() {
    let source = format!(
        "throw new Error('private');{}",
        " ".repeat(crate::explore::constants::MAX_ENTRY_SOURCE_BYTES as usize)
    );
    let (root, files) = repository(&[
        ("package.json", r#"{"name":"sdk","exports":{".":"./index.js"}}"#),
        ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true}}"#),
        ("index.js", &source),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1);
    assert_ne!(found[0][super::super::not_proposed::MARK], true);
}

#[cfg(unix)]
#[test]
fn a_symlinked_entrypoint_is_kept_when_it_cannot_be_read_safely() {
    use std::os::unix::fs::symlink;

    let (root, files) = repository(&[
        ("package.json", r#"{"name":"sdk","exports":{".":"./index.js"}}"#),
        ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true}}"#),
        ("index.js", ""),
        ("target.js", "throw new Error('private');"),
    ]);
    std::fs::remove_file(root.path().join("index.js")).unwrap();
    symlink("target.js", root.path().join("index.js")).unwrap();
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1);
    assert_ne!(found[0][super::super::not_proposed::MARK], true);
}

#[test]
fn an_adopted_definition_with_explicit_entrypoints_is_not_suppressed() {
    let (root, files) = repository(&[
        ("package.json", r#"{"name":"sdk","exports":{".":"./index.js"}}"#),
        ("tsconfig.json", r#"{"compilerOptions":{"allowJs":true}}"#),
        ("index.js", "throw new Error('not public');"),
        ("api.ts", "export const api = 1;"),
    ]);
    let authored = json!({
        "id":"typescript-public-api-sdk",
        "extractor":EXTRACTOR,
        "inputs":{"tsconfig":"tsconfig.json","entrypoints":{".":"api.ts"}}
    });
    let found = candidates(
        root.path(),
        &descriptor(),
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[&authored],
        "**/tsconfig.json",
        1,
    );
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["adopted"], "typescript-public-api-sdk");
    assert_eq!(found[0]["needs"], json!([]));
}

#[test]
fn a_pattern_export_of_every_module_is_capped_and_never_spells_a_fixed_export_again() {
    // `./*` through a custom source condition, as a package exposing every module for its own bundler writes it.
    let manifest =
        r#"{"name": "@acme/board", "exports": {".": "./index.ts", "./*": {"board-source": "./*.ts", "types": "./dist/types/*.d.ts"}}}"#;
    let mut written: Vec<(String, String)> = vec![
        ("package.json".to_owned(), manifest.to_owned()),
        (
            "tsconfig.json".to_owned(),
            r#"{"compilerOptions": {"outDir": "dist/types"}}"#.to_owned(),
        ),
        ("index.ts".to_owned(), "export const board = 1;".to_owned()),
    ];
    let modules = |count: usize| -> Vec<(String, String)> {
        (0..count)
            .map(|index| {
                (
                    format!("actions/action{index}.ts"),
                    format!("export const action{index} = {index};"),
                )
            })
            .collect()
    };
    // A few modules: each is an entry point, and `./index`, which is `.` spelled again, isn't.
    written.extend(modules(3));
    let files: Vec<(&str, &str)> = written.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let (root, listed) = repository(&files);
    let found = proposals(root.path(), &listed);
    assert_eq!(found[0]["needs"], json!([]));
    let entrypoints = found[0]["definition"]["inputs"]["entrypoints"].as_object().unwrap();
    assert!(!entrypoints.contains_key("./index"), "{entrypoints:?}");
    assert_eq!(
        entrypoints.values().filter(|file| *file == "index.ts").count(),
        1,
        "{entrypoints:?}"
    );
    // Every one of many modules: the pattern's matches are left out for the person to name, and `.` is read.
    written.extend(modules(80));
    let files: Vec<(&str, &str)> = written.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let (root, listed) = repository(&files);
    let found = proposals(root.path(), &listed);
    assert_eq!(found[0]["definition"]["inputs"]["entrypoints"], json!({".": "index.ts"}));
    let needs = found[0]["needs"].as_array().unwrap();
    assert_eq!(needs.len(), 1, "{needs:?}");
    assert_eq!(needs[0]["kind"], "configuration");
    assert!(
        needs[0]["message"]
            .as_str()
            .unwrap()
            .contains("reaches 80 modules, more than the 64 entry points"),
        "{needs:?}"
    );
    let package = |manifest: &str, entry: &str, directories: &[&str], each: usize| {
        let mut written: Vec<(String, String)> = vec![
            ("package.json".to_owned(), manifest.to_owned()),
            ("tsconfig.json".to_owned(), "{}".to_owned()),
            ("index.ts".to_owned(), entry.to_owned()),
            ("cjs.ts".to_owned(), "export const board = 1;".to_owned()),
        ];
        for directory in directories {
            written.extend((0..each).map(|index| (format!("{directory}/m{index}.ts"), format!("export const m{index} = {index};"))));
        }
        let files: Vec<(&str, &str)> = written.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let (root, listed) = repository(&files);
        proposals(root.path(), &listed)
    };
    let messages = |found: &[Value]| -> Vec<String> {
        found[0]["needs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|need| need["message"].as_str().unwrap().to_owned())
            .collect()
    };
    // Conditions reaching different modules reach all of them together.
    let found = package(
        r#"{"name": "@acme/board", "exports": {".": "./index.ts", "./*": {"browser": "./browser/*.ts", "node": "./node/*.ts"}}}"#,
        "export const board = 1;",
        &["browser", "node"],
        40,
    );
    let needs = messages(&found);
    assert!(needs.len() == 1 && needs[0].contains("reaches 80 modules"), "{needs:?}");
    // A placeholder `.` beside a capped pattern is still a package with an API, which the need asks to name.
    let found = package(
        r#"{"name": "@acme/board", "exports": {".": "./index.ts", "./*": "./lib/*.ts"}}"#,
        "export {};",
        &["lib"],
        70,
    );
    assert!(messages(&found)[0].contains("reaches 70 modules"), "{found:?}");
    // Named entry points can't name an export with several sources either.
    let found = package(
        r#"{"name": "@acme/board", "exports": {".": {"import": "./index.ts", "require": "./cjs.ts"}, "./*": "./lib/*.ts"}}"#,
        "export const board = 1;",
        &["lib"],
        70,
    );
    let needs = messages(&found);
    assert!(needs.iter().any(|need| need.contains("has several sources")), "{needs:?}");
}

#[test]
fn importing_an_unbuilt_package_of_the_repository_needs_a_build() {
    let core = r#"{"name": "@acme/core", "exports": {".": {"types": "./dist/index.d.ts", "default": "./dist/index.js"}}}"#;
    let (root, files) = repository(&[
        ("packages/core/package.json", core),
        (
            "packages/core/tsconfig.json",
            r#"{"compilerOptions": {"outDir": "dist"}, "include": ["src"]}"#,
        ),
        ("packages/core/src/index.ts", "export const core = 1;"),
        (
            "packages/sdk/package.json",
            r#"{"name": "@acme/sdk", "types": "./src/index.ts", "dependencies": {"@acme/core": "workspace:*", "@acme/ui": "workspace:*"}}"#,
        ),
        ("packages/sdk/tsconfig.json", "{}"),
        (
            "packages/sdk/src/index.ts",
            "import {core} from '@acme/core';\nexport const sdk = core;\n",
        ),
        // Depended on, unbuilt, but never imported.
        ("packages/ui/package.json", r#"{"name": "@acme/ui", "types": "./dist/index.d.ts"}"#),
        ("packages/ui/tsconfig.json", "{}"),
    ]);
    let sdk = |found: Vec<Value>| {
        found
            .into_iter()
            .find(|proposal| proposal["id"] == "typescript-public-api-sdk")
            .unwrap()
    };
    let needs = sdk(proposals(root.path(), &files))["needs"].clone();
    assert_eq!(
        needs,
        json!([{"kind": "build", "message": concat!(
            "its sources import @acme/core, a package of this repository whose entry point isn't committed ",
            "(packages/core/dist/index.d.ts is build output): every revision a sweep or comparison reads needs ",
            "packages/core built first, so declare a prepare step that builds it in .github/projections/environment.json, ",
            "which runs in each revision's workspace (with --trust), or map @acme/core to its sources with ",
            "compilerOptions.paths in packages/sdk/tsconfig.json"
        )}])
    );
    // A mapping of its subpaths doesn't resolve the package itself.
    std::fs::write(
        root.path().join("packages/sdk/tsconfig.json"),
        r#"{"compilerOptions": {"paths": {"@acme/core/*": ["../core/src/*"]}}}"#,
    )
    .unwrap();
    assert_eq!(sdk(proposals(root.path(), &files))["needs"][0]["kind"], "build");
    // Referencing its project, or mapping it to its sources, it needs nothing.
    std::fs::write(
        root.path().join("packages/sdk/tsconfig.json"),
        r#"{"references": [{"path": "../core"}]}"#,
    )
    .unwrap();
    assert_eq!(sdk(proposals(root.path(), &files))["needs"], json!([]));
    std::fs::write(
        root.path().join("packages/sdk/tsconfig.json"),
        r#"{"compilerOptions": {"paths": {"@acme/*": ["../*/src"]}}}"#,
    )
    .unwrap();
    assert_eq!(sdk(proposals(root.path(), &files))["needs"], json!([]));
    std::fs::write(root.path().join("packages/sdk/tsconfig.json"), "{}").unwrap();
    // Built in the working tree alone, it is still missing at every other revision.
    std::fs::create_dir_all(root.path().join("packages/core/dist")).unwrap();
    std::fs::write(root.path().join("packages/core/dist/index.d.ts"), "export declare const core = 1;").unwrap();
    let needs = sdk(proposals(root.path(), &files))["needs"].clone();
    assert_eq!(needs[0]["kind"], "build");
    let message = needs[0]["message"].as_str().unwrap();
    assert!(
        message.contains("(packages/core/dist/index.d.ts is build output, built only in this working tree)"),
        "{message}"
    );
    // A declared prepare step that builds it builds it in each revision's workspace; one that builds something
    // else, or only another package, doesn't.
    std::fs::create_dir_all(root.path().join(".github/projections")).unwrap();
    let environment = |steps: &str| {
        std::fs::write(
            root.path().join(".github/projections/environment.json"),
            format!(r#"{{"format": "projections.environment", "version": 0, "prepare": [{steps}]}}"#),
        )
        .unwrap();
    };
    for (steps, met) in [
        (
            r#"{"id": "build", "run": ["npm", "run", "build"], "key": ["package-lock.json"]}"#,
            true,
        ),
        (
            r#"{"id": "core", "run": ["npx", "tsc", "-b"], "key": ["packages/core/**"], "directory": "packages/core"}"#,
            true,
        ),
        (
            r#"{"id": "filtered", "run": ["pnpm", "--filter", "@acme/core", "build"], "key": ["pnpm-lock.yaml"]}"#,
            true,
        ),
        (
            r#"{"id": "all", "run": ["pnpm", "-r", "--filter=./packages/*", "build"], "key": ["pnpm-lock.yaml"]}"#,
            true,
        ),
        (r#"{"id": "install", "run": ["npm", "ci"], "key": ["package-lock.json"]}"#, false),
        (
            r#"{"id": "other", "run": ["pnpm", "--filter", "@acme/ui", "build"], "key": ["pnpm-lock.yaml"]}"#,
            false,
        ),
        (
            r#"{"id": "elsewhere", "run": ["npm", "run", "build"], "key": ["package-lock.json"], "directory": "packages/ui"}"#,
            false,
        ),
    ] {
        environment(steps);
        let needs = sdk(proposals(root.path(), &files))["needs"].clone();
        assert_eq!(needs.as_array().unwrap().is_empty(), met, "{steps}: {needs}");
    }
    std::fs::remove_file(root.path().join(".github/projections/environment.json")).unwrap();
    // Committed, every revision has it, even when explore leaves it out of discovery as generated.
    let mut committed = files.clone();
    committed.push("packages/core/dist/index.d.ts".to_owned());
    assert_eq!(sdk(proposals(root.path(), &committed))["needs"], json!([]));
    let (generated, _) = packages(
        root.path(),
        &descriptor(),
        &files,
        &committed,
        &Committed::working_tree(root.path()),
        &[],
    );
    assert_eq!(sdk(generated.into_iter().map(|item| item.proposal).collect())["needs"], json!([]));
}

#[test]
fn a_tsconfig_types_entry_reaching_an_unbuilt_package_of_the_repository_needs_a_build() {
    // The trial's repro (strapi): a private test-utilities package, which another depends on, whose tsconfig includes
    // the globals of a package of the repository that only its build output declares.
    let (root, files) = repository(&[
        (
            "packages/types/package.json",
            r#"{"name": "@acme/types", "exports": {".": {"types": "./dist/index.d.ts", "source": "./src/index.ts"}, "./globals": {"types": "./dist/globals.d.ts", "source": "./src/globals.ts"}}}"#,
        ),
        ("packages/types/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/types/src/index.ts", "export type Id = string;"),
        (
            "packages/types/src/globals.ts",
            "declare global { var strapi: unknown }\nexport {};",
        ),
        (
            "packages/test-utils/package.json",
            r#"{"name": "@acme/test-utils", "private": true, "exports": {".": {"types": "./dist/index.d.ts", "source": "./src/index.ts"}}, "devDependencies": {"@acme/types": "workspace:*", "@types/fixture-node": "workspace:*"}}"#,
        ),
        (
            "packages/test-utils/tsconfig.json",
            r#"{"include": ["src"], "compilerOptions": {"types": ["vite/client", "@acme/types/globals"]}}"#,
        ),
        ("packages/test-utils/src/index.ts", "export const render = 1;"),
        (
            "packages/fixture-node/package.json",
            r#"{"name": "@types/fixture-node", "types": "./dist/index.d.ts"}"#,
        ),
        (
            "packages/app/package.json",
            r#"{"name": "@acme/app", "types": "./src/index.ts", "devDependencies": {"@acme/test-utils": "workspace:*"}}"#,
        ),
        ("packages/app/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/app/src/index.ts", "export const app = 1;"),
    ]);
    let tsconfig = root.path().join("packages/test-utils/tsconfig.json");
    let needs = |files: &[String]| {
        proposals(root.path(), files)
            .into_iter()
            .find(|proposal| proposal["id"] == "typescript-public-api-test-utils")
            .unwrap()["needs"]
            .clone()
    };
    assert_eq!(
        needs(&files),
        json!([{"kind": "build", "message": concat!(
            "compilerOptions.types in packages/test-utils/tsconfig.json names @acme/types/globals, of @acme/types, a package ",
            "of this repository whose type definitions aren't committed (packages/types/dist/globals.d.ts is build output): ",
            "every revision a sweep or comparison reads needs packages/types built first, so declare a prepare step that ",
            "builds it in .github/projections/environment.json, which runs in each revision's workspace (with --trust); ",
            "compilerOptions.paths doesn't map a types entry"
        )}])
    );
    // Needing a build, it keeps its own proposal, so the packages that don't still extract together.
    let found = candidates(
        root.path(),
        &descriptor(),
        &files,
        &files,
        &Committed::working_tree(root.path()),
        &[],
        "**/package.json",
        1,
    );
    let grouped = found.iter().find(|proposal| proposal["id"] == EXTRACTOR).unwrap();
    assert!(!grouped["definition"]["inputs"].to_string().contains("test-utils"), "{grouped}");
    // The compiler never maps a types entry through compilerOptions.paths.
    std::fs::write(
        &tsconfig,
        r#"{"include": ["src"], "compilerOptions": {"types": ["@acme/types/globals"], "paths": {"@acme/types/*": ["../types/src/*"]}}}"#,
    )
    .unwrap();
    assert_eq!(needs(&files)[0]["kind"], "build");
    // An entry is looked up as its @types package first.
    std::fs::write(&tsconfig, r#"{"include": ["src"], "compilerOptions": {"types": ["fixture-node"]}}"#).unwrap();
    let message = needs(&files)[0]["message"].as_str().unwrap().to_owned();
    assert!(
        message.contains("names fixture-node, of @types/fixture-node, a package of this repository whose type definitions aren't committed (packages/fixture-node/dist/index.d.ts is build output)"),
        "{message}"
    );
    // Inherited from a base in the repository, it is named where it is set.
    std::fs::write(
        root.path().join("packages/test-utils/tsconfig.base.json"),
        r#"{"compilerOptions": {"types": ["@acme/types/globals"]}}"#,
    )
    .unwrap();
    std::fs::write(&tsconfig, r#"{"extends": "./tsconfig.base.json", "include": ["src"]}"#).unwrap();
    let mut based = files.clone();
    based.push("packages/test-utils/tsconfig.base.json".to_owned());
    let message = needs(&based)[0]["message"].as_str().unwrap().to_owned();
    assert!(
        message.starts_with("compilerOptions.types in packages/test-utils/tsconfig.base.json names"),
        "{message}"
    );
    // Under typeRoots, an entry is looked up only there: where the package declares an entry point its build makes,
    // or in a committed directory.
    let roots = |roots: &str, types: &str| {
        std::fs::write(
            &tsconfig,
            format!(r#"{{"include": ["src"], "compilerOptions": {{"typeRoots": {roots}, "types": {types}}}}}"#),
        )
        .unwrap();
    };
    let globals = "names globals, of @acme/types, a package of this repository whose type definitions aren't committed (packages/types/dist/globals.d.ts is build output)";
    roots(r#"["../types/dist"]"#, r#"["globals"]"#);
    let message = needs(&files)[0]["message"].as_str().unwrap().to_owned();
    assert!(message.contains(globals), "{message}");
    roots(r#"["./types", "../types/dist"]"#, r#"["globals"]"#);
    let mut rooted = files.clone();
    rooted.push("packages/test-utils/types/globals/index.d.ts".to_owned());
    assert_eq!(needs(&rooted), json!([]));
    // An installed root where a package the repository doesn't have is installed ends the lookup, as the compiler's does,
    // and a package's build makes only the entry points it declares: neither blames it for `node`.
    std::fs::create_dir_all(root.path().join("packages/test-utils/node_modules/@types/node")).unwrap();
    roots(r#"["./node_modules/@types", "../types/dist"]"#, r#"["node"]"#);
    assert_eq!(needs(&files), json!([]));
    roots(r#"["../types/dist"]"#, r#"["node"]"#);
    assert_eq!(needs(&files), json!([]));
    roots(r#"["./node_modules/@types", "../types/dist"]"#, r#"["node", "globals"]"#);
    let message = needs(&files)[0]["message"].as_str().unwrap().to_owned();
    assert!(message.contains(globals), "{message}");
    // A package directory under a type root resolves as its manifest says, though the manifest is committed.
    std::fs::write(
        &tsconfig,
        r#"{"include": ["src"], "compilerOptions": {"typeRoots": [".."], "types": ["types"]}}"#,
    )
    .unwrap();
    let message = needs(&files)[0]["message"].as_str().unwrap().to_owned();
    assert!(message.contains("(packages/types/dist/index.d.ts is build output)"), "{message}");
    // Without the entry, or with its declarations committed, it needs nothing.
    std::fs::write(&tsconfig, r#"{"include": ["src"], "compilerOptions": {"types": ["vite/client"]}}"#).unwrap();
    assert_eq!(needs(&files), json!([]));
    std::fs::write(
        &tsconfig,
        r#"{"include": ["src"], "compilerOptions": {"types": ["@acme/types/globals"]}}"#,
    )
    .unwrap();
    let mut committed = files.clone();
    committed.push("packages/types/dist/globals.d.ts".to_owned());
    assert_eq!(needs(&committed), json!([]));
}

#[test]
fn what_a_failed_extraction_couldnt_find_is_build_output_by_the_same_rule() {
    use builds::Missing;
    let (root, files) = repository(&[
        (
            "packages/core/package.json",
            r#"{"name": "@acme/core", "exports": {".": {"types": "./dist/index.d.ts", "source": "./src/index.ts", "default": "./dist/index.js"}}}"#,
        ),
        ("packages/core/src/index.ts", "export const core = 1;"),
        // Its types committed, only what Node loads is built.
        (
            "packages/typed/package.json",
            r#"{"name": "@acme/typed", "exports": {".": {"types": "./types/index.d.ts", "default": "./dist/index.js"}}}"#,
        ),
        ("packages/typed/types/index.d.ts", "export declare const typed: 1;"),
        // A type package the compiler looks `fixture-node` up as.
        (
            "packages/fixture-node/package.json",
            r#"{"name": "@types/fixture-node", "types": "./dist/index.d.ts"}"#,
        ),
    ]);
    let note =
        |files: &[String], missing: &[Missing<'_>]| builds::unbuilt_output(root.path(), files, missing).map(|unbuilt| unbuilt.note());
    let built = |file: &str, name: &str, directory: &str| {
        format!(
            "{file} is build output of {name}, a package of this repository, and isn't built here: no install makes it, so declare a prepare step that builds {directory} in .github/projections/environment.json, which runs in each revision's workspace (with --trust)."
        )
    };
    let core = |file: &str| Some(built(file, "@acme/core", "packages/core"));
    assert_eq!(
        note(&files, &[Missing::Module("@acme/core")]),
        core("packages/core/dist/index.d.ts")
    );
    assert_eq!(
        note(
            &files,
            &[Missing::Module("vitest"), Missing::File("node_modules/@acme/core/dist/index.js")]
        ),
        core("packages/core/dist")
    );
    assert_eq!(
        note(&files, &[Missing::TypesEntry("fixture-node")]),
        Some(built(
            "packages/fixture-node/dist/index.d.ts",
            "@types/fixture-node",
            "packages/fixture-node"
        ))
    );
    assert_eq!(
        note(&files, &[Missing::File("packages/typed/dist/index.js")]),
        Some(built("packages/typed/dist", "@acme/typed", "packages/typed"))
    );
    // A source that isn't there, or a package the repository doesn't have, is no build's output.
    assert_eq!(note(&files, &[Missing::File("packages/core/src/gone.ts")]), None);
    assert_eq!(note(&files, &[Missing::TypesEntry("vitest/globals")]), None);
    // Its declarations built, it was there to find; what Node loads still isn't.
    std::fs::create_dir_all(root.path().join("packages/core/dist")).unwrap();
    std::fs::write(root.path().join("packages/core/dist/index.d.ts"), "export declare const core = 1;").unwrap();
    assert_eq!(note(&files, &[Missing::Module("@acme/core")]), None);
    assert_eq!(
        note(&files, &[Missing::File("packages/core/dist/index.js")]),
        core("packages/core/dist")
    );
    // A manifest reached through a linked directory is never read: it may lead outside the checkout.
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(
            outside.path().join("package.json"),
            r#"{"name": "@acme/outside", "types": "./dist/index.d.ts"}"#,
        )
        .unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("linked")).unwrap();
        let mut linked = files.clone();
        linked.push("linked/package.json".to_owned());
        assert_eq!(note(&linked, &[Missing::Module("@acme/outside")]), None);
    }
}

#[test]
fn only_real_imports_of_unbuilt_subpaths_need_a_build() {
    let (root, files) = repository(&[
        (
            "packages/feat/package.json",
            r#"{"name": "@acme/feat", "exports": {"./*": "./dist/*.js"}}"#,
        ),
        ("packages/feat/src/button.ts", "export const button = 1;"),
        (
            "packages/core/package.json",
            r#"{"name": "@acme/core", "types": "./dist/index.d.ts"}"#,
        ),
        (
            "packages/sdk/package.json",
            r#"{"name": "@acme/sdk", "types": "./src/index.ts", "dependencies": {"@acme/core": "1", "@acme/feat": "1"}}"#,
        ),
        ("packages/sdk/tsconfig.json", "{}"),
        // Its name in a string or a comment is no import of it.
        (
            "packages/sdk/src/index.ts",
            "// from '@acme/core'\nexport const core = '@acme/core';\nexport {button} from '@acme/feat/button';\n",
        ),
    ]);
    let found = proposals(root.path(), &files);
    let sdk = found.iter().find(|proposal| proposal["id"] == "typescript-public-api-sdk").unwrap();
    let messages: Vec<&str> = sdk["needs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|need| need["message"].as_str().unwrap())
        .collect();
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert!(
        messages[0].starts_with(
            "its sources import @acme/feat, a package of this repository whose entry point isn't committed (packages/feat/dist/button.js is build output)"
        ),
        "{messages:?}"
    );
}

#[test]
fn the_install_hint_names_the_repository_package_manager() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path();
    std::fs::create_dir_all(project.join("packages/sdk")).unwrap();
    assert_eq!(install_command(project, "packages/sdk"), "npm install");
    std::fs::write(project.join("package.json"), r#"{"packageManager": "pnpm@9.0.0"}"#).unwrap();
    assert_eq!(install_command(project, "packages/sdk"), "pnpm install");
    // A lockfile outranks the field, and the nearest one wins.
    std::fs::write(project.join("bun.lock"), "{}").unwrap();
    assert_eq!(install_command(project, "packages/sdk"), "bun install");
    std::fs::write(project.join("packages/sdk/package-lock.json"), "{}").unwrap();
    assert_eq!(install_command(project, "packages/sdk"), "npm ci");
    assert_eq!(install_command(project, ""), "bun install");
}

#[test]
fn a_workspace_member_installs_with_its_workspace_root_package_manager() {
    // A Yarn workspace, one of whose members still has a bun.lockb from before it joined.
    let root = tempfile::tempdir().unwrap();
    let project = root.path();
    for member in ["packages/embeds/embed-core", "packages/embeds/embed-react", "tools/script"] {
        std::fs::create_dir_all(project.join(member)).unwrap();
    }
    std::fs::write(
        project.join("package.json"),
        r#"{"packageManager": "yarn@4.12.0", "workspaces": ["packages/*", "packages/embeds/*", "!packages/embeds/legacy"]}"#,
    )
    .unwrap();
    std::fs::write(project.join("packages/embeds/embed-core/bun.lockb"), "").unwrap();
    assert_eq!(install_command(project, "packages/embeds/embed-core"), "yarn install");
    assert_eq!(install_command(project, "packages/embeds/embed-react"), "yarn install");
    // The root's lockfile, when it has one, as for any member.
    std::fs::write(project.join("yarn.lock"), "").unwrap();
    assert_eq!(install_command(project, "packages/embeds/embed-core"), "yarn install");
    // Outside the workspaces (or excluded from them), a project's own lockfile still decides.
    std::fs::write(project.join("tools/script/bun.lockb"), "").unwrap();
    assert_eq!(install_command(project, "tools/script"), "bun install");
    std::fs::create_dir_all(project.join("packages/embeds/legacy")).unwrap();
    std::fs::write(project.join("packages/embeds/legacy/bun.lockb"), "").unwrap();
    assert_eq!(install_command(project, "packages/embeds/legacy"), "bun install");
    // pnpm lists them in pnpm-workspace.yaml.
    let pnpm = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(pnpm.path().join("apps/web")).unwrap();
    std::fs::write(pnpm.path().join("pnpm-workspace.yaml"), "packages:\n  - 'apps/*' # applications\n").unwrap();
    std::fs::write(pnpm.path().join("pnpm-lock.yaml"), "").unwrap();
    std::fs::write(pnpm.path().join("apps/web/package-lock.json"), "{}").unwrap();
    assert_eq!(install_command(pnpm.path(), "apps/web"), "pnpm install");
    std::fs::write(pnpm.path().join("pnpm-workspace.yaml"), "packages: ['apps/*']\n").unwrap();
    assert_eq!(install_command(pnpm.path(), "apps/web"), "pnpm install");
    // An npm workspace that says so with packageManager alone; braces and classes in its patterns.
    let npm = tempfile::tempdir().unwrap();
    for member in ["packages/core", "tools/a1"] {
        std::fs::create_dir_all(npm.path().join(member)).unwrap();
        std::fs::write(npm.path().join(member).join("bun.lockb"), "").unwrap();
    }
    std::fs::write(
        npm.path().join("package.json"),
        r#"{"packageManager": "npm@10.9.0", "workspaces": ["packages/{core,ui}", "tools/[ab]*"]}"#,
    )
    .unwrap();
    assert_eq!(install_command(npm.path(), "packages/core"), "npm install");
    assert_eq!(install_command(npm.path(), "tools/a1"), "npm install");
    // `**/` may stand for no directory; a workspace nested in a repository with another lockfile above answers alone.
    let nested = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(nested.path().join("tools/sdk/packages/sdk")).unwrap();
    std::fs::write(nested.path().join("package-lock.json"), "{}").unwrap();
    std::fs::write(
        nested.path().join("tools/sdk/package.json"),
        r#"{"packageManager": "yarn@4.12.0", "workspaces": ["packages/**/sdk"]}"#,
    )
    .unwrap();
    std::fs::write(nested.path().join("tools/sdk/packages/sdk/bun.lockb"), "").unwrap();
    assert_eq!(install_command(nested.path(), "tools/sdk/packages/sdk"), "yarn install");
}

#[test]
fn a_package_exporting_no_code_needs_its_entry_points_rather_than_an_empty_map() {
    let (root, files) = repository(&[
        (
            "css/package.json",
            r#"{"name": "css", "exports": {"./package.json": "./package.json", "./theme.css": "./dist/theme.css"}}"#,
        ),
        ("css/tsconfig.json", r#"{"include": ["src"]}"#),
        ("css/src/index.ts", "export const theme = 1;"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["definition"]["inputs"], json!({"tsconfig": "css/tsconfig.json"}));
    assert_eq!(found[0]["needs"][0]["kind"], "configuration");
    let message = &found[0]["needs"][0]["message"];
    assert!(
        message
            .as_str()
            .unwrap()
            .starts_with("its package.json exports no code, only data or styles"),
        "{message}"
    );
}

#[test]
fn a_sample_named_after_a_package_never_stands_for_it() {
    let (root, files) = repository(&[
        ("packages/core/package.json", r#"{"name": "@a/core", "types": "./dist/index.d.ts"}"#),
        ("packages/core/src/index.ts", "export const core = 1;"),
        (
            "packages/sdk/package.json",
            r#"{"name": "@a/sdk", "types": "./src/index.ts", "dependencies": {"@a/core": "workspace:*"}}"#,
        ),
        ("packages/sdk/tsconfig.json", "{}"),
        ("packages/sdk/src/index.ts", "export {core} from '@a/core';\n"),
        // Samples, examples and fixtures named after it.
        ("sample/10-core/package.json", r#"{"name": "@a/core", "types": "./main.d.ts"}"#),
        ("examples/core/package.json", r#"{"name": "@a/core", "types": "./ex.d.ts"}"#),
        ("test/fixtures/core/package.json", r#"{"name": "@a/core", "types": "./fx.d.ts"}"#),
    ]);
    let found = proposals(root.path(), &files);
    let sdk = found.iter().find(|p| p["id"] == "typescript-public-api-sdk").unwrap();
    let message = sdk["needs"][0]["message"].as_str().unwrap();
    assert!(
        message.contains("(packages/core/dist/index.d.ts is build output)") && message.contains("needs packages/core built first"),
        "{message}"
    );
}

#[test]
fn a_pattern_export_reaches_a_directory_detection_skips_by_name() {
    // Detection leaves out `fixtures` directories, but this package's export names one.
    let (root, tracked) = repository(&[
        (
            "testing/package.json",
            r#"{"name": "testing", "exports": {"./lib/*": "./src/lib/*", "./lib/fixtures/*": "./src/lib/fixtures/*"}}"#,
        ),
        ("testing/tsconfig.json", r#"{"include": ["."]}"#),
        ("testing/src/lib/types.ts", "export type T = number;"),
        ("testing/src/lib/fixtures/fixtures.ts", "export const fixture = 1;"),
    ]);
    let files: Vec<String> = tracked.iter().filter(|file| !crate::explore::ignored(file)).cloned().collect();
    assert!(files.len() < tracked.len());
    let (proposed, _) = packages(
        root.path(),
        &descriptor(),
        &files,
        &tracked,
        &Committed::working_tree(root.path()),
        &[],
    );
    assert_eq!(proposed.len(), 1);
    assert_eq!(proposed[0].proposal["needs"], json!([]), "{:?}", proposed[0].proposal);
}

#[test]
fn only_files_skipped_for_their_directory_name_are_read_back_for_a_pattern() {
    // A template's manifest under a skipped directory, beside the sources an export names below it.
    let (root, tracked) = repository(&[
        (
            "p/package.json",
            r#"{"name": "p", "exports": {"./*": "./src/*", "./t/*": "./fixtures/template/src/*"}}"#,
        ),
        ("p/tsconfig.json", r#"{"include": ["."]}"#),
        ("p/src/a.ts", "export const a = 1;"),
        ("p/src/fixtures/b.ts", "export const b = 1;"),
        ("p/fixtures/template/package.json", r#"{"name": "{{ name }}"}"#),
        ("p/fixtures/template/src/c.ts", "export const c = 1;"),
    ]);
    let skipped = crate::explore::templates::without(
        &crate::project::directory(root.path()),
        tracked.iter().filter(|file| crate::explore::ignored(file)).cloned().collect(),
    );
    let export = |target: &str| entries::Export {
        subpath: "./*".to_owned(),
        conditions: Vec::new(),
        targets: vec![target.to_owned()],
    };
    assert_eq!(super::exposed_by_patterns(&[export("p/src/*")], &skipped), ["p/src/fixtures/b.ts"]);
    assert!(super::exposed_by_patterns(&[export("p/fixtures/template/src/*")], &skipped).is_empty());
}

#[test]
fn a_subpath_its_declaration_bundle_declares_no_module_for_is_left_out() {
    // A bundle of ambient module declarations, as dts-buddy writes, that every subpath's types name.
    let (root, files) = repository(&[
        (
            "kit/package.json",
            r#"{"name": "kit", "exports": {
                ".": {"types": "./types/index.d.ts", "import": "./src/index.js"},
                "./node": {"types": "./types/index.d.ts", "import": "./src/node.js"},
                "./internal": {"types": "./types/index.d.ts", "import": "./src/internal.js"},
                "./internal/types": {"types": "./src/internal/types.d.ts"}}}"#,
        ),
        ("kit/tsconfig.json", r#"{"include": ["src"]}"#),
        (
            "kit/types/index.d.ts",
            // A global namespace after the modules, whose members are exported within it, as SvelteKit's `App` is.
            "/// <reference types=\"svelte\" />\ndeclare module 'kit' {\n  export const kit: number;\n}\n\ndeclare module 'kit/node' {\n  export const node: number;\n}\n\ndeclare namespace App {\n  export interface Locals {}\n}\n\n//# sourceMappingURL=index.d.ts.map\n",
        ),
        ("kit/src/index.js", "export const kit = 1;"),
        ("kit/src/node.js", "export const node = 1;"),
        ("kit/src/internal.js", "export const internal = 1;"),
        ("kit/src/internal/types.d.ts", "export type Internal = number;"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0]["needs"], json!([]), "{found:?}");
    assert_eq!(
        found[0]["definition"]["inputs"]["entrypoints"],
        json!({".": "kit/types/index.d.ts", "./node": "kit/types/index.d.ts", "./internal/types": "kit/src/internal/types.d.ts"})
    );
}

#[test]
fn a_bundle_its_tsconfig_includes_still_names_the_subpaths_it_declares() {
    // Without entry points, the extractor would read the left-out subpath from the manifest again.
    let (root, files) = repository(&[
        (
            "kit/package.json",
            r#"{"name": "kit", "exports": {".": {"types": "./index.d.ts"}, "./internal": {"types": "./index.d.ts"}}}"#,
        ),
        ("kit/tsconfig.json", r#"{"include": ["index.d.ts"]}"#),
        ("kit/index.d.ts", "declare module 'kit' {\n  export const kit: number;\n}\n"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"],
        json!({"tsconfig": "kit/tsconfig.json", "entrypoints": {".": "kit/index.d.ts"}})
    );
    // A declaration file that exports its own API and augments a module is no bundle: its subpaths stay.
    let (root, files) = repository(&[
        (
            "kit/package.json",
            r#"{"name": "kit", "exports": {".": {"types": "./index.d.ts"}, "./internal": {"types": "./index.d.ts"}}}"#,
        ),
        ("kit/tsconfig.json", r#"{"include": ["index.d.ts"]}"#),
        (
            "kit/index.d.ts",
            "declare module 'other';\n  export declare const kit: number;\ndeclare module 'kit' {\n  interface Extra {}\n}\n",
        ),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(
        found[0]["definition"]["inputs"],
        json!({"tsconfig": "kit/tsconfig.json"}),
        "{found:?}"
    );
}

#[test]
fn a_pattern_export_reaches_committed_declarations_as_typescript_resolves_them() {
    // `./types/*` maps to the declarations as written, which the package's sources import through `#types/*`.
    let (root, files) = repository(&[
        (
            "packages/x/package.json",
            r##"{"name": "x", "exports": {".": "./src/index.ts", "./types/*": {"types": "./types/*"}}, "imports": {"#types/*": "./types/*.d.ts"}}"##,
        ),
        ("packages/x/tsconfig.json", r#"{"include": ["src"]}"#),
        (
            "packages/x/src/index.ts",
            "import type {Payload} from '#types/payload';\nexport type {Payload};\n",
        ),
        ("packages/x/types/payload.d.ts", "export interface Payload {\n  kind: string;\n}\n"),
    ]);
    let found = proposals(root.path(), &files);
    assert_eq!(found[0]["needs"], json!([]), "{found:?}");
    assert_eq!(
        found[0]["definition"]["inputs"]["entrypoints"],
        json!({".": "packages/x/src/index.ts", "./types/*": "packages/x/types/*"})
    );
}

#[test]
fn an_adopted_definition_needs_what_its_own_inputs_need_not_what_the_exports_do() {
    let (root, files) = repository(&[
        (
            "packages/x/package.json",
            r#"{"name": "x", "exports": {".": "./src/index.ts", "./module-runner": "./dist/node/module-runner.js"}}"#,
        ),
        ("packages/x/tsconfig.json", r#"{"include": ["src"]}"#),
        ("packages/x/src/index.ts", "export const x = 1;\n"),
        ("packages/x/src/runner/index.ts", "export const runner = 1;\n"),
        ("packages/x/types/payload.d.ts", "export interface Payload {\n  kind: string;\n}\n"),
    ]);
    let proposed = |authored: &[&Value]| {
        let (found, _) = packages(
            root.path(),
            &descriptor(),
            &files,
            &files,
            &Committed::working_tree(root.path()),
            authored,
        );
        found.into_iter().next().unwrap().proposal
    };
    // Proposed, the export's entry point isn't committed.
    let proposal = proposed(&[]);
    assert!(
        proposal["needs"][0]["message"]
            .as_str()
            .unwrap()
            .contains("dist/node/module-runner.js isn't committed"),
        "{proposal}"
    );
    // Adopted with its own entry points, which the extractor reads instead of the exports, it needs nothing.
    let adopted = |entrypoints: Value| {
        json!({"id": "typescript-public-api-x", "extractor": EXTRACTOR,
            "inputs": {"tsconfig": "packages/x/tsconfig.json", "entrypoints": entrypoints}})
    };
    let own = adopted(json!({
        ".": "packages/x/src/index.ts",
        "./module-runner": "packages/x/src/runner/index.ts",
        "./types/*": "packages/x/types/*",
    }));
    let proposal = proposed(&[&own]);
    assert_eq!(proposal["adopted"], "typescript-public-api-x");
    assert_eq!(proposal["needs"], json!([]), "{proposal}");
    // What its own entry points name must be committed.
    let own = adopted(json!({".": "packages/x/dist/index.js", "./types/*": "packages/x/missing/*"}));
    let messages: Vec<String> = proposed(&[&own])["needs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|need| need["message"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(messages.len(), 2, "{messages:?}");
    assert!(
        messages[0].contains("names packages/x/dist/index.js, which isn't committed"),
        "{messages:?}"
    );
    assert!(
        messages[1].contains("pattern packages/x/missing/* matches no committed module"),
        "{messages:?}"
    );
}
