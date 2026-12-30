use super::*;

// Copy the existing synthetic extractor fixtures, not a real repository.
fn copy_canary_fixture(from: &std::path::Path, to: &std::path::Path) {
    use std::fs;
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let kind = entry.file_type().unwrap();
        let name = entry.file_name();
        let name = name.to_str().unwrap();
        let target = to.join(name.strip_suffix(".fixture").unwrap_or(name));
        if kind.is_dir() {
            copy_canary_fixture(&entry.path(), &target);
        } else if kind.is_file() {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}

fn canary_fixture(id: &str, root: &std::path::Path, url: &str) -> Option<&'static str> {
    use std::fs;
    // The subject is a file read by the extractor. A comment or a JSON field puts
    // the listener URL in that file without changing the existing fixture's model;
    // where the format has a field that names a remote input (a requirements
    // include, a lockfile's sources), the URL is that field instead.
    let fixture = match id {
        "php-public-api" => Some(("ledgerkit/v2", "src/Entry.php", "//")),
        "xcode-modules" => Some(("harbor-app", "Harbor.xcodeproj/project.pbxproj", "//")),
        "python-dependencies" => Some(("requirements", "requirements.txt", "requirement")),
        "bundler-dependencies" => Some(("rails-app/v1", "Gemfile.lock", "remote")),
        "mix-dependencies" => Some(("phoenix-app/v1", "mix.exs", "#")),
        "composer-dependencies" => Some(("storefront/v1", "composer.json", "json")),
        "terraform-modules" => Some(("moves", "main.tf", "#")),
        "github-agentic-workflows" => Some(("public", ".github/workflows/firewall.md", "markdown")),
        "django-migrations" => Some(("bookshop", "bookshop/catalog/migrations/0001_initial.py", "#")),
        "prisma-schema" => Some((".", "schema.prisma", "//")),
        "drizzle-schema" => Some(("library/sqlite/0.x", "drizzle/meta/0001_snapshot.json", "json")),
        "jpa-schema" => Some(("clinic", "src/main/kotlin/com/example/clinic/scheduling/Appointment.kt", "//")),
        "rails-schema" => Some(("storefront", "db/schema.rb", "#")),
        "rails-routes" => Some(("storefront", "config/routes.rb", "#")),
        "ecto-schema" => Some(("storefront/v1", "priv/repo/migrations/20250101090000_create_catalog.exs", "#")),
        "phoenix-routes" => Some(("storefront/v1", "lib/storefront_web/router.ex", "#")),
        "laravel-schema" => Some(("helpdesk/v2", "database/migrations/0001_01_01_000000_create_users_table.php", "//")),
        "laravel-routes" => Some(("helpdesk/v2", "routes/web.php", "//")),
        "nestjs-routes" => Some(("orders/v1", "src/health/health.controller.ts", "//")),
        "go-orm-schema" => Some(("shop", "models/models.go", "//")),
        "sql-schema" => Some(("billing/v2", "db/migrations/000002_create_invoices.up.sql", "--")),
        "graphql-schema" => Some(("storefront/before", "schema/schema.graphql", "#")),
        _ => None,
    };
    if let Some((fixture, subject, style)) = fixture {
        let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(id)
            .join("tests/fixtures")
            .join(fixture);
        copy_canary_fixture(&source, root);
        let path = root.join(subject);
        let contents = fs::read_to_string(&path).unwrap();
        let contents = match style {
            "json" => {
                let mut value: Value = serde_json::from_str(&contents).unwrap();
                value["x-canary-url"] = json!(url);
                value.to_string()
            }
            "markdown" => format!("{contents}\n[canary]({url})\n"),
            "requirement" => format!("{contents}\n-r {url}\n"),
            "remote" => {
                let remotes = [
                    "  remote: https://github.com/heartcombo/devise.git\n",
                    "  remote: https://rubygems.org/\n",
                ];
                assert!(
                    remotes.iter().all(|remote| contents.contains(remote)),
                    "the fixture's remotes moved"
                );
                remotes
                    .iter()
                    .fold(contents, |contents, remote| contents.replace(remote, &format!("  remote: {url}\n")))
            }
            _ => format!("{contents}\n{style} {url}\n"),
        };
        fs::write(path, contents).unwrap();
        Some(if id == "xcode-modules" { "Harbor.xcodeproj" } else { subject })
    } else {
        None
    }
}

