//! What a package's tsconfig files select, read as the compiler reads them: JSON with comments and trailing commas,
//! `extends` chains within the repository, `include`, `files` and `exclude` relative to the file that sets them, the
//! `outDir`, `declarationDir` and `rootDir` that say which source each output file is built from, and the type packages
//! `types` and `typeRoots` include.

use globset::{GlobSet, GlobSetBuilder};
use serde_json::Value;
use std::path::Path;

/// `extends` followed at most this deep.
const MAX_EXTENDS: usize = 8;

/// One tsconfig, its paths project-relative and `/`-separated.
#[derive(Clone, Debug, Default)]
pub(super) struct Tsconfig {
    pub path: String,
    include: Option<Vec<String>>,
    files: Option<Vec<String>>,
    exclude: Option<Vec<String>>,
    out_dir: Option<String>,
    declaration_dir: Option<String>,
    root_dir: Option<String>,
    composite: Option<bool>,
    /// Its `allowJs` and `checkJs`, each inherited separately: either reads JavaScript as sources, as a package typed by
    /// JSDoc is.
    allow_js: Option<bool>,
    check_js: Option<bool>,
    module: Option<String>,
    module_detection: Option<String>,
    unknown_base: bool,
    /// The tsconfig files it references.
    pub references: Vec<String>,
    /// The module specifiers its `compilerOptions.paths` maps (`@acme/core`, `@acme/core/*`).
    pub paths: Vec<String>,
    /// Each of those with its targets, project-relative: resolved against `baseUrl` when set, else the directory of the
    /// tsconfig that sets `paths`.
    mappings: Vec<(String, Vec<String>)>,
    /// Its `compilerOptions.baseUrl`, project-relative.
    base_url: Option<String>,
    /// Its `compilerOptions.types`, the type packages the compiler includes by name, with the tsconfig that sets them.
    pub types: Option<Types>,
    /// Its `compilerOptions.typeRoots`, project-relative: when set, the compiler looks up each of `types` only under them.
    pub type_roots: Option<Vec<String>>,
}

/// A tsconfig's `compilerOptions.types`, from the last file of its `extends` chain that sets it.
#[derive(Clone, Debug, Default)]
pub(super) struct Types {
    /// The tsconfig that sets them, project-relative.
    pub tsconfig: String,
    /// The entries, as written (`@acme/types/globals`).
    pub entries: Vec<String>,
}

/// `text` without comments and trailing commas, parsed: tsconfig files are JSON with both.
pub(crate) fn jsonc(text: &str) -> Option<Value> {
    let mut plain = String::with_capacity(text.len());
    let mut characters = text.chars().peekable();
    let mut string = false;
    while let Some(character) = characters.next() {
        if string {
            plain.push(character);
            match character {
                '\\' => plain.extend(characters.next()),
                '"' => string = false,
                _ => {}
            }
            continue;
        }
        match (character, characters.peek()) {
            ('"', _) => {
                string = true;
                plain.push(character);
            }
            ('/', Some('/')) => while characters.next_if(|next| *next != '\n').is_some() {},
            ('/', Some('*')) => {
                characters.next();
                let mut previous = ' ';
                for next in characters.by_ref() {
                    if previous == '*' && next == '/' {
                        break;
                    }
                    previous = next;
                }
            }
            _ => plain.push(character),
        }
    }
    // A comma before a closing bracket, past any whitespace, is a trailing comma.
    let trailing = regex::Regex::new(r",(\s*[}\]])").ok()?;
    serde_json::from_str(&trailing.replace_all(&plain, "$1")).ok()
}

/// `relative` joined to `directory`, `.` and `..` resolved; `None` when it leaves the project.
pub(in crate::explore) fn join(directory: &str, relative: &str) -> Option<String> {
    if relative.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = directory.split('/').filter(|part| !part.is_empty()).collect();
    for part in relative.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

/// The directory of a project-relative path: `""` for the project's own files.
pub(super) fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(directory, _)| directory)
}

fn strings(value: &Value) -> Option<Vec<String>> {
    value
        .as_array()
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
}

impl Tsconfig {
    /// The tsconfig at project-relative `path` in `project`, with what it extends, or `None` when it can't be read.
    pub(super) fn read(project: &Path, path: &str) -> Option<Self> {
        Self::read_at(project, path, 0)
    }

