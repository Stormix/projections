//! `go-request-flows` proposals: one per Go module that serves HTTP, the root module's with no `inputs.module` and
//! each module below it with its directory. A module serves HTTP when one of the Go sources its build reads (tests,
//! `vendor/`, `testdata/` and nested modules aside) imports a router library or registers a net/http handler, read
//! as text by the extractor's own [`projections_extractor_catalog::serves_go_http`], so detection reads each source
//! at most once and stops at the module's first match.

use serde_json::{Value, json};
use std::path::Path;

use super::super::{candidate, slug};
use super::packages::source;

pub(in crate::explore) const EXTRACTOR: &str = "go-request-flows";

/// The proposals for the detected `go.mod` files `matched` (pattern, file) of the project at `root`, whose `files`
/// hold its Go sources; `None` for another extractor.
pub(in crate::explore) fn candidates(
    root: &Path,
    descriptor: &Value,
    matched: &[(&str, &String)],
    files: &[String],
    authored: &[&Value],
) -> Option<Vec<Value>> {
    if descriptor["id"] != EXTRACTOR {
        return None;
    }
    let project = crate::project::directory(root);
    let modules: Vec<&str> = matched
        .iter()
        .filter_map(|(_, file)| match file.as_str() {
            "go.mod" => Some(""),
            nested => nested.strip_suffix("/go.mod"),
        })
        .collect();
    let mut seen = std::collections::BTreeSet::new();
    let mut proposals = Vec::new();
    // Whether each source serves HTTP, read once however many modules (or patterns matching one go.mod) ask.
    let mut read = std::collections::HashMap::<&str, bool>::new();
    for (pattern, module) in matched.iter().map(|(pattern, _)| *pattern).zip(&modules) {
        let mut serving = None;
        for file in files.iter().filter(|file| source(file, module, &modules).is_some()) {
            let serves_http = *read
                .entry(file.as_str())
                .or_insert_with(|| super::super::files::read(&project, file.as_str()).is_some_and(|text| serves(&text)));
            if serves_http {
                serving = Some(file);
                break;
            }
        }
        let Some(serving) = serving else {
            continue;
        };
        let mut definition = descriptor["template"].clone();
        let id = if module.is_empty() {
            seen.insert(EXTRACTOR.to_owned());
            EXTRACTOR.to_owned()
        } else {
            let name = module.rsplit('/').next().unwrap_or(module);
            // The directory's name, else its path, else its path numbered: never an ID already given.
            let id = [slug(name), slug(module)]
                .into_iter()
                .chain((2..).map(|number| format!("{}-{number}", slug(module))))
                .map(|suffix| format!("{EXTRACTOR}-{suffix}"))
                .find(|id| seen.insert(id.clone()))
                .unwrap_or_default();
            definition["id"] = json!(id);
            definition["title"] = json!(format!("{}: {module}", descriptor["title"].as_str().unwrap_or(EXTRACTOR)));
            definition["inputs"]["module"] = json!(module);
            id
        };
        let directory = if module.is_empty() { "." } else { module };
        let adopted = authored
            .iter()
            .find(|item| item["id"] == id.as_str() || (item["extractor"] == EXTRACTOR && super::module(&item["inputs"]) == directory))
            .and_then(|item| item["id"].as_str());
        let basis = json!({"pattern": pattern, "count": 1, "examples": [serving], "file": serving, "project": module});
        proposals.push(candidate(descriptor, &id, basis, adopted, definition));
    }
    Some(proposals)
}

/// Whether Go `text` serves HTTP, as `go-request-flows` reads it.
fn serves(text: &str) -> bool {
    projections_extractor_catalog::serves_go_http(text)
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn each_module_that_serves_http_is_proposed() {
        let files = [
            ("go.mod", "module example.com/shop\n"),
            (
                "cmd/shop/main.go",
                "package main\nimport \"net/http\"\nfunc main() { http.HandleFunc(\"/\", nil) }\n",
            ),
            ("services/billing/go.mod", "module example.com/billing\n"),
            (
                "services/billing/server.go",
                "package billing\nimport \"github.com/gin-gonic/gin\"\n",
            ),
            // A client isn't a server, and a test or vendored router doesn't count.
            ("tools/sync/go.mod", "module example.com/sync\n"),
            (
                "tools/sync/sync.go",
                "package sync\nimport \"net/http\"\nfunc get() { http.Get(\"https://example.com\") }\n",
            ),
            ("tools/sync/sync_test.go", "package sync\nimport \"github.com/go-chi/chi/v5\"\n"),
            ("tools/sync/vendor/x/x.go", "package x\nimport \"github.com/go-chi/chi/v5\"\n"),
        ];
        let root = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let listed: Vec<String> = files.iter().map(|(path, _)| (*path).to_owned()).collect();
        let matched: Vec<(&str, &String)> = listed
            .iter()
            .filter(|file| file.rsplit('/').next() == Some("go.mod"))
            .map(|file| (if file == "go.mod" { "go.mod" } else { "**/go.mod" }, file))
            .collect();
        let found = candidates(root.path(), &descriptor(), &matched, &listed, &[]).unwrap();
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["go-request-flows", "go-request-flows-billing"]);
        assert_eq!(found[0]["basis"]["file"], "cmd/shop/main.go");
        assert!(found[0]["definition"]["inputs"].get("module").is_none());
        assert_eq!(found[1]["definition"]["inputs"]["module"], "services/billing");
        assert_eq!(found[1]["definition"]["title"], "Go request flows: services/billing");

        // An authored definition reading the module adopts its proposal.
        let authored = json!({"id": "billing-flows", "extractor": EXTRACTOR, "inputs": {"module": "services/billing"}});
        let found = candidates(root.path(), &descriptor(), &matched, &listed, &[&authored]).unwrap();
        assert_eq!(found[1]["adopted"], "billing-flows");
        assert_eq!(
            candidates(root.path(), &json!({"id": "go-public-api"}), &matched, &listed, &[]),
            None
        );
    }
}
