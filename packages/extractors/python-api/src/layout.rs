//! Where a Python project keeps the packages it publishes: read from `pyproject.toml` the way its build backend reads
//! it, without running anything. [`locate`] applies the rules in order and keeps the first that finds a package; each
//! is a named function below. `projections explore` calls the same rules (through the catalog's `candidacy`) to tell a
//! library, which has a package to import, from an application.

use crate::constants::{PACKAGE_INIT, SETUP_PY, SETUPTOOLS_BACKEND, SOURCE_DIRECTORY, SOURCE_EXTENSION, STUB_EXTENSION};
use serde_json::Value;

/// One importable package (or single-module distribution) of the project.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Package {
    /// Its import name, dotted for a subpackage: `flask`, `acme.client`.
    pub name: String,
    /// Its directory, or for a single module its file without the extension, relative to the project.
    pub path: String,
    /// Whether it is a single module (`acme.py`) rather than a directory of modules.
    pub module: bool,
    /// The rule that found it, as [`locate`] names them.
    pub found_by: &'static str,
    /// Its subpackages the backend doesn't ship (dotted, `acme.experimental`), whose modules aren't read: setuptools
    /// ships only the packages it lists or finds.
    pub excluded: Vec<String>,
}

/// Parses `pyproject.toml`'s text.
pub fn manifest(text: &str) -> anyhow::Result<Value> {
    use anyhow::Context as _;
    toml::from_str::<Value>(text).context("pyproject.toml is not valid TOML")
}

/// Whether the manifest declares a distribution (PEP 621's `[project]` table) rather than only configuring tools.
pub fn declares_project(manifest: &Value) -> bool {
    manifest.get("project").is_some_and(Value::is_object)
}

/// Whether setuptools builds the project, and so runs its `setup.py`: its `[build-system]` names setuptools' backend,
/// or no backend, which pip builds with setuptools. [`locate`] doesn't read `setup.py`.
pub fn built_by_setuptools(manifest: &Value) -> bool {
    manifest["build-system"]["build-backend"]
        .as_str()
        .is_none_or(|backend| backend.trim().starts_with(SETUPTOOLS_BACKEND))
}

/// The `setup.py` beside the `pyproject.toml` of the project in `root` (relative to the project, empty for its root).
pub fn setup_script(root: &str) -> String {
    join(root, SETUP_PY)
}

/// The import name a distribution's name suggests: PEP 503's normalized name with `_` for its separators
/// (`Flask-Login` imports as `flask_login`).
pub fn import_name(distribution: &str) -> String {
    let mut name = String::new();
    let mut separated = false;
    for character in distribution.trim().chars() {
        if matches!(character, '-' | '_' | '.') {
            separated = true;
            continue;
        }
        if separated && !name.is_empty() {
            name.push('_');
        }
        separated = false;
        name.extend(character.to_lowercase());
    }
    name
}

/// The packages the project in `root` (relative to the project, empty for its root) publishes, whose files are `files`
/// (sorted, relative to the project). The first rule that finds any wins:
///
/// 1. `names`, the definition's `inputs.packages`, looked up in the source roots ([`source_roots`]);
/// 2. the build backend's own configuration ([`declared_by_backend`]);
/// 3. the `[project]` name's import name, in a source root ([`named_after_project`]);
/// 4. every package directly in `src/` ([`packages_in_src`]).
pub fn locate(manifest: Option<&Value>, names: &[String], root: &str, files: &[String]) -> Vec<Package> {
    let empty = Value::Null;
    let manifest = manifest.unwrap_or(&empty);
    let roots = source_roots(manifest, root);
    if !names.is_empty() {
        return names
            .iter()
            .filter_map(|name| find_in_roots(name, &roots, files, "inputs.packages"))
            .collect();
    }
    let rules: [&dyn Fn() -> Vec<Package>; 3] = [
        &|| declared_by_backend(manifest, root, &roots, files),
        &|| named_after_project(manifest, &roots, files),
        &|| packages_in_src(root, files),
    ];
    rules.iter().map(|rule| rule()).find(|found| !found.is_empty()).unwrap_or_default()
}

