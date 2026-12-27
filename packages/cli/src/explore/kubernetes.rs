//! `kubernetes-resources` proposals need Kubernetes objects: its detection patterns match every YAML file, so a
//! candidate keeps only those that declare one, as the extractor reads them. A Helm chart's templates don't.
//!
//! Each Helm chart (a directory with a `Chart.yaml`, outside another chart) is proposed too, rendered with `helm`
//! (`inputs.helm.chart`), so it needs `--trust`. It renders with the values chart-testing checks the chart with, its
//! `ci/*-values.yaml` files, when it has them, since those enable what the chart's own CI checks; otherwise with its
//! defaults. Chart-testing renders each of those files on its own, so they're rendered together only when none sets a
//! value another sets differently, and otherwise only the first is, as its note says. The candidate's ID and title say
//! which values it renders with. Each chart is a per-project candidate (`basis.project`), so a sweep tries the
//! [`super::cap::PER_EXTRACTOR`] charts recent changes touched most, and explore lists the first few.

use super::policies::{Match, Outcome, Policy, Scan};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub(super) const EXTRACTOR: &str = "kubernetes-resources";

/// What a definition with `inputs` reads, as adoption compares it: a file of rendered manifests, which it reads
/// instead of anything else; a Helm chart, however its path is written, unless `paths` is set too, which reads the
/// plain manifests as well; else the plain manifests, whichever globs select them. A definition rendering a chart
/// adopts that chart's proposal, not the plain manifests'. An input set to null is unset, as the extractor reads it.
pub(super) fn target(inputs: &Value) -> Value {
    let given = |name: &str| inputs.get(name).filter(|value| !value.is_null());
    if let Some(rendered) = given("renderedManifestsPath") {
        return json!({"renderedManifestsPath": rendered});
    }
    match given("helm") {
        Some(helm) if given("paths").is_none() => {
            let chart = helm["chart"]
                .as_str()
                .and_then(|chart| projections_extractor_sdk::project_path(".", chart).ok());
            json!({"helm": chart.map_or_else(|| helm["chart"].clone(), Value::from)})
        }
        _ => json!("manifests"),
    }
}

/// The largest manifest read, as the extractor's own limit: one is parsed whole, so its start isn't enough.
const MAX_MANIFEST: u64 = 32 * 1024 * 1024;

/// The largest chart-testing values file compared with the chart's others; a larger one is rendered on its own.
const MAX_VALUES: u64 = 1024 * 1024;

/// The most nodes a chart-testing values file compared with the others, or a chart's `Chart.yaml` read for its name,
/// may have, the copies its YAML aliases make included.
const MAX_VALUES_NODES: usize = 100_000;

/// The most bytes of text the scalars of such a file may hold once its aliases are expanded: a few aliases of one long
/// scalar would otherwise copy it many times over.
const MAX_VALUES_EXPANDED: usize = 4 * 1024 * 1024;

/// The file that makes a directory a Helm chart.
const CHART_FILE: &str = "Chart.yaml";

/// Where in a chart chart-testing (`ct lint`, `ct install`) finds the values files it renders the chart with, each on its
/// own: `ci/*-values.yaml`. Its configuration names which charts it checks, never these files.
const CI_VALUES_DIRECTORY: &str = "ci/";
const CI_VALUES_SUFFIX: &str = "-values.yaml";

/// Proposed for the YAML files that declare a Kubernetes object, and for each Helm chart.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| detected(scan.root, scan.listing.files, matched))
    .propose(propose)];

/// The files of `matched`, among the project's `files`, that declare a Kubernetes object, and the `Chart.yaml` of each
/// chart outside another chart.
fn detected<'a>(root: &Path, files: &[String], matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    let (charts, others): (Vec<_>, Vec<_>) = matched.into_iter().partition(|(_, file)| chart_directory(file).is_some());
    let charts = charts.into_iter().filter(|(_, file)| !in_another_chart(file, files));
    let mut detected: Vec<_> = manifests(root, files, others).into_iter().chain(charts).collect();
    detected.sort_by(|left, right| left.1.cmp(right.1));
    detected
}