/// The canary's context: trusted, so a tool run reaches its runner rather than
/// failing the trust check first, and the runner counts each attempt in
/// `attempts` and refuses it, so an extractor that ignores the error is still
/// caught.
fn canary_context(
    root: &std::path::Path,
    definition: Value,
    attempts: &std::sync::Arc<std::sync::atomic::AtomicUsize>,
) -> projections_extractor_sdk::Context {
    let attempts = std::sync::Arc::clone(attempts);
    projections_extractor_sdk::testing::trusted(root, definition).with_tools(move |_| {
        attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Err(anyhow::anyhow!("files-only extractor attempted to run a tool"))
    })
}

#[test]
fn files_only_extractors_leave_repository_urls_inert() {
    use projections_extractor_sdk::Access;
    use std::fs;
    use std::io::{ErrorKind, Write};
    use std::net::TcpListener;
    use std::sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    };
    use std::thread;
    use std::time::Duration;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/a.tgz", listener.local_addr().unwrap());
    let stop = Arc::new(AtomicBool::new(false));
    let connections = Arc::new(AtomicUsize::new(0));
    let worker_stop = Arc::clone(&stop);
    let worker_connections = Arc::clone(&connections);
    let worker = thread::spawn(move || {
        loop {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    worker_connections.fetch_add(1, Ordering::SeqCst);
                    if let Err(error) = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n") {
                        eprintln!("canary response failed: {error}");
                    }
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => {
                    if worker_stop.load(Ordering::SeqCst) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Err(error) => panic!("canary listener failed: {error}"),
            }
        }
    });
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("common");
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    fs::create_dir_all(root.join("rewrite")).unwrap();
    for (path, contents) in [
        ("Dockerfile", format!("FROM scratch\nRUN curl -fsSLo a.tgz {url}\n")),
        (
            "go.mod",
            format!("module example.com/fixture\n\ngo 1.22\n\nrequire example.com/dependency v1.0.0 // {url}\n"),
        ),
        (
            "package.json",
            format!(r#"{{"name":"fixture","version":"1.0.0","dependencies":{{"fixture":"{url}"}}}}"#),
        ),
        (
            ".github/workflows/ci.yml",
            format!(
                "name: fixture\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    container: {url}\n    steps:\n      - run: echo hello\n"
            ),
        ),
        ("README.md", format!("[fixture]({url})\n")),
        (
            "openapi.yaml",
            format!(
                "openapi: 3.0.0\ninfo:\n  title: fixture\n  version: 1.0.0\nservers:\n  - url: {url}\npaths:\n  /example:\n    get:\n      responses:\n        '200':\n          description: OK\n          content:\n            application/json:\n              schema:\n                $ref: '{url}#/components/schemas/Example'\n        '404':\n          $ref: '{url}#/components/responses/NotFound'\n"
            ),
        ),
        (
            "rewrite/org.openrewrite.java.table.TypeUses.csv",
            format!("Source file,Concrete type\nsrc/Example.java,{url}\n"),
        ),
    ] {
        fs::write(root.join(path), contents).unwrap();
    }

    // These require a checkout or may run ecosystem tools, rather than being files-only:
    let excluded = [
        "typescript-public-api",
        "rust-public-api",
        "go-public-api",
        "go-request-flows",
        "swift-public-api",
        "cargo-dependencies",
        "swift-package-dependencies",
        "nuget-dependencies",
        "terraform-infrastructure",
        "azure-what-if",
        "kubernetes-resources",
        "tetragon-policies",
        "dotnet-public-api",
        "dotnet-di",
        "effect-di",
        "nestjs-di",
        "spring-di",
        "efcore-schema",
        "django-schema",
        "scip-file-references",
        "command-output",
        "mcp-server",
    ];
    let actual_excluded: Vec<_> = EXTRACTORS
        .iter()
        .filter(|extractor| {
            let descriptor = (extractor.descriptor)();
            descriptor.access != Access::Files || descriptor.trust != Trust::None
        })
        .map(|extractor| extractor.id)
        .collect();
    assert_eq!(actual_excluded, excluded, "update the excluded built-ins and their reason");

    for extractor in EXTRACTORS {
        let descriptor = (extractor.descriptor)();
        if descriptor.access != Access::Files || descriptor.trust != Trust::None {
            continue;
        }
        // python-public-api reads every source through the Context, then parses them with the host's Python, a helper
        // that ships with Projections and imports only the standard library, run isolated (`-I -S -B`) outside the
        // repository with the sources on stdin. django-migrations runs its program with the same Python, isolated, and the
        // program reads the migrations as text through the SDK and runs nothing else. That one tool run is each one's
        // exception, in the isolation check too.
        // ecto-schema and phoenix-routes run their programs with the machine's Elixir, which compiles the SDK and their
        // libraries in memory and reads the sources as text through the SDK, from the runner's copy with no links in it,
        // and runs nothing else.
        if matches!(
            extractor.id,
            "python-public-api" | "django-migrations" | "ecto-schema" | "phoenix-routes"
        ) {
            continue;
        }
        // php-public-api runs its program with the machine's PHP outside the repository, without php.ini, and the
        // program reads the sources as text through the PHP SDK and runs nothing else. That one tool run is its
        // exception; its own tests run it.
        if extractor.id == "php-public-api" {
            continue;
        }
        // php-public-api, laravel-schema and laravel-routes run their programs with the machine's PHP outside the
        // repository, without php.ini, and each program reads the sources as text through the PHP SDK and runs nothing
        // else. That one tool run is each one's exception; their own tests run them.
        if matches!(extractor.id, "php-public-api" | "laravel-schema" | "laravel-routes") {
            continue;
        }
        // go-orm-schema reads every source through its program, the Go SDK's, which uses only Go's standard library and
        // is run with the machine's Go outside the repository, isolated from the user's Go settings, with no proxy. That
        // one tool run is its exception; its native test runs it.
        if extractor.id == "go-orm-schema" {
            continue;
        }
        // nestjs-routes reads every source through its library, the TypeScript SDK's, which the Node helper shipped with
        // Projections runs with the machine's Node.js, outside the repository: it reads the revision's files through the
        // request and runs nothing else. That one tool run is its exception; its tests run it.
        // aspire-app-model reads every source through its program, the .NET SDK's, run with the machine's `dotnet`
        // outside the repository, with no trust and no network. That one tool run is its exception; its native test runs
        // it.
        if extractor.id == "nestjs-routes" || extractor.id == "aspire-app-model" {
            continue;
        }
        // jpa-schema reads every source through its program, a prebuilt jar of the Java SDK and its library, which uses
        // only the JDK's standard library and is run with the machine's Java outside the repository, with none of the
        // user's Java options. That one tool run is its exception; the CLI's first-party comparison runs it.
        if extractor.id == "jpa-schema" {
            continue;
        }
        let subject_root = scratch.path().join(extractor.id);
        let subject = if let Some(subject) = canary_fixture(extractor.id, &subject_root, &url) {
            subject
        } else {
            copy_canary_fixture(&root, &subject_root);
            match extractor.id {
                "workspace-dependencies" => "package.json",
                "repository-map" => "README.md",
                "go-dependencies" => "go.mod",
                "github-actions-jobs" => ".github/workflows/ci.yml",
                "openrewrite-data-tables" => "rewrite/org.openrewrite.java.table.TypeUses.csv",
                "code-statistics" => "Dockerfile",
                "openapi-spec" => "openapi.yaml",
                "renderer-scenarios" => {
                    fs::write(
                        subject_root.join("scenarios.json"),
                        json!({
                            "format": "projections.scenarios", "version": 0, "title": url, "renderer": "graph",
                            "scenarios": [{"id": "snapshot", "title": "Snapshot", "extraction": {
                                "protocolVersion": 0, "schema": "graph/v0",
                                "entities": [{"id": "url", "kind": "service", "label": url}], "relationships": []
                            }}]
                        })
                        .to_string(),
                    )
                    .unwrap();
                    "scenarios.json"
                }
                _ => panic!("{} needs a representative canary fixture", extractor.id),
            }
        };
        let inputs = match extractor.id {
            "github-actions-jobs" => json!({"workflowPath": ".github/workflows/ci.yml"}),
            "openapi-spec" => json!({"document": "openapi.yaml"}),
            "openrewrite-data-tables" => json!({"tables": "rewrite"}),
            "prisma-schema" => json!({"schema": "schema.prisma"}),
            _ => descriptor.template_inputs.unwrap_or_else(|| json!({})),
        };
        let attempts = Arc::new(AtomicUsize::new(0));
        let definition = json!({"id": "subject", "extractor": extractor.id, "inputs": inputs});
        let cx = canary_context(&subject_root, definition, &attempts);
        let extraction = (extractor.collect)(&cx).unwrap_or_else(|error| panic!("{}: {error:#}", extractor.id));
        assert_eq!(attempts.load(Ordering::SeqCst), 0, "{} attempted to run a tool", extractor.id);
        // Where the URL is a field naming a remote input, the extraction shows the field was read.
        let read = match extractor.id {
            "python-dependencies" => extraction["metadata"]["skipped"]
                .as_array()
                .is_some_and(|skipped| skipped.contains(&json!(["requirements.txt", format!("-r {url}")]))),
            "bundler-dependencies" => ["devise", "rails"].iter().all(|name| {
                extraction["entities"].as_array().unwrap().iter().any(|entity| {
                    entity["label"] == *name && entity["data"]["source"].as_str().is_some_and(|source| source.ends_with(&url))
                })
            }),
            _ => true,
        };
        assert!(read, "{} didn't read the remote field naming {url}: {extraction}", extractor.id);
        assert!(
            !extraction["entities"].as_array().unwrap().is_empty(),
            "{} subject was not read",
            extractor.id
        );
        assert!(
            extraction.to_string().contains(subject),
            "{} output does not identify its URL-bearing subject {subject}",
            extractor.id
        );
        if extractor.id == "openapi-spec" {
            assert_eq!(extraction["entities"][0]["data"]["signature"], "() → 200: Example, 404: NotFound");
        }
        assert_eq!(
            connections.load(Ordering::SeqCst),
            0,
            "{} connected to a repository URL",
            extractor.id
        );
    }
    stop.store(true, Ordering::SeqCst);
    worker.join().unwrap();
    assert_eq!(connections.load(Ordering::SeqCst), 0, "an extractor connected to a repository URL");
}

