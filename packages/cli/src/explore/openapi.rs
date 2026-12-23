//! `openapi-spec` proposals need API documents: its detection patterns match
//! every JSON and YAML file, so a candidate keeps the files whose top level
//! declares `openapi: 3.x` or `swagger: "2.0"`, as the extractor requires, even
//! those named for one (an `openapi.yml` can be a GitHub Actions workflow), and
//! never a workflow under `.github/workflows/`. It proposes one candidate per
//! API: documents that describe the same API (a Swagger 2.0 document and the
//! OpenAPI 3 conversion generated from it) propose the source, naming the others.

use super::policies::{Outcome, Policy, each_file};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

const EXTRACTOR: &str = "openapi-spec";

/// Proposed per document, each naming the others of the same API.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, matched| {
    let (matched, same) = documents(scan.id, scan.root, matched);
    let mut found = each_file(scan, &matched);
    note_same_api(&mut found, &same);
    Outcome::of(found)
})];

/// Bytes of each file read, a chunk at a time, to decide whether to read the rest.
const HEAD: u64 = 64 * 1024;
const CHUNK: u64 = 8 * 1024;

/// Bytes of a document read at most: a generated document can be large, and
/// sorted keys put `openapi` after `components`. A larger file isn't opened.
const MAX_READ: u64 = 64 * 1024 * 1024;

/// What a document's head holds when it may be one: its version key (quoted,
/// as JSON writes it, or starting a YAML line), or the references OpenAPI and
/// Swagger documents make to their own schemas. A lockfile naming an
/// `openapi-*` package holds none of them.
const HINTS: [&str; 8] = [
    "\"openapi\"",
    "\"swagger\"",
    "\nopenapi:",
    "\nswagger:",
    "#/components/",
    "#/definitions/",
    "'#/components/",
    "'#/definitions/",
];

/// The documents of the same API as each proposed one, by the proposed one's file.
pub(super) type SameApi = BTreeMap<String, Vec<String>>;

/// The files of `matched` that are OpenAPI 3.x or Swagger 2.0 documents when
/// `extractor` is `openapi-spec`, one per API, else `matched` unchanged; and,
/// for each document kept, the others that describe the same API (see `api`).
pub(super) fn documents<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> (Vec<(&'a str, &'a String)>, SameApi) {
    if extractor != EXTRACTOR {
        return (matched, SameApi::new());
    }
    let project = crate::project::directory(root);
    let mut kept = Vec::new();
    let mut apis: BTreeMap<Api, Vec<(Preference, usize)>> = BTreeMap::new();
    for (pattern, file) in matched.into_iter().filter(|(_, file)| !workflow(file)) {
        // A file named for a document is read whole, so its version counts wherever it is.
        let text = read(&project.join(file), named(file));
        if !text
            .as_deref()
            .is_some_and(|text| declares(file, text) || (named(file) && parsed_declares(file, text)))
        {
            continue;
        }
        if let Some((api, preference)) = text.as_deref().and_then(|text| api(file, text)) {
            apis.entry(api).or_default().push((preference, kept.len()));
        }
        kept.push((pattern, file));
    }
    // Of each API's documents, the preferred one is proposed and names the others.
    let mut left_out = vec![false; kept.len()];
    let mut same = SameApi::new();
    for mut documents in apis.into_values().filter(|documents| documents.len() > 1) {
        documents.sort();
        let (_, first) = documents[0];
        let others = documents[1..].iter().map(|(_, index)| {
            left_out[*index] = true;
            kept[*index].1.clone()
        });
        same.insert(kept[first].1.clone(), others.collect());
    }
    let kept = kept
        .into_iter()
        .zip(left_out)
        .filter_map(|(item, out)| (!out).then_some(item))
        .collect();
    (kept, same)
}

/// Notes on each proposed document the others of the same API, which it stands for (`basis.sameApi`).
pub(super) fn note_same_api(candidates: &mut [Value], same: &SameApi) {
    for candidate in candidates {
        let others = candidate["basis"]["file"].as_str().and_then(|file| same.get(file));
        if let Some(others) = others {
            candidate["basis"]["sameApi"] = json!(others);
        }
    }
}