/// The directory of the chart `file` is the `Chart.yaml` of (`""` for the project's root), else `None`.
fn chart_directory(file: &str) -> Option<&str> {
    match file.strip_suffix(CHART_FILE)? {
        "" => Some(""),
        directory => directory.strip_suffix('/'),
    }
}

/// Whether the `Chart.yaml` `file` is of a chart inside another chart, such as a dependency vendored in its `charts/`.
fn in_another_chart(file: &str, files: &[String]) -> bool {
    let directory = chart_directory(file).unwrap_or_default();
    directory
        .match_indices('/')
        .map(|(at, _)| &directory[..at])
        .chain((!directory.is_empty()).then_some(""))
        .any(|above| files.contains(&chart_file(above)))
}

/// The `Chart.yaml` of the chart in `directory`.
fn chart_file(directory: &str) -> String {
    if directory.is_empty() {
        CHART_FILE.to_owned()
    } else {
        format!("{directory}/{CHART_FILE}")
    }
}

/// The template's proposal for the plain manifests, if any, and one proposal for each chart.
fn propose<'a>(scan: &Scan<'a>, matched: Vec<Match<'a>>) -> Outcome<'a> {
    let (charts, manifests): (Vec<_>, Vec<_>) = matched.into_iter().partition(|(_, file)| chart_directory(file).is_some());
    let charts = charts_proposed(scan, &charts);
    match (manifests.is_empty(), charts.is_empty()) {
        (_, true) => Outcome::Template(manifests),
        (true, false) => Outcome::Propose(charts),
        (false, false) => Outcome::TemplateAnd(manifests, charts),
    }
}

/// One proposal for each chart of `charts` (their `Chart.yaml` files), with an ID of its own.
fn charts_proposed(scan: &Scan, charts: &[Match]) -> Vec<Value> {
    let project = crate::project::directory(scan.root);
    let mut seen = BTreeSet::new();
    charts
        .iter()
        .filter_map(|(pattern, file)| {
            let directory = chart_directory(file)?;
            Some(chart(scan, &project, pattern, directory, &mut seen))
        })
        .collect()
}

/// The values a chart is proposed with, and why.
struct Values {
    files: Vec<String>,
    /// How the files were chosen, for the candidate's note; none for the chart's defaults.
    reason: Option<String>,
}

/// The proposal for the chart in `directory`, rendered with its chart-testing values when it has them.
fn chart(scan: &Scan, project: &Path, pattern: &str, directory: &str, seen: &mut BTreeSet<String>) -> Value {
    let descriptor = scan.descriptor;
    let name = chart_name(project, directory);
    let name = name.as_str();
    let values = ci_values(project, scan.listing.files, directory);
    let (suffix, which) = match values.files.as_slice() {
        [] => ("", "default values".to_owned()),
        [only] => ("-ci", format!("values {}", only.rsplit('/').next().unwrap_or(only))),
        several => ("-ci", format!("CI values ({} files)", several.len())),
    };
    let id = [super::slug(name), super::slug(directory)]
        .into_iter()
        .chain((2..).map(|number| format!("{}-{number}", super::slug(directory))))
        .map(|slug| format!("{EXTRACTOR}-{slug}{suffix}"))
        .find(|id| seen.insert(id.clone()))
        .unwrap_or_default();
    let mut helm = Map::new();
    helm.insert("chart".into(), json!(if directory.is_empty() { "." } else { directory }));
    if !values.files.is_empty() {
        helm.insert("values".into(), json!(values.files));
    }
    let mut definition = descriptor["template"].clone();
    definition["id"] = json!(id);
    let title = descriptor["title"].as_str().unwrap_or(EXTRACTOR);
    definition["title"] = json!(format!("{title}: {name} chart, {which}"));
    definition["inputs"] = json!({"helm": helm});
    let file = chart_file(directory);
    let mut basis = json!({"pattern": pattern, "count": 1, "examples": [file], "project": directory, "chart": directory});
    if let Some(reason) = values.reason {
        basis["reason"] = json!(reason);
    }
    let mut candidate = super::candidate(descriptor, &id, basis, None, definition);
    let needs = dependency_needs(project, directory);
    if !needs.is_empty() {
        candidate["needs"] = json!(needs);
    }
    candidate
}

