//! Vendored and generated code, as `.gitattributes` marks it for GitHub
//! Linguist (`linguist-vendored`, `linguist-generated`). Vendored code
//! describes other systems, so it never proposes a projection. Generated code
//! still can: a schema dump, lockfile or migration snapshot is generated, yet
//! it is the very file a built-in reads (Rails marks `db/schema.rb` generated
//! in every new application). A projection of the whole repository skips both.

use crate::runtime::Runner;
use anyhow::Result;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

/// Exclusion globs a candidate gets at most; the rest are left to the person.
const MAX_EXCLUSIONS: usize = 32;

/// The files `.gitattributes` marks, by attribute.
#[derive(Debug, Default, PartialEq)]
pub struct Marked {
    pub vendored: BTreeSet<String>,
    pub generated: BTreeSet<String>,
}

impl Marked {
    /// The files marked either way.
    pub fn all(&self) -> BTreeSet<String> {
        self.vendored.union(&self.generated).cloned().collect()
    }
}

/// The files detection patterns match: those not vendored (`unvendored`), generated ones included, or, for patterns
/// that match the whole repository, whose projection skips generated files, only the `hand_written` ones.
pub fn detectable<'a>(whole: bool, hand_written: &'a [String], unvendored: &'a [String]) -> &'a [String] {
    if whole { hand_written } else { unvendored }
}

/// The files among `files` that `.gitattributes` marks vendored or generated.
pub fn marked(runner: &Runner, root: &Path, files: &[String]) -> Result<Marked> {
    let attributes = root.join(".gitattributes").is_file() || files.iter().any(|file| file.ends_with("/.gitattributes"));
    if !attributes {
        return Ok(Marked::default());
    }
    let input = files.join("\0") + "\0";
    let output = runner.git(
        root,
        &["check-attr", "-z", "--stdin", "linguist-vendored", "linguist-generated"],
        Some(input.as_bytes()),
        256 * 1024 * 1024,
    )?;
    Ok(parse(&String::from_utf8_lossy(&output)))
}

/// `git check-attr -z` output (`path NUL attribute NUL value NUL`…): the paths
/// with each attribute set or `true`, as Linguist reads them.
fn parse(output: &str) -> Marked {
    let fields: Vec<&str> = output.split('\0').collect();
    let mut marked = Marked::default();
    let (records, _) = fields.as_chunks::<3>();
    for &[path, attribute, value] in records {
        if value != "set" && value != "true" {
            continue;
        }
        let set = if attribute == "linguist-vendored" {
            &mut marked.vendored
        } else {
            &mut marked.generated
        };
        set.insert(path.to_owned());
    }
    marked
}

/// Globs that skip the `marked` files among `files`: each marked file's
/// shallowest directory holding nothing else (`dir/**`), else the file itself.
pub fn exclusions(files: &[String], marked: &BTreeSet<String>) -> Vec<String> {
    if marked.is_empty() {
        return Vec::new();
    }
    // Per directory: its files, and how many are marked.
    let mut counts: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    for file in files {
        let is_marked = marked.contains(file);
        for directory in ancestors(file) {
            let entry = counts.entry(directory).or_default();
            entry.0 += 1;
            entry.1 += usize::from(is_marked);
        }
    }
    let only_marked = |directory: &str| counts.get(directory).is_some_and(|(total, marked)| total == marked);
    let mut globs = BTreeSet::new();
    // Marked files beside unmarked ones, by directory.
    let mut beside: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for file in marked {
        match ancestors(file).find(|directory| only_marked(directory)) {
            Some(directory) if literal(directory) => {
                globs.insert(format!("{directory}/**"));
            }
            Some(_) => {}
            None => beside.entry(parent(file)).or_default().push(file),
        }
    }
    let mut unmarked: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for file in files.iter().filter(|file| !marked.contains(*file)) {
        if beside.contains_key(parent(file)) {
            unmarked.entry(parent(file)).or_default().push(file);
        }
    }
    for (directory, marked_files) in beside {
        match shared_glob(directory, &marked_files, unmarked.get(directory).map_or(&[], Vec::as_slice)) {
            Some(glob) => {
                globs.insert(glob);
            }
            None => globs.extend(marked_files.iter().filter(|file| literal(file)).map(|file| (*file).to_owned())),
        }
    }
    globs.into_iter().take(MAX_EXCLUSIONS).collect()
}

/// Whether a path has none of a glob's metacharacters, which can't be
/// escaped: a path holding them is left in rather than matched by accident.
fn literal(path: &str) -> bool {
    !path.contains(['*', '?', '[', ']', '{', '}'])
}