#[test]
fn files_only_canary_records_even_ignored_tool_errors() {
    use projections_extractor_sdk::testing::context;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    let scratch = tempfile::tempdir().unwrap();
    let definition = json!({"id": "subject", "extractor": "test"});
    let attempts = Arc::new(AtomicUsize::new(0));
    let cx = canary_context(scratch.path(), definition.clone(), &attempts);
    // An extractor that ignores the error, with the trust check and without it.
    assert!(cx.tool("curl").arg("https://example.invalid").run().is_err());
    assert!(cx.tool("curl").arg("https://example.invalid").skip_trust_check().run().is_err());
    assert_eq!(attempts.load(Ordering::SeqCst), 2);

    // An untrusted context refuses an ordinary run before its runner, which would then count nothing.
    let untrusted = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&untrusted);
    let cx = context(scratch.path(), definition).with_tools(move |_| {
        counted.fetch_add(1, Ordering::SeqCst);
        Err(anyhow::anyhow!("tool attempted"))
    });
    assert!(cx.tool("curl").arg("https://example.invalid").run().is_err());
    assert_eq!(untrusted.load(Ordering::SeqCst), 0);
}

#[test]
fn descriptors_match_their_registered_ids_and_ids_are_unique() {
    let mut seen = std::collections::BTreeSet::new();
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        assert_eq!((extractor.descriptor)().id, *id);
        assert_eq!(extractor.id, *id);
        assert!(seen.insert(*id), "{id} is registered twice");
        // An extractor that only reads files is a function of them.
        let descriptor = (extractor.descriptor)();
        if descriptor.access == projections_extractor_sdk::Access::Files {
            assert_eq!(descriptor.determinism, projections_extractor_sdk::Determinism::Pure, "{id}");
        }
    }
    assert_eq!(IDS.len(), EXTRACTORS.len());
}