/// What the chart in `directory` is called: its directory's name, or, for the project's root, the name its
/// `Chart.yaml` gives it.
fn chart_name(project: &Path, directory: &str) -> String {
    if let Some((_, name)) = directory
        .rsplit_once('/')
        .or_else(|| (!directory.is_empty()).then_some(("", directory)))
    {
        return name.to_owned();
    }
    super::files::whole(project, CHART_FILE, MAX_VALUES)
        .and_then(|text| projections_extractor_sdk::parse_yaml_within(&text, CHART_FILE, MAX_VALUES_NODES, MAX_VALUES_EXPANDED).ok())
        .and_then(|chart| chart["name"].as_str().map(str::to_owned))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "chart".to_owned())
}

/// The chart-testing values files of the chart in `directory`, among the project's `files`, in byte order, and which
/// of them to render with: all of them together, when none sets a value another sets differently, else the first.
fn ci_values(project: &Path, files: &[String], directory: &str) -> Values {
    let prefix = if directory.is_empty() {
        CI_VALUES_DIRECTORY.to_owned()
    } else {
        format!("{directory}/{CI_VALUES_DIRECTORY}")
    };
    let found: Vec<String> = files
        .iter()
        .filter(|file| {
            file.strip_prefix(&prefix)
                .is_some_and(|name| !name.contains('/') && name.ends_with(CI_VALUES_SUFFIX))
        })
        .cloned()
        .collect();
    let [first, ..] = found.as_slice() else {
        return Values {
            files: found,
            reason: None,
        };
    };
    if found.len() == 1 {
        return Values {
            reason: Some(format!("renders with its chart-testing values, {first}")),
            files: found,
        };
    }
    match conflict(project, &found) {
        None => Values {
            reason: Some(format!(
                "renders its {} chart-testing values files ({prefix}*{CI_VALUES_SUFFIX}) together, since none sets a value another sets differently",
                found.len()
            )),
            files: found,
        },
        Some(conflict) => Values {
            reason: Some(format!(
                "renders with {first} only: chart-testing renders each of its {} values files on its own, and {conflict}; add others to inputs.helm.values, or propose one projection for each",
                found.len()
            )),
            files: vec![first.clone()],
        },
    }
}

/// Where the values files `files`, in the project at `project`, conflict, as Helm would merge them in order: a value
/// one sets that another sets differently, or one sets where another sets a mapping. `None` when they don't, so
/// rendering them together sets each value as each file alone does.
fn conflict(project: &Path, files: &[String]) -> Option<String> {
    let mut merged = BTreeMap::<Vec<String>, (Value, &str)>::new();
    for file in files {
        let Some(values) = super::files::whole(project, file, MAX_VALUES)
            .and_then(|text| projections_extractor_sdk::parse_yaml_within(&text, file, MAX_VALUES_NODES, MAX_VALUES_EXPANDED).ok())
        else {
            return Some(format!("{file} couldn't be read to compare"));
        };
        let mut leaves = vec![];
        leaves_of(vec![], &values, &mut leaves);
        for (path, value) in leaves {
            let shown = dotted(&path);
            if let Some((set, by)) = merged.get(&path)
                && *set != value
            {
                return Some(format!("{file} sets {shown} differently from {by}"));
            }
            if let Some((key, by)) = nested(&merged, &path) {
                return Some(format!("{file} sets {shown} where {by} sets {}", dotted(key)));
            }
            merged.insert(path, (value, file));
        }
    }
    None
}