/// The directories, relative to the project, where the backend looks for packages by name: the one it is configured
/// with (setuptools' `package-dir` for the root package, PDM's `package-dir`, uv's `module-root`, maturin's
/// `python-source`), else `src/` and then the project's own directory, the two layouts every backend accepts.
fn source_roots(manifest: &Value, root: &str) -> Vec<String> {
    let tool = &manifest["tool"];
    let configured = [
        tool["setuptools"]["package-dir"][""].as_str(),
        tool["pdm"]["build"]["package-dir"].as_str(),
        tool["uv"]["build-backend"]["module-root"].as_str(),
        tool["maturin"]["python-source"].as_str(),
    ];
    match configured.into_iter().flatten().next() {
        Some(directory) => vec![join(root, directory)],
        None => vec![join(root, SOURCE_DIRECTORY), join(root, "")],
    }
}

/// The packages the build backend's configuration lists, in its own terms: setuptools' `packages` or
/// `packages.find`, Hatch's wheel `packages`, Poetry's `packages`, Flit's `module`, uv's `module-name`, PDM's
/// `includes` and maturin's `module-name`.
fn declared_by_backend(manifest: &Value, root: &str, roots: &[String], files: &[String]) -> Vec<Package> {
    let tool = &manifest["tool"];
    let setuptools = &tool["setuptools"];
    if let Some(listed) = setuptools["packages"].as_array() {
        let names: Vec<&str> = listed.iter().filter_map(Value::as_str).collect();
        let selected: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
        // setuptools lists every subpackage too: those whose parent is listed are inside it.
        return names
            .iter()
            .filter(|name| !names.iter().any(|other| name.starts_with(&format!("{other}."))))
            .filter_map(|name| {
                let mapped = setuptools["package-dir"][*name].as_str().map(|directory| join(root, directory));
                match mapped {
                    Some(path) if is_package(&path, files) => Some(package(name, path, false, "tool.setuptools.packages")),
                    _ => find_in_roots(name, roots, files, "tool.setuptools.packages"),
                }
            })
            .map(|found| without_unlisted(found, &selected, files))
            .collect();
    }
    if let Some(find) = setuptools["packages"].get("find") {
        return found_by_setuptools(find, root, files);
    }
    let paths = |value: &Value| -> Vec<String> {
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    };
    let hatch = paths(&tool["hatch"]["build"]["targets"]["wheel"]["packages"]);
    if !hatch.is_empty() {
        return hatch
            .iter()
            .filter_map(|path| by_path(&join(root, path), files, "tool.hatch.build.targets.wheel.packages"))
            .collect();
    }
    if let Some(poetry) = tool["poetry"]["packages"].as_array() {
        let found: Vec<Package> = poetry
            .iter()
            .filter_map(|item| {
                let include = item["include"].as_str()?;
                // A glob includes files, not a package Python imports by name.
                (!include.contains(['*', '?', '['])).then_some(())?;
                let from = item["from"].as_str().unwrap_or_default();
                by_path(&join(&join(root, from), include), files, "tool.poetry.packages")
            })
            .collect();
        if !found.is_empty() {
            return found;
        }
    }
    let named: Vec<String> = [
        (tool["flit"]["module"]["name"].clone()),
        (tool["uv"]["build-backend"]["module-name"].clone()),
    ]
    .into_iter()
    .flat_map(|value| match value {
        Value::String(name) => vec![name],
        Value::Array(names) => names.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => vec![],
    })
    .collect();
    if !named.is_empty() {
        return named
            .iter()
            .filter_map(|name| find_in_roots(name, roots, files, "tool.flit.module or tool.uv.build-backend"))
            .collect();
    }
    let pdm = paths(&tool["pdm"]["build"]["includes"]);
    if !pdm.is_empty() {
        return pdm
            .iter()
            .filter(|path| !path.contains(['*', '?', '[']))
            .filter_map(|path| by_path(&join(root, path), files, "tool.pdm.build.includes"))
            .collect();
    }
    // maturin's `module-name` names the native module (`acme._core`); its package is the first part.
    if let Some(module) = tool["maturin"]["module-name"].as_str() {
        let top = module.split('.').next().unwrap_or(module);
        return find_in_roots(top, roots, files, "tool.maturin.module-name").into_iter().collect();
    }
    Vec::new()
}