#[test]
fn every_built_in_that_may_run_a_tool_says_whose_packages_it_reads() {
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        let checkout = (extractor.descriptor)().access == projections_extractor_sdk::Access::Checkout;
        assert!(
            !checkout || PACKAGES.iter().any(|(listed, _)| listed == id),
            "{id} is missing from PACKAGES"
        );
    }
    for (id, _) in PACKAGES {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
    }
    assert_eq!(packages("dotnet-public-api"), Packages::Of(&[Ecosystem::DotNet]));
    assert_eq!(packages("github-actions-jobs"), Packages::Of(&[]));
    assert_eq!(packages("no-such-extractor"), Packages::Any);
}

#[test]
fn every_link_free_built_in_names_operating_systems_once() {
    for (id, systems, _) in LINK_FREE {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
        assert!(!systems.is_empty(), "{id} names no operating system");
        for (index, system) in systems.iter().enumerate() {
            assert!(["linux", "macos", "windows"].contains(system), "{id} names {system}");
            assert!(!systems[..index].contains(system), "{id} names {system} twice");
        }
    }
    assert!(link_free("no-such-extractor", &json!({})).is_empty());
    // jpa-schema reads a snapshot in Rust, with no copy.
    assert_eq!(link_free("jpa-schema", &json!({})), ["macos", "windows"]);
    assert!(link_free("jpa-schema", &json!({"snapshot": "schema.json"})).is_empty());
    // A built-in on the TypeScript SDK reads the runner's copy on Windows, where Node can't refuse a link itself.
    assert_eq!(link_free("nestjs-routes", &json!({})), ["windows"]);
}