/// A path of keys as a message names it: dotted, each key that has a `.` of its own quoted (`config."a.b"`).
fn dotted(path: &[String]) -> String {
    path.iter()
        .map(|key| if key.contains('.') { format!("{key:?}") } else { key.clone() })
        .collect::<Vec<_>>()
        .join(".")
}

/// A value of `merged` set under `path` (`[x, y]` for `[x]`), or above it (`[x]` for `[x, y]`), and the file that set
/// it: found by looking each up, not by reading every value. Paths are keys, so a key with a `.` in it (`"a.b"`) is
/// never read as two (`a`, then `b`).
fn nested<'a>(merged: &'a BTreeMap<Vec<String>, (Value, &'a str)>, path: &[String]) -> Option<(&'a [String], &'a str)> {
    // Every path that extends `path` sorts right after it.
    let below = merged
        .range::<[String], _>((std::ops::Bound::Excluded(path), std::ops::Bound::Unbounded))
        .next()
        .filter(|(key, _)| key.starts_with(path));
    let above = (1..path.len()).find_map(|length| merged.get_key_value(&path[..length]));
    below.or(above).map(|(key, (_, by))| (key.as_slice(), *by))
}

/// Each value `value` sets, by its path of keys from `path`: an empty mapping sets none, as Helm merges nothing from it.
fn leaves_of(path: Vec<String>, value: &Value, out: &mut Vec<(Vec<String>, Value)>) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                let mut path = path.clone();
                path.push(key.clone());
                leaves_of(path, value, out);
            }
        }
        value if !path.is_empty() => out.push((path, value.clone())),
        _ => {}
    }
}

/// What rendering the chart in `directory`, in the project at `project`, needs for the dependencies its `charts/`
/// directory lacks from a repository: the network (`--remote`), or else what to commit, as `projections doctor` says.
fn dependency_needs(project: &Path, directory: &str) -> Vec<Value> {
    use projections_extractor_catalog::candidacy::{chart_advice, chart_needs};

    let chart = if directory.is_empty() { "." } else { directory };
    // Only a chart in the project, reached through no link: explore runs untrusted, and reads nothing elsewhere.
    let Ok(path) = projections_extractor_sdk::path(project, chart, false, false) else {
        return vec![];
    };
    let Some(advice) = chart_advice(chart, &chart_needs(&path)) else {
        return vec![];
    };
    if advice.remote {
        vec![json!({"kind": "network", "message": advice.message})]
    } else {
        vec![json!({"kind": "configuration", "fails": true, "message": advice.message})]
    }
}