/// A candidate's note naming the documents of the same API it stands for, when there are any.
pub(super) fn same_api_note(candidate: &Value) -> Option<String> {
    let same = candidate["basis"]["sameApi"].as_array()?;
    let files: Vec<String> = same.iter().filter_map(Value::as_str).map(|file| format!("`{file}`")).collect();
    Some(format!("the same API as {}, not proposed", files.join(", ")))
}

/// What makes two documents the same API: its title and every operation's method
/// and path, with the base path its servers (or Swagger's `basePath`) put before it.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Api {
    title: String,
    paths: Vec<String>,
}

/// Which of an API's documents to propose, least first: a Swagger 2.0 document
/// before OpenAPI 3 (conversions go from 2.0 to 3), one outside generated or
/// build output before one in it, then the shorter path, then by name.
type Preference = (bool, bool, usize, String);

/// A document's API and how preferred it is, when it parses and declares paths.
fn api(file: &str, text: &str) -> Option<(Api, Preference)> {
    let lower = file.to_ascii_lowercase();
    let root = if lower.ends_with(".json") {
        // Not the Engine's reader, which refuses integers past JavaScript's safe range, as `int64` bounds are.
        serde_json::from_str(projections_extractor_sdk::without_bom(text)).ok()?
    } else {
        projections_extractor_sdk::parse_yaml(text, file).ok()?
    };
    let swagger = root.get("swagger").is_some();
    let base = if swagger {
        root.get("basePath").and_then(Value::as_str).unwrap_or_default().to_owned()
    } else {
        let url = root.pointer("/servers/0/url").and_then(Value::as_str).unwrap_or_default();
        // A server's path: after the scheme and host, or the URL itself when relative.
        match url.split_once("://") {
            Some((_, rest)) => rest.find('/').map_or("", |slash| &rest[slash..]).to_owned(),
            None => url.to_owned(),
        }
    };
    let mut paths = operations(base.trim_end_matches('/'), root.get("paths")?.as_object()?)?;
    if paths.is_empty() {
        return None;
    }
    paths.sort();
    let title = root.pointer("/info/title").and_then(Value::as_str).unwrap_or_default().to_owned();
    let generated = lower
        .split('/')
        .any(|segment| matches!(segment, "generated" | "gen" | "dist" | "build" | "out" | "target"));
    Some((Api { title, paths }, (!swagger, generated, file.len(), file.to_owned())))
}

/// HTTP methods a path item may declare an operation under.
const METHODS: [&str; 8] = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/// Every operation a document's paths declare, as its method and its path under `base` (`GET /v1/items`), so documents
/// with the same paths but other operations on them aren't the same API. None when a path item is a `$ref`, which this
/// doesn't follow: such a document is proposed on its own rather than taken for another.
fn operations(base: &str, paths: &serde_json::Map<String, Value>) -> Option<Vec<String>> {
    let mut operations = Vec::new();
    for (path, item) in paths.iter().filter(|(path, _)| !path.starts_with("x-")) {
        let item = item.as_object().filter(|item| !item.contains_key("$ref"))?;
        let methods = METHODS.iter().filter(|method| item.contains_key(**method));
        operations.extend(methods.map(|method| format!("{} {base}{path}", method.to_ascii_uppercase())));
    }
    Some(operations)
}

/// Whether the file is a GitHub Actions workflow, under a `.github/workflows` directory: never an API document.
fn workflow(file: &str) -> bool {
    let segments: Vec<&str> = file.split('/').collect();
    segments.windows(2).any(|pair| pair[0] == ".github" && pair[1] == "workflows")
}

/// Whether the file is named for a document: `openapi.yaml`, `swagger.json`.
fn named(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file).to_ascii_lowercase();
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    matches!(stem, "openapi" | "swagger") && matches!(extension, "json" | "yaml" | "yml")
}

/// Whether the text's top level declares an OpenAPI 3.x or Swagger 2.0 version.
pub(super) fn declares(file: &str, text: &str) -> bool {
    let version = if json(file) {
        json_version(text)
    } else {
        yaml_version(text).or_else(|| flow_version(text))
    };
    version.is_some_and(|(key, version)| supported(key, version))
}