    fn read_at(project: &Path, path: &str, depth: usize) -> Option<Self> {
        let value = jsonc(&super::json_text(&project.join(path))?)?;
        let directory = parent(path);
        let resolve = |items: Vec<String>| items.iter().filter_map(|item| join(directory, item)).collect::<Vec<_>>();
        let mut config = Self::default();
        let extends = match &value["extends"] {
            Value::String(base) => vec![base.clone()],
            other => strings(other).unwrap_or_default(),
        };
        config.unknown_base = extends.iter().any(|base| !base.starts_with('.') || depth >= MAX_EXTENDS);
        // A base outside the repository (a package's shared tsconfig) selects no files of its own.
        for base in extends.iter().filter(|base| base.starts_with('.') && depth < MAX_EXTENDS) {
            let Some(mut file) = join(directory, base) else {
                config.unknown_base = true;
                continue;
            };
            if !file.ends_with(".json") {
                file.push_str(".json");
            }
            if let Some(inherited) = Self::read_at(project, &file, depth + 1) {
                config.inherit(inherited);
            } else {
                config.unknown_base = true;
            }
        }
        config.path = path.to_owned();
        config.include = strings(&value["include"]).map(resolve).or(config.include);
        config.files = strings(&value["files"]).map(resolve).or(config.files);
        config.exclude = strings(&value["exclude"]).map(resolve).or(config.exclude);
        let option = |name: &str| value["compilerOptions"][name].as_str().and_then(|item| join(directory, item));
        config.out_dir = option("outDir").or(config.out_dir);
        config.declaration_dir = option("declarationDir").or(config.declaration_dir);
        config.root_dir = option("rootDir").or(config.root_dir);
        config.composite = value["compilerOptions"]["composite"].as_bool().or(config.composite);
        config.allow_js = value["compilerOptions"]["allowJs"].as_bool().or(config.allow_js);
        config.check_js = value["compilerOptions"]["checkJs"].as_bool().or(config.check_js);
        config.module = value["compilerOptions"]["module"]
            .as_str()
            .map(str::to_ascii_lowercase)
            .or(config.module);
        config.module_detection = value["compilerOptions"]["moduleDetection"]
            .as_str()
            .map(str::to_ascii_lowercase)
            .or(config.module_detection);
        config.base_url = option("baseUrl").or(config.base_url);
        config.types = strings(&value["compilerOptions"]["types"])
            .map(|entries| Types {
                tsconfig: path.to_owned(),
                entries,
            })
            .or(config.types);
        config.type_roots = strings(&value["compilerOptions"]["typeRoots"]).map(resolve).or(config.type_roots);
        if let Some(paths) = value["compilerOptions"]["paths"].as_object() {
            config.paths = paths.keys().cloned().collect();
            let base = config.base_url.clone().unwrap_or_else(|| directory.to_owned());
            config.mappings = paths
                .iter()
                .map(|(pattern, targets)| {
                    let targets = strings(targets).unwrap_or_default();
                    (pattern.clone(), targets.iter().filter_map(|target| join(&base, target)).collect())
                })
                .collect();
        }
        config.references = value["references"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|reference| join(directory, reference["path"].as_str()?))
            .map(|target| {
                if target.ends_with(".json") {
                    target
                } else {
                    join(&target, "tsconfig.json").unwrap_or(target)
                }
            })
            .collect();
        Some(config)
    }

    /// Takes what a later base sets over what earlier ones set, as the compiler merges `extends` in order.
    fn inherit(&mut self, base: Self) {
        self.include = base.include.or(self.include.take());
        self.files = base.files.or(self.files.take());
        self.exclude = base.exclude.or(self.exclude.take());
        self.out_dir = base.out_dir.or(self.out_dir.take());
        self.declaration_dir = base.declaration_dir.or(self.declaration_dir.take());
        self.root_dir = base.root_dir.or(self.root_dir.take());
        self.composite = base.composite.or(self.composite.take());
        self.allow_js = base.allow_js.or(self.allow_js.take());
        self.check_js = base.check_js.or(self.check_js.take());
        self.module = base.module.or(self.module.take());
        self.module_detection = base.module_detection.or(self.module_detection.take());
        self.unknown_base |= base.unknown_base;
        self.base_url = base.base_url.or(self.base_url.take());
        self.types = base.types.or(self.types.take());
        self.type_roots = base.type_roots.or(self.type_roots.take());
        if !base.paths.is_empty() {
            self.paths = base.paths;
            self.mappings = base.mappings;
        }
    }

