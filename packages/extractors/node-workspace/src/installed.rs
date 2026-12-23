//! The installed packages the workspace reaches, their stable identities and
//! the relationships the lockfile records between them.

use crate::Graph;
use crate::declarations::{Declaration, To};
use crate::lockfile::{Installed, Target};
use crate::source::Source;
use crate::workspace::Workspace;
use anyhow::Result;
use projections_extractor_sdk::redaction::url_without_credentials;
use serde_json::json;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

/// Every installed package a workspace reaches, directly or transitively.
pub(crate) fn reached(installed: &[Installed], declarations: &[Declaration]) -> BTreeSet<usize> {
    let mut reached = BTreeSet::new();
    let mut queue: Vec<usize> = declarations
        .iter()
        .filter_map(|declaration| match declaration.to {
            To::Installed(i) => Some(i),
            _ => None,
        })
        .collect();
    while let Some(next) = queue.pop() {
        if reached.insert(next) {
            for dependency in &installed[next].dependencies {
                if let Some(Target::Package(target)) = dependency.target {
                    queue.push(target);
                }
            }
        }
    }
    reached
}

/// The semver-compatible line a package manager unifies versions within: `2`,
/// `0.4` or `0.0.3`.
fn compatible_line(version: &str) -> String {
    let core = version.split(['-', '+']).next().unwrap_or(version);
    let parts: Vec<&str> = core.split('.').collect();
    match parts.as_slice() {
        ["0", "0", patch, ..] => format!("0.0.{patch}"),
        ["0", minor, ..] => format!("0.{minor}"),
        [major, ..] => (*major).to_owned(),
        [] => version.to_owned(),
    }
}

/// Two versions in semantic-version precedence: the numeric core, then a
/// release above its prereleases, whose identifiers compare numerically or as
/// text (numeric ones first); versions that aren't semantic, and ties, by text.
pub(crate) fn compare_versions(a: &str, b: &str) -> Ordering {
    fn parts(version: &str) -> Option<(Vec<u64>, Vec<&str>)> {
        let version = version.split('+').next().unwrap_or(version);
        let (core, pre) = version.split_once('-').map_or((version, None), |(core, pre)| (core, Some(pre)));
        let core = core.split('.').map(|part| part.parse().ok()).collect::<Option<Vec<u64>>>()?;
        Some((core, pre.map_or_else(Vec::new, |pre| pre.split('.').collect())))
    }
    fn identifier(a: &str, b: &str) -> Ordering {
        match (a.parse::<u64>(), b.parse::<u64>()) {
            (Ok(a), Ok(b)) => a.cmp(&b),
            (Ok(_), Err(_)) => Ordering::Less,
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => a.cmp(b),
        }
    }
    let precedence = match (parts(a), parts(b)) {
        (Some((left, left_pre)), Some((right, right_pre))) => {
            left.cmp(&right).then_with(|| match (left_pre.is_empty(), right_pre.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => left_pre
                    .iter()
                    .zip(&right_pre)
                    .map(|(a, b)| identifier(a, b))
                    .find(|order| order.is_ne())
                    .unwrap_or_else(|| left_pre.len().cmp(&right_pre.len())),
            })
        }
        _ => Ordering::Equal,
    };
    precedence.then_with(|| a.cmp(b))
}

