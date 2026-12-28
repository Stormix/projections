//! Go public API from go/types: every exported package-level declaration of the importable matched packages, with
//! method sets and selectable fields, and the contract facts apidiff's compatibility rules inspect.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the Go SDK's public
//! `publicapi` package, and the program it runs, `cmd/go-public-api` in the Go SDK module, is that package's default
//! composition, `publicapi.Run(publicapi.Default)`. This crate only describes it and starts that program with the
//! project's own Go toolchain, passing it the extractor request, as the runner passes one to a custom extractor that
//! composes its own stages on top. The program uses only the Go standard library.

use anyhow::Result;
use projections_extractor_go_support::{invalid_module, module, patterns, run_program};
use projections_extractor_sdk::{Context, Descriptor, Trust, exported, extraction, numbers, path};
use serde_json::{Value, json};

pub const ID: &str = "go-public-api";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Go public API",
        description: "go/types exported declarations, method sets and fields",
        schema: "api/v0",
        renderer: "api",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "module": "Module directory (holding go.mod), relative to the repository root; default the root",
            "patterns": "Go package patterns, relative to the module; default [\"./...\"]",
            "goHelperPath": "Optional compatible helper executable",
            "goPath": "Go executable"
        }),
        template_inputs: None,
        // Go finds the user's module cache through HOME, or on Windows these. Type-checking a mid-size module with a
        // cold build cache takes longer than the default 30 s.
        template_execution: Some(
            json!({"environment": ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "GOPATH", "GOCACHE", "GOMODCACHE"]}),
        ),
        detects: &["go.mod", "**/go.mod"],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    true
}

/// What its tools reach over the network: the Go module proxy, for modules no module cache holds.
pub fn network(_inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    Some(projections_extractor_sdk::Network::registry("the Go module proxy (go)"))
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let sources = projections_extractor_go_support::package_sources(inputs);
    let mut patterns: Vec<&str> = sources.iter().map(String::as_str).collect();
    patterns.push("go.mod");
    under(&path(inputs, "module").unwrap_or_default(), &patterns)
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed.
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    // A prebuilt helper runs instead of `go run` of the shipped one.
    if let Some(helper) = inputs.get("goHelperPath").and_then(Value::as_str) {
        return vec![projections_extractor_sdk::Program {
            input: Some("goHelperPath"),
            ..projections_extractor_sdk::Program::fixed(
                helper,
                "build the Go helper inputs.goHelperPath names, or remove inputs.goHelperPath to run the shipped helper with go",
            )
        }];
    }
    vec![projections_extractor_sdk::Program::named(
        inputs,
        "goPath",
        "go",
        "install Go (https://go.dev/doc/install)",
    )]
}

/// The Go SDK module's program that is this built-in.
pub const PROGRAM: &str = "./cmd/go-public-api";

pub fn collect(cx: &Context) -> Result<Value> {
    let d = cx.definition();
    let module = module(d)?;
    // A revision without the module (before it was added) has no API, and needs no Go to say so: the module's go.mod,
    // or at the root a go.work, says it is there.
    let manifest = match &module {
        Some(module) => format!("{module}/go.mod"),
        None => "go.mod".to_owned(),
    };
    if !cx.subject_exists(&manifest)? && (module.is_some() || !cx.subject_exists("go.work")?) {
        return Ok(extraction("api/v0", vec![], vec![], Some(json!({"ecosystem": "go"}))));
    }
    // Patterns that are flags fail here, before Go runs; the program checks which of the others are there.
    patterns(d)?;
    // The module must stay inside the repository, without symlinks on the way; the program reads it from the request.
    if let Some(module) = &module {
        path(cx.root(), module, false, false).map_err(invalid_module)?;
    }
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    let mut request = cx.request().clone();
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let request = serde_json::to_string(&request)?;
    // The Go SDK's writer wrote its exact numbers, which this extractor's own writer writes again.
    let mut written = run_program(cx, PROGRAM, vec![], Some(&request))?;
    numbers::read_written(&mut written);
    exported(written, "api/v0")
}

#[cfg(test)]
mod tests {
    use super::*;
    use projections_extractor_sdk::{Failed, Output, Summaries, testing};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    #[test]
    fn relevance_hints_follow_the_package_patterns() {
        assert_eq!(relevance(&json!({})), ["**/*.go", "go.mod"]);
        assert_eq!(relevance(&json!({"patterns": ["./api"]})), ["api/*.go", "go.mod"]);
        assert_eq!(
            relevance(&json!({"module": "server", "patterns": ["./client/...", ".", "./client/..."]})),
            ["server/client/**/*.go", "server/*.go", "server/go.mod"]
        );
        // An import path may name any package, and `./...` names them all.
        assert_eq!(
            relevance(&json!({"patterns": ["./api", "example.com/app/sdk"]})),
            ["**/*.go", "go.mod"]
        );
        assert_eq!(relevance(&json!({"patterns": ["./..."]})), ["**/*.go", "go.mod"]);
    }