    /// Whether a source file without module syntax stays a script under these compiler options.
    pub(super) fn module_syntax_required(&self) -> bool {
        !self.unknown_base
            && matches!(self.module_detection.as_deref(), None | Some("legacy" | "auto"))
            && (self.module_detection.as_deref() == Some("legacy")
                || !matches!(
                    self.module.as_deref(),
                    Some("node16" | "node18" | "node20" | "nodenext" | "preserve")
                ))
    }

    /// The files its `compilerOptions.paths` may resolve `specifier` to, in the order the compiler tries them: each
    /// target of the pattern that matches it, its `*` filled in, as a module ([`module_files`]).
    pub(super) fn mapped(&self, specifier: &str) -> Vec<String> {
        self.mappings
            .iter()
            .filter_map(|(pattern, targets)| {
                let star = match pattern.split_once('*') {
                    Some((before, after)) => specifier
                        .strip_prefix(before)
                        .and_then(|rest| rest.strip_suffix(after))
                        .filter(|_| specifier.len() >= before.len() + after.len())?,
                    None if pattern == specifier => "",
                    None => return None,
                };
                Some(targets.iter().flat_map(move |target| module_files(&target.replacen('*', star, 1))))
            })
            .flatten()
            .collect()
    }

    /// Whether its `include` names a directory called one of `names` (`test`, `scripts`), which the files explore
    /// lists leave out.
    pub(super) fn includes_directory(&self, names: &[String]) -> bool {
        self.include
            .iter()
            .flatten()
            .any(|pattern| pattern.split('/').any(|segment| names.iter().any(|name| name == segment)))
    }

    /// A solution tsconfig: no files of its own, only the projects it references.
    pub(super) fn solution(&self) -> bool {
        self.files.as_ref().is_some_and(Vec::is_empty) && self.include.as_ref().is_none_or(Vec::is_empty) && !self.references.is_empty()
    }

    /// The TypeScript sources among `files` (project-relative) it includes.
    pub(super) fn covers<'a>(&self, files: &'a [String]) -> Vec<&'a String> {
        self.covering(files, source)
    }

    /// JavaScript files this configuration includes when it enables JavaScript.
    pub(super) fn covers_scripts<'a>(&self, files: &'a [String]) -> Vec<&'a String> {
        if self.allow_js == Some(true) || self.check_js == Some(true) {
            self.covering(files, |file| {
                [".js", ".jsx", ".mjs", ".cjs"].iter().any(|extension| file.ends_with(extension))
            })
        } else {
            Vec::new()
        }
    }

    /// How many files its program reads as sources: those it covers, and the JavaScript it includes when it reads
    /// JavaScript (`allowJs`, `checkJs`), which a package typed by JSDoc is mostly made of.
    pub(super) fn program_size(&self, files: &[String]) -> usize {
        self.covers(files).len() + self.covers_scripts(files).len()
    }

    /// The files among `files` that `include`, `files` and `exclude` select and `kind` accepts.
    fn covering<'a>(&self, files: &'a [String], kind: fn(&str) -> bool) -> Vec<&'a String> {
        let directory = parent(&self.path);
        let include = match (&self.include, &self.files) {
            (Some(include), _) => include.clone(),
            (None, Some(_)) => Vec::new(),
            (None, None) => vec![join(directory, "**/*").unwrap_or_default()],
        };
        let mut exclude = self.exclude.clone().unwrap_or_else(|| {
            ["node_modules", "bower_components", "jspm_packages"]
                .iter()
                .filter_map(|name| join(directory, name))
                .chain(self.out_dir.clone())
                .collect()
        });
        exclude.extend(self.declaration_dir.clone());
        let (Some(include), Some(exclude)) = (patterns(&include), patterns(&exclude)) else {
            return Vec::new();
        };
        let listed = self.files.clone().unwrap_or_default();
        files
            .iter()
            .filter(|file| kind(file))
            .filter(|file| listed.contains(file) || (include.is_match(file.as_str()) && !exclude.is_match(file.as_str())))
            .collect()
    }

    /// The source files an output file (`dist/index.d.mts`) may be built from: the same path under `rootDir`, else, for a
    /// composite project, under its own directory, else under the directory of the sources it covers, as the compiler
    /// lays its output out.
    pub(super) fn sources_of(&self, output: &str, covered: &[&String]) -> Vec<String> {
        let root = self.root_dir.clone().unwrap_or_else(|| {
            if self.composite == Some(true) {
                parent(&self.path).to_owned()
            } else {
                common_directory(covered)
            }
        });
        [&self.declaration_dir, &self.out_dir]
            .into_iter()
            .flatten()
            .filter_map(|directory| output.strip_prefix(&format!("{directory}/")))
            .flat_map(|relative| with_source_extensions(&join(&root, relative).unwrap_or_default()))
            .collect()
    }
}

