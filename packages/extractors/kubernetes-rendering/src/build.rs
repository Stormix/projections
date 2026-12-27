//! Building a chart's dependencies before it renders: `helm dependency build`, as its lock pins them, in place or in a
//! copy of the chart, and only with the network the run allows ([`dependencies`]).

use crate::bounds;
use crate::dependencies::{Dependency, needs};
use crate::failure::{self, failing};
use crate::{Built, Chart, Fetching, HELM_HOMES, run_tool};
use anyhow::{Context as _, Result, anyhow};
use projections_extractor_sdk::{Context, Diagnostic, Scratch};
use std::path::Path;

/// The names and versions of `dependencies`, as a message lists them: `grafana 10.1.2, redis 1.2.3`.
fn described<'a>(dependencies: impl IntoIterator<Item = &'a Dependency>) -> String {
    dependencies.into_iter().map(Dependency::described).collect::<Vec<_>>().join(", ")
}

/// Puts the dependencies the chart `checked` (`./charts/stack`, as Helm is given it) lacks in its `charts/` directory
/// with `helm dependency build`, as its lock pins them, and says where the chart renders. Nothing is built for a
/// chart whose `charts/` holds them all, or a packaged one. Helm builds every dependency the lock lists, fetching each
/// one from a repository again whatever `charts/` holds, so a chart that lists any needs the run to allow the network
/// ([`Context::network_allowed`]: `--remote`, see [`crate::helm_network`]) and a lock to pin them; one whose
/// dependencies are all in other directories of the repository (`file://`) is built without the network. Without
/// them, a chart that lacks one fails, naming what would allow it, and one that only has another version than its lock
/// pins renders with what it has, as Helm does.
///
/// It builds in place in a temporary copy of the revision. In the working tree it builds in place only when a lock
/// pins the dependencies and Git ignores every archive Helm writes or replaces in `charts/`, as a chart repository's
/// CI leaves them (chart-testing builds them in place too); otherwise in a copy of the chart, its local dependencies
/// and `values`, so the working tree is never changed.
pub(crate) fn dependencies(cx: &Context, chart: &Chart<'_>, checked: &str, values: &[String], fetching: Fetching) -> Result<Built> {
    let relative = checked.trim_start_matches("./");
    let directory = cx.root().join(relative);
    if !directory.is_dir() {
        return Ok(Built::in_place(cx));
    }
    let needs = needs(&directory);
    if needs.met() {
        return Ok(Built::in_place(cx));
    }
    let name = chart.chart;
    // Helm reads a local dependency where its `file://` URL says, so one outside the repository is never built.
    if let Some(outside) = needs
        .listed
        .iter()
        .find(|dependency| dependency.local() && !bounds::in_repository(cx, relative, dependency))
    {
        return Err(failing(
            &format!(
                "{name} lists the local dependency {} at {}, outside the repository, which projections doesn't read: vendor it in charts/, or move it into the repository",
                outside.described(),
                outside.repository
            ),
            anyhow!("A local dependency of the chart is outside the repository"),
        ));
    }
    let unfetchable: Vec<&Dependency> = needs.absent.iter().filter(|dependency| !dependency.fetchable()).collect();
    if !unfetchable.is_empty() {
        return Err(failing(
            &format!(
                "{name} lists dependencies its charts/ directory lacks and that name no repository by URL to fetch them from ({}): commit them in charts/, or name their repositories' URLs",
                described(unfetchable.iter().copied())
            ),
            anyhow!("The chart's dependencies aren't in its charts/ directory and can't be fetched"),
        ));
    }
    let fetched: Vec<&Dependency> = needs.listed.iter().filter(|dependency| dependency.remote()).collect();
    let allowed = fetching == Fetching::AsAllowed && cx.network_allowed();
    if !fetched.is_empty() && !(allowed && needs.locked) {
        if needs.absent.is_empty() {
            return Ok(Built::in_place(cx));
        }
        let absent = described(&needs.absent);
        let summary = if fetching == Fetching::Never {
            format!(
                "{name} lacks the dependencies {absent} in its charts/ directory, which are fetched only when the chart is rendered on its own, not beside a kustomization: commit them, or render the chart in a projection of its own"
            )
        } else if needs.locked {
            format!(
                "{name} lacks the dependencies {absent} in its charts/ directory, which building needs the network for: pass --remote (without --offline) to let helm dependency build fetch them as its lock pins them, commit them, or render in CI with renderedManifestsPath"
            )
        } else {
            format!(
                "{name} lacks the dependencies {absent} in its charts/ directory, and has no Chart.lock to pin the versions to fetch: run helm dependency update and commit Chart.lock, or commit them"
            )
        };
        return Err(failing(
            &summary,
            anyhow!("The chart's dependencies aren't in its charts/ directory"),
        ));
    }
    // Helm moves archives into `charts/`, so through a link there it would write outside the revision: a copy then.
    // A local dependency may hold links Helm would follow out of the repository, which a copy leaves out.
    let in_place = bounds::real_or_absent(&directory.join("charts"))
        && !needs
            .listed
            .iter()
            .any(|dependency| dependency.local() && bounds::links_out(cx, relative, dependency))
        && (cx.mode() != IN_PLACE || (needs.locked && ignored(cx, relative, &directory, &needs.listed)));
    let built = if in_place {
        Built::in_place(cx)
    } else {
        copied(cx, relative, &needs.listed, values)?
    };
    let fetched = described(fetched);
    if !fetched.is_empty() {
        // Said at once, on the extractor's own stderr, rather than with its diagnostics once it ends.
        eprintln!("Fetching {name}'s dependencies {fetched} with helm dependency build, as its lock pins them");
    }
    let program = program_for(cx, chart.helm_path.unwrap_or("helm"), &built);
    let argv: Vec<String> = vec![program, "dependency".into(), "build".into(), checked.to_owned()];
    let repositories = [("HELM_REPOSITORY_CONFIG", repositories(&needs.listed))];
    run_tool(
        cx,
        &argv,
        "Building the chart's dependencies",
        HELM_HOMES,
        &repositories,
        &built.dir,
    )
    .map_err(failure::dependencies)?;
    if !fetched.is_empty() {
        cx.warn(Diagnostic::new(format!(
            "Fetched {name}'s dependencies {fetched} over the network with helm dependency build, as its lock pins them"
        )));
    }
    Ok(built)
}