/// Stable IDs for the reached installed packages that leave the version out, so
/// an upgrade is one modified package: `package:<name>`. When a name is
/// installed at several versions at once, the copy hoisted to the root of the
/// install tree (`hoisted`, see [`Lockfile::hoisted`](crate::lockfile::Lockfile::hoisted))
/// keeps `package:<name>`, so adding or removing other entries never moves it to
/// another copy. Without a hoisted copy (pnpm and Yarn lockfiles record none),
/// the copy the root or a workspace package depends on directly (`declared`,
/// which leaves out peer dependencies) keeps it, so removing an installed
/// package that depends on one copy never moves the ID either. When several
/// copies are declared directly, the one of those most packages depend on
/// (declared by the workspace or from other installed packages; the lowest
/// version of those tied) keeps it, so the copy already there keeps its ID when
/// another version appears beside it. When none is, the lowest version keeps
/// it: only installed packages depend on those copies, and which of them depend
/// on which copy changes with any unrelated update, so the ID depends only on
/// which versions are installed and never moves while they stay the same.
/// Each other copy is `package:<name>@<line>` by semver-compatible line, or by
/// full version if two share a line.
pub(crate) fn identities(
    installed: &[Installed],
    reached: &BTreeSet<usize>,
    declared: &[usize],
    hoisted: &BTreeSet<usize>,
) -> BTreeMap<usize, String> {
    let mut dependents: BTreeMap<usize, usize> = BTreeMap::new();
    let targets = reached
        .iter()
        .flat_map(|index| &installed[*index].dependencies)
        .filter_map(|dependency| match dependency.target {
            Some(Target::Package(target)) => Some(target),
            _ => None,
        });
    for target in declared.iter().copied().chain(targets) {
        *dependents.entry(target).or_default() += 1;
    }
    let direct: BTreeSet<usize> = declared.iter().copied().collect();
    let mut by_name: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for index in reached {
        by_name.entry(&installed[*index].name).or_default().push(*index);
    }
    // Bun can record an authenticated Git or tarball URL as a version: IDs, and which copy keeps `package:<name>`, use
    // it without its credentials. Copies whose versions read the same are taken in the lockfile's order, by where each
    // was first installed (see `Builder::finish`), so rotating a credential never swaps them.
    let shown = |index: usize| url_without_credentials(&installed[index].version).into_owned();
    let mut ids = BTreeMap::new();
    for (name, indexes) in by_name {
        let without_hoisting = || {
            let lowest = |a: &usize, b: &usize| compare_versions(&shown(*a), &shown(*b));
            let declared_directly: Vec<usize> = indexes.iter().copied().filter(|index| direct.contains(index)).collect();
            if declared_directly.is_empty() {
                return indexes.iter().copied().min_by(lowest);
            }
            declared_directly.iter().copied().min_by(|a, b| {
                let count = |index: &usize| dependents.get(index).copied().unwrap_or(0);
                count(b).cmp(&count(a)).then_with(|| lowest(a, b))
            })
        };
        let primary = indexes
            .iter()
            .copied()
            .find(|index| hoisted.contains(index))
            .or_else(without_hoisting)
            .expect("a name has an installed package");
        ids.insert(primary, format!("package:{name}"));
        let lines: BTreeSet<String> = indexes.iter().map(|i| compatible_line(&shown(*i))).collect();
        let bases: Vec<(usize, String)> = indexes
            .iter()
            .copied()
            .filter(|index| *index != primary)
            .map(|index| {
                let version = shown(index);
                let suffix = if lines.len() == indexes.len() {
                    compatible_line(&version)
                } else {
                    version
                };
                (index, format!("package:{name}@{suffix}"))
            })
            .collect();
        // Every unnumbered ID is reserved first, so a numbered copy never takes one a version spells out (`…#2`).
        let mut taken: BTreeSet<String> = bases.iter().map(|(_, base)| base.clone()).collect();
        taken.insert(format!("package:{name}"));
        let mut kept = BTreeSet::new();
        for (index, base) in bases {
            // Versions that differ only in their credentials are numbered, in the lockfile's order.
            let id = if kept.insert(base.clone()) {
                base
            } else {
                (2..)
                    .map(|n| format!("{base}#{n}"))
                    .find(|id| !taken.contains(id))
                    .expect("an unused ID")
            };
            taken.insert(id.clone());
            ids.insert(index, id);
        }
    }
    ids
}

/// The reached installed packages as entities, with the dependencies the
/// lockfile records for each.
pub(crate) struct Transitive<'a> {
    pub installed: &'a [Installed],
    pub reached: &'a BTreeSet<usize>,
    pub ids: &'a BTreeMap<usize, String>,
    pub workspace: &'a Workspace,
    pub lockfile_path: Option<&'a str>,
}