/// A file's directory, `""` at the top.
fn parent(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// One glob for several marked files of `directory` that share a name prefix
/// or suffix (`__*.yml` for generated workflows beside hand-written ones),
/// when it matches none of the directory's `unmarked` files.
fn shared_glob(directory: &str, marked: &[&str], unmarked: &[&str]) -> Option<String> {
    let names: Vec<&str> = marked
        .iter()
        .map(|file| &file[directory.len() + usize::from(!directory.is_empty())..])
        .collect();
    if names.len() < 2 {
        return None;
    }
    let chars: Vec<Vec<char>> = names.iter().map(|name| name.chars().collect()).collect();
    let shortest = chars.iter().map(Vec::len).min()?;
    let first = &chars[0];
    let common = |at: &dyn Fn(&[char], usize) -> char| {
        (0..shortest)
            .take_while(|&index| chars.iter().all(|name| at(name, index) == at(first, index)))
            .count()
    };
    let prefix = common(&|name, index| name[index]);
    let suffix = common(&|name, index| name[name.len() - 1 - index]).min(shortest - prefix);
    let (start, ending): (String, String) = (first[..prefix].iter().collect(), first[first.len() - suffix..].iter().collect());
    // A shared extension alone (`*.yml`) says nothing about what generated them.
    if start.is_empty() && ending.rfind('.').is_none_or(|dot| dot == 0) {
        return None;
    }
    if !literal(directory) || !literal(&start) || !literal(&ending) {
        return None;
    }
    let glob = format!("{directory}{}{start}*{ending}", if directory.is_empty() { "" } else { "/" });
    let matcher = projections_extractor_sdk::glob(&glob).ok()?;
    unmarked.iter().all(|file| !matcher.is_match(file)).then_some(glob)
}

/// A path's directories, outermost first: `a/b/c.txt` → `a`, `a/b`.
fn ancestors(file: &str) -> impl Iterator<Item = &str> {
    file.match_indices('/').map(|(index, _)| &file[..index])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_attr_output_marks_set_and_true_values() {
        let output = "a.js\0linguist-vendored\0set\0a.js\0linguist-generated\0unspecified\0b.js\0linguist-vendored\0false\0c.js\0linguist-generated\0true\0";
        let marked = parse(output);
        assert_eq!(marked.vendored, BTreeSet::from(["a.js".to_owned()]));
        assert_eq!(marked.generated, BTreeSet::from(["c.js".to_owned()]));
        assert_eq!(marked.all(), BTreeSet::from(["a.js".to_owned(), "c.js".to_owned()]));
    }

    #[test]
    fn marked_trees_collapse_to_their_shallowest_directory() {
        let files: Vec<String> = [
            ".repos/effect/a.ts",
            ".repos/effect/b/c.ts",
            ".repos/alchemy/d.ts",
            "src/index.ts",
            "src/generated/api.ts",
            "src/schema.gen.ts",
        ]
        .map(str::to_owned)
        .to_vec();
        let marked: BTreeSet<String> = files
            .iter()
            .filter(|file| file.starts_with(".repos/") || file.contains("gen"))
            .cloned()
            .collect();
        assert_eq!(exclusions(&files, &marked), [".repos/**", "src/generated/**", "src/schema.gen.ts"]);
        assert!(exclusions(&files, &BTreeSet::new()).is_empty());
    }

    #[test]
    fn generated_files_beside_hand_written_ones_collapse_to_one_glob() {
        let mut files: Vec<String> = (0..59).map(|index| format!(".github/workflows/__check-{index}.yml")).collect();
        files.extend(["ci.yml", "release.yml"].map(|name| format!(".github/workflows/{name}")));
        files.extend(["a.gen.ts", "b.ts"].map(|name| format!("src/{name}")));
        let marked: BTreeSet<String> = files
            .iter()
            .filter(|file| file.contains("/__") || file.contains(".gen."))
            .cloned()
            .collect();
        assert_eq!(exclusions(&files, &marked), [".github/workflows/__check-*.yml", "src/a.gen.ts"]);
        // Generated files sharing a marked suffix, not just an extension.
        files.extend(["c.gen.ts", "d.ts"].map(|name| format!("src/{name}")));
        let marked: BTreeSet<String> = files
            .iter()
            .filter(|file| file.contains("/__") || file.contains(".gen."))
            .cloned()
            .collect();
        assert_eq!(exclusions(&files, &marked), [".github/workflows/__check-*.yml", "src/*.gen.ts"]);
        // A glob that would skip a hand-written file isn't used.
        files.push(".github/workflows/__check-by-hand.yml".to_owned());
        let globs = exclusions(&files, &marked);
        assert!(globs.contains(&".github/workflows/__check-0.yml".to_owned()), "{globs:?}");
        // A metacharacter in a file's name doesn't keep its marked tree from collapsing.
        let files: Vec<String> = ["vendor/a?.ts", "src/main.ts"].map(str::to_owned).to_vec();
        let marked = BTreeSet::from(["vendor/a?.ts".to_owned()]);
        assert_eq!(exclusions(&files, &marked), ["vendor/**"]);
    }
}