/// `program` as a run in `built` starts it: a path relative to the revision's root (`tools/helm`) stays one in a copy
/// of the chart, which doesn't hold it, so it is made absolute there; a name found on the `PATH` is left as it is.
pub(crate) fn program_for(cx: &Context, program: &str, built: &Built) -> String {
    let path = Path::new(program);
    if built.copy.is_none() || path.is_absolute() || path.components().count() < 2 {
        return program.to_owned();
    }
    cx.root().join(path).to_string_lossy().into_owned()
}

/// The prefix of the names [`repositories`] gives the chart repositories it lists.
const REPOSITORY_NAME: &str = "dependency";

/// The repository file Helm is given for `listed`: each chart repository a dependency names by an HTTP URL, which
/// `helm dependency build` builds only from a repository the file lists, and refreshes the index of before it does.
/// Those it names by `oci://` or `file://` need none.
fn repositories(listed: &[Dependency]) -> String {
    let mut urls: Vec<&str> = listed
        .iter()
        .filter(|dependency| dependency.indexed())
        .map(|dependency| dependency.repository.as_str())
        .collect();
    urls.sort_unstable();
    urls.dedup();
    let mut file = String::from("apiVersion: \"\"\ngenerated: \"0001-01-01T00:00:00Z\"\nrepositories:\n");
    for (index, url) in urls.iter().enumerate() {
        // A JSON string is a YAML string, whatever the URL holds.
        let url = serde_json::Value::from(*url);
        file.push_str(&format!("  - name: {REPOSITORY_NAME}-{index}\n    url: {url}\n"));
    }
    file
}

/// `repository.mode` of a run in the user's own checkout.
const IN_PLACE: &str = "in-place";

