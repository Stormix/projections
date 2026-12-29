//! Which Java and Kotlin sources `projections explore` proposes `jpa-schema` for, read without Java, so explore needn't
//! run its program: those discovery scans ([`discovers`]) that annotate a type with JPA's `@Entity`
//! ([`declares_entity`]). A cheap check of the source's
//! tokens, less precise than the extraction, which decides: comments and literals are skipped and an annotation is
//! JPA's `@Entity` only when it's written qualified or imported from `javax.persistence` or `jakarta.persistence`, but
//! only a type of the file itself named `Entity` is seen to take the name from a wildcard import.

/// Whether discovery scans `path`, a `.java` or `.kt` file outside test source sets, as the program's discovery does.
pub fn discovers(path: &str) -> bool {
    (path.ends_with(".java") || path.ends_with(".kt")) && !test_source(path)
}

/// Whether `path` is in a test source set (`src/test`, `src/testFixtures`, `src/integrationTest`) or a `test` or `tests`
/// directory.
fn test_source(path: &str) -> bool {
    let directories = path.rsplit_once('/').map_or("", |(directories, _)| directories);
    directories
        .split('/')
        .any(|part| matches!(part, "test" | "tests" | "testFixtures") || part.ends_with("Test"))
}

/// The packages whose `Entity` is JPA's.
const PERSISTENCE: [&str; 2] = ["javax.persistence", "jakarta.persistence"];

/// Whether a Java or Kotlin source (a Kotlin one by its `path`'s extension) annotates a type with JPA's `@Entity`.
pub fn declares_entity(path: &str, source: &str) -> bool {
    // A name is one token, so a source without the word declares no entity; a package path may be split by whitespace
    // or comments (`jakarta.\n persistence`), so the tokens decide that.
    if !source.contains("Entity") {
        return false;
    }
    let tokens = tokens(source, path.ends_with(".kt"));
    let imports = imports(&tokens);
    let explicit = |name: &str| imports.iter().find(|import| import.name == name && !import.wildcard);
    // An explicit import, then a type in scope (one of the file, or of a type the annotation is inside), take a simple
    // name before a wildcard import does.
    let shadowed = scope::shadowing(&tokens, "Entity");
    let wildcard = imports
        .iter()
        .any(|import| import.wildcard && PERSISTENCE.contains(&import.path.as_str()));
    annotations(&tokens)
        .iter()
        .any(|(at, annotation)| match annotation.rsplit_once('.') {
            Some((package, "Entity")) => PERSISTENCE.contains(&package),
            Some(_) => false,
            None => match explicit(annotation) {
                Some(import) => PERSISTENCE.iter().any(|package| import.path == format!("{package}.Entity")),
                None => annotation == "Entity" && wildcard && !shadowed.iter().any(|block| block.contains(at)),
            },
        })
}

/// An import: the name it brings into scope (a Kotlin alias's, else the last part), what it imports, and whether it
/// imports every name of a package (`.*`), whose path is then the package.
struct Import {
    name: String,
    path: String,
    wildcard: bool,
}

/// The source's imports.
fn imports(tokens: &[&str]) -> Vec<Import> {
    let mut found = Vec::new();
    for (index, _) in tokens.iter().enumerate().filter(|(_, token)| **token == "import") {
        let mut at = index + 1;
        if tokens.get(at) == Some(&"static") {
            at += 1;
        }
        let (path, next) = qualified(tokens, at);
        let wildcard = tokens.get(next) == Some(&".") && tokens.get(next + 1) == Some(&"*");
        let alias = (!wildcard && tokens.get(next) == Some(&"as"))
            .then(|| tokens.get(next + 1))
            .flatten();
        if path.is_empty() {
            continue;
        }
        let name = match alias {
            Some(alias) => (*alias).to_owned(),
            None => path.rsplit('.').next().unwrap_or_default().to_owned(),
        };
        found.push(Import { name, path, wildcard });
    }
    found
}

/// The source's annotations, each where its `@` is among `tokens` and its name as written (`Entity`,
/// `jakarta.persistence.Entity`), past a Kotlin use-site target (`@field:Column`), and each of a Kotlin group's
/// (`@[Entity Table(name = "notes")]`).
fn annotations(tokens: &[&str]) -> Vec<(usize, String)> {
    let mut found = Vec::new();
    for (index, _) in tokens.iter().enumerate().filter(|(_, token)| **token == "@") {
        let (mut name, mut next) = qualified(tokens, index + 1);
        if tokens.get(next) == Some(&":") {
            (name, next) = qualified(tokens, next + 1);
        }
        if name.is_empty() && tokens.get(next) == Some(&"[") {
            found.extend(group(tokens, next + 1).into_iter().map(|name| (index, name)));
        } else if !name.is_empty() {
            found.push((index, name));
        }
    }
    found
}

/// The names of the annotations in a Kotlin group whose `[` is just before `tokens[at]`, through its `]`: each name
/// outside the parentheses of an annotation's arguments.
fn group(tokens: &[&str], mut at: usize) -> Vec<String> {
    let mut names = Vec::new();
    let mut depth = 0usize;
    while let Some(token) = tokens.get(at) {
        match *token {
            "]" if depth == 0 => break,
            "(" => depth += 1,
            ")" => depth = depth.saturating_sub(1),
            _ if depth == 0 && identifier(token) => {
                let (name, next) = qualified(tokens, at);
                names.push(name);
                at = next;
                continue;
            }
            _ => {}
        }
        at += 1;
    }
    names
}

/// The dotted name starting at `tokens[at]`, and the index after it: empty when no name starts there.
fn qualified(tokens: &[&str], mut at: usize) -> (String, usize) {
    let mut name = String::new();
    while let Some(part) = tokens.get(at).filter(|token| identifier(token)) {
        name.push_str(part);
        if tokens.get(at + 1) == Some(&".") && tokens.get(at + 2).is_some_and(|token| identifier(token)) {
            name.push('.');
            at += 2;
        } else {
            return (name, at + 1);
        }
    }
    (name, at)
}

/// Whether `token` is a name.
fn identifier(token: &str) -> bool {
    token
        .chars()
        .next()
        .is_some_and(|first| first.is_alphabetic() || first == '_' || first == '$')
}

mod lex;
mod scope;

use lex::tokens;

#[cfg(test)]
mod tests;