/// The files a module path without its extension (`src/stream`, `src/vendor`) or with an output one (`src/a.js`) may be,
/// as the compiler tries them: the path itself, with each source extension, then as a directory's index.
pub(super) fn module_files(path: &str) -> Vec<String> {
    let mut files = vec![path.to_owned()];
    files.extend(with_source_extensions(path));
    files.extend(
        [".ts", ".tsx", ".d.ts", ".mts", ".cts"]
            .iter()
            .map(|extension| format!("{path}{extension}")),
    );
    files.extend(["index.ts", "index.tsx", "index.d.ts"].iter().filter_map(|index| join(path, index)));
    files.dedup();
    files
}

/// Whether a file is a TypeScript source the compiler reads.
pub(super) fn source(file: &str) -> bool {
    [".ts", ".tsx", ".mts", ".cts"].iter().any(|extension| file.ends_with(extension))
}

/// `path` with its output extension (`.d.mts`, `.js`) replaced by each a source may have, the one whose output it is
/// first: `.mts` for `.d.mts` and `.mjs`, `.cts` for `.d.cts` and `.cjs`.
pub(super) fn with_source_extensions(path: &str) -> Vec<String> {
    let (stem, flavor) = [
        (".d.mts", "m"),
        (".d.cts", "c"),
        (".d.ts", ""),
        (".mjs", "m"),
        (".cjs", "c"),
        (".jsx", ""),
        (".js", ""),
        (".mts", "m"),
        (".cts", "c"),
        (".tsx", ""),
        (".ts", ""),
    ]
    .iter()
    .find_map(|(extension, flavor)| path.strip_suffix(extension).map(|stem| (stem, *flavor)))
    .unwrap_or((path, ""));
    let order: [&str; 4] = match flavor {
        "m" => [".mts", ".ts", ".tsx", ".cts"],
        "c" => [".cts", ".ts", ".tsx", ".mts"],
        _ => [".ts", ".tsx", ".mts", ".cts"],
    };
    order.iter().map(|extension| format!("{stem}{extension}")).collect()
}

/// The deepest directory holding every file: where the compiler roots its output when `rootDir` isn't set.
pub(super) fn common_directory(files: &[&String]) -> String {
    let mut common: Option<Vec<&str>> = None;
    for file in files.iter().filter(|file| !file.contains(".d.")) {
        let parts: Vec<&str> = parent(file).split('/').filter(|part| !part.is_empty()).collect();
        common = Some(match common {
            None => parts,
            Some(previous) => previous.iter().zip(&parts).take_while(|(a, b)| a == b).map(|(a, _)| *a).collect(),
        });
    }
    common.unwrap_or_default().join("/")
}