/// Whether Git ignores, in the working tree, every archive `helm dependency build` writes for `listed` in the
/// `charts/` directory of the chart at `relative` (on disk at `directory`), and every file there already, which it
/// may replace or remove whatever its name. Where Git can't say, or a file is tracked, they aren't; nor are they for a
/// dependency from a chart repository's index, whose archive is named as its download URL is, not known here.
fn ignored(cx: &Context, relative: &str, directory: &Path, listed: &[Dependency]) -> bool {
    if listed.iter().any(Dependency::indexed) {
        return false;
    }
    let written = listed
        .iter()
        .filter(|dependency| dependency.fetchable())
        .map(|dependency| dependency.archive());
    let present = std::fs::read_dir(directory.join("charts"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| entry.file_name().to_str().map(str::to_owned));
    written.chain(present).all(|archive| {
        let archive = within_chart(relative, &format!("charts/{archive}"));
        cx.tool("git")
            .args(["check-ignore", "-q", "--", archive.as_str()])
            .dir(cx.root())
            .purpose("Checking whether Git ignores the chart's dependencies")
            .run()
            .is_ok()
    })
}

/// `path` in the chart at `relative` (`""` for the root's), from the root; `relative` itself when `path` is empty.
pub(crate) fn within_chart(relative: &str, path: &str) -> String {
    if relative.is_empty() {
        path.to_owned()
    } else if path.is_empty() {
        relative.to_owned()
    } else {
        format!("{relative}/{path}")
    }
}

/// A copy of the chart at `relative`, the directories of its `listed` dependencies in the repository (`file://`) and
/// its `values` files, each where it is in the revision, so the chart's own relative paths still lead to them. It is
/// copied from the repository's root, so a dependency beside a nested project's directory (`file://../common` from
/// `apps/app`) is copied too, and Helm runs in the project's directory in the copy.
fn copied(cx: &Context, relative: &str, listed: &[Dependency], values: &[String]) -> Result<Built> {
    let copy = Scratch::temporary("helm-chart")?;
    let (root, project) = match cx.repository_root() {
        Some(root) => (root, cx.project()),
        None => (cx.root(), ""),
    };
    let chart = within_chart(project, relative);
    copy_tree(root, &copy.0, &chart)?;
    for dependency in listed.iter().filter(|dependency| dependency.local()) {
        let path = dependency.local_path();
        // One outside the repository isn't copied, and `helm dependency build` says it is missing.
        if let Some(local) = joined(&chart, path) {
            copy_tree(root, &copy.0, &local)?;
        }
    }
    for file in values {
        copy_tree(root, &copy.0, &within_chart(project, file))?;
    }
    let dir = copy.0.join(project);
    std::fs::create_dir_all(&dir).with_context(|| format!("Cannot create {}", dir.display()))?;
    Ok(Built { dir, copy: Some(copy) })
}

/// `path`, relative to the directory `base`, as a path from the root: `None` when it leaves the root.
pub(crate) fn joined(base: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = vec![];
    for part in base.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// The directory Git keeps a repository's metadata and objects in, never part of a chart.
const GIT_METADATA: &str = ".git";

/// Copies `relative`, a file or a directory under `from` (`""` for `from` itself), to the same place under `to`. What
/// isn't really inside `from`, through a link on the way or a link itself, is left out, and a link to a directory too,
/// so the copy can't go in a circle or out of the revision; a link to a file inside it is copied as that file. Git's
/// metadata ([`GIT_METADATA`]) is left out too.
fn copy_tree(from: &Path, to: &Path, relative: &str) -> Result<()> {
    let source = from.join(relative);
    let target = to.join(relative);
    let Ok(metadata) = std::fs::symlink_metadata(&source) else {
        return Ok(());
    };
    // Where it really is, through any link on the way (`file://../linked/common`), must be inside `from`.
    let within = match (source.canonicalize(), from.canonicalize()) {
        (Ok(path), Ok(root)) => path.starts_with(root),
        _ => false,
    };
    if !within || (metadata.is_symlink() && !source.is_file()) {
        return Ok(());
    }
    if metadata.is_dir() {
        std::fs::create_dir_all(&target).with_context(|| format!("Cannot create {}", target.display()))?;
        for entry in std::fs::read_dir(&source).with_context(|| format!("Cannot read {}", source.display()))? {
            let name = entry?.file_name();
            let Some(name) = name.to_str() else { continue };
            // Git's metadata (a root-level chart's repository's) is none of the chart's files.
            if name == GIT_METADATA {
                continue;
            }
            copy_tree(from, to, &within_chart(relative, name))?;
        }
    } else if source.is_file() {
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).with_context(|| format!("Cannot create {}", parent.display()))?;
        }
        std::fs::copy(&source, &target).with_context(|| format!("Cannot copy {}", source.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{copied, copy_tree, joined, repositories};
    use crate::dependencies::Dependency;
    use projections_extractor_sdk::{Context, Output, Scratch, testing};
    use serde_json::json;
    use std::fs;

    #[test]
    fn a_nested_projects_chart_is_copied_with_a_dependency_beside_its_directory() {
        let root = Scratch::temporary("copy-nested").unwrap();
        for file in ["apps/app/Chart.yaml", "apps/common/Chart.yaml", "apps/app/values/ci.yaml"] {
            fs::create_dir_all(root.0.join(file).parent().unwrap()).unwrap();
            fs::write(root.0.join(file), "name: x\n").unwrap();
        }
        let definition = json!({"id": "p", "extractor": "kubernetes-resources", "inputs": {"helm": {"chart": "."}}});
        let mut request = testing::request(&root.0, definition, true);
        request["repository"]["project"] = json!("apps/app");
        let cx = Context::new("kubernetes-resources", request).unwrap();
        let common = Dependency {
            name: "common".into(),
            version: "1.0.0".into(),
            repository: "file://../common".into(),
        };
        let built = copied(&cx, "", &[common], &["values/ci.yaml".into()]).unwrap();
        // Helm runs in the project's directory, and the chart's relative paths lead where they do in the revision.
        assert!(built.dir.ends_with("apps/app"), "{}", built.dir.display());
        assert!(built.dir.join("Chart.yaml").is_file());
        assert!(built.dir.join("../common/Chart.yaml").is_file());
        assert!(built.dir.join("values/ci.yaml").is_file());
    }

    #[test]
    fn a_copy_of_the_root_holds_its_files_and_no_link_out_of_it_or_in_a_circle() {
        let (from, to) = (Scratch::temporary("copy-from").unwrap(), Scratch::temporary("copy-to").unwrap());
        fs::create_dir_all(from.0.join("templates")).unwrap();
        fs::write(from.0.join("Chart.yaml"), "name: app\n").unwrap();
        fs::write(from.0.join("templates/a.yaml"), "a: 1\n").unwrap();
        fs::create_dir_all(from.0.join(".git/objects")).unwrap();
        fs::write(from.0.join(".git/objects/pack"), "objects").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&from.0, from.0.join("templates/circle")).unwrap();
            std::os::unix::fs::symlink("/etc/hosts", from.0.join("outside.yaml")).unwrap();
            std::os::unix::fs::symlink("Chart.yaml", from.0.join("linked.yaml")).unwrap();
        }
        copy_tree(&from.0, &to.0, "").unwrap();
        assert_eq!(fs::read_to_string(to.0.join("templates/a.yaml")).unwrap(), "a: 1\n");
        assert!(to.0.join("Chart.yaml").is_file());
        assert!(!to.0.join(".git").exists(), "Git's metadata isn't copied");
        #[cfg(unix)]
        {
            assert!(!to.0.join("templates/circle").exists() && !to.0.join("outside.yaml").exists());
            assert_eq!(fs::read_to_string(to.0.join("linked.yaml")).unwrap(), "name: app\n");
        }
        assert_eq!(joined("charts/app", "../common").as_deref(), Some("charts/common"));
        assert_eq!(joined("charts/app", "../../../outside"), None);
    }

    #[test]
    fn a_working_tree_build_in_place_needs_every_file_in_charts_ignored_and_known_names() {
        let root = Scratch::temporary("ignored-charts").unwrap();
        fs::create_dir_all(root.0.join("charts")).unwrap();
        // Git ignores the archives, and nothing else.
        let cx = testing::trusted(&root.0, json!({"id": "p", "extractor": "kubernetes-resources", "inputs": {}})).with_tools(|call| {
            if call.argv.last().is_some_and(|path| path.ends_with(".tgz")) {
                Ok(Output {
                    stdout: String::new(),
                    stderr: String::new(),
                })
            } else {
                anyhow::bail!("git check-ignore exited with exit code 1")
            }
        });
        let dependency = |repository: &str| Dependency {
            name: "metrics".into(),
            version: "6.4.1".into(),
            repository: repository.into(),
        };
        let oci = [dependency("oci://registry.example/charts")];
        assert!(super::ignored(&cx, "", &root.0, &oci));
        // A dependency from a repository's index is downloaded under its URL's name, which isn't known here.
        assert!(!super::ignored(&cx, "", &root.0, &[dependency("https://charts.example/stable")]));
        // And Helm may remove any file in charts/, whatever its name.
        fs::write(root.0.join("charts/old.tar.gz"), "").unwrap();
        assert!(!super::ignored(&cx, "", &root.0, &oci));
    }

    #[test]
    fn a_chart_builds_in_place_only_into_a_real_charts_directory() {
        let root = Scratch::temporary("charts-directory").unwrap();
        assert!(crate::bounds::real_or_absent(&root.0.join("charts")));
        fs::create_dir(root.0.join("real")).unwrap();
        assert!(crate::bounds::real_or_absent(&root.0.join("real")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.0.join("real"), root.0.join("charts")).unwrap();
            assert!(!crate::bounds::real_or_absent(&root.0.join("charts")));
            // Nor into one holding a link, which Helm could write through as it replaces an archive.
            std::os::unix::fs::symlink("/etc/hosts", root.0.join("real/redis-1.0.0.tgz")).unwrap();
            assert!(!crate::bounds::real_or_absent(&root.0.join("real")));
            // Past what is checked, one may be a link too.
            fs::remove_file(root.0.join("real/redis-1.0.0.tgz")).unwrap();
            for index in 0..=crate::bounds::MOST_CHECKED_ENTRIES {
                fs::write(root.0.join(format!("real/{index}")), "").unwrap();
            }
            assert!(!crate::bounds::real_or_absent(&root.0.join("real")));
        }
    }

    #[test]
    fn a_local_dependency_is_built_only_from_inside_the_repository() {
        let root = Scratch::temporary("local-dependencies").unwrap();
        fs::create_dir_all(root.0.join("charts/common")).unwrap();
        let cx = testing::context(&root.0, json!({"id": "p", "extractor": "kubernetes-resources", "inputs": {}}));
        let local = |repository: &str| Dependency {
            name: "common".into(),
            version: "1.0.0".into(),
            repository: repository.into(),
        };
        assert!(crate::bounds::in_repository(&cx, "charts/app", &local("file://../common")));
        for outside in ["file:///etc", "file://C:/common", "file://../../../outside"] {
            assert!(!crate::bounds::in_repository(&cx, "charts/app", &local(outside)), "{outside}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", root.0.join("charts/linked")).unwrap();
            assert!(!crate::bounds::in_repository(&cx, "charts/app", &local("file://../linked")));
            // Helm strips one `file://`, so this one is `charts/app/escape`, which leads out, not an absent `charts/escape`.
            fs::create_dir_all(root.0.join("charts/app")).unwrap();
            std::os::unix::fs::symlink("/etc", root.0.join("charts/app/escape")).unwrap();
            assert!(!crate::bounds::in_repository(&cx, "charts/app", &local("file://file://../escape")));
            // Inside it, its contents may not lead out either, through a link to a directory of the repository too.
            assert!(!crate::bounds::links_out(&cx, "charts/app", &local("file://../common")));
            fs::create_dir_all(root.0.join("shared")).unwrap();
            std::os::unix::fs::symlink(root.0.join("shared"), root.0.join("charts/common/shared")).unwrap();
            assert!(!crate::bounds::links_out(&cx, "charts/app", &local("file://../common")));
            std::os::unix::fs::symlink("/etc/hosts", root.0.join("shared/hosts")).unwrap();
            assert!(crate::bounds::links_out(&cx, "charts/app", &local("file://../common")));
        }
    }

    #[test]
    fn helm_is_given_each_http_repository_a_dependency_names_and_no_other() {
        let dependency = |repository: &str| Dependency {
            name: "x".into(),
            version: "1.0.0".into(),
            repository: repository.into(),
        };
        let listed = [
            dependency("https://charts.example/stable"),
            dependency("oci://registry.example/charts"),
            dependency("file://../common"),
            dependency("https://charts.example/stable"),
            dependency("http://other.example/\"quoted\""),
        ];
        let file = repositories(&listed);
        let parsed = projections_extractor_sdk::parse_yaml(&file, "repositories.yaml").unwrap();
        let urls: Vec<&str> = parsed["repositories"]
            .as_array()
            .unwrap()
            .iter()
            .map(|repository| repository["url"].as_str().unwrap())
            .collect();
        assert_eq!(urls, ["http://other.example/\"quoted\"", "https://charts.example/stable"]);
    }
}
