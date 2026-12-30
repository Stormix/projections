use std::{env, fs, path::Path, process::Command};

#[allow(dead_code)]
#[path = "src/version.rs"]
mod version;

/// Git's output in this crate's directory, trimmed; `None` when Git or the repository isn't there.
fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

/// Sets `PROJECTIONS_VERSION`, the version the executable reports (see `src/version.rs`): the release when the
/// commit is tagged with it (or a release workflow runs for its tag), else `<next>-dev.<commit>`.
fn reported_version() {
    for variable in ["PROJECTIONS_NEXT_VERSION", "GITHUB_REF_TYPE", "GITHUB_REF_NAME"] {
        println!("cargo:rerun-if-env-changed={variable}");
    }
    // Rebuild when HEAD moves or tags change: Cargo watches a directory recursively, so a commit that writes a loose
    // branch ref over a packed one counts. Only paths that exist, since a missing one reruns every build.
    for name in ["HEAD", "packed-refs", "refs/heads", "refs/tags"] {
        if let Some(path) = git(&["rev-parse", "--path-format=absolute", "--git-path", name])
            && Path::new(&path).exists()
        {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    let commit = git(&["rev-parse", "--short=7", "HEAD"]);
    let mut tags: Vec<String> = git(&["tag", "--points-at", "HEAD"])
        .map(|tags| tags.lines().map(str::to_owned).collect())
        .unwrap_or_default();
    if env::var("GITHUB_REF_TYPE").as_deref() == Ok("tag") {
        tags.extend(env::var("GITHUB_REF_NAME").ok());
    }
    let tags: Vec<&str> = tags.iter().map(String::as_str).collect();
    let next = env::var("PROJECTIONS_NEXT_VERSION").ok().filter(|next| !next.is_empty());
    let reported =
        version::reported(env!("CARGO_PKG_VERSION"), commit.as_deref(), &tags, next.as_deref()).unwrap_or_else(|error| panic!("{error}"));
    let next = version::next_version(env!("CARGO_PKG_VERSION"), next.as_deref()).unwrap_or_else(|error| panic!("{error}"));
    println!("cargo:rustc-env=PROJECTIONS_VERSION={reported}");
    println!("cargo:rustc-env=PROJECTIONS_NEXT_RELEASE={next}");
}

fn copy(source: &Path, destination: &Path, names: &mut Vec<String>, prefix: &str) {
    fs::create_dir_all(destination).expect("Create native asset staging directory");
    for entry in fs::read_dir(source).expect("Read built Inspector assets") {
        let entry = entry.expect("Read Inspector asset entry");
        let metadata = fs::symlink_metadata(entry.path()).expect("Read Inspector asset metadata");
        assert!(!metadata.is_symlink(), "Inspector assets must not contain symlinks");
        let name = format!("{prefix}{}", entry.file_name().to_str().expect("UTF8 Inspector asset name"));
        if metadata.is_dir() {
            copy(&entry.path(), &destination.join(entry.file_name()), names, &format!("{name}/"));
        } else {
            assert!(metadata.is_file(), "Inspector assets must be regular files");
            fs::copy(entry.path(), destination.join(entry.file_name())).expect("Stage built Inspector asset");
            names.push(name);
        }
    }
}

const IGNORED: &[&str] = &[
    "bin",
    "obj",
    "node_modules",
    "target",
    "__pycache__",
    ".venv",
    ".git",
    ".cache",
    ".data",
];

/// Collects the regular files under `source` as `prefix/relative` names, skipping
/// build and tool caches.
fn tree(source: &Path, prefix: &str, files: &mut Vec<(String, std::path::PathBuf)>) {
    let mut entries: Vec<_> = fs::read_dir(source)
        .expect("Read extractor helper directory")
        .map(|entry| entry.expect("Read extractor helper entry"))
        .collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_str().expect("UTF8 extractor helper name").to_owned();
        if IGNORED.contains(&name.as_str()) {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).expect("Read extractor helper metadata");
        assert!(!metadata.is_symlink(), "Extractor helpers must not contain symlinks");
        if metadata.is_dir() {
            tree(&entry.path(), &format!("{prefix}/{name}"), files);
        } else {
            assert!(metadata.is_file(), "Extractor helpers must be regular files");
            files.push((format!("{prefix}/{name}"), entry.path()));
        }
    }
}

/// A distribution build (`PROJECTIONS_EMBED_HELPERS=1`) embeds the extractor helpers,
/// which the CLI unpacks into its per-user cache on first use. Other builds embed none
/// and resolve the helpers from their crates in this source checkout.
/// `PROJECTIONS_REQUIRE_HELPERS=1` makes a missing helper a build failure.
fn helpers(destination: &Path) -> String {
    println!("cargo:rerun-if-env-changed=PROJECTIONS_EMBED_HELPERS");
    println!("cargo:rerun-if-env-changed=PROJECTIONS_REQUIRE_HELPERS");
    let mut generated = "static HELPERS:&[(&str,&[u8])]=&[\n".to_owned();
    if env::var("PROJECTIONS_EMBED_HELPERS").as_deref() != Ok("1") {
        return generated + "];\n";
    }
    let required = env::var("PROJECTIONS_REQUIRE_HELPERS").as_deref() == Ok("1");
    let mut files = Vec::new();
    for (installed, source, description) in [
        (
            "helpers/go",
            "../extractors/sdk-go",
            "The Go SDK module, the Go built-ins' programs",
        ),
        // Interim, until the Python extractors publish to PyPI (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
        (
            "helpers/python-sdk/projections",
            "../cli/python/projections",
            "The Python SDK's module, which the Python built-ins' programs import",
        ),
        (
            "helpers/python-extractors/cmd",
            "../extractors/sdk-python/cmd",
            "The Python built-ins' programs",
        ),
        (
            "helpers/python-extractors/django/projections_django",
            "../extractors/sdk-python/django/projections_django",
            "The Django built-ins' library (django-schema's, with its helper, and django-migrations')",
        ),
        (
            "helpers/python-extractors/python/projections_python",
            "../extractors/sdk-python/python/projections_python",
            "The Python built-ins' library, with python-public-api's helper",
        ),
        // Interim, until the PHP extractors publish to Packagist (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
        (
            "helpers/php-extractors/autoload.php",
            "../extractors/sdk-php/autoload.php",
            "The PHP SDK's autoloader, which the PHP built-ins' programs load",
        ),
        (
            "helpers/php-extractors/src",
            "../extractors/sdk-php/src",
            "The PHP SDK, which the PHP built-ins' programs run on",
        ),
        (
            "helpers/php-extractors/cmd",
            "../extractors/sdk-php/cmd",
            "The PHP built-ins' programs",
        ),
        (
            "helpers/php-extractors/php-api/autoload.php",
            "../extractors/sdk-php/php-api/autoload.php",
            "php-public-api's library's autoloader",
        ),
        (
            "helpers/php-extractors/php-api/src",
            "../extractors/sdk-php/php-api/src",
            "php-public-api's library (githubnext/projections-php-api)",
        ),
        // Interim, until the Elixir extractors publish to hex.pm (.decisions/0102-built-ins-bundled-until-their-package-publishes.md):
        // their sources, which the machine's Elixir compiles in memory to run a program.
        (
            "helpers/elixir-extractors/lib",
            "../extractors/sdk-elixir/lib",
            "The Elixir SDK's sources, which the Elixir built-ins' programs run with",
        ),
        (
            "helpers/elixir-extractors/cmd",
            "../extractors/sdk-elixir/cmd",
            "The Elixir built-ins' programs",
        ),
        (
            "helpers/elixir-extractors/elixir/lib",
            "../extractors/sdk-elixir/elixir/lib",
            "The Elixir built-ins' reader of Elixir source",
        ),
        (
            "helpers/elixir-extractors/ecto/lib",
            "../extractors/sdk-elixir/ecto/lib",
            "The Ecto built-in's library (ecto-schema's)",
        ),
        (
            "helpers/elixir-extractors/phoenix/lib",
            "../extractors/sdk-elixir/phoenix/lib",
            "The Phoenix built-in's library (phoenix-routes')",
        ),
        (
            "helpers/php-extractors/laravel/autoload.php",
            "../extractors/sdk-php/laravel/autoload.php",
            "the Laravel built-ins' library's autoloader",
        ),
        (
            "helpers/php-extractors/laravel/src",
            "../extractors/sdk-php/laravel/src",
            "the Laravel built-ins' library (githubnext/projections-laravel)",
        ),
        (
            "helpers/java-programs",
            "../extractors/sdk-java/cmd/publish",
            // Interim, until the Java extractors publish to Maven Central (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
            "The Java built-ins' prebuilt programs (node packages/extractors/sdk-java/scripts/publish.mjs)",
        ),
        // Interim, until the Swift extractor SDK's mirror publishes it
        // (.decisions/0091-sdks-bundled-until-their-registry-publishes.md): its manifest and the targets it declares.
        (
            "helpers/swift-sdk/projections-swift/Package.swift",
            "../extractors/sdk-swift/Package.swift",
            "The Swift extractor SDK's manifest, which a custom Swift extractor builds with",
        ),
        (
            "helpers/swift-sdk/projections-swift/Sources",
            "../extractors/sdk-swift/Sources",
            "The Swift extractor SDK's sources",
        ),
        (
            "helpers/swift-sdk/projections-swift/Tests",
            "../extractors/sdk-swift/Tests",
            "The Swift extractor SDK's tests, a target its manifest declares",
        ),
        (
            "helpers/java-sdk",
            "../extractors/sdk-java/extractor/publish",
            // Interim, until the Java extractor SDK publishes to Maven Central (.decisions/0091-sdks-bundled-until-their-registry-publishes.md).
            "The Java extractor SDK's jar, which a custom Java extractor runs with (node packages/extractors/sdk-java/scripts/publish.mjs, with a JDK 22 or newer)",
        ),
        (
            "helpers/dotnet",
            "../extractors/dotnet-support/helper/publish",
            "The prebuilt .NET helper (node packages/extractors/dotnet-support/scripts/publish.mjs)",
        ),
        (
            "helpers/dotnet-programs",
            "../extractors/sdk-dotnet/cmd/publish",
            // Interim, until the .NET extractors publish to NuGet (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
            "The .NET built-ins' prebuilt programs (node packages/extractors/dotnet-support/scripts/publish.mjs)",
        ),
        (
            "helpers/node/extractor.mjs",
            "../extractors/typescript-support/dist/extractor.mjs",
            "The TypeScript helper (npm run build --workspace @githubnext/projections-typescript-support)",
        ),
    ] {
        let source = Path::new(source);
        println!("cargo:rerun-if-changed={}", source.display());
        if source.is_file() {
            files.push((installed.to_owned(), source.to_owned()));
        } else if source.is_dir() {
            tree(source, installed, &mut files);
        } else if required {
            panic!(
                "{description} is missing at {}; PROJECTIONS_REQUIRE_HELPERS=1 requires every helper",
                source.display()
            );
        } else {
            println!(
                "cargo:warning={description} is missing at {}; this build omits it",
                source.display()
            );
        }
    }
    let staging = destination.parent().expect("Cargo output parent").join("helper-assets");
    if staging.exists() {
        fs::remove_dir_all(&staging).expect("Replace owned helper staging directory");
    }
    fs::create_dir(&staging).expect("Create helper staging directory");
    for (index, (name, source)) in files.iter().enumerate() {
        let staged = staging.join(index.to_string());
        fs::copy(source, &staged).expect("Stage extractor helper");
        generated.push_str(&format!(
            "({name:?},include_bytes!(concat!(env!(\"OUT_DIR\"),\"/helper-assets/{index}\"))),\n"
        ));
    }
    generated + "];\n"
}

fn main() {
    reported_version();
    let source = Path::new("../host/inspector/dist/client");
    println!("cargo:rerun-if-changed={}", source.display());
    let destination = std::path::PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory")).join("inspector-assets");
    if destination.exists() {
        fs::remove_dir_all(&destination).expect("Replace owned Cargo asset staging directory");
    }
    fs::create_dir(&destination).expect("Create Cargo asset directory");
    let mut names = Vec::new();
    if source.is_dir() {
        copy(source, &destination, &mut names, "");
    }
    names.sort();
    let mut embedded = "static INSPECTOR:&[(&str,&[u8])]=&[\n".to_owned();
    for name in names {
        embedded.push_str(&format!(
            "({name:?},include_bytes!(concat!(env!(\"OUT_DIR\"),\"/inspector-assets/\",{name:?}))),\n"
        ));
    }
    embedded.push_str("];\n");
    // The default comparator module identifies the comparator that produced a
    // comparison; viewers rerun the same module to verify it.
    let comparator = Path::new("../comparators/default/dist/default-comparator.wasm");
    println!("cargo:rerun-if-changed={}", comparator.display());
    if comparator.is_file() {
        let staged = destination.join("default-comparator.wasm");
        fs::copy(comparator, &staged).expect("Stage the default comparator module");
        embedded.push_str("static DEFAULT_COMPARATOR:Option<&[u8]>=Some(include_bytes!(concat!(env!(\"OUT_DIR\"),\"/inspector-assets/default-comparator.wasm\")));\n");
    } else {
        embedded.push_str("static DEFAULT_COMPARATOR:Option<&[u8]>=None;\n");
    }
    // The rules comparator module runs every rules file, sandboxed.
    let rules = Path::new("../comparators/rules/dist/rules.wasm");
    println!("cargo:rerun-if-changed={}", rules.display());
    if rules.is_file() {
        let staged = destination.join("rules.wasm");
        fs::copy(rules, &staged).expect("Stage the rules comparator module");
        embedded.push_str(
            "static RULES_COMPARATOR:Option<&[u8]>=Some(include_bytes!(concat!(env!(\"OUT_DIR\"),\"/inspector-assets/rules.wasm\")));\n",
        );
    } else {
        embedded.push_str("static RULES_COMPARATOR:Option<&[u8]>=None;\n");
    }
    embedded.push_str(&helpers(&destination));
    fs::write(
        destination.parent().expect("Cargo output parent").join("inspector-assets.rs"),
        embedded,
    )
    .expect("Generate native Inspector embedding");
}
