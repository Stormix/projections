//! What `projections explore` applies here and the PHP library's copies (`GitHubNext\Projections\Laravel`, which
//! `laravel-schema` reads applications with) agree: Laravel application discovery, Laravel's `Str` names, and the Unicode
//! data the library reads text with, which is Rust's. Each runs over the same cases, and the test fails when they differ.
//! It runs the library with the PHP on `PATH`, as CI's runners provide it.

use projections_extractor_php_support::laravel;
use serde_json::{Value, json};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// What the PHP library makes of the cases: each layout's applications, each word's names, and its Unicode data.
const SCRIPT: &str = r#"
require $argv[1] . '/autoload.php';
require $argv[1] . '/laravel/autoload.php';
use GitHubNext\Projections\Laravel\Applications;
use GitHubNext\Projections\Laravel\Str;
use GitHubNext\Projections\Laravel\UnicodeData;
[$layouts, $words] = json_decode(stream_get_contents(STDIN), true);
$found = [];
foreach ($layouts as [$files, $manifests]) {
    $found[] = Applications::find($files, static fn (string $path): ?string => $manifests[$path] ?? null);
}
$names = array_map(static fn (string $word): array => [Str::plural($word), Str::singular($word), Str::snake($word), Str::modelTable($word), Str::modelForeignKey($word)], $words);
$data = (new ReflectionClass(UnicodeData::class))->getConstants();
echo json_encode([$found, $names, $data], JSON_UNESCAPED_UNICODE);
"#;

/// Each layout: the project's files, and the composer.json of each that holds one (absent: unreadable).
fn layouts() -> Vec<(Vec<String>, Value)> {
    let laravel = r#"{"require": {"php": "^8.2", "laravel/framework": "^11.0"}}"#;
    let nested = |depth: usize| {
        format!(
            r#"{{"require": {{"laravel/framework": {}{}}}}}"#,
            "[".repeat(depth),
            "]".repeat(depth)
        )
    };
    let files = |paths: &[&str]| paths.iter().map(|path| (*path).to_owned()).collect::<Vec<_>>();
    vec![
        (
            files(&[
                "composer.json",
                "artisan",
                "routes/web.php",
                "api/composer.json",
                "api/database/migrations/2024_01_01_000000_create_users_table.php",
                "packages/tool/composer.json",
                "packages/tool/routes/tool.php",
                "vendor/acme/app/composer.json",
                "vendor/acme/app/artisan",
                "apps/tests/composer.json",
                "apps/tests/artisan",
                "apps/a/composer.json",
                "apps/a/routes/sub/web.php",
                "apps/b/composer.json",
                "apps/b/database/migrations/x.txt",
                "apps/c/composer.json",
                "apps/c/database/migrations/.php",
            ]),
            json!({
                "composer.json": laravel,
                "api/composer.json": laravel,
                "packages/tool/composer.json": r#"{"require": {"illuminate/support": "^11.0"}}"#,
                "vendor/acme/app/composer.json": laravel,
                "apps/tests/composer.json": laravel,
                "apps/a/composer.json": laravel,
                "apps/b/composer.json": laravel,
                "apps/c/composer.json": laravel,
            }),
        ),
        (files(&["artisan"]), json!({})),
        (files(&["artisan", "composer.json"]), json!({})),
        (
            files(&[
                "x/artisan",
                "x/composer.json",
                "y/artisan",
                "y/composer.json",
                "z/artisan",
                "z/composer.json",
            ]),
            json!({
                "x/composer.json": format!("\u{feff}{laravel}"),
                "y/composer.json": r#"{"require": ["laravel/framework"]}"#,
                "z/composer.json": nested(126),
            }),
        ),
        (
            files(&[
                "a/artisan",
                "a/composer.json",
                "b/artisan",
                "b/composer.json",
                "c/artisan",
                "c/composer.json",
            ]),
            json!({
                "a/composer.json": r#"{"require": {"laravel/framework": "^11"}, "x": 1e400}"#,
                "b/composer.json": nested(125),
                "c/composer.json": r#"{"require": {}, "require": {"laravel/framework": "^11"}}"#,
            }),
        ),
    ]
}