/// tsconfig `include`/`exclude` patterns as globs: a pattern whose last segment has no `*` or extension is a directory.
fn patterns(items: &[String]) -> Option<GlobSet> {
    let mut set = GlobSetBuilder::new();
    for item in items {
        let last = item.rsplit('/').next().unwrap_or(item);
        let pattern = if last.contains('*') || last.contains('.') {
            item.clone()
        } else if item.is_empty() {
            "**/*".to_owned()
        } else {
            // A directory that nests too deep is the path it names, and still holds everything under it.
            let directory = projections_extractor_sdk::runner_globs::or_literal(item).ok()?;
            format!("{}/**/*", directory.glob())
        };
        set.add(projections_extractor_sdk::runner_globs::or_literal(&pattern).ok()?);
    }
    set.build().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tsconfig_text_may_have_comments_and_trailing_commas() {
        let text = r#"{ // a comment
            "include": ["src/**/*", /* "scripts" */ "a//b",],
            "compilerOptions": {"outDir": "dist",},
        }"#;
        assert_eq!(
            jsonc(text),
            Some(json!({"include": ["src/**/*", "a//b"], "compilerOptions": {"outDir": "dist"}}))
        );
    }

    #[test]
    fn output_names_try_their_own_flavor_first() {
        assert_eq!(with_source_extensions("dist/a.d.mts")[0], "dist/a.mts");
        assert_eq!(with_source_extensions("dist/a.cjs")[0], "dist/a.cts");
        assert_eq!(with_source_extensions("dist/a.js")[0], "dist/a.ts");
    }

    #[test]
    fn later_bases_override_only_what_they_set() {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in [
            ("sources.json", r#"{"include": ["src"], "compilerOptions": {"outDir": "dist"}}"#),
            ("strict.json", r#"{"compilerOptions": {"strict": true}}"#),
            ("tsconfig.json", r#"{"extends": ["./sources.json", "./strict.json"]}"#),
        ] {
            std::fs::write(root.path().join(path), text).unwrap();
        }
        let config = Tsconfig::read(root.path(), "tsconfig.json").unwrap();
        assert_eq!(config.include, Some(vec!["src".to_owned()]));
        assert_eq!(config.out_dir.as_deref(), Some("dist"));
    }

    #[test]
    fn a_program_that_reads_javascript_counts_it_as_sources() {
        let root = tempfile::tempdir().unwrap();
        let files: Vec<String> = ["src/a.js", "src/b.mjs", "src/c.ts", "src/d.d.ts"].map(String::from).to_vec();
        for (text, size) in [
            (r#"{"include": ["src"]}"#, 2),
            (r#"{"include": ["src"], "compilerOptions": {"checkJs": true}}"#, 4),
            (r#"{"include": ["src"], "compilerOptions": {"allowJs": true}}"#, 4),
            // Inherited, and not cancelled by a `checkJs: false` beside it.
            (
                r#"{"extends": "./base.json", "include": ["src"], "compilerOptions": {"checkJs": false}}"#,
                4,
            ),
        ] {
            std::fs::write(root.path().join("base.json"), r#"{"compilerOptions": {"allowJs": true}}"#).unwrap();
            std::fs::write(root.path().join("tsconfig.json"), text).unwrap();
            assert_eq!(
                Tsconfig::read(root.path(), "tsconfig.json").unwrap().program_size(&files),
                size,
                "{text}"
            );
        }
    }

    #[test]
    fn a_pattern_whose_alternatives_nest_too_deep_matches_only_itself() {
        let nested = |depth: usize| format!("{}x{}.ts", "{a,".repeat(depth), "}".repeat(depth));
        let deepest = patterns(&[nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH)]).unwrap();
        assert_eq!(deepest.matches("x.ts"), [0]);
        let past = nested(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1);
        let set = patterns(&[past.clone(), "src/**/*".to_owned()]).unwrap();
        let matched = ["a.ts", past.as_str(), "src/c.ts"].map(|path| set.is_match(path));
        assert_eq!(matched, [false, true, true]);
        // A directory entry that nests too deep still holds the files under the path it names.
        let directory = format!(
            "{}x{}",
            "{a/".repeat(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1),
            "}".repeat(projections_extractor_sdk::runner_globs::MAX_ALTERNATES_DEPTH + 1)
        );
        let set = patterns(std::slice::from_ref(&directory)).unwrap();
        let matched = [format!("{directory}/child.ts"), "a/x/child.ts".to_owned()].map(|path| set.is_match(path));
        assert_eq!(matched, [true, false]);
    }

    #[test]
    fn paths_join_within_the_project() {
        assert_eq!(join("packages/a", "../b/./src").as_deref(), Some("packages/b/src"));
        assert_eq!(join("", "../outside"), None);
        assert_eq!(parent("packages/a/tsconfig.json"), "packages/a");
    }
}