/// The files of `matched`, among the project's `files`, that declare a Kubernetes object.
fn manifests<'a>(root: &Path, files: &[String], matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| {
            super::files::whole(&project, file, MAX_MANIFEST)
                .is_some_and(|text| projections_extractor_catalog::candidacy::declares_kubernetes_object(file, files, &text))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::manifests;
    use serde_json::json;
    use std::fs;

    #[test]
    fn only_files_that_declare_an_object_are_manifests() {
        let root = tempfile::tempdir().unwrap();
        let object = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app\n";
        // Longer than the start discovery reads of other files.
        let long = format!("{object}data:\n  text: \"{}\"\n", "x".repeat(300 * 1024));
        let mut files = vec![];
        for (file, text) in [
            (
                "catalog-info.yaml",
                "apiVersion: backstage.io/v1alpha1\nkind: Component\nmetadata:\n  name: app\n",
            ),
            ("chart/Chart.yaml", "apiVersion: v2\nname: app\nversion: 1.0.0\n"),
            ("chart/templates/config.yaml", object),
            ("chart/values.yaml", "replicas: 1\n"),
            ("deploy/config.yaml", object),
            ("deploy/long.yaml", &long),
        ] {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
            files.push(file.to_owned());
        }
        let matched = files.iter().map(|file| ("**/*.yaml", file)).collect();
        assert_eq!(
            manifests(root.path(), &files, matched),
            [("**/*.yaml", &files[4]), ("**/*.yaml", &files[5])]
        );
    }

    /// The `kubernetes-resources` candidates explore proposes for a new Git repository of `files`, by ID.
    fn proposed(files: &[(&str, &str)]) -> std::collections::BTreeMap<String, serde_json::Value> {
        let root = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(root.path()).unwrap();
        let initialized = std::process::Command::new("git")
            .args(["init", "-q", "--template="])
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(initialized.status.success(), "{initialized:?}");
        for (file, text) in files {
            let path = root.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let candidates = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
        candidates
            .into_iter()
            .filter(|candidate| candidate["extractor"] == super::EXTRACTOR)
            .map(|candidate| (candidate["id"].as_str().unwrap().to_owned(), candidate))
            .collect()
    }

    const CHART: &str = "apiVersion: v2\nname: app\nversion: 1.0.0\n";
    const TEMPLATE: &str = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Release.Name }}\n";

    #[test]
    fn each_chart_is_proposed_rendered_with_its_chart_testing_values_beside_the_plain_manifests() {
        let found = proposed(&[
            ("deploy/config.yaml", "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app\n"),
            ("charts/rollouts/Chart.yaml", CHART),
            ("charts/rollouts/templates/config.yaml", TEMPLATE),
            ("charts/rollouts/values.yaml", "dashboard:\n  enabled: false\n"),
            ("charts/rollouts/ci/enable-dashboard-values.yaml", "dashboard:\n  enabled: true\n"),
            (
                "charts/rollouts/ci/enable-notifications-values.yaml",
                "notifications:\n  enabled: true\n",
            ),
            ("charts/rollouts/ci/README.md", "not values\n"),
            ("charts/plain/Chart.yaml", CHART),
            ("charts/plain/templates/config.yaml", TEMPLATE),
            // A dependency vendored in a chart is no chart of its own to propose.
            ("charts/plain/charts/common/Chart.yaml", CHART),
        ]);
        assert_eq!(
            found.keys().collect::<Vec<_>>(),
            [
                "kubernetes-resources",
                "kubernetes-resources-plain",
                "kubernetes-resources-rollouts-ci"
            ]
        );
        assert_eq!(found["kubernetes-resources"]["basis"]["examples"], json!(["deploy/config.yaml"]));
        let rollouts = &found["kubernetes-resources-rollouts-ci"];
        assert_eq!(
            rollouts["definition"]["inputs"],
            json!({"helm": {"chart": "charts/rollouts", "values": [
                "charts/rollouts/ci/enable-dashboard-values.yaml",
                "charts/rollouts/ci/enable-notifications-values.yaml"
            ]}})
        );
        assert_eq!(rollouts["requiresTrust"], true);
        assert_eq!(rollouts["basis"]["project"], "charts/rollouts");
        assert!(
            rollouts["title"].as_str().unwrap().ends_with("rollouts chart, CI values (2 files)"),
            "{rollouts}"
        );
        assert!(rollouts["basis"]["reason"].as_str().unwrap().contains("together"), "{rollouts}");
        let plain = &found["kubernetes-resources-plain"];
        assert_eq!(plain["definition"]["inputs"], json!({"helm": {"chart": "charts/plain"}}));
        assert!(plain["title"].as_str().unwrap().ends_with("plain chart, default values"), "{plain}");
        assert!(
            plain["needs"]
                .as_array()
                .is_none_or(|needs| needs.iter().all(|need| need["kind"] != "network")),
            "{plain}"
        );
    }

    #[test]
    fn conflicting_chart_testing_values_render_the_first_and_say_so() {
        let found = proposed(&[
            ("Chart.yaml", CHART),
            ("templates/config.yaml", TEMPLATE),
            ("ci/a-values.yaml", "controller:\n  replicas: 1\n  image: {tag: v1}\n"),
            ("ci/b-values.yaml", "controller:\n  replicas: 2\n"),
        ]);
        let root = &found["kubernetes-resources-app-ci"];
        assert_eq!(
            root["definition"]["inputs"],
            json!({"helm": {"chart": ".", "values": ["ci/a-values.yaml"]}})
        );
        assert!(
            root["title"].as_str().unwrap().ends_with("app chart, values a-values.yaml"),
            "{root}"
        );
        let reason = root["basis"]["reason"].as_str().unwrap();
        assert!(
            reason.contains("ci/b-values.yaml sets controller.replicas differently from ci/a-values.yaml"),
            "{reason}"
        );
    }

    #[test]
    fn values_conflict_where_one_sets_what_another_sets_differently_or_nests_under_it() {
        let root = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| fs::write(root.path().join(file), text).unwrap();
        write("a.yaml", "x:\n  y: 1\nlist: [1, 2]\nempty: {}\n");
        write("same.yaml", "x:\n  y: 1\n  z: 2\nempty:\n  key: set\n");
        write("other.yaml", "x:\n  y: 2\n");
        write("scalar.yaml", "x: off\n");
        write("list.yaml", "list: [1]\n");
        let files = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
        assert_eq!(super::conflict(root.path(), &files(&["a.yaml", "same.yaml"])), None);
        assert_eq!(
            super::conflict(root.path(), &files(&["a.yaml", "other.yaml"])).unwrap(),
            "other.yaml sets x.y differently from a.yaml"
        );
        assert_eq!(
            super::conflict(root.path(), &files(&["a.yaml", "scalar.yaml"])).unwrap(),
            "scalar.yaml sets x where a.yaml sets x.y"
        );
        assert!(super::conflict(root.path(), &files(&["a.yaml", "list.yaml"])).is_some());
        assert!(super::conflict(root.path(), &files(&["a.yaml", "absent.yaml"])).is_some());
        // A key with a dot in it is one key, not a path: `"a.b"` and `a: {b}` are different values.
        write("dotted.yaml", "config:\n  \"a.b\": 1\n");
        write("nested.yaml", "config:\n  a:\n    b: 2\n");
        assert_eq!(super::conflict(root.path(), &files(&["dotted.yaml", "nested.yaml"])), None);
        write("dotted-other.yaml", "config:\n  \"a.b\": 2\n");
        assert_eq!(
            super::conflict(root.path(), &files(&["dotted.yaml", "dotted-other.yaml"])).unwrap(),
            "dotted-other.yaml sets config.\"a.b\" differently from dotted.yaml"
        );
    }

    #[test]
    fn a_chart_lacking_dependencies_from_a_repository_needs_remote() {
        let found = proposed(&[
            (
                "charts/stack/Chart.yaml",
                "apiVersion: v2\nname: stack\nversion: 1.0.0\ndependencies:\n  - {name: grafana, version: \"10.1.*\", repository: \"oci://registry.example/charts\"}\n",
            ),
            (
                "charts/stack/Chart.lock",
                "dependencies:\n  - {name: grafana, version: 10.1.2, repository: \"oci://registry.example/charts\"}\n",
            ),
            ("charts/stack/templates/config.yaml", TEMPLATE),
        ]);
        let needs = &found["kubernetes-resources-stack"]["needs"];
        let network: Vec<&serde_json::Value> = needs.as_array().unwrap().iter().filter(|need| need["kind"] == "network").collect();
        assert_eq!(network.len(), 1, "{needs}");
        assert!(
            network[0]["message"].as_str().unwrap().contains("grafana 10.1.2")
                && network[0]["message"].as_str().unwrap().contains("--remote")
        );
    }

    #[test]
    fn a_definition_rendering_a_chart_adopts_its_proposal_however_it_writes_the_path() {
        for (written, normal) in [("./charts/app/", "charts/app"), ("charts//app", "charts/app")] {
            assert_eq!(super::target(&json!({"helm": {"chart": written}})), json!({"helm": normal}));
        }
    }
}