    fn scratch() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../target/go-public-api-unit-tests")
            .join(format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            ));
        fs::create_dir_all(&root).unwrap();
        projections_extractor_sdk::canonical(&root).unwrap()
    }

    /// The built-in is the Go SDK's program: it gets the extractor request on stdin, as an extension would, and its
    /// extraction is the built-in's, unchanged.
    #[test]
    fn the_program_gets_the_request_and_its_extraction_is_the_built_ins() {
        let root = scratch();
        fs::create_dir_all(root.join("samples/ledger")).unwrap();
        fs::write(root.join("samples/ledger/go.mod"), "module example.com/ledger\n").unwrap();
        let entity = json!({"id": "go:example.com/ledger", "kind": "package", "label": "example.com/ledger",
            "data": {"signature": "package ledger", "contract": {}}, "confidence": "authoritative"});
        let extraction = json!({"protocolVersion": 0, "schema": "api/v0", "presence": "present", "entities": [entity],
            "relationships": [], "metadata": {"ecosystem": "go"}});
        let returned = extraction.clone();
        let definition = json!({"id": ID, "extractor": ID,
            "inputs": {"goHelperPath": "/opt/go-public-api", "module": "samples/ledger", "patterns": ["./api/..."]}});
        let cx = testing::trusted(&root, definition).with_tools(move |call| {
            assert_eq!(call.argv, ["/opt/go-public-api"]);
            let request: Value = serde_json::from_str(call.stdin.unwrap()).unwrap();
            assert_eq!(request["projection"]["definition"]["inputs"]["patterns"], json!(["./api/..."]));
            Ok(Output {
                stdout: returned.to_string(),
                stderr: String::new(),
            })
        });
        assert_eq!(collect(&cx).unwrap(), extraction);
        fs::remove_dir_all(&root).unwrap();
    }

    /// The module the program reads stays inside the repository, and its patterns are never flags.
    #[test]
    fn a_module_outside_the_repository_or_flags_for_patterns_are_refused() {
        let root = scratch();
        fs::write(root.join("go.mod"), "module example.com/ledger\n").unwrap();
        for inputs in [
            json!({"module": "../elsewhere"}),
            json!({"module": "/etc"}),
            json!({"patterns": ["-mod=vendor"]}),
            json!({"patterns": []}),
        ] {
            let mut inputs = inputs;
            inputs["goHelperPath"] = json!("/opt/go-public-api");
            let definition = json!({"id": ID, "extractor": ID, "inputs": inputs});
            let cx = testing::trusted(&root, definition).with_tools(|_| unreachable!("the program never runs"));
            let failed = Failed::summarized(&collect(&cx).unwrap_err(), Summaries::Sdk);
            let input = if inputs.get("module").is_some() { "module" } else { "patterns" };
            assert!(failed.summary.starts_with(&format!("inputs.{input} isn't ")), "{inputs}: {failed}");
        }
        fs::remove_dir_all(&root).unwrap();
    }

    /// A revision without the module has no API, and the program, which would need Go, never runs. At the root, a
    /// workspace's go.work is enough.
    #[test]
    fn a_revision_without_the_module_is_absent_without_go() {
        let root = scratch();
        for inputs in [json!({}), json!({"module": "services/ledger"})] {
            let definition = json!({"id": ID, "extractor": ID, "inputs": inputs});
            let cx = testing::trusted(&root, definition).with_tools(|_| unreachable!("Go never runs"));
            let extraction = collect(&cx).and_then(|extraction| cx.finish(extraction)).unwrap();
            assert_eq!(extraction["presence"], "absent");
            assert_eq!(extraction["entities"], json!([]));
            assert_eq!(extraction["metadata"], json!({"ecosystem": "go"}));
        }
        fs::write(root.join("go.work"), "go 1.24\n").unwrap();
        let ran = Arc::new(Mutex::new(false));
        let seen = ran.clone();
        let definition = json!({"id": ID, "extractor": ID, "inputs": {"goHelperPath": "/opt/go-public-api"}});
        let cx = testing::trusted(&root, definition).with_tools(move |_| {
            *seen.lock().unwrap() = true;
            Ok(Output {
                stdout: json!({"protocolVersion": 0, "schema": "api/v0", "entities": [], "relationships": []}).to_string(),
                stderr: String::new(),
            })
        });
        collect(&cx).unwrap();
        assert!(*ran.lock().unwrap());
        fs::remove_dir_all(&root).unwrap();
    }
}