/// setuptools' `packages.find`: the packages (directories with `__init__.py`, each inside another or a `where`
/// directory, default the project's) whose dotted names its `include` patterns match (default all) and its `exclude`
/// ones don't. Each selected package whose parent isn't selected is one found, without the subpackages it doesn't
/// select (`exclude = ["acme.experimental*"]`).
fn found_by_setuptools(find: &Value, root: &str, files: &[String]) -> Vec<Package> {
    let patterns = |key: &str| -> Vec<String> {
        find[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect()
    };
    let mut wheres = patterns("where");
    if wheres.is_empty() {
        wheres.push(String::new());
    }
    let include = patterns("include");
    let exclude = patterns("exclude");
    let mut found = Vec::new();
    for directory in wheres {
        let directory = join(root, &directory);
        let selected: Vec<String> = every_package(&directory, files)
            .into_iter()
            .filter(|name| include.is_empty() || include.iter().any(|pattern| wildcard(pattern, name)))
            .filter(|name| !exclude.iter().any(|pattern| wildcard(pattern, name)))
            .collect();
        for name in selected.iter().filter(|name| !selected.contains(&parent_package(name).to_owned())) {
            let path = join(&directory, &name.replace('.', "/"));
            let top = package(name, path, false, "tool.setuptools.packages.find");
            found.push(without_unlisted(top, &selected, files));
        }
    }
    found
}

/// `found` without the subpackages below it that `selected` (every package the backend ships, dotted) leaves out.
fn without_unlisted(mut found: Package, selected: &[String], files: &[String]) -> Package {
    if found.module {
        return found;
    }
    let base = found.path.rsplit_once('/').map_or("", |(directory, _)| directory).to_owned();
    let prefix = format!("{}.", found.name.rsplit('.').next().unwrap_or(&found.name));
    let qualifier = found
        .name
        .rsplit_once('.')
        .map_or(String::new(), |(parent, _)| format!("{parent}."));
    found.excluded = every_package(&base, files)
        .into_iter()
        .filter(|name| name.starts_with(&prefix))
        .map(|name| format!("{qualifier}{name}"))
        .filter(|name| !selected.contains(name))
        .collect();
    found
}

/// The dotted package that holds `name`: `acme` for `acme.client`, empty for a top-level one.
fn parent_package(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(parent, _)| parent)
}

/// Every package below `directory`, dotted, sorted: a directory with `__init__.py` or `__init__.pyi` whose parents up
/// to `directory` are packages too, as setuptools finds them.
fn every_package(directory: &str, files: &[String]) -> Vec<String> {
    let prefix = if directory.is_empty() {
        String::new()
    } else {
        format!("{directory}/")
    };
    let mut found: Vec<String> = files
        .iter()
        .filter_map(|file| file.strip_prefix(&prefix))
        .filter_map(|rest| {
            let (path, file) = rest.rsplit_once('/')?;
            let init = [SOURCE_EXTENSION, STUB_EXTENSION]
                .iter()
                .any(|extension| file == format!("{PACKAGE_INIT}.{extension}"));
            (init && path.split('/').all(is_identifier)).then(|| path.replace('/', "."))
        })
        .collect();
    found.sort();
    found.dedup();
    let packages: Vec<String> = found.clone();
    found.retain(|name| {
        let mut parent = parent_package(name);
        while !parent.is_empty() {
            if !packages.iter().any(|package| package == parent) {
                return false;
            }
            parent = parent_package(parent);
        }
        true
    });
    found
}

/// The package or module named after the `[project]` name ([`import_name`]) in the first source root holding it.
fn named_after_project(manifest: &Value, roots: &[String], files: &[String]) -> Vec<Package> {
    let Some(name) = manifest["project"]["name"].as_str() else {
        return Vec::new();
    };
    find_in_roots(&import_name(name), roots, files, "project.name")
        .into_iter()
        .collect()
}

/// Every package (a directory with `__init__.py`) directly inside `src/`: a `src` layout holds only what it publishes.
fn packages_in_src(root: &str, files: &[String]) -> Vec<Package> {
    let directory = join(root, SOURCE_DIRECTORY);
    top_level_packages(&directory, files)
        .into_iter()
        .map(|name| package(&name, join(&directory, &name), false, "src"))
        .collect()
}

/// The package `name` (dotted for a subpackage) in the first of `roots` holding it as a package or a single module.
fn find_in_roots(name: &str, roots: &[String], files: &[String], rule: &'static str) -> Option<Package> {
    let relative = name.replace('.', "/");
    roots.iter().find_map(|root| {
        let path = join(root, &relative);
        if is_package(&path, files) {
            Some(package(name, path, false, rule))
        } else if is_module(&path, files) {
            Some(package(name, path, true, rule))
        } else {
            None
        }
    })
}

