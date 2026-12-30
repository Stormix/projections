//! The Composer rules `projections explore` applies here and the PHP library's copy
//! (`GitHubNext\Projections\PhpApi\Composer`, which `php-public-api` reads packages with) agree: both run over the same
//! layouts and manifests, and the test fails when they differ. It runs the library with the PHP on `PATH`, as CI's
//! runners provide it.

use projections_extractor_php_api::composer;
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// What the PHP library makes of each case: its sources and source roots, or null when its manifest isn't an object.
const SCRIPT: &str = r#"
require $argv[1] . '/autoload.php';
require $argv[1] . '/php-api/autoload.php';
use GitHubNext\Projections\PhpApi\Composer;
$found = [];
foreach (json_decode(stream_get_contents(STDIN), true) as [$manifest, $directory, $files]) {
    try {
        $read = Composer::manifest($manifest);
        $found[] = [Composer::sources($read, $directory, $files), Composer::sourceRoots($read, $directory)];
    } catch (Throwable) {
        $found[] = null;
    }
}
echo json_encode($found);
"#;

/// Each case: a manifest, the package's directory and the project's files, in byte order.
fn cases() -> Vec<(String, &'static str, Vec<String>)> {
    let mut files: Vec<String> = [
        "composer.json",
        "src/Ledger.php",
        "src/helpers.php",
        "src/tests/LedgerTest.php",
        "src/Tests/Case.php",
        "src/test/Unit.php",
        "src/.hidden/Secret.php",
        "src/node_modules/x/Y.php",
        "src/Fixtures/Sample.php",
        "src/FixturesKit.php",
        "src/Testing/Stubs/Clock.php",
        "src/Testing/Suite/Case.php",
        "src/Testing/Fake.php",
        "src/README.md",
        "src/addons/alpha/lib/Alpha.php",
        "src/addons/beta/lib/Beta.php",
        "src/addons/alpha-kit/lib/Kit.php",
        "lib/Extra.php",
        "lib/sub/Deep.php",
        "more/vendor/dep/X.php",
        "legacy/Old.php",
        "tests/LedgerTest.php",
        "pkg/composer.json",
        "pkg/src/A.php",
        "pkg/src/b/B.php",
        "pkg/lib/C.php",
        "functions.php",
        "Ünïcode/Thing.php",
        "a b/Space.php",
    ]
    .map(str::to_owned)
    .into();
    files.sort();
    let manifests = [
        r#"{"autoload": {"psr-4": {"Acme\\": "src/"}}}"#,
        r#"{"autoload": {"psr-4": {"Acme\\": "src/", "Acme\\Extra\\": ["lib", "./more/"]}, "classmap": ["legacy/Old.php"], "files": ["src/helpers.php", "missing.php"], "exclude-from-classmap": ["src/Fixtures/", "src/*/Stubs", "legacy/Old.php"]}, "autoload-dev": {"psr-4": {"Acme\\Tests\\": "src/Testing/Suite"}}}"#,
        r#"{"autoload": {"classmap": ["src/addons/*/lib/", "src/Core.php"], "exclude-from-classmap": ["/src/addons/beta/"]}}"#,
        r#"{"autoload": {"classmap": ["src/addons/*-kit/lib", "./"], "exclude-from-classmap": ["**/Testing/**", "src/?ixtures*"]}}"#,
        r#"{"autoload": {"psr-0": {"Acme_": "src"}, "classmap": [".", ""], "files": ["functions.php", "./functions.php"]}}"#,
        r#"{"autoload": {"psr-4": {"A\\": "src/", "B\\": "src/b", "C\\": ["lib", 3, null]}, "classmap": "lib"}}"#,
        r#"{"autoload": {"psr-4": {"A\\": "Ünïcode", "B\\": "a b/"}}, "autoload-dev": {"classmap": ["src", ""]}}"#,
        r#"{"autoload": {"psr-4": []}, "autoload-dev": []}"#,
        r#"{"autoload": "src"}"#,
        r#"{"autoload": {"files": []}}"#,
        "\u{feff}{\"autoload\": {\"psr-4\": {\"A\\\\\": \"src\"}}}",
        r#"["not", "an", "object"]"#,
        r#"{"autoload": {"psr-4": {"A\\": "src"}}"#,
    ];
    let mut cases = Vec::new();
    for manifest in manifests {
        for directory in ["", "pkg", "src"] {
            cases.push((manifest.to_owned(), directory, files.clone()));
        }
    }
    cases
}

#[test]
fn the_php_library_and_explore_read_a_packages_sources_alike() {
    let cases = cases();
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-php");
    let mut php = Command::new("php")
        .args(["-n", "-r", SCRIPT, "--"])
        .arg(&sdk)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("PHP 8.3 or newer is required to test the PHP library's copy of the Composer rules");
    let input = json!(
        cases
            .iter()
            .map(|(manifest, directory, files)| json!([manifest, directory, files]))
            .collect::<Vec<_>>()
    );
    php.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
    let output = php.wait_with_output().unwrap();
    assert!(output.status.success(), "PHP failed");
    let found: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(found.len(), cases.len());
    for ((manifest, directory, files), php) in cases.iter().zip(found) {
        let rust = composer::manifest(manifest).ok().map(|read| {
            let sources: Vec<String> = composer::sources(&read, directory, files)
                .into_iter()
                .map(|source| source.path)
                .collect();
            json!([sources, composer::source_roots(&read, directory)])
        });
        assert_eq!(rust.unwrap_or(Value::Null), php, "{manifest} in {directory:?}");
    }
}