/// Whether a YAML document's top level declares one as the extractor's YAML
/// reader reads it, for a file named for a document whose version the
/// line-by-line read misses (a flow mapping after `---`, say). Not for every
/// file, which would parse every YAML file with a hint.
fn parsed_declares(file: &str, text: &str) -> bool {
    if json(file) {
        return false;
    }
    let Ok(root) = projections_extractor_sdk::parse_yaml(text, file) else {
        return false;
    };
    let version = |key: &str| {
        root.get(key).map(|version| match version {
            Value::String(text) => text.trim().to_owned(),
            other => other.to_string(),
        })
    };
    match (version("openapi"), version("swagger")) {
        (Some(version), _) => supported("openapi", &version),
        (None, Some(version)) => supported("swagger", &version),
        (None, None) => false,
    }
}

fn json(file: &str) -> bool {
    file.to_ascii_lowercase().ends_with(".json")
}

/// Whether `version` of the `openapi` or `swagger` key is one the extractor reads.
fn supported(key: &str, version: &str) -> bool {
    match key {
        "openapi" => version.starts_with("3."),
        _ => matches!(version, "2.0" | "2"),
    }
}

/// The version of a YAML file written as JSON, which YAML reads as a flow mapping.
fn flow_version(text: &str) -> Option<(&'static str, &str)> {
    let text = projections_extractor_sdk::without_bom(text).trim_start();
    if text.starts_with('{') { json_version(text) } else { None }
}

/// The `openapi` or `swagger` key of a YAML document's top level and its value,
/// unquoted: a line that starts with the key, bare or quoted.
fn yaml_version(text: &str) -> Option<(&'static str, &str)> {
    text.lines().find_map(|line| {
        ["openapi", "swagger"].into_iter().find_map(|key| {
            let quoted = |quote: char| line.strip_prefix(quote)?.strip_prefix(key)?.strip_prefix(quote);
            let rest = line.strip_prefix(key).or_else(|| quoted('"')).or_else(|| quoted('\''))?;
            let value = rest.trim_start().strip_prefix(':')?;
            let value = value.split(" #").next().unwrap_or_default().trim();
            Some((key, value.trim_matches(|character| character == '"' || character == '\'')))
        })
    })
}

/// The `openapi` or `swagger` key of a JSON object's top level and its value,
/// found by scanning its tokens without building the document.
fn json_version(text: &str) -> Option<(&'static str, &str)> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => {
                let end = string_end(bytes, index)?;
                let key = &text[index + 1..end];
                index = end + 1;
                if depth != 1 || !matches!(key, "openapi" | "swagger") {
                    continue;
                }
                // A string value (`"title": "openapi"`) is followed by no colon.
                let Some(rest) = text[index..].trim_start().strip_prefix(':').map(str::trim_start) else {
                    continue;
                };
                if rest.starts_with(['{', '[']) {
                    continue;
                }
                let value = match rest.strip_prefix('"') {
                    Some(quoted) => &quoted[..quoted.find('"')?],
                    None => rest.split([',', '}', ' ', '\n', '\r', '\t']).next()?,
                };
                return Some((if key == "openapi" { "openapi" } else { "swagger" }, value));
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return None;
                }
            }
            _ => {}
        }
        index += 1;
    }
    None
}

/// The index of the quote closing the string that opens at `start`.
fn string_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Some(index),
            _ => index += 1,
        }
    }
    None
}

/// A regular file's text when its head may be a document, or whatever its head
/// holds when `whole`, never following a symbolic link: a FIFO or device in the
/// checkout would block discovery.
fn read(path: &Path, whole: bool) -> Option<String> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() || metadata.len() > MAX_READ {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    // A newline first, so a version key on the first line starts a line too.
    let mut bytes = vec![b'\n'];
    loop {
        let read = file.by_ref().take(CHUNK).read_to_end(&mut bytes).ok()?;
        if whole || hinted(&bytes) {
            break;
        }
        if read == 0 || bytes.len() as u64 > HEAD {
            return None;
        }
    }
    file.take(MAX_READ).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes[1..]).into_owned())
}

