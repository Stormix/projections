//! A pattern export's subpaths, as the extractor expands it: the modules its pattern, or a source pattern it's built
//! from, matches, of those Node resolves through it.

use std::collections::BTreeSet;
use std::path::Path;

use crate::explore::typescript::{
    entries::{self, Export, Keys},
    tsconfig::{self, Tsconfig},
};

/// A pattern export's subpaths: those the extractor finds by itself, from the pattern alone in the tsconfig's program,
/// or else those its sources' patterns match, which `inputs.entrypoints` must name; and the pattern that matched them.
pub(super) struct Expansion {
    pub subpaths: Vec<(String, String)>,
    /// Whether the pattern matched any module, though another key may own them all.
    pub matched: bool,
    pub alone: bool,
    pub pattern: String,
}

/// A pattern export's subpaths in the tsconfig's program, through the pattern itself, else through its same-stem source
/// patterns or those the tsconfig builds it from, among committed files.
/// Of those, only the ones Node resolves through the export among the manifest's `keys` ([`entries::owns`]): one another
/// key names, or that a more specific pattern or a `null` owns, isn't its, and isn't read.
pub(super) fn expansion(
    project: &Path,
    config: &Tsconfig,
    covered: &[&String],
    listed: &BTreeSet<&str>,
    export: &Export,
    keys: &Keys,
) -> Expansion {
    // A file that isn't a module (an ambient `global.d.ts`) exports nothing, so it is no subpath: a pattern that
    // matches only such files matches nothing, and the next is tried, as the extractor tries them.
    let modules = |subpaths: Vec<(String, String)>| -> Vec<(String, String)> {
        subpaths.into_iter().filter(|(_, file)| module(project, file)).collect()
    };
    let mut found = expanded(config, covered, listed, export, &modules);
    found.subpaths.retain(|(subpath, _)| entries::owns(keys, export, subpath));
    found
}

/// A line that imports or exports something.
pub(super) static MODULE_SYNTAX: std::sync::LazyLock<Option<regex::Regex>> =
    std::sync::LazyLock::new(|| regex::Regex::new(r"(?m)^\s*(?:import|export)\b").ok());

/// A CommonJS module's syntax, which the compiler reads as making a script a module: an assignment to `module.exports`
/// or `exports.<name>`, `Object.defineProperty(exports, …)`, or a `require("…")` call.
static COMMONJS_SYNTAX: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| {
    regex::Regex::new(
        r#"(?m)(?:^|[^.\w$])(?:(?:module\.)?exports(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])?\s*=[^=]|Object\.defineProperty\(\s*(?:module\.)?exports\b|require\(\s*['"])"#,
    )
    .ok()
});

/// Whether a source is a module, as the extractor reads one: it imports or exports something, or, as a script, uses
/// CommonJS.
pub(super) fn module(project: &Path, file: &str) -> bool {
    std::fs::read_to_string(project.join(file)).map_or(true, |text| {
        let matches = |syntax: &Option<regex::Regex>| syntax.as_ref().is_none_or(|pattern| pattern.is_match(&text));
        matches(&MODULE_SYNTAX) || (script(file) && matches(&COMMONJS_SYNTAX))
    })
}

/// Whether a file is JavaScript, which may be a CommonJS module.
fn script(file: &str) -> bool {
    [".js", ".jsx", ".cjs", ".mjs"].iter().any(|extension| file.ends_with(extension))
}

/// Keeps the subpaths, each with its file, whose file is a module.
type ModuleFilter<'a> = dyn Fn(Vec<(String, String)>) -> Vec<(String, String)> + 'a;

/// Source patterns the extractor tries for an output pattern, in order.
pub(super) fn source_patterns(config: &Tsconfig, covered: &[&String], target: &str) -> Vec<String> {
    tsconfig::with_source_extensions(target)
        .into_iter()
        .chain(config.sources_of(target, covered))
        .collect()
}

fn expanded(config: &Tsconfig, covered: &[&String], listed: &BTreeSet<&str>, export: &Export, modules: &ModuleFilter) -> Expansion {
    for target in &export.targets {
        let subpaths = modules(entries::expand(&export.subpath, target, covered.iter().map(|file| file.as_str())));
        if !subpaths.is_empty() {
            return Expansion {
                subpaths,
                matched: true,
                alone: true,
                pattern: target.clone(),
            };
        }
    }
    export
        .targets
        .iter()
        .flat_map(|target| source_patterns(config, covered, target))
        .map(|pattern| (modules(entries::expand(&export.subpath, &pattern, listed.iter().copied())), pattern))
        .chain(export.targets.iter().map(|target| {
            // Committed declarations the target reaches itself (`./types/*` to `types/one.d.ts`) though the tsconfig's
            // `include` doesn't name them: the compiler reads them when the program imports them.
            let declarations = listed.iter().copied().filter(|file| entries::declaration(file));
            (modules(entries::expand(&export.subpath, target, declarations)), target.clone())
        }))
        .find(|(subpaths, _)| !subpaths.is_empty())
        .map_or_else(
            || Expansion {
                subpaths: Vec::new(),
                matched: false,
                alone: false,
                pattern: String::new(),
            },
            |(subpaths, pattern)| Expansion {
                subpaths,
                matched: true,
                alone: false,
                pattern,
            },
        )
}
