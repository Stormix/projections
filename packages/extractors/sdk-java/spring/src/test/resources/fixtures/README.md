---
description: "The Rust spring-di's outputs the Java spring library is held to, byte for byte, and how to produce them again"
---

# Golden fixtures

`GoldenTest` runs the Java library on every case in `cases.json` and compares
what it writes, as the canonical JSON the Engine hashes (RFC 8785), with the
golden of the same name in `goldens/`. Each golden is what the Rust `spring-di`
built-in wrote to stdout for that case: its extraction, or its failure report.
Rust writes an object's members in order of name, so each golden is already
canonical. Two differences are accepted, and `GoldenTest` applies each
explicitly to its case's golden, after checking the golden says what it
replaces:

- `untrusted`: the Rust SDK summarizes an error no extractor authored as "The
  extractor failed", and the Java SDK names the exception's type. The runner
  never sends `spring-di` an untrusted request.
- `snapshot`: the snapshot lists its items out of order. The Rust SDK writes
  them as given, and the Java SDK's `finish` sorts them by ID. The Engine sorts
  them as it reads either, so the saved extraction is the same.

The inputs:

- `cases.json`: each case's name, definition inputs, the bean model it draws (a
  file in `models/`) or none (the `snapshot` input, or an input error), and
  whether the run is trusted.
- `models/gradle.json`: the Rust crate's pinned `gradle.model.json`, the helper's
  model of the native suite's Gradle application. `models/branches.json`: a
  hand-written model that takes every branch of the Rust crate's
  `container.rs`, UTF-16 versus UTF-8 ordering included. `models/empty.json`:
  no beans.
- `revision/`: the examined revision the cases read (the snapshots, a project).

## Producing the goldens again

The goldens came from the Rust crates at commit
`516913324e97f745c636c3e02f7597d841b622fb`, through a scratch test that isn't
committed. To produce them again from a checkout where the Rust `spring-beans`
and `spring-di` crates still exist, save this as
`packages/extractors/spring-di/tests/zz_java_goldens.rs`, then, from the
repository's root, run
`CARGO_INCREMENTAL=0 cargo test -p projections-extractor-spring-di --test zz_java_goldens -- --nocapture`.
It writes every case's golden into `goldens/`; delete the scratch file after.

```rust
// Scratch: writes the Java spring library's goldens from the Rust spring-di. Deleted after use.
use projections_extractor_sdk::{Failed, Summaries, failure_report, testing};
use projections_extractor_spring_beans::{Model, SCHEMA, VOCABULARY, compose, defaults, options};
use projections_extractor_spring_di::collect;
use serde_json::{Value, json};
use std::fs;
use std::path::Path;

#[test]
fn write_java_goldens() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../sdk-java/spring/src/test/resources/fixtures")
        .canonicalize()
        .unwrap();
    let root = fixtures.join("revision");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(fixtures.join("cases.json")).unwrap()).unwrap();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let definition = json!({"id": "beans", "extractor": "spring-di", "inputs": case["inputs"]});
        let cx = if case.get("trusted") == Some(&json!(false)) {
            testing::context(&root, definition)
        } else {
            testing::trusted(&root, definition)
        };
        let result = match case["model"].as_str() {
            Some(file) => {
                let model: Model = serde_json::from_str(&fs::read_to_string(fixtures.join("models").join(file)).unwrap()).unwrap();
                (|| -> anyhow::Result<Value> {
                    let options = options(cx.definition())?;
                    let pipeline = defaults(&options);
                    let mut extraction = if cx.subject_exists(&options.project)? {
                        compose(model, &pipeline)?
                    } else {
                        projections_extractor_sdk::extraction(SCHEMA, vec![], vec![], None)
                    };
                    extraction["vocabularies"] = json!([VOCABULARY]);
                    Ok(extraction)
                })()
            }
            None => collect(&cx),
        };
        let written = match result.and_then(|value| cx.finish(value)) {
            Ok(extraction) => serde_json::to_string(&extraction).unwrap(),
            Err(error) => {
                eprintln!("{name}: {error:#}");
                format!("{}\n", failure_report(&Failed::summarized(&error, Summaries::Sdk), &cx.warnings()))
            }
        };
        fs::write(fixtures.join("goldens").join(format!("{name}.json")), written).unwrap();
    }
}
```

The bean-model cases do what the Rust crate's own pinned-model test does:
read the options, check the project exists, compose the model with the default
pipeline and declare the vocabulary. Every other case runs the built-in's whole
`collect`. Each output then goes through `finish`, and is written as the
extractor writes it.
