//! The extractor SDKs' `scope-globs` conformance cases (`packages/schemas/fixtures/sdk/scope-globs.json`), generated
//! from [`CORPUS`] by this runner's own scope matcher ([`super::holds_anchor`]): each SDK checks a subject anchor
//! against `repository.declaredScope` with a port of it, and these cases hold every port to its answers. An anchor the
//! scopes hold, a directory a glob covers among them, is absent at a revision that lacks it; checking any other fails
//! with the shared message.
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-cli scope_glob` rewrites the file.

use super::{NOTHING, within};
use serde_json::{Value, json};

/// One glob family's corpus: the project, the scope as declared, the scope this revision names (`None`: [`NOTHING`],
/// as when every glob matches nothing here), and the project-relative anchors to check against them.
struct Entry {
    name: &'static str,
    project: &'static str,
    declared: &'static [&'static str],
    scope: Option<&'static [&'static str]>,
    anchors: &'static [&'static str],
}

const fn entry(name: &'static str, declared: &'static [&'static str], anchors: &'static [&'static str]) -> Entry {
    Entry {
        name,
        project: "",
        declared,
        scope: None,
        anchors,
    }
}

/// What the generated cases cover, a part of the glob grammar each.
const CORPUS: &[Entry] = &[
    entry(
        "a-star-within-a-folder",
        &["adapters/*/package.json"],
        &[
            "adapters/a/package.json",
            "adapters/a/b/package.json",
            "adapters/package.json",
            "adapters/a/tsconfig.json",
        ],
    ),
    entry(
        "a-matched-folder-holds-what-is-under-it",
        &["packages/*"],
        &["packages/a", "packages/a/src/x.ts", "packages", "other/x.ts", "packagesx"],
    ),
    entry(
        "a-leading-double-star",
        &["**/build.gradle.kts"],
        &["build.gradle.kts", "a/b/build.gradle.kts", "build.gradle", "a/settings.gradle.kts"],
    ),
    entry(
        "a-double-star-between-folders",
        &["packages/features/**/tasker/trigger"],
        &[
            "packages/features/tasker/trigger",
            "packages/features/a/b/tasker/trigger",
            "packages/features/tasker/trigger/x.yml",
            "packages/tasker/trigger",
            "packages/features/tasker/trig",
        ],
    ),
    entry(
        "a-trailing-double-star",
        &["notes/**"],
        &["notes/a.txt", "notes/a/b.txt", "notes", "note/a.txt", "notesx"],
    ),
    entry(
        "a-double-star-then-a-star",
        &["src/**/*.rs"],
        &["src/a.rs", "src/a/b.rs", "src.rs", "lib/a.rs", "src"],
    ),
    entry(
        "a-directory-a-glob-covers",
        &["app/serializers/rest/**", "src/**/*", "{apps,libs}/*/**"],
        &[
            "app/serializers/rest",
            "src",
            "apps/a",
            "app/serializers/restful",
            "app/serializers",
            "srcs",
            "apps",
        ],
    ),
    entry(
        "a-double-star-within-a-name",
        &["src/a**z.ts"],
        &["src/az.ts", "src/abcz.ts", "src/a/z.ts"],
    ),
    entry("a-lone-double-star", &["**"], &["a", "a/b/c.txt"]),
    entry(
        "a-run-of-stars",
        &["************************[b]"],
        &["aaaaaaaaaaaaaaaaaaaaaaaab", "aaaaaaaaaaaaaaaaaaaaaaaa"],
    ),
    entry(
        "stars-between-literals",
        &["*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*ab"],
        &[
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ],
    ),
    entry(
        "a-question-mark",
        &["ci?.yml"],
        &["ci1.yml", "ciX.yml", "ci.yml", "ci12.yml", "ci/.yml"],
    ),
    entry("a-question-mark-is-one-byte", &["??.txt"], &["é.txt", "ab.txt", "a.txt"]),
    entry(
        "a-class",
        &["config/[abc].json"],
        &["config/a.json", "config/c.json", "config/d.json", "config/ab.json"],
    ),
    entry(
        "a-negated-class",
        &["config/[!a-c].json"],
        &["config/d.json", "config/a.json", "config/b.json"],
    ),
    entry("a-caret-negated-class", &["config/[^a].json"], &["config/b.json", "config/a.json"]),
    entry("a-range", &["v[0-9]/api.yml"], &["v1/api.yml", "vx/api.yml", "v10/api.yml"]),
    entry(
        "a-class-opening-with-a-bracket",
        &["x/[]a].txt"],
        &["x/].txt", "x/a.txt", "x/b.txt"],
    ),
    entry(
        "a-class-with-a-dash-first-or-last",
        &["y/[-a].txt", "z/[a-].txt"],
        &["y/-.txt", "y/a.txt", "z/-.txt", "y/b.txt"],
    ),
    entry("a-class-can-hold-a-slash", &["w[/]x"], &["w/x", "wx"]),
    entry(
        "alternatives",
        &["{apps,libs}/*/project.json"],
        &[
            "apps/a/project.json",
            "libs/b/project.json",
            "tools/a/project.json",
            "apps/project.json",
        ],
    ),
    entry(
        "alternative-extensions",
        &["*.{yml,yaml}"],
        &["a.yml", "b.yaml", "a.json", "dir/a.yml"],
    ),
    entry("nested-alternatives", &["{a,{b,c}d}/x"], &["a/x", "bd/x", "cd/x", "b/x", "d/x"]),
    entry("an-empty-alternative-is-dropped", &["{,a}x"], &["ax", "x"]),
    entry(
        "a-double-star-in-an-alternative",
        &["{**/a,b}/c"],
        &["a/c", "q/a/c", "b/c", "q/b/c"],
    ),
    entry("a-comma-outside-alternatives", &["a,b/*"], &["a,b/c", "a/c"]),
    entry("matching-is-case-sensitive", &["Notes/*.txt"], &["Notes/a.txt", "notes/a.txt"]),
    entry(
        "regular-expression-characters-are-literal",
        &["a+b/(*).json", "*.md"],
        &["a+b/(x).json", "a+b/x.json", "a.md", "amd"],
    ),
    entry(
        "a-path-is-first-the-path-it-names",
        &["db/[tenant]/schema.prisma"],
        &["db/[tenant]/schema.prisma", "db/t/schema.prisma", "db/x/schema.prisma"],
    ),
    entry(
        "a-literal-entry-holds-what-is-under-it",
        &["src", "lib/*.ts"],
        &["src/a/b.ts", "srcs/a.ts", "lib/a.ts"],
    ),
    entry(
        "a-glob-that-does-not-compile-names-nothing",
        &["broken/[a"],
        &["broken/[a", "broken/a"],
    ),
    Entry {
        name: "a-nested-project",
        project: "packages/app",
        declared: &["packages/app/src/*.ts"],
        scope: None,
        anchors: &["src/a.ts", "src/a/b.ts", "lib/a.ts"],
    },
    Entry {
        name: "the-scope-this-revision-names-counts-too",
        project: "",
        declared: &["src/*.ts"],
        scope: Some(&["dist/app.js", "src/a.ts"]),
        anchors: &["dist/app.js", "src/b.ts", "lib/a.ts"],
    },
];

fn strings(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|path| (*path).to_owned()).collect()
}

/// `entry`'s scope as this revision names it.
fn scope(entry: &Entry) -> Vec<String> {
    entry.scope.map_or_else(|| vec![NOTHING.to_owned()], strings)
}

/// A protocol request for `entry`: a materialized revision with its scope and declared scope.
fn stdin(entry: &Entry) -> Value {
    json!({"protocolVersion": 0, "projection": {"id": "scoped", "definition": {"id": "scoped"}},
        "repository": {"mode": "materialized", "root": "/revision", "project": entry.project,
            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0123456789abcdef0123456789abcdef01234567", "dirty": false},
            "scope": scope(entry), "declaredScope": strings(entry.declared)},
        "capabilities": {"trusted": true, "network": false}})
}

/// `entry`'s cases: one checking every anchor the scopes hold (each absent, as the revision has no files), and one per
/// anchor they don't, failing with the shared message, which names the scope as declared.
fn cases(entry: &Entry) -> Vec<Value> {
    let (scope, declared) = (scope(entry), strings(entry.declared));
    let repository_path = |anchor: &str| {
        if entry.project.is_empty() {
            anchor.to_owned()
        } else {
            format!("{}/{anchor}", entry.project)
        }
    };
    let (inside, outside): (Vec<&str>, Vec<&str>) = entry.anchors.iter().partition(|anchor| {
        let path = repository_path(anchor);
        within(&scope, &path) || super::holds_anchor(&declared, &path)
    });
    let mut cases = vec![];
    if !inside.is_empty() {
        cases.push(json!({"id": format!("{}-holds", entry.name), "stdin": stdin(entry),
            "checks": inside.iter().map(|anchor| json!(["subjectExists", anchor])).collect::<Vec<_>>(),
            "expected": inside.iter().map(|_| false).collect::<Vec<_>>()}));
    }
    for (index, anchor) in outside.iter().enumerate() {
        let error = projections_extractor_sdk::contract::messages::ANCHOR_OUTSIDE_SCOPE
            .replace("{anchor}", &serde_json::to_string(&repository_path(anchor)).expect("a string"))
            .replace("{scope}", &declared.join(", "));
        cases.push(
            json!({"id": format!("{}-leaves-out-{}", entry.name, index + 1), "stdin": stdin(entry),
            "checks": [["subjectExists", anchor]], "error": error}),
        );
    }
    cases
}

/// Alternatives nested as deep as a scope path's length allows, which no port's matcher may run out of stack on.
fn deeply_nested() -> Entry {
    let glob: &'static str = format!("{}{}x", "{".repeat(400), "}".repeat(400)).leak();
    Entry {
        name: "deeply-nested-alternatives",
        project: "",
        declared: vec![glob].leak(),
        scope: None,
        anchors: &["x", "y"],
    }
}

/// `x` inside `depth` groups that each open with `open`: `{a,` gives alternatives that also match `a`, `{` single-branch
/// groups and `{,` groups with an empty branch beside `x`'s. Each group writes something, so each counts toward
/// [`projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH`], however many branches it has: at the limit the glob
/// matches as written, and one deeper the matcher doesn't compile it, so it names only the path it is.
fn nested_alternatives(name: &'static str, open: &str, depth: usize) -> Entry {
    let glob: &'static str = format!("{}x{}", open.repeat(depth), "}".repeat(depth)).leak();
    Entry {
        name,
        project: "",
        declared: vec![glob].leak(),
        scope: None,
        anchors: vec![glob, "a", "x", "y"].leak(),
    }
}

/// The fixture as [`CORPUS`] and the matcher give it, one case a line.
fn fixture() -> String {
    let deepest = projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH;
    let generated = [
        deeply_nested(),
        nested_alternatives("alternatives-nested-as-deep-as-they-compile", "{a,", deepest),
        nested_alternatives("alternatives-nested-too-deep-name-only-themselves", "{a,", deepest + 1),
        nested_alternatives("single-branch-groups-nested-too-deep-name-only-themselves", "{", deepest + 1),
        nested_alternatives(
            "groups-with-an-empty-branch-nested-too-deep-name-only-themselves",
            "{,",
            deepest + 1,
        ),
    ];
    let lines: Vec<String> = CORPUS
        .iter()
        .chain(generated.iter())
        .flat_map(cases)
        .map(|case| format!("    {case}"))
        .collect();
    let description = "Subject anchors checked against a declared scope's globs, as the runner's own matcher answers. \
        Generated by packages/cli/src/runtime/scope/corpus.rs; don't edit it.";
    format!(
        "{{\n  \"version\": 0,\n  \"description\": {},\n  \"cases\": [\n{}\n  ]\n}}\n",
        json!(description),
        lines.join(",\n")
    )
}

#[test]
fn the_sdks_scope_glob_cases_are_the_scope_matchers_answers() {
    let path = ["..", "schemas", "fixtures", "sdk", "scope-globs.json"]
        .iter()
        .fold(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")), |path, part| path.join(part));
    let generated = fixture();
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        std::fs::write(&path, &generated).unwrap();
    }
    let committed = std::fs::read_to_string(&path).expect("PROJECTIONS_UPDATE_GOLDEN=1 writes the fixture");
    assert!(
        committed == generated,
        "PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-cli scope_glob rewrites {}",
        path.display()
    );
}