/// The package or module a backend names by its path (`src/acme`), its import name its last part.
fn by_path(path: &str, files: &[String], rule: &'static str) -> Option<Package> {
    let path = path.trim_end_matches('/');
    let path = path
        .strip_suffix(&format!(".{SOURCE_EXTENSION}"))
        .or_else(|| path.strip_suffix(&format!(".{STUB_EXTENSION}")))
        .unwrap_or(path);
    let name = path.rsplit('/').next()?;
    if is_package(path, files) || (!is_module(path, files) && has_files_under(path, files)) {
        return Some(package(name, path.to_owned(), false, rule));
    }
    is_module(path, files).then(|| package(name, path.to_owned(), true, rule))
}

fn package(name: &str, path: String, module: bool, found_by: &'static str) -> Package {
    Package {
        name: name.to_owned(),
        path,
        module,
        found_by,
        excluded: Vec::new(),
    }
}

/// The names of the packages directly inside `directory`, sorted.
fn top_level_packages(directory: &str, files: &[String]) -> Vec<String> {
    let prefix = if directory.is_empty() {
        String::new()
    } else {
        format!("{directory}/")
    };
    let mut names: Vec<String> = files
        .iter()
        .filter_map(|file| file.strip_prefix(&prefix))
        .filter_map(|rest| {
            let (name, file) = rest.split_once('/')?;
            let is_init = [SOURCE_EXTENSION, STUB_EXTENSION]
                .iter()
                .any(|extension| file == format!("{PACKAGE_INIT}.{extension}"));
            (is_init && is_identifier(name)).then(|| name.to_owned())
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Whether `path` is a regular package: a directory with `__init__.py` or `__init__.pyi`.
fn is_package(path: &str, files: &[String]) -> bool {
    [SOURCE_EXTENSION, STUB_EXTENSION]
        .iter()
        .any(|extension| contains(files, &join(path, &format!("{PACKAGE_INIT}.{extension}"))))
}

/// Whether `path` (without its extension) is a module file.
fn is_module(path: &str, files: &[String]) -> bool {
    !path.is_empty()
        && [SOURCE_EXTENSION, STUB_EXTENSION]
            .iter()
            .any(|extension| contains(files, &format!("{path}.{extension}")))
}

fn has_files_under(path: &str, files: &[String]) -> bool {
    let prefix = format!("{path}/");
    let start = files.partition_point(|file| file.as_str() < prefix.as_str());
    files.get(start).is_some_and(|file| file.starts_with(&prefix))
}

fn contains(files: &[String], path: &str) -> bool {
    files.binary_search_by(|file| file.as_str().cmp(path)).is_ok()
}

/// Whether `name` can be imported: a Python identifier (`my-tool` can't be).
pub fn is_identifier(name: &str) -> bool {
    let mut characters = name.chars();
    characters.next().is_some_and(|first| first == '_' || first.is_alphabetic())
        && characters.all(|character| character == '_' || character.is_alphanumeric())
}

/// `relative` inside `directory`, both relative to the project; `.` and empty mean the project itself.
fn join(directory: &str, relative: &str) -> String {
    let clean = |path: &str| -> String {
        let mut path = path.trim_end_matches('/');
        while let Some(rest) = path.strip_prefix("./") {
            path = rest;
        }
        if path == "." { String::new() } else { path.to_owned() }
    };
    let (directory, relative) = (clean(directory), clean(relative));
    match (directory.is_empty(), relative.is_empty()) {
        (true, _) => relative,
        (_, true) => directory,
        _ => format!("{directory}/{relative}"),
    }
}

/// A setuptools `find` pattern, where `*` matches any characters (`acme*`, `tests.*`).
fn wildcard(pattern: &str, name: &str) -> bool {
    match pattern.split_once('*') {
        None => pattern == name,
        Some((head, tail)) => {
            name.starts_with(head)
                && (name.len() >= head.len())
                && (0..=name.len() - head.len())
                    .any(|skip| name.is_char_boundary(head.len() + skip) && wildcard(tail, &name[head.len() + skip..]))
        }
    }
}

#[cfg(test)]
mod tests;
