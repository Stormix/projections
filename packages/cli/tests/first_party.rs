//! First-party components get no privileges. A built-in extractor is a process
//! speaking the public extractor protocol, so a definition that runs it as a
//! custom extractor command, `projections __extract <id>`, gets exactly the
//! extraction the built-in definition does.

mod support;

use projections_cli::extractors;
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[cfg(unix)]
#[path = "../src/test_support.rs"]
mod test_support;

const EXECUTABLE: &str = env!("CARGO_BIN_EXE_projections");

fn extractors() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors").canonicalize().unwrap()
}

fn copy(source: &Path, destination: &Path) {
    if source.is_dir() {
        fs::create_dir_all(destination).unwrap();
        for entry in fs::read_dir(source).unwrap() {
            let entry = entry.unwrap();
            copy(&entry.path(), &destination.join(entry.file_name()));
        }
    } else {
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        fs::copy(source, destination).unwrap();
    }
}

fn git(root: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(args)
        .current_dir(root)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// Whether Python 3, which `python-public-api` parses with, is on PATH under one of the launchers it tries.
fn python_toolchain() -> bool {
    [&["python3"][..], &["python"], &["py", "-3"]].iter().any(|launcher| {
        Command::new(launcher[0])
            .args(&launcher[1..])
            .args(["-c", "import sys; sys.exit(sys.version_info < (3, 9))"])
            .output()
            .is_ok_and(|output| output.status.success())
    })
}

/// Whether PHP 8.3 or newer, which runs the PHP built-ins' programs, is on PATH.
fn php() -> bool {
    Command::new("php")
        .args(["-n", "-r", "exit(PHP_VERSION_ID < 80300 ? 1 : 0);"])
        .output()
        .is_ok_and(|output| output.status.success())
}

/// Whether a JDK 17 or newer is on PATH, which builds `jpa-schema`'s program and runs it: its `javac -version` names
/// its feature release (`javac 21.0.13`, or `javac 1.8.0_402` for Java 8).
fn jdk() -> bool {
    let Ok(output) = Command::new("javac").arg("-version").output() else {
        return false;
    };
    let said = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let feature = said
        .split_whitespace()
        .skip_while(|word| *word != "javac")
        .nth(1)
        .and_then(|version| version.split(['.', '_', '-', '+']).next())
        .and_then(|feature| feature.parse::<u32>().ok());
    output.status.success() && feature.is_some_and(|feature| feature >= JAVA_FLOOR)
}

/// The oldest Java the Java built-ins' programs build and run on: the Java SDK's floor.
const JAVA_FLOOR: u32 = 17;

/// Whether the TypeScript extractors' toolchain is present: Node.js on PATH and
/// the built Node helper.
/// Whether Node runs, for `mcp-server`'s fixture server.
/// Whether Go new enough to build `go-orm-schema`'s program is on PATH, which runs it.
fn go() -> bool {
    let Ok(output) = Command::new("go").args(["env", "GOVERSION"]).output() else {
        return false;
    };
    let version = String::from_utf8_lossy(&output.stdout);
    let mut parts = version.trim().trim_start_matches("go").split('.');
    let number = |part: Option<&str>| {
        part.map(|part| part.chars().take_while(char::is_ascii_digit).collect::<String>())
            .and_then(|digits| digits.parse::<u64>().ok())
    };
    output.status.success()
        && (number(parts.next()), number(parts.next()))
            >= (
                Some(projections_extractor_go_support::MINIMUM_GO.0),
                Some(projections_extractor_go_support::MINIMUM_GO.1),
            )
}

/// Whether `aspire-app-model`'s program, which the CLI's build embeds when it is published, runs here: on a .NET 10
/// runtime on PATH.
fn aspire_program() -> bool {
    let published = extractors().join("sdk-dotnet/cmd/publish/Projections.AspireAppModel.dll").is_file();
    published
        && Command::new("dotnet").arg("--list-runtimes").output().is_ok_and(|output| {
            String::from_utf8_lossy(&output.stdout).lines().any(|line| {
                line.strip_prefix("Microsoft.NETCore.App ")
                    .and_then(|version| version.split('.').next()?.parse::<u32>().ok())
                    .is_some_and(|major| major >= 10)
            })
        })
}

fn node() -> bool {
    Command::new("node")
        .arg("--version")
        .output()
        .is_ok_and(|output| output.status.success())
}

fn node_toolchain() -> bool {
    let helper = extractors().join("typescript-support/dist/extractor.mjs");
    helper.is_file()
        && Command::new("node")
            .arg("--version")
            .output()
            .is_ok_and(|output| output.status.success())
}

/// Each built-in extractor with inputs that need no toolchain beyond Node.js:
/// pre-exported snapshots, imported tool output, or a shell command.
fn cases(root: &Path) -> Vec<(&'static str, Value)> {
    let fixtures = |id: &str| extractors().join(id).join("tests/fixtures");
    copy(&fixtures("workspace-dependencies").join("npm"), &root.join("npm"));
    copy(&fixtures("cargo-dependencies"), &root.join("cargo"));
    copy(&fixtures("swift-package-dependencies").join("harbor"), &root.join("swift"));
    copy(&fixtures("xcode-modules").join("harbor-app"), &root.join("xcode"));
    copy(
        &fixtures("openrewrite-data-tables").join("junit5-migration/after/rewrite"),
        &root.join("openrewrite"),
    );
    copy(
        &fixtures("swift-public-api").join("compatibility/after.symbols"),
        &root.join("swift-api"),
    );
    copy(&fixtures("nuget-dependencies"), &root.join("nuget"));
    copy(&fixtures("python-dependencies").join("uv-workspace"), &root.join("python"));
    copy(
        &fixtures("bundler-dependencies").join("rails-app/v2/Gemfile.lock.fixture"),
        &root.join("bundler/Gemfile.lock"),
    );
    copy(
        &fixtures("go-dependencies").join("go-cli/v2/go.mod.fixture"),
        &root.join("go/go.mod"),
    );
    copy(&fixtures("mix-dependencies").join("phoenix-app/v2"), &root.join("mix"));
    for file in [
        "composer.json",
        "composer.lock",
        "packages/billing/composer.json",
        "packages/catalog/composer.json",
        "packages/search/composer.json",
        "packages/support/composer.json",
    ] {
        copy(
            &fixtures("composer-dependencies").join(format!("storefront/v2/{file}.fixture")),
            &root.join("composer").join(file),
        );
    }
    copy(
        &fixtures("terraform-infrastructure").join("aws/base.plan.json"),
        &root.join("terraform/plan.json"),
    );
    copy(
        &fixtures("terraform-modules").join("network/after"),
        &root.join("terraform-modules"),
    );
    copy(&fixtures("kubernetes-resources").join("shop/after"), &root.join("kubernetes"));
    copy(&fixtures("azure-what-if").join("base"), &root.join("azure"));
    copy(&fixtures("aspire-app-model").join("shop/after"), &root.join("aspire"));
    copy(&fixtures("rust-public-api").join("minimal.json"), &root.join("rust/rustdoc.json"));
    copy(
        &fixtures("github-actions-jobs").join("workflow.yml"),
        &root.join("workflows/ci.yml"),
    );
    copy(&fixtures("prisma-schema").join("schema.prisma"), &root.join("prisma/schema.prisma"));
    copy(&fixtures("jpa-schema").join("clinic/src/main"), &root.join("jpa"));
    copy(&fixtures("django-migrations").join("bookshop"), &root.join("django"));
    copy(&fixtures("rails-schema").join("storefront/db"), &root.join("rails/db"));
    copy(&fixtures("rails-routes").join("storefront/config"), &root.join("rails/config"));
    copy(&fixtures("ecto-schema").join("storefront/v2"), &root.join("phoenix"));
    copy(&fixtures("phoenix-routes").join("storefront/v2/lib"), &root.join("phoenix/lib"));
    copy(&fixtures("laravel-schema").join("helpdesk/v2"), &root.join("laravel"));
    copy(&fixtures("laravel-routes").join("helpdesk/v2"), &root.join("laravel"));
    copy(&fixtures("nestjs-routes").join("orders/v2"), &root.join("nestjs"));
    copy(&fixtures("go-orm-schema").join("forge/v2"), &root.join("go-orm"));
    copy(&fixtures("sql-schema").join("billing/v2"), &root.join("sql"));
    copy(
        &fixtures("drizzle-schema").join("library/postgresql/1.0/drizzle"),
        &root.join("drizzle/migrations"),
    );
    copy(&fixtures("openapi-spec").join("petstore/after"), &root.join("openapi"));
    copy(&fixtures("graphql-schema").join("storefront/after"), &root.join("graphql"));
    copy(&fixtures("scip-file-references").join("scip-typescript"), &root.join("scip"));
    copy(&fixtures("tetragon-policies").join("library/repo/policies"), &root.join("tetragon"));
    copy(
        &fixtures("github-agentic-workflows").join("public/.github"),
        &root.join("agentic/.github"),
    );
    for (id, file) in [
        ("dotnet-public-api", "api.json"),
        ("dotnet-di", "di.json"),
        ("efcore-schema", "schema.json"),
        ("nestjs-di", "nestjs.json"),
        ("spring-di", "spring.json"),
        ("django-schema", "django.extraction.json"),
    ] {
        copy(&fixtures(id).join(file), &root.join("snapshots").join(id).join(file));
    }
    // Renderer scenarios, one compared: the built-in and the command both compare in the CLI's sandbox.
    let graph = |ids: &[&str]| {
        json!({"protocolVersion": 0, "schema": "graph/v0", "relationships": [],
            "entities": ids.iter().map(|id| json!({"id": id, "kind": "service", "label": id})).collect::<Vec<_>>()})
    };
    fs::create_dir_all(root.join("scenarios")).unwrap();
    fs::write(
        root.join("scenarios/scenarios.json"),
        serde_json::to_vec_pretty(
            &json!({"format": "projections.scenarios", "version": 0, "renderer": "graph", "scenarios": [
                {"id": "one", "title": "One revision", "extraction": graph(&["a"])},
                {"id": "split", "title": "A split", "before": graph(&["a"]), "after": graph(&["b", "c"])}
            ]}),
        )
        .unwrap(),
    )
    .unwrap();
    let snapshot = |id: &str, file: &str| json!({"snapshot": format!("snapshots/{id}/{file}")});
    let mut cases = vec![
        ("workspace-dependencies", json!({"root": "npm"})),
        ("repository-map", json!({})),
        ("code-statistics", json!({})),
        ("cargo-dependencies", json!({"metadataPath": "cargo/cargo-metadata.json"})),
        ("swift-package-dependencies", json!({"root": "swift"})),
        ("xcode-modules", json!({"projects": ["xcode/Harbor.xcodeproj"]})),
        ("openrewrite-data-tables", json!({"tables": "openrewrite"})),
        ("swift-public-api", json!({"symbolGraphPath": "swift-api", "modules": ["Ledger"]})),
        ("nuget-dependencies", json!({"assetsPaths": ["nuget/nuget/project.assets.json"]})),
        ("python-dependencies", json!({"root": "python"})),
        ("bundler-dependencies", json!({"lockfile": "bundler/Gemfile.lock"})),
        ("go-dependencies", json!({"module": "go"})),
        ("mix-dependencies", json!({"root": "mix"})),
        ("composer-dependencies", json!({"root": "composer"})),
        ("terraform-infrastructure", json!({"planJsonPath": "terraform/plan.json"})),
        ("terraform-modules", json!({"include": ["terraform-modules/**/*.tf"]})),
        (
            "azure-what-if",
            json!({"whatIfJsonPath": "azure/what-if.json", "templateJsonPath": "azure/main.json"}),
        ),
        ("kubernetes-resources", json!({"paths": ["kubernetes/**/*.yaml"]})),
        ("rust-public-api", json!({"rustdocJson": "rust/rustdoc.json"})),
        ("github-actions-jobs", json!({"workflowPath": "workflows/ci.yml"})),
        ("github-agentic-workflows", json!({"paths": ["agentic/.github/workflows/*.md"]})),
        ("prisma-schema", json!({"schema": "prisma/schema.prisma"})),
        ("django-migrations", json!({"apps": ["django/**"], "userModel": "accounts.User"})),
        ("rails-schema", json!({"schema": "rails/db/schema.rb"})),
        ("rails-routes", json!({"routes": "rails/config/routes.rb"})),
        (
            "ecto-schema",
            json!({"paths": ["phoenix/lib"], "migrations": "phoenix/priv/repo/migrations"}),
        ),
        ("phoenix-routes", json!({"router": "phoenix/lib/storefront_web/router.ex"})),
        ("sql-schema", json!({"migrations": "sql/db/migrations"})),
        ("drizzle-schema", json!({"out": "drizzle/migrations"})),
        ("openapi-spec", json!({"document": "openapi/openapi.yaml"})),
        ("graphql-schema", json!({"paths": ["graphql/schema/*.graphql"]})),
        ("renderer-scenarios", json!({"include": ["scenarios/**/scenarios.json"]})),
        (
            "tetragon-policies",
            json!({"paths": ["tetragon/**/*.yaml"], "namespace": "security"}),
        ),
        ("scip-file-references", json!({"index": "scip/index.scip", "root": "scip"})),
        ("dotnet-public-api", snapshot("dotnet-public-api", "api.json")),
        ("dotnet-di", snapshot("dotnet-di", "di.json")),
        ("efcore-schema", snapshot("efcore-schema", "schema.json")),
        ("nestjs-di", snapshot("nestjs-di", "nestjs.json")),
        ("spring-di", snapshot("spring-di", "spring.json")),
        ("django-schema", snapshot("django-schema", "django.extraction.json")),
    ];
    #[cfg(unix)]
    {
        // A stand-in for go-public-api's Go program: the extractor protocol, without Go.
        let helper = root.join("tools/go-helper");
        fs::create_dir_all(helper.parent().unwrap()).unwrap();
        test_support::write_executable(
            &helper,
            "#!/bin/sh\nprintf '%s' '{\"protocolVersion\":0,\"schema\":\"api/v0\",\"entities\":[{\"id\":\"go:example.Reader\",\"kind\":\"interface\",\"label\":\"Reader\",\"data\":{\"signature\":\"type Reader interface{ Read() }\"}}],\"relationships\":[],\"metadata\":{\"ecosystem\":\"go\"}}'\n",
        );
        // The repository's Go module is the go-dependencies fixture's, below `go`.
        cases.push((
            "go-public-api",
            json!({"goHelperPath": helper, "module": "go", "patterns": ["./..."]}),
        ));
        // A stand-in for its flows mode: one route and the handler that serves it.
        let flows = root.join("tools/go-flows-helper");
        test_support::write_executable(
            &flows,
            "#!/bin/sh\nprintf '%s' '{\"protocolVersion\":0,\"schema\":\"architecture/v0\",\"entities\":[{\"id\":\"route:GET /health\",\"kind\":\"route\",\"label\":\"GET /health\",\"data\":{\"method\":\"GET\",\"path\":\"/health\"}},{\"id\":\"func:api.health\",\"kind\":\"handler\",\"label\":\"health\",\"data\":{\"function\":\"func:api.health\"}}],\"relationships\":[{\"id\":\"calls:route:GET /health->func:api.health\",\"kind\":\"calls\",\"from\":\"route:GET /health\",\"to\":\"func:api.health\"}],\"metadata\":{\"ecosystem\":\"go\"}}'\n",
        );
        cases.push((
            "go-request-flows",
            json!({"goHelperPath": flows, "module": "go", "patterns": ["./..."]}),
        ));
        cases.push((
            "command-output",
            json!({"commands": [{"id": "greeting", "label": "Greeting", "command": ["/bin/sh", "-c", "printf 'hello\\n'"]}]}),
        ));
    }
    if node() {
        // The fixture server, a dependency-free Node script, started by its own command.
        copy(&fixtures("mcp-server").join("notes/after"), &root.join("mcp"));
        cases.push(("mcp-server", json!({"command": ["node", "server.mjs"], "directory": "mcp"})));
    }
    if jdk() {
        assert!(support::java_programs(), "jpa-schema's program can't be built with the JDK on PATH");
        cases.push(("jpa-schema", json!({"sources": ["jpa"]})));
    } else {
        eprintln!("jpa-schema is not compared: it needs a JDK 17 or newer on PATH, which builds and runs its program");
    }
    if go() {
        cases.push(("go-orm-schema", json!({"paths": ["go-orm"]})));
    } else {
        eprintln!("go-orm-schema is not compared: it needs Go on PATH, which runs its program");
    }
    if php() {
        copy(&fixtures("php-public-api").join("ledgerkit/v2"), &root.join("php-api"));
        cases.push(("php-public-api", json!({"root": "php-api"})));
        cases.push(("laravel-schema", json!({"application": "laravel"})));
        cases.push(("laravel-routes", json!({"application": "laravel"})));
    } else {
        eprintln!(
            "php-public-api, laravel-schema and laravel-routes are not compared: they need PHP 8.3 or newer on PATH, which runs their programs"
        );
    }
    if aspire_program() {
        cases.push(("aspire-app-model", json!({"include": ["aspire/**/*.cs"]})));
    } else {
        eprintln!("aspire-app-model is not compared: its program needs publishing and a .NET 10 runtime on PATH");
    }
    if python_toolchain() {
        copy(&fixtures("python-public-api").join("tinyconf"), &root.join("python-api"));
        cases.push(("python-public-api", json!({"root": "python-api"})));
    } else {
        eprintln!("python-public-api is not compared: it needs Python 3.9 or newer on PATH");
    }
    if node_toolchain() {
        let opensource = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        for file in [
            "packages/schemas/package.json",
            "packages/schemas/tsconfig.json",
            "packages/schemas/src",
            "tsconfig.base.json",
        ] {
            copy(&opensource.join(file), &root.join("api").join(file));
        }
        // The compiler and project dependencies, installed from this workspace's lockfile.
        for package in [
            "node_modules/typescript",
            "node_modules/typebox",
            "node_modules/effect",
            "node_modules/@standard-schema/spec",
            "node_modules/fast-check",
            "node_modules/pure-rand",
        ] {
            copy(&opensource.join(package), &root.join(package));
        }
        cases.push((
            "typescript-public-api",
            json!({"tsconfig": "api/packages/schemas/tsconfig.json", "entrypoints": {".": "api/packages/schemas/src/index.ts"}}),
        ));
        copy(&extractors().join("typescript-support/test/fixtures/effect"), &root.join("effects"));
        cases.push(("effect-di", json!({"tsconfig": "effects/tsconfig.json"})));
        cases.push(("nestjs-routes", json!({"sources": "nestjs/src"})));
    } else {
        eprintln!(
            "typescript-public-api, effect-di and nestjs-routes are not compared: they need Node.js and the built Node helper (npm run build)"
        );
    }
    cases
}

#[test]
fn every_built_in_extractor_runs_identically_as_a_custom_extractor_command() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("repository");
    fs::create_dir_all(root.join(".projections")).unwrap();
    let cases = cases(&root);
    fs::write(root.join(".gitignore"), "node_modules\n").unwrap();
    for (id, inputs) in &cases {
        let builtin = json!({"id": id, "extractor": id, "renderer": "graph", "inputs": inputs,
            "execution": {"timeoutMs": 120000}});
        let mut command = builtin.clone();
        command["id"] = json!(format!("{id}-command"));
        command["extractor"] = json!({"command": [EXECUTABLE, "__extract", id]});
        // A built-in that reads from a copy with no links in it declares so in the catalog; as a command, it declares
        // the same systems in its definition.
        if !extractors::link_free(id, inputs).is_empty() {
            command["extractor"]["linkFree"] = json!(extractors::link_free(id, inputs));
        }
        for definition in [builtin, command] {
            fs::write(
                root.join(".projections")
                    .join(format!("{}.json", definition["id"].as_str().unwrap())),
                serde_json::to_vec_pretty(&definition).unwrap(),
            )
            .unwrap();
        }
    }
    git(&root, &["init", "-q"]);
    git(&root, &["add", "--all"]);
    git(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "fixture",
        ],
    );

    let covered: BTreeSet<&str> = cases.iter().map(|(id, _)| *id).collect();
    let java = jdk();
    let expected: BTreeSet<&str> = extractors::IDS
        .iter()
        .copied()
        .filter(|id| cfg!(unix) || !["go-public-api", "go-request-flows", "command-output"].contains(id))
        .filter(|id| node_toolchain() || !["typescript-public-api", "effect-di", "nestjs-routes"].contains(id))
        .filter(|id| python_toolchain() || *id != "python-public-api")
        .filter(|id| php() || !["php-public-api", "laravel-schema", "laravel-routes"].contains(id))
        .filter(|id| go() || *id != "go-orm-schema")
        .filter(|id| java || *id != "jpa-schema")
        .filter(|id| node() || *id != "mcp-server")
        .filter(|id| aspire_program() || *id != "aspire-app-model")
        .collect();
    assert_eq!(covered, expected, "every built-in extractor is compared");

    // A custom command is repository code, so it always needs trust; the built-in
    // runs with the same grant, so both receive the same request.
    let runner = crate::support::runner(root.clone(), true).with_executable(EXECUTABLE);
    let batch = runner.show_all("HEAD", &[]).unwrap();
    let extracted = |id: &str| {
        let result = batch["results"]
            .as_array()
            .unwrap()
            .iter()
            .find(|result| result["id"] == id)
            .unwrap_or_else(|| panic!("{id} was not extracted"));
        assert_eq!(result["status"], "extracted", "{id}: {result}");
        result["extraction"].clone()
    };
    for (id, _) in &cases {
        let builtin = extracted(id);
        let custom = extracted(&format!("{id}-command"));
        assert!(
            !builtin["extraction"]["entities"].as_array().unwrap().is_empty(),
            "{id} extracted nothing"
        );
        assert_eq!(
            serde_json::to_string(&builtin["extraction"]).unwrap(),
            serde_json::to_string(&custom["extraction"]).unwrap(),
            "{id}"
        );
        assert_eq!(builtin["digest"], custom["digest"], "{id}");
        assert_eq!(builtin["provenance"]["extractor"]["id"], *id);
    }
}