impl Transitive<'_> {
    pub(crate) fn relate(&self, graph: &mut Graph) -> Result<()> {
        let evidence = json!([{"kind":"lockfile","source":self.lockfile_path}]);
        for index in self.reached {
            let package = &self.installed[*index];
            let from = &self.ids[index];
            let mut data = json!({"name":package.name,"version":url_without_credentials(&package.version)});
            if let Some(source) = package.sources.first() {
                data["source"] = source.to_json();
            }
            // Copies installed from different sources: every one, so a change to any of them shows.
            if package.sources.len() > 1 {
                data["sources"] = package.sources.iter().map(Source::to_json).collect();
            }
            if let Some(integrity) = &package.integrity {
                data["integrity"] = integrity.to_json();
            }
            graph.external.insert(
                from.clone(),
                json!({"id":from,"kind":"external-package","label":package.name,
                    "data":data,"confidence":"authoritative","evidence":evidence}),
            );
            for dependency in &package.dependencies {
                // The target's version is its own data, so a transitive relationship
                // changes only when the requested range does.
                let Some((to, name)) = self.target(dependency.target.as_ref(), &dependency.key) else {
                    // Optional dependencies for other platforms are never installed.
                    if dependency.target.is_none() && dependency.kind != "optionalDependencies" {
                        graph.unresolved.push(json!([from, dependency.kind, dependency.key]));
                    }
                    continue;
                };
                let mut data = json!({"type":dependency.kind});
                if let Some(range) = &dependency.range {
                    data["version"] = json!(url_without_credentials(range));
                }
                if dependency.key != name {
                    data["alias"] = json!(dependency.key);
                }
                let mut relationship = json!({
                    "id":format!("dependency:{}",serde_json::to_string(&json!([from,dependency.kind,dependency.key]))?),
                    "from":from,"to":to,"kind":dependency.kind,"data":data,
                    "confidence":"authoritative","evidence":evidence
                });
                // A relationship's label is optional but never null: a lockfile entry without a range has none.
                if let Some(range) = &dependency.range {
                    relationship["label"] = json!(url_without_credentials(range));
                }
                graph.relationships.push(relationship);
            }
        }
        Ok(())
    }

    /// The entity a locked dependency points at, and the name of the package
    /// there; `None` when it points nowhere in the graph.
    fn target<'a>(&'a self, target: Option<&Target>, key: &'a str) -> Option<(String, &'a str)> {
        let workspace = self.workspace;
        match target? {
            Target::Package(target) => Some((self.ids[target].clone(), self.installed[*target].name.as_str())),
            Target::Workspace(directory) => workspace
                .by_directory
                .get(directory.as_str())
                .map(|i| (workspace.package_ids[*i].clone(), key)),
            Target::WorkspaceName => workspace.ids.get(key).map(|i| (workspace.package_ids[*i].clone(), key)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{compare_versions, identities};
    use crate::lockfile::{Dependency, Installed, Target};
    use std::cmp::Ordering;
    use std::collections::BTreeSet;

    fn package(name: &str, version: &str, uses: &[usize]) -> Installed {
        Installed {
            name: name.to_owned(),
            version: version.to_owned(),
            sources: Vec::new(),
            integrity: None,
            dependencies: uses
                .iter()
                .map(|target| Dependency {
                    kind: "dependencies",
                    key: "monaco-editor".to_owned(),
                    range: None,
                    target: Some(Target::Package(*target)),
                })
                .collect(),
        }
    }

    #[test]
    fn a_numbered_copy_never_takes_an_id_a_version_spells_out() {
        let installed = [
            package("tool", "1.0.0", &[]),
            package("tool", "https://canary-one@example.test/tool.tgz", &[]),
            package("tool", "https://canary-two@example.test/tool.tgz", &[]),
            package("tool", "https://example.test/tool.tgz#2", &[]),
        ];
        let reached: BTreeSet<usize> = (0..installed.len()).collect();
        let ids = identities(&installed, &reached, &[0], &BTreeSet::new());
        assert_eq!(ids[&0], "package:tool");
        assert_eq!(ids[&1], "package:tool@https://example.test/tool.tgz");
        assert_eq!(ids[&2], "package:tool@https://example.test/tool.tgz#3");
        assert_eq!(ids[&3], "package:tool@https://example.test/tool.tgz#2");
    }

    /// Each installed package's ID, by name and version.
    fn ids(installed: &[Installed], declared: &[usize]) -> Vec<(String, String)> {
        let reached: BTreeSet<usize> = (0..installed.len()).collect();
        identities(installed, &reached, declared, &BTreeSet::new())
            .into_iter()
            .map(|(index, id)| (format!("{}@{}", installed[index].name, installed[index].version), id))
            .collect()
    }

    #[test]
    fn the_copy_already_installed_keeps_its_id_when_another_version_appears_beside_it() {
        // Three workspaces use monaco-editor 0.32.1; then a new workspace uses 0.52.2 beside it.
        let before = [package("monaco-editor", "0.32.1", &[])];
        assert_eq!(
            ids(&before, &[0, 0, 0]),
            [("monaco-editor@0.32.1".to_owned(), "package:monaco-editor".to_owned())]
        );
        let after = [package("monaco-editor", "0.52.2", &[]), package("monaco-editor", "0.32.1", &[])];
        assert_eq!(
            ids(&after, &[1, 1, 1, 0]),
            [
                ("monaco-editor@0.52.2".to_owned(), "package:monaco-editor@0.52".to_owned()),
                ("monaco-editor@0.32.1".to_owned(), "package:monaco-editor".to_owned()),
            ]
        );
        // Between copies the workspace declares, installed packages' dependencies count too; with as many dependents
        // each, the lower version keeps it.
        let pulled = [
            package("monaco-editor", "0.32.1", &[]),
            package("monaco-editor", "0.52.2", &[]),
            package("editor-kit", "1.0.0", &[1]),
            package("other-kit", "1.0.0", &[1]),
        ];
        assert_eq!(ids(&pulled, &[0, 1])[0].1, "package:monaco-editor@0.32");
        let tied = [package("monaco-editor", "0.52.2", &[]), package("monaco-editor", "0.32.1", &[])];
        assert_eq!(ids(&tied, &[0, 1])[1].1, "package:monaco-editor");
    }

    #[test]
    fn the_hoisted_copy_keeps_the_plain_id_whatever_depends_on_the_others() {
        // 8.1.0 is hoisted; two packages depend on the nested 7.29.7 and none on 8.1.0.
        let installed = [
            package("@babel/core", "7.29.7", &[]),
            package("@babel/core", "8.1.0", &[]),
            package("tool-a", "1.0.0", &[0]),
            package("tool-b", "1.0.0", &[0]),
        ];
        let reached: BTreeSet<usize> = (0..installed.len()).collect();
        let ids = identities(&installed, &reached, &[], &BTreeSet::from([1, 2, 3]));
        assert_eq!(ids[&1], "package:@babel/core");
        assert_eq!(ids[&0], "package:@babel/core@7");
    }

    #[test]
    fn without_a_hoisted_copy_the_one_the_workspace_declares_keeps_the_plain_id_whatever_depends_on_the_others() {
        // The workspace declares 8.1.0; three installed packages depend on 7.29.7 and none on 8.1.0.
        let installed = [
            package("@babel/core", "7.29.7", &[]),
            package("@babel/core", "8.1.0", &[]),
            package("tool-a", "1.0.0", &[0]),
            package("tool-b", "1.0.0", &[0]),
            package("tool-c", "1.0.0", &[0]),
        ];
        let ids = ids(&installed, &[1, 2, 3, 4]);
        assert_eq!(ids[0], ("@babel/core@7.29.7".to_owned(), "package:@babel/core@7".to_owned()));
        assert_eq!(ids[1], ("@babel/core@8.1.0".to_owned(), "package:@babel/core".to_owned()));
    }

    #[test]
    fn a_copy_the_workspace_doesn_t_declare_keeps_its_id_while_the_installed_versions_stay_the_same() {
        // Neither copy of lightningcss is declared: tools depend on 1.33.0 or 1.32.0, and which do changes, but the
        // two versions stay installed, so neither changes its ID.
        for uses in [[1, 1, 0], [1, 0, 0], [0, 0, 1]] {
            let installed = [
                package("lightningcss", "1.32.0", &[]),
                package("lightningcss", "1.33.0", &[]),
                package("tool-a", "1.0.0", &[uses[0]]),
                package("tool-b", "1.0.0", &[uses[1]]),
                package("tool-c", "1.0.0", &[uses[2]]),
            ];
            let ids = ids(&installed, &[2, 3, 4]);
            assert_eq!(
                ids[0],
                ("lightningcss@1.32.0".to_owned(), "package:lightningcss".to_owned()),
                "{uses:?}"
            );
            assert_eq!(
                ids[1],
                ("lightningcss@1.33.0".to_owned(), "package:lightningcss@1.33.0".to_owned()),
                "{uses:?}"
            );
        }
    }

    #[test]
    fn a_hoisted_copy_keeps_the_plain_id_over_one_the_workspace_declares() {
        let installed = [package("@babel/core", "7.29.7", &[]), package("@babel/core", "8.1.0", &[])];
        let reached: BTreeSet<usize> = (0..installed.len()).collect();
        let ids = identities(&installed, &reached, &[1, 1], &BTreeSet::from([0]));
        assert_eq!(ids[&0], "package:@babel/core");
    }

    #[test]
    fn a_credential_never_decides_which_copy_without_a_hoisted_one_keeps_the_plain_id() {
        // One token sorts before the host and one after, so comparing the versions as written would swap the copies.
        for token in ["0-canary", "z-canary"] {
            let installed = [
                package("tool", "git+https://git.example.test/tool.git#aaa", &[]),
                package("tool", &format!("git+https://{token}@git.example.test/tool.git#bbb"), &[]),
            ];
            assert_eq!(ids(&installed, &[0, 1])[0].1, "package:tool", "{token}");
        }
    }

    #[test]
    fn ties_go_to_the_lowest_version_in_semantic_version_precedence() {
        for (lower, higher) in [
            ("1.0.0-rc.1", "1.0.0"),
            ("1.0.0-rc.2", "1.0.0-rc.10"),
            ("1.0.0-2", "1.0.0-alpha"),
            ("2.0.0", "10.0.0"),
        ] {
            assert_eq!(compare_versions(lower, higher), Ordering::Less, "{lower} < {higher}");
        }
        let tied = [package("lib", "1.0.0", &[]), package("lib", "1.0.0-rc.1", &[])];
        assert_eq!(ids(&tied, &[0, 1])[1].1, "package:lib");
    }
}
