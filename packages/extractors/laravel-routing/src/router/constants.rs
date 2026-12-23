//! Class constants route files write (`Uuid::REGEX`), read from the class's own file in the repository when it
//! declares them as literals: the file the application's `composer.json` PSR-4 autoload maps the class to. Nothing is
//! run, and a constant that isn't a literal there has no value.

use super::*;
use projections_extractor_php_support::Class;

impl Router<'_> {
    /// The literal value of the constant `name` of the class written `class` in `env`, when the class's file declares
    /// it as one.
    pub(super) fn class_constant(&self, env: &Env, class: &str, name: &str) -> Option<Literal> {
        if matches!(class.to_ascii_lowercase().as_str(), "self" | "static" | "parent") {
            return None;
        }
        let class = env.names.resolve(class);
        let key = format!("{class}::{name}");
        if let Some(found) = self.constants.borrow().get(&key) {
            return found.clone();
        }
        // Composer loads the first mapped file that exists; a constant it doesn't declare as a literal stays computed.
        let found = self
            .class_files(&class)
            .iter()
            .find_map(|path| Some((path, self.source(path)?)))
            .and_then(|(path, source)| declared_constant(path, &source, &class, name));
        self.constants.borrow_mut().insert(key, found.clone());
        found
    }

    /// The files the application's PSR-4 autoload maps `class` to, the longest namespace prefix first.
    fn class_files(&self, class: &str) -> Vec<String> {
        let autoload = self.autoload.get_or_init(|| self.read_autoload());
        autoload
            .iter()
            .filter_map(|(prefix, directories)| Some((class.strip_prefix(prefix.as_str())?, directories)))
            .flat_map(|(rest, directories)| {
                // A namespace's segments are the directories under the prefix's.
                let file = format!("{}.php", rest.split('\\').collect::<Vec<_>>().join("/"));
                directories
                    .iter()
                    .filter_map(move |directory| normalize(&format!("{}{directory}/{file}", self.root)))
            })
            .collect()
    }

    /// The application's `composer.json` `autoload.psr-4` prefixes and their directories, the longest prefix first.
    fn read_autoload(&self) -> Vec<(String, Vec<String>)> {
        let Some(manifest) = self.source(&format!("{}composer.json", self.root)) else {
            return Vec::new();
        };
        let Ok(manifest) = serde_json::from_str::<serde_json::Value>(projections_extractor_sdk::without_bom(&manifest)) else {
            return Vec::new();
        };
        let Some(mapping) = manifest["autoload"]["psr-4"].as_object() else {
            return Vec::new();
        };
        let mut autoload: Vec<(String, Vec<String>)> = mapping
            .iter()
            .map(|(prefix, directories)| {
                let directories = match directories {
                    serde_json::Value::Array(items) => items.iter().filter_map(serde_json::Value::as_str).collect(),
                    other => other.as_str().into_iter().collect::<Vec<_>>(),
                };
                let directories = directories.iter().map(|directory| directory.trim_end_matches('/').to_owned());
                (prefix.trim_start_matches('\\').to_owned(), directories.collect())
            })
            .collect();
        autoload.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
        autoload
    }
}

/// The literal value the file at `path`, holding `source`, declares for the constant `name` of `class`, fully
/// qualified: read in the namespace that declares the class, with that namespace's imports.
fn declared_constant(path: &str, source: &str, class: &str, name: &str) -> Option<Literal> {
    let statements = parse(source, path).ok()?;
    let (names, declared) = find_class(&statements, Names::of(&statements), class)?;
    let value = declared.members.iter().find_map(|member| match member {
        Member::Constant { name: declared, value, .. } if declared == name => Some(value),
        _ => None,
    })?;
    let variables = BTreeMap::new();
    let scope = Scope {
        names: &names,
        variables: &variables,
        directory: path.rsplit_once('/').map_or("", |(directory, _)| directory),
    };
    scope.literal(value)
}

/// The declaration of `class` (fully qualified) among `statements`, and the names it's read with: a
/// `namespace X { ... }` block's own, or, after `namespace X;`, `names` in `X`.
fn find_class<'s>(statements: &'s [Stmt], mut names: Names, class: &str) -> Option<(Names, &'s Class)> {
    for statement in statements {
        match &statement.kind {
            StmtKind::Namespace { name, body: Some(body) } => {
                let mut inner = Names::of(body);
                inner.namespace = name.trim_start_matches('\\').to_owned();
                if let Some(found) = find_class(body, inner, class) {
                    return Some(found);
                }
            }
            StmtKind::Namespace { name, body: None } => names.namespace = name.trim_start_matches('\\').to_owned(),
            StmtKind::Class(declared) => {
                let short = declared.name.as_deref().unwrap_or_default();
                let qualified = if names.namespace.is_empty() {
                    short.to_owned()
                } else {
                    format!("{}\\{short}", names.namespace)
                };
                if !short.is_empty() && qualified.eq_ignore_ascii_case(class) {
                    return Some((names, declared));
                }
            }
            _ => {}
        }
    }
    None
}