fn hinted(bytes: &[u8]) -> bool {
    HINTS
        .iter()
        .any(|hint| bytes.windows(hint.len()).any(|window| window == hint.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::{declares, documents, note_same_api};
    use std::fs;

    #[test]
    fn documents_are_found_by_name_or_by_their_top_level_version() {
        // YAML: a top-level key, quoted or not.
        assert!(declares("api/spec.yaml", "openapi: 3.0.3\ninfo:\n  title: A\n"));
        assert!(declares("api/spec.yml", "# API\nopenapi: \"3.1.0\" # current\n"));
        assert!(declares("legacy.yaml", "swagger: '2.0'\n"));
        assert!(declares("legacy.yaml", "swagger: 2.0\n"));
        assert!(declares("legacy.yaml", "swagger: 2\n"));
        // A quoted key, or a YAML file written as JSON.
        assert!(declares("api/openapi.yaml", "\"openapi\": \"3.1.0\"\ninfo: {}\n"));
        assert!(declares("api/spec.yml", "'swagger': '2.0'\n"));
        assert!(declares("api/openapi.yaml", "{\"openapi\": \"3.0.0\", \"paths\": {}}"));
        assert!(!declares("values.yaml", "tags: {\"openapi\": \"3.0.0\"}\n"));
        // Another version, a nested key or prose isn't one.
        assert!(!declares("old.yaml", "swagger: \"1.2\"\n"));
        assert!(!declares("next.yaml", "openapi: 4.0.0\n"));
        assert!(!declares("values.yaml", "generator:\n  openapi: 3.0.0\n"));
        assert!(!declares("docs.yaml", "description: openapi: 3.0.0 documents\n"));
        // JSON: the key at the top level, wherever it is, even after a large `components`.
        let components = format!("{{\"schemas\": {{\"S\": {{\"description\": \"{}\"}}}}}}", "x".repeat(300 * 1024));
        assert!(declares(
            "dist/api.json",
            &format!("{{\"components\": {components}, \"info\": {{\"openapi\": \"no\"}}, \"openapi\": \"3.0.1\"}}")
        ));
        assert!(declares("swagger/v1.json", "{\n  \"swagger\": \"2.0\",\n  \"paths\": {}\n}"));
        assert!(!declares(
            "package.json",
            "{\"name\": \"pkg\", \"dependencies\": {\"openapi\": \"3.0.0\"}}"
        ));
        assert!(!declares(
            "schema.json",
            "{\"definitions\": {\"a\": {\"$ref\": \"#/definitions/b\"}}}"
        ));
        assert!(declares("titled.json", "{\"x-name\": \"openapi\", \"openapi\": \"3.0.0\"}"));
        assert!(!declares("quoted.json", "{\"description\": \"\\\"openapi\\\": \\\"3.0.0\\\"\"}"));

        let root = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write("openapi.yaml", "openapi: 3.0.0\n");
        write("specs/billing.json", "{\"openapi\": \"3.1.0\", \"paths\": {}}");
        write("specs/legacy.yml", "swagger: \"2.0\"\npaths: {}\n");
        write(".github/workflows/ci.yml", "on: push\n");
        write("package.json", "{\"name\": \"pkg\"}");
        // A lockfile naming openapi packages has no hint, so only its head is read.
        write(
            "package-lock.json",
            &format!(
                "{{\"packages\": {{\"node_modules/openapi-types\": {{}}}}, \"padding\": \"{}\"}}",
                "x".repeat(100 * 1024)
            ),
        );
        // Named for a document, it still needs a version: a workflow named for the API it publishes isn't one, nor is
        // any workflow, even one with a version key.
        write("swagger.json", "{}");
        write(
            ".github/workflows/openapi.yml",
            "name: OpenAPI\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n",
        );
        write(".github/workflows/docs.yml", "openapi: 3.0.0\non: push\n");
        // A named document is read as the extractor reads it when a line-by-line read misses its version.
        write("flow/openapi.yaml", "---\n{openapi: 3.0.0, paths: {}}\n");
        // A named document is read whole, so its version counts after a head with no hint.
        write(
            "api/openapi.yaml",
            &format!("{}openapi: 3.1.0\npaths: {{}}\n", "# Generated.\n".repeat(8 * 1024)),
        );
        let files = [
            ".github/workflows/ci.yml",
            ".github/workflows/docs.yml",
            ".github/workflows/openapi.yml",
            "api/openapi.yaml",
            "flow/openapi.yaml",
            "openapi.yaml",
            "package-lock.json",
            "package.json",
            "specs/billing.json",
            "specs/legacy.yml",
            "swagger.json",
        ]
        .map(str::to_owned);
        let matched: Vec<(&str, &String)> = files.iter().map(|file| ("**/*", file)).collect();
        let kept: Vec<&str> = documents("openapi-spec", root.path(), matched.clone())
            .0
            .into_iter()
            .map(|(_, file)| file.as_str())
            .collect();
        assert_eq!(
            kept,
            [
                "api/openapi.yaml",
                "flow/openapi.yaml",
                "openapi.yaml",
                "specs/billing.json",
                "specs/legacy.yml"
            ]
        );
        assert_eq!(documents("code-statistics", root.path(), matched.clone()).0, matched);
    }

    #[test]
    fn documents_of_the_same_api_propose_one_naming_the_others() {
        let root = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        // A Swagger 2.0 source and the OpenAPI 3 document generated from it: one title, the same paths under one base.
        write(
            "api/swagger.yaml",
            "swagger: \"2.0\"\ninfo:\n  title: Photos\nbasePath: /v1\npaths:\n  /photos: {get: {}, post: {}}\n  /photos/{id}: {get: {}}\n",
        );
        write(
            "api/generated/openapi.json",
            r#"{"openapi": "3.0.1", "info": {"title": "Photos"}, "servers": [{"url": "https://photos.example.com/v1/"}], "paths": {"/photos/{id}": {"get": {}}, "/photos": {"post": {}, "get": {}}}, "components": {"schemas": {"Id": {"type": "integer", "maximum": 9223372036854775807}}}}"#,
        );
        // Another API, one with the same title but other paths, one with the same paths but other operations on them, and
        // one whose path items it doesn't follow, stay apart.
        write(
            "admin/openapi.yaml",
            "openapi: 3.1.0\ninfo:\n  title: Admin\npaths:\n  /users: {get: {}}\n",
        );
        write(
            "v2/openapi.yaml",
            "openapi: 3.1.0\ninfo:\n  title: Photos\nservers:\n  - url: /v2\npaths:\n  /photos: {get: {}}\n",
        );
        write(
            "write/openapi.yaml",
            "openapi: 3.1.0\ninfo:\n  title: Photos\nservers:\n  - url: /v1\npaths:\n  /photos: {put: {}, delete: {}}\n  /photos/{id}: {delete: {}}\n",
        );
        write(
            "shared/openapi.yaml",
            "openapi: 3.1.0\ninfo:\n  title: Photos\nservers:\n  - url: /v1\npaths:\n  /photos: {$ref: 'paths.yaml#/photos'}\n  /photos/{id}: {get: {}}\n",
        );
        let files = [
            "admin/openapi.yaml",
            "api/generated/openapi.json",
            "api/swagger.yaml",
            "shared/openapi.yaml",
            "v2/openapi.yaml",
            "write/openapi.yaml",
        ]
        .map(str::to_owned);
        let matched: Vec<(&str, &String)> = files.iter().map(|file| ("**/*", file)).collect();
        let (kept, same) = documents("openapi-spec", root.path(), matched);
        let kept: Vec<&str> = kept.into_iter().map(|(_, file)| file.as_str()).collect();
        assert_eq!(
            kept,
            [
                "admin/openapi.yaml",
                "api/swagger.yaml",
                "shared/openapi.yaml",
                "v2/openapi.yaml",
                "write/openapi.yaml"
            ]
        );
        let mut candidates = vec![
            serde_json::json!({"basis": {"file": "api/swagger.yaml"}}),
            serde_json::json!({"basis": {"file": "v2/openapi.yaml"}}),
        ];
        note_same_api(&mut candidates, &same);
        assert_eq!(candidates[0]["basis"]["sameApi"], serde_json::json!(["api/generated/openapi.json"]));
        assert!(candidates[1]["basis"].get("sameApi").is_none());
    }
}