#[test]
fn every_built_in_that_runs_a_tool_says_what_it_reaches_over_the_network() {
    for (id, extractor) in IDS.iter().zip(EXTRACTORS) {
        let runs_tools = (extractor.descriptor)().trust == projections_extractor_sdk::Trust::WhenExecutingTools;
        assert!(
            !runs_tools || TOOLS.iter().any(|(listed, ..)| listed == id),
            "{id} is missing from TOOLS"
        );
    }
    for (id, ..) in TOOLS {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
    }
    let definition = |extractor: &str, inputs: Value| json!({"extractor": extractor, "inputs": inputs});
    // A live service, unless a saved result is read.
    let live = network(&definition("azure-what-if", json!({"templateFile": "main.bicep"}))).unwrap();
    assert_eq!(live.kind, projections_extractor_sdk::NetworkKind::LiveService);
    assert!(network(&definition("azure-what-if", json!({"whatIfJsonPath": "w.json"}))).is_none());
    assert_eq!(
        network(&definition("terraform-infrastructure", json!({}))).unwrap().kind,
        projections_extractor_sdk::NetworkKind::LiveService
    );
    assert!(network(&definition("terraform-infrastructure", json!({"planPath": "p.tfplan"}))).is_none());
    // A registry, with an offline mode or none.
    let cargo = network(&definition("cargo-dependencies", json!({}))).unwrap();
    assert_eq!(cargo.offline, projections_extractor_sdk::Offline::Supported);
    let restore = network(&definition("nuget-dependencies", json!({}))).unwrap();
    assert!(matches!(restore.offline, projections_extractor_sdk::Offline::Unavailable(Some(_))));
    assert!(network(&definition("nuget-dependencies", json!({"assetsPaths": ["a.json"]}))).is_none());
    // A chart's dependencies, fetched only with remote use, and rendered without them offline.
    let chart = network(&definition("kubernetes-resources", json!({"helm": {"chart": "charts/app"}}))).unwrap();
    assert!(chart.remote_only && chart.offline == projections_extractor_sdk::Offline::Supported);
    assert!(network(&definition("kubernetes-resources", json!({"paths": ["deploy/*.yaml"]}))).is_none());
    // Nothing, for a built-in that reads files or runs only the project's own compiler, or a custom extractor.
    assert!(network(&definition("typescript-public-api", json!({}))).is_none());
    assert!(network(&definition("github-actions-jobs", json!({}))).is_none());
    // A built-in that reads files with the machine's Node.js names it, so doctor and explore can say when it's missing.
    assert!(network(&definition("nestjs-routes", json!({}))).is_none());
    assert_eq!(programs(&definition("nestjs-routes", json!({})))[0].program, "node");
    assert!(network(&json!({"extractor": {"command": ["npx", "-y", "tool"]}})).is_none());
}