/// A commit that isn't checked out is extracted from a copy that borrows the working tree's installed packages
/// (`node_modules`, which Git ignores) as links into it. The TypeScript helper reads a dependency's declarations through
/// those links as it reads them in place, rather than refusing them as links that leave the repository.
#[test]
fn typescript_public_api_compares_a_copy_that_borrows_installed_packages() {
    if !node_toolchain() {
        eprintln!("typescript-public-api is not compared: it needs Node.js and the built Node helper (npm run build)");
        return;
    }
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("repository");
    let opensource = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    copy(&opensource.join("node_modules/typescript"), &root.join("node_modules/typescript"));
    for (file, text) in [
        (".gitignore", "node_modules\n"),
        ("package.json", r#"{"name":"ledger","types":"./index.ts"}"#),
        (
            "tsconfig.json",
            // No `types`, so the compiler reads every package under `node_modules/@types`, as most projects do.
            r#"{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true},"include":["index.ts"]}"#,
        ),
        (
            "index.ts",
            "import type {Money} from 'money'\nexport function total(rate: Money): number { return rate.amount }\n",
        ),
        ("node_modules/money/package.json", r#"{"name":"money","types":"./index.d.ts"}"#),
        (
            "node_modules/money/index.d.ts",
            "export interface Money { amount: number; currency: string }\n",
        ),
        (
            "node_modules/@types/ledger-env/package.json",
            r#"{"name":"@types/ledger-env","types":"./index.d.ts"}"#,
        ),
        (
            "node_modules/@types/ledger-env/index.d.ts",
            "declare interface LedgerEnvironment { region: string }\n",
        ),
        (
            ".projections/api/projection.json",
            r#"{"id":"api","extractor":"typescript-public-api","renderer":"graph","inputs":{"tsconfig":"tsconfig.json"},"execution":{"timeoutMs":120000}}"#,
        ),
    ] {
        fs::create_dir_all(root.join(file).parent().unwrap()).unwrap();
        fs::write(root.join(file), text).unwrap();
    }
    let commit = |root: &Path| {
        git(root, &["add", "--all"]);
        git(
            root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "fixture",
            ],
        );
    };
    git(&root, &["init", "-q"]);
    commit(&root);
    fs::write(
        root.join("index.ts"),
        "import type {Money} from 'money'\nexport function total(rate: Money): number { return rate.amount }\nexport function currency(rate: Money): string { return rate.currency }\n",
    )
    .unwrap();
    commit(&root);

    let output = Command::new(EXECUTABLE)
        .args(["compare", "HEAD~1..HEAD", "-p", "api", "--trust", "--no-cache", "--json"])
        .args(["--workspace", "fresh"])
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let document: Value = serde_json::from_slice(&output.stdout).unwrap();
    // The base side was extracted from a copy, borrowing the working tree's packages.
    assert_eq!(document["before"]["provenance"]["execution"]["strategy"], "fresh", "{document}");
    let changes = document["comparison"]["changes"].as_array().unwrap();
    assert!(
        changes
            .iter()
            .any(|change| change["id"].as_str().is_some_and(|id| id.contains("currency"))),
        "{document}"
    );
}