/// Words the schema names tables and keys after.
const WORDS: &[&str] = &[
    "user",
    "category",
    "person",
    "status",
    "octopus",
    "box",
    "money",
    "sea_sheep",
    "quiz",
    "mouse",
    "ox",
    "axis",
    "matrix",
    "wife",
    "half",
    "buffalo",
    "ſtatus",
    "ΑΣ",
    "categoría",
    "ÉTÉ",
    "BlogPost",
    "App\\Models\\BlogPost",
    "XMLHttpRequest",
    "Ünder Score",
    "App\\Models\\ǅungleΣ",
    "Analysis",
    "",
    "information_police",
    "Move",
    "hive",
    "photos",
    "people",
    "categories",
    "statuses",
    "mice",
    "data",
    "children",
    "series",
    "analyses",
    "theses",
    "wives",
    "halves",
    "hives",
    "movies",
    "news",
    "buses",
    "shoes",
    "crises",
    "axes",
    "octopi",
    "oxen",
    "vertices",
    "matrices",
    "quizzes",
    "databases",
    "moves",
    "zombies",
    "women",
    "sexes",
    "potatoes",
    "Photos",
    "PEOPLE",
    "bus",
    "address",
];

/// A Unicode table as the library writes one: code point ranges in hexadecimal, `41-5A`, of the characters `holds`.
fn ranges(holds: impl Fn(char) -> bool) -> String {
    let mut found: Vec<(u32, u32)> = Vec::new();
    for c in (0..=0x10FFFF).filter_map(char::from_u32).filter(|c| holds(*c)) {
        match found.last_mut() {
            Some((_, end)) if *end + 1 == c as u32 => *end = c as u32,
            _ => found.push((c as u32, c as u32)),
        }
    }
    let written: Vec<String> = found
        .iter()
        .map(|(start, end)| {
            if start == end {
                format!("{start:X}")
            } else {
                format!("{start:X}-{end:X}")
            }
        })
        .collect();
    written.join(",")
}

/// Rust's Unicode data, as the library's `UnicodeData` holds it.
fn unicode() -> Value {
    let lowercase: Vec<String> = (0..=0x10FFFF)
        .filter_map(char::from_u32)
        .filter(|c| c.to_lowercase().ne(std::iter::once(*c)))
        .map(|c| {
            let to: Vec<String> = c.to_lowercase().map(|d| format!("{:X}", d as u32)).collect();
            format!("{:X}:{}", c as u32, to.join(" "))
        })
        .collect();
    // `str::to_lowercase` tells a final sigma by what is around it: a cased character, past case-ignorable ones.
    let medial = |x: char| format!("AΣ{x}B").to_lowercase().chars().nth(1) == Some('σ');
    let cased = |x: char| format!("{x}Σ").to_lowercase().ends_with('ς');
    json!({
        "WHITE_SPACE": ranges(char::is_whitespace),
        "ALPHABETIC": ranges(char::is_alphabetic),
        "NUMERIC": ranges(char::is_numeric),
        "UPPERCASE": ranges(char::is_uppercase),
        "CASE_IGNORABLE": ranges(|x| medial(x) && !cased(x)),
        "CASED": ranges(cased),
        "LOWERCASE": lowercase.join(","),
    })
}

#[test]
fn the_php_library_and_explore_find_applications_and_name_things_alike() {
    let layouts = layouts();
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-php");
    let mut php = Command::new("php")
        .args(["-n", "-d", "memory_limit=-1", "-r", SCRIPT, "--"])
        .arg(&sdk)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("PHP 8.3 or newer is required to test the PHP library's copy of the Laravel rules");
    let input = json!([
        layouts
            .iter()
            .map(|(files, manifests)| json!([files, manifests]))
            .collect::<Vec<_>>(),
        WORDS,
    ]);
    php.stdin.take().unwrap().write_all(input.to_string().as_bytes()).unwrap();
    let output = php.wait_with_output().unwrap();
    assert!(output.status.success(), "PHP failed");
    let found: Value = serde_json::from_slice(&output.stdout).unwrap();

    for ((files, manifests), php) in layouts.iter().zip(found[0].as_array().unwrap()) {
        let read = |path: &str| manifests[path].as_str().map(str::to_owned);
        assert_eq!(json!(laravel::applications(files, &read)), *php, "{files:?}");
    }
    for (word, php) in WORDS.iter().zip(found[1].as_array().unwrap()) {
        let rust = json!([
            laravel::plural(word),
            laravel::singular(word),
            laravel::snake(word),
            laravel::model_table(word),
            laravel::model_foreign_key(word)
        ]);
        assert_eq!(rust, *php, "{word}");
    }
    for (name, table) in unicode().as_object().unwrap() {
        assert!(
            found[2][name] == *table,
            "UnicodeData::{name} isn't Rust's (Unicode {:?}): write it again from Rust's `char` methods",
            char::UNICODE_VERSION
        );
    }
}
