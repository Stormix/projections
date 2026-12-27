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
committed. The Rust `spring-beans` crate was removed when `spring-di` moved to
this library, so produce them again from a checkout of that commit (`git
worktree add ../goldens 516913324e97f745c636c3e02f7597d841b622fb`, then copy
this `fixtures` directory to the same path in it, where the scratch test reads
and writes it): save this as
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

## The live goldens

`LiveTest` holds the live path, which builds and runs the application, to the
Rust built-in the same way. Each case in `live.json` is a revision: its name,
definition inputs, and files, each a path's `content` (and whether it's
executable) or a fixture file it is copied `from`. The fake tools are among
those files: POSIX shell scripts, using only the shell's builtins, that answer
as the real tools do. A `gradlew` or `mvnw` writes the classpath report its
arguments name, or fails saying what Gradle or Maven says; `bin/javac` and
`bin/java` (or `jdk/bin/…` for a case with `javaHome`) succeed, fail, write a
diagnosis after the helper's failure marker, or print the bean model beside
them. A case runs as the extractor process with only the revision's `bin` on its
PATH (or the running JDK's `bin`, for `"path": "jdk"`) and `JAVA_HOME` its
`javaHome`, when it has one. The fake tools are POSIX shell scripts, so on
Windows `LiveTest` runs no case.

Each golden in `goldens/live/` is what the Rust `spring-di` wrote to stdout for
the case, with the revision's directory written `<root>`. `LiveTest` compares
every case, as canonical JSON, after applying each accepted difference to its
case explicitly, having checked the golden says what it replaces:

- `sdk-words`: `gradle-unreported`, `maven-unreported`, `helper-not-json` and
  `helper-model-mismatch` fail with an error neither built-in words itself. The
  Rust SDK summarizes it as "The extractor failed", and the Java SDK names the
  exception's type; neither report has a first error.
- `summary`: `javac-real` compiles the helper with the real `javac`, whose
  errors name where each built-in keeps the helper's sources, so its golden
  keeps the failure's summary alone, and `LiveTest` drops the library's first
  error after checking it is the same failure's.

`live.json` marks those cases with their `compare`, which the generator reads.

### Producing the live goldens again

The live goldens came from the Rust crates at the same commit,
`516913324e97f745c636c3e02f7597d841b622fb`, through another scratch test that
isn't committed. On Linux or macOS, from a checkout of that commit with this
`fixtures` directory copied into it, as for the goldens above, and a JDK's
`javac` on PATH,
save this as `packages/extractors/spring-di/tests/zz_java_live_goldens.rs`,
then, from the repository's root, run
`CARGO_INCREMENTAL=0 cargo test -p projections-extractor-spring-di --test zz_java_live_goldens -- --nocapture`.
It writes each case's revision under `target/spring-live-cases/`, runs the
built-in's whole `collect` over it with real processes (the case's PATH,
`JAVA_HOME` and a `TMPDIR` under `target/` set in the test's own environment,
which the Rust SDK reads), and writes every case's golden into `goldens/live/`;
delete the scratch file, `target/spring-live-cases/` and
`target/spring-live-tmp/` after.

```rust
// Scratch: writes the Java spring library's live-path goldens from the Rust spring-di. Deleted after use.
use projections_extractor_sdk::{Context, Failed, Summaries, failure_report, testing};
use projections_extractor_spring_di::collect;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

#[test]
fn write_java_live_goldens() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let fixtures = manifest.join("../sdk-java/spring/src/test/resources/fixtures").canonicalize().unwrap();
    let target = manifest.join("../../../target");
    let cases_root = target.join("spring-live-cases");
    let temporary = target.join("spring-live-tmp");
    let _ = fs::remove_dir_all(&cases_root);
    fs::create_dir_all(&cases_root).unwrap();
    fs::create_dir_all(&temporary).unwrap();
    let goldens = fixtures.join("goldens/live");
    fs::create_dir_all(&goldens).unwrap();
    let original_path = std::env::var("PATH").unwrap();
    // The JDK the running toolchain finds: its bin directory, for a case that compiles with the real javac.
    let jdk_bin: PathBuf = std::env::split_paths(&original_path)
        .find(|directory| directory.join("javac").is_file())
        .unwrap();
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(fixtures.join("live.json")).unwrap()).unwrap();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let root = cases_root.join(name);
        fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        for (file, spec) in case["files"].as_object().unwrap() {
            let path = root.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            match spec["from"].as_str() {
                Some(from) => {
                    fs::copy(fixtures.join(from), &path).unwrap();
                }
                None => fs::write(&path, spec["content"].as_str().unwrap()).unwrap(),
            }
            if spec["executable"] == json!(true) {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        let path = if case["path"] == json!("jdk") { jdk_bin.clone() } else { root.join("bin") };
        unsafe {
            std::env::set_var("PATH", &path);
            std::env::set_var("TMPDIR", &temporary);
            match case["javaHome"].as_str() {
                Some(home) => std::env::set_var("JAVA_HOME", root.join(home)),
                None => std::env::remove_var("JAVA_HOME"),
            }
        }
        let definition = json!({"id": "beans", "extractor": "spring-di", "inputs": case["inputs"]});
        let cx = Context::new("spring-di", testing::request(&root, definition, true)).unwrap();
        let written = match collect(&cx).and_then(|value| cx.finish(value)) {
            Ok(extraction) => serde_json::to_string(&extraction).unwrap(),
            Err(error) => {
                eprintln!("{name}: {error:#}");
                format!("{}\n", failure_report(&Failed::summarized(&error, Summaries::Sdk), &cx.warnings()))
            }
        };
        let mut written = written.replace(&*root.to_string_lossy(), "<root>");
        // A case compared by its summary alone keeps no more: the rest names where the helper's sources are.
        if case["compare"] == json!("summary") {
            let report: Value = serde_json::from_str(&written).unwrap();
            written = format!("{}\n", json!({"failure": {"summary": report["failure"]["summary"]}, "protocolVersion": 0}));
        }
        fs::write(goldens.join(format!("{name}.json")), written).unwrap();
    }
    unsafe {
        std::env::set_var("PATH", original_path);
    }
}
```
