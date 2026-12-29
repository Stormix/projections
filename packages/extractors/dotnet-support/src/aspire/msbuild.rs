//! What explore reads of an AppHost's project files before any program runs, as the
//! `GitHubNext.Projections.Extractors.Aspire` library reads them: the projects they reference. Interim, as the bridge is
//! (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).

use projections_extractor_sdk::parent;
use std::collections::BTreeMap;

/// The project files of `files`: each directory's (`.csproj` files, by directory).
pub(crate) fn project_files(files: &[String]) -> BTreeMap<String, Vec<String>> {
    let mut projects: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for file in files.iter().filter(|file| file.ends_with(".csproj")) {
        projects.entry(parent(file).to_owned()).or_default().push(file.clone());
    }
    projects
}

/// The `Include` of each `<ProjectReference>` of a project file, and whether it makes a project resource type of it
/// (it doesn't with `IsAspireProjectResource="false"`).
pub(crate) fn references(project: &str) -> Vec<(String, bool)> {
    let project = without_comments(project);
    elements(&project, "ProjectReference")
        .into_iter()
        .filter_map(|attributes| {
            let include = attribute(attributes, "Include")?;
            Some((include, !attributes.contains("IsAspireProjectResource=\"false\"")))
        })
        .collect()
}

/// `path`, as a project file or AppHost names it, relative to the repository directory `directory`, normalized.
/// MSBuild separates a path's segments with `\` or `/` on every operating system.
pub(crate) fn join(directory: &str, path: &str) -> String {
    let rooted = path.starts_with(['/', '\\']);
    let mut parts: Vec<&str> = if rooted || directory == "." {
        Vec::new()
    } else {
        directory.split('/').collect()
    };
    for part in path.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    // Outside the repository: as written.
                    return path.to_owned();
                }
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() { ".".to_owned() } else { parts.join("/") }
}

/// The attributes of each `<name …>` element of an MSBuild file, as written.
fn elements<'a>(text: &'a str, name: &str) -> Vec<&'a str> {
    let open = format!("<{name}");
    text.match_indices(&open)
        .filter_map(|(at, _)| {
            let rest = &text[at + open.len()..];
            // `<ProjectReference` isn't `<Project`.
            if !rest.starts_with(|character: char| character.is_whitespace() || character == '>' || character == '/') {
                return None;
            }
            rest.find('>').map(|end| &rest[..end])
        })
        .collect()
}

/// The value of attribute `name` among an element's `attributes`.
fn attribute(attributes: &str, name: &str) -> Option<String> {
    let mut rest = attributes;
    while let Some(at) = rest.find(name) {
        let before = rest[..at].chars().next_back();
        let after = rest[at + name.len()..].trim_start();
        if before.is_none_or(char::is_whitespace)
            && let Some(value) = after.strip_prefix('=')
        {
            let value = value.trim_start();
            let quote = value.chars().next().filter(|quote| *quote == '"' || *quote == '\'')?;
            let value = &value[1..];
            return value.find(quote).map(|end| value[..end].to_owned());
        }
        rest = &rest[at + name.len()..];
    }
    None
}

/// An MSBuild file's text without its `<!-- … -->` comments, which declare nothing.
fn without_comments(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        kept.push_str(&rest[..start]);
        rest = rest[start + 4..].find("-->").map_or("", |end| &rest[start + 4 + end + 3..]);
    }
    kept.push_str(rest);
    kept
}