#[test]
fn offline_hints_for_a_snapshot_name_the_input_rather_than_a_command() {
    for id in ["dotnet-di", "dotnet-public-api", "efcore-schema", "spring-di"] {
        let need = network(&json!({"extractor": id, "inputs": {"project": "App"}})).unwrap();
        let projections_extractor_sdk::Offline::Unavailable(Some(instead)) = need.offline else {
            panic!("{id} has no offline hint");
        };
        assert_eq!(instead, projections_extractor_sdk::OFFLINE_FROM_SNAPSHOT, "{id}");
        assert!(instead.starts_with("set inputs.snapshot to "), "{id}: {instead}");
        assert!(
            network(&json!({"extractor": id, "inputs": {"snapshot": "s.json"}})).is_none(),
            "{id}"
        );
    }
}

#[test]
fn identity_versions_name_registered_extractors() {
    for (id, version) in IDENTITY_VERSIONS {
        assert!(IDS.contains(id), "{id} is no built-in extractor");
        assert!(version.parse::<u32>().is_ok_and(|number| number > 1), "{id}: {version}");
    }
    assert_eq!(identity_version("cargo-dependencies"), "2");
    assert_eq!(identity_version("nestjs-di"), "4");
    assert_eq!(identity_version("spring-di"), "2");
    assert_eq!(identity_version("dotnet-public-api"), "3");
    assert_eq!(identity_version("dotnet-di"), "3");
    assert_eq!(identity_version("aspire-app-model"), "2");
    assert_eq!(identity_version("swift-public-api"), "2");
    assert_eq!(identity_version("workspace-dependencies"), "2");
}

#[test]
fn extractors_that_only_read_files_keep_the_static_timeout_and_toolchains_get_minutes() {
    for extractor in EXTRACTORS {
        let descriptor = (extractor.descriptor)();
        let id = extractor.id;
        assert!(extractor.timeout_ms <= 3_600_000, "{id} exceeds the longest execution.timeoutMs");
        if descriptor.access == projections_extractor_sdk::Access::Files && descriptor.trust == Trust::None {
            assert_eq!(extractor.timeout_ms, STATIC_TIMEOUT_MS, "{id}");
        } else if descriptor.trust != Trust::None {
            // Minutes: three to five, or what a cold run on a small machine was seen to need.
            assert!(
                (180_000..=300_000).contains(&extractor.timeout_ms)
                    || [GO_PUBLIC_API_TIMEOUT_MS, NUGET_DEPENDENCIES_TIMEOUT_MS].contains(&extractor.timeout_ms),
                "{id}"
            );
        }
        // A proposal relies on the default rather than writing a shorter timeout of its own.
        if let Some(timeout) = descriptor
            .template_execution
            .as_ref()
            .and_then(|execution| execution["timeoutMs"].as_u64())
        {
            assert!(timeout >= extractor.timeout_ms, "{id}'s template shortens its default");
        }
    }
    assert_eq!(default_timeout_ms("dotnet-di"), Some(300_000));
    assert_eq!(default_timeout_ms("github-actions-jobs"), Some(STATIC_TIMEOUT_MS));
    assert_eq!(default_timeout_ms("no-such-extractor"), None);
}

#[test]
fn public_api_templates_name_the_api_compatibility_comparator() {
    let catalog = catalog();
    let comparator = |id: &str| {
        catalog["extractors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|extractor| extractor["id"] == id)
            .unwrap()["template"]["comparator"]
            .clone()
    };
    for (id, _) in COMPARATORS {
        assert_eq!(comparator(id), "api-compatibility", "{id}");
    }
    // Only the ecosystems the comparator has rules for.
    assert!(comparator("swift-public-api").is_null());
    assert!(comparator("workspace-dependencies").is_null());
}
