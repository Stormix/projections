//! A chart's dependencies, as its `Chart.yaml` lists them (a v1 chart's `requirements.yaml`) and its lock pins them
//! (`Chart.lock`, `requirements.lock`), and which of them its `charts/` directory lacks: what `helm template` fails
//! without, and what `helm dependency build` puts there. Read from the chart's directory on disk, never run.

use projections_extractor_sdk::parse_yaml_within;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// The largest `Chart.yaml`, `Chart.lock` or requirements file read, in bytes; a larger one is read as listing nothing.
const LARGEST_CHART_FILE: usize = 1024 * 1024;

/// The most nodes such a file may have, the copies its YAML aliases make included: one read without `--trust` (by
/// `explore` and `doctor`) can't take more memory than these. A file past them is read as listing nothing.
const MOST_CHART_NODES: usize = 100_000;

/// The most bytes of text such a file's scalars may hold once its aliases are expanded, each copy counted again.
const MOST_CHART_BYTES: usize = 4 * 1024 * 1024;

/// The scheme of a dependency in another directory of the repository, which `helm dependency build` packages without
/// the network.
pub(crate) const LOCAL_SCHEME: &str = "file://";

/// The scheme of a dependency in an OCI registry, which Helm fetches without a repository index.
const OCI_SCHEME: &str = "oci://";

/// One dependency of a chart.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Dependency {
    /// Its chart's name, as `charts/` holds it.
    pub name: String,
    /// The version its lock pins, else the one (or the range) `Chart.yaml` asks for.
    pub version: String,
    /// Where `helm dependency build` gets it: an HTTP repository, `oci://…`, `file://…`, or, empty, nowhere.
    pub repository: String,
}

impl Dependency {
    /// Whether it is another directory of the repository (`file://../common`), which building needs no network for.
    pub fn local(&self) -> bool {
        self.repository.starts_with(LOCAL_SCHEME)
    }

    /// Where it is, as `helm dependency build` reads it: its repository without one `file://`, as Helm strips only one
    /// (`file://file://../common` is `file://../common`, under the chart's directory).
    pub(crate) fn local_path(&self) -> &str {
        self.repository.strip_prefix(LOCAL_SCHEME).unwrap_or(&self.repository)
    }

    /// Whether `helm dependency build` can get it: from a repository it names by URL, or a directory. One that names
    /// none, or names a repository by the alias `helm repo add` gave it (`@stable`, `alias:stable`), it can't.
    pub fn fetchable(&self) -> bool {
        !self.repository.is_empty() && !self.repository.starts_with('@') && !self.repository.starts_with("alias:")
    }

    /// Whether `helm dependency build` fetches it over the network: it names a repository by URL (`oci://…`, `https://…`).
    pub fn remote(&self) -> bool {
        self.fetchable() && !self.local()
    }

    /// Whether it comes from a chart repository's index (`https://…`), which `helm dependency build` reads only for a
    /// repository Helm's repository file lists.
    pub fn indexed(&self) -> bool {
        self.remote() && !self.repository.starts_with(OCI_SCHEME)
    }

    /// The archive `helm dependency build` writes for it in `charts/`.
    pub fn archive(&self) -> String {
        format!("{}-{}.tgz", self.name, self.version)
    }

    /// `name version`, as a message lists it.
    pub fn described(&self) -> String {
        format!("{} {}", self.name, self.version)
    }
}

/// What a chart's `charts/` directory lacks of the dependencies it lists.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Needs {
    /// Those it has no chart of at all, which `helm template` fails without.
    pub absent: Vec<Dependency>,
    /// Those it has another version of than the lock pins, which `helm template` renders without complaint.
    pub outdated: Vec<Dependency>,
    /// Whether a lock pins the version of every one the chart lists.
    pub locked: bool,
    /// Every dependency the chart lists, those `charts/` holds included: `helm dependency build` builds them all.
    pub listed: Vec<Dependency>,
}

impl Needs {
    /// Whether `charts/` holds every dependency, at the version the lock pins.
    pub fn met(&self) -> bool {
        self.absent.is_empty() && self.outdated.is_empty()
    }
}

/// What to do about the dependencies a chart lacks from repositories, which rendering it fails without, as `projections
/// doctor` and `explore` say it ([`advice`]).
#[derive(Debug, PartialEq, Eq)]
pub struct Advice {
    /// What the chart lacks, and what would put it there.
    pub message: String,
    /// Whether `--remote` would: they're pinned by a lock, and each names a repository by URL.
    pub remote: bool,
}

/// What to do about the dependencies `needs` says the chart `chart` (its path, as the definition names it) lacks: none
/// when it lacks none, or lacks only dependencies in other directories of the repository and lists none from a
/// repository, which are built without the network. `helm dependency build` fetches every dependency from a
/// repository again, so a chart that lists one needs `--remote` to build any it lacks.
pub fn advice(chart: &str, needs: &Needs) -> Option<Advice> {
    advise(chart, needs, true)
}

/// [`advice`] for a chart rendered without fetching ([`crate::render_chart_without_fetching`]), as `tetragon-policies`
/// renders one beside a kustomization: `--remote` can't help, so it says to commit them or render the chart in a
/// projection of its own.
pub fn advice_without_fetching(chart: &str, needs: &Needs) -> Option<Advice> {
    advise(chart, needs, false)
}

fn advise(chart: &str, needs: &Needs, fetching: bool) -> Option<Advice> {
    let remote = needs.listed.iter().any(Dependency::remote);
    if needs.absent.is_empty() || (!remote && needs.absent.iter().all(Dependency::local)) {
        return None;
    }
    let listed = needs.absent.iter().map(Dependency::described).collect::<Vec<_>>().join(", ");
    let (fix, remote) = if needs.absent.iter().any(|dependency| !dependency.fetchable()) {
        ("commit them in charts/, or name their repositories' URLs in Chart.yaml", false)
    } else if !fetching {
        (
            "they're never fetched for a chart rendered beside a kustomization, so commit them in charts/, or render the chart in a projection of its own",
            false,
        )
    } else if !needs.locked {
        (
            "run helm dependency update and commit Chart.lock, so --remote can fetch the versions it pins, or commit them",
            false,
        )
    } else {
        (
            "pass --remote to let helm dependency build fetch them as Chart.lock pins them, commit them, or run helm dependency build in a prepare step",
            true,
        )
    };
    Some(Advice {
        message: format!("{chart} lists dependencies its charts/ directory lacks ({listed}), which helm template fails without: {fix}"),
        remote,
    })
}

/// The YAML file `name` of the chart at `directory`, if it has a readable one: a regular file, never a link or a pipe,
/// read up to [`LARGEST_CHART_FILE`] from the handle opened ([`projections_extractor_sdk::read_file`]), since discovery
/// reads it untrusted.
fn read(directory: &Path, name: &str) -> Option<Value> {
    let bytes = projections_extractor_sdk::read_file(&directory.join(name), LARGEST_CHART_FILE).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    parse_yaml_within(
        projections_extractor_sdk::without_bom(&text),
        name,
        MOST_CHART_NODES,
        MOST_CHART_BYTES,
    )
    .ok()
}

/// The `dependencies` list of `file`, each `{name, version, repository}` with a name.
fn listed(file: Option<Value>) -> Option<Vec<Dependency>> {
    let file = file?;
    let items = file.get("dependencies")?.as_array()?;
    let text = |item: &Value, field: &str| item.get(field).and_then(Value::as_str).unwrap_or_default().to_owned();
    Some(
        items
            .iter()
            .filter(|item| !text(item, "name").is_empty())
            .map(|item| Dependency {
                name: text(item, "name"),
                version: text(item, "version"),
                repository: text(item, "repository"),
            })
            .collect(),
    )
}

/// What `charts/` of a chart holds: each dependency's versions there, by chart name, and whether it holds an archive
/// whose name doesn't say whose it is (`common.tgz`, `foo-v1.2.3.tgz`), which may be any dependency's.
#[derive(Default)]
struct Vendored {
    versions: BTreeMap<String, Vec<String>>,
    unattributed: bool,
}

/// The versions in `charts/` of the chart at `directory`, by chart name: each unpacked chart's (by its own
/// `Chart.yaml`) and each archive's (`name-1.2.3.tgz`, whose name `names` tells from its version).
fn vendored(directory: &Path, names: &[&str]) -> Vendored {
    let mut vendored = Vendored::default();
    let found = &mut vendored.versions;
    // `charts/` itself is read only as a real directory, never through a link to one elsewhere.
    let charts = directory.join("charts");
    if !std::fs::symlink_metadata(&charts).is_ok_and(|metadata| metadata.is_dir()) {
        return vendored;
    }
    let Ok(entries) = std::fs::read_dir(&charts) else {
        return vendored;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file = entry.file_name().to_string_lossy().into_owned();
        // A link is never followed, so nothing outside `charts/` is read.
        let directory = entry.file_type().is_ok_and(|kind| kind.is_dir());
        if directory {
            if let Some(chart) = read(&path, "Chart.yaml")
                && let Some(name) = chart.get("name").and_then(Value::as_str)
            {
                let version = chart.get("version").and_then(Value::as_str).unwrap_or_default();
                found.entry(name.to_owned()).or_default().push(version.to_owned());
            }
            continue;
        }
        // Only a regular file is an archive of the chart's: Helm would follow a link out of `charts/`.
        let regular = entry.file_type().is_ok_and(|kind| kind.is_file());
        let Some(stem) = file.strip_suffix(".tgz").filter(|_| regular) else {
            continue;
        };
        // A name may have dashes, and a version starts with a digit: `kube-state-metrics-6.4.1`. Of names that both
        // match (`foo` and `foo-2` for `foo-2-1.0.0.tgz`), the longer is the archive's.
        let named = names
            .iter()
            .filter(|name| {
                stem.strip_prefix(**name)
                    .and_then(|rest| rest.strip_prefix('-'))
                    .is_some_and(|version| version.starts_with(|c: char| c.is_ascii_digit()))
            })
            .max_by_key(|name| name.len());
        match named {
            Some(name) => found.entry((*name).to_owned()).or_default().push(stem[name.len() + 1..].to_owned()),
            None => vendored.unattributed = true,
        }
    }
    vendored
}

/// The lock `locked`'s entry for each of `listing`: the version it pins, and the repository Helm builds it from, which
/// is the lock's, whatever `Chart.yaml` says. Helm writes a lock in the order the chart lists its dependencies, so
/// they're paired in order where the names agree, which tells apart two aliases of one chart at different versions;
/// otherwise by name.
fn pins<'a>(listing: &[Dependency], locked: &'a [Dependency]) -> Vec<Option<&'a Dependency>> {
    let in_order = locked.len() == listing.len() && locked.iter().zip(listing).all(|(pin, dependency)| pin.name == dependency.name);
    if in_order {
        return locked.iter().map(Some).collect();
    }
    let by_name: BTreeMap<&str, &Dependency> = locked.iter().map(|pin| (pin.name.as_str(), pin)).collect();
    listing
        .iter()
        .map(|dependency| by_name.get(dependency.name.as_str()).copied())
        .collect()
}

/// What the `charts/` directory of the chart at `directory` lacks of the dependencies the chart lists: nothing for a
/// chart that lists none, or that can't be read (`helm template` then says what is wrong with it).
pub fn needs(directory: &Path) -> Needs {
    let Some(chart) = read(directory, "Chart.yaml") else {
        return Needs::default();
    };
    // Helm reads `requirements.yaml` only for a v1 chart (one without an `apiVersion` is v1), in place of its
    // `Chart.yaml`'s list; a v2 chart ignores a stale one.
    let v1 = chart
        .get("apiVersion")
        .and_then(Value::as_str)
        .is_none_or(|version| version == "v1");
    let required = if v1 { listed(read(directory, "requirements.yaml")) } else { None };
    let (listing, lock) = match required {
        Some(listed) => (listed, "requirements.lock"),
        None => match listed(Some(chart)) {
            Some(listed) => (listed, "Chart.lock"),
            None => return Needs::default(),
        },
    };
    let locked = listed(read(directory, lock));
    let pins = pins(&listing, locked.as_deref().unwrap_or_default());
    let names: Vec<&str> = listing.iter().map(|dependency| dependency.name.as_str()).collect();
    let vendored = vendored(directory, &names);
    let mut needs = Needs {
        // A lock that leaves one out, as a stale one does, pins none of them as far as fetching goes.
        // One whose version is left out or empty pins nothing, as Helm then takes any version.
        locked: locked.is_some() && pins.iter().all(|pin| pin.is_some_and(|pin| !pin.version.trim().is_empty())),
        ..Needs::default()
    };
    for (mut dependency, pin) in listing.clone().into_iter().zip(pins) {
        if let Some(pin) = pin {
            dependency.version.clone_from(&pin.version);
            // Helm builds from where the lock says, so that is what fetching and the repository's bounds are about; an
            // alias (`@stable`) it still resolves by its name, so that stays. One this reads none for (written through a
            // YAML merge key, say) is where the lock says too.
            if !pin.repository.is_empty() && (dependency.repository.is_empty() || dependency.fetchable()) {
                dependency.repository.clone_from(&pin.repository);
            }
        }
        needs.listed.push(dependency.clone());
        // With an archive there that may be any dependency's, none is known to be absent: Helm tells.
        match vendored.versions.get(&dependency.name) {
            None if vendored.unattributed => {}
            None => needs.absent.push(dependency),
            Some(versions) if pin.is_some_and(|pin| !versions.contains(&pin.version)) => needs.outdated.push(dependency),
            Some(_) => {}
        }
    }
    // Helm builds every dependency its lock lists, so one this can't read in the chart (written through a YAML merge
    // key, say) still counts, as the lock names it.
    for pin in locked.iter().flatten().filter(|pin| !names.contains(&pin.name.as_str())) {
        needs.listed.push(pin.clone());
        if !vendored.unattributed && !vendored.versions.contains_key(&pin.name) {
            needs.absent.push(pin.clone());
        }
    }
    needs
}

#[cfg(test)]
mod tests {
    use super::*;
    use projections_extractor_sdk::Scratch;
    use std::fs;

    fn chart_of(files: &[(&str, &str)]) -> Scratch {
        let root = Scratch::temporary("chart-test").unwrap();
        for (file, text) in files {
            let path = root.0.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        root
    }

    const CHART: &str = "apiVersion: v2\nname: stack\nversion: 1.0.0\ndependencies:\n  - name: kube-state-metrics\n    version: \"6.4.*\"\n    repository: oci://registry.example/charts\n  - name: common\n    version: 1.0.0\n    repository: file://../common\n  - name: vendored\n    version: 2.0.0\n";
    const LOCK: &str = "dependencies:\n  - name: kube-state-metrics\n    version: 6.4.1\n    repository: oci://registry.example/charts\n  - name: common\n    version: 1.0.0\n    repository: file://../common\n  - name: vendored\n    version: 2.0.0\n    repository: \"\"\n";

    #[test]
    fn the_dependencies_charts_lacks_are_absent_at_the_version_the_lock_pins() {
        let root = chart_of(&[("Chart.yaml", CHART), ("Chart.lock", LOCK)]);
        let needs = needs(&root.0);
        assert!(needs.locked && needs.outdated.is_empty());
        let absent: Vec<String> = needs.absent.iter().map(Dependency::archive).collect();
        assert_eq!(absent, ["kube-state-metrics-6.4.1.tgz", "common-1.0.0.tgz", "vendored-2.0.0.tgz"]);
        assert!(!needs.absent[0].local() && needs.absent[1].local());
        assert!(needs.absent[0].fetchable() && !needs.absent[2].fetchable());
    }

    #[test]
    fn an_archive_or_an_unpacked_chart_of_the_name_is_vendored_and_another_version_outdated() {
        let root = chart_of(&[
            ("Chart.yaml", CHART),
            ("Chart.lock", LOCK),
            ("charts/kube-state-metrics-6.3.0.tgz", ""),
            ("charts/kube-state-metrics-extra-1.0.0.tgz", ""),
            ("charts/common-1.0.0.tgz", ""),
            ("charts/any-folder/Chart.yaml", "name: vendored\nversion: 2.0.0\n"),
        ]);
        let needs = needs(&root.0);
        assert!(needs.absent.is_empty(), "{needs:?}");
        assert_eq!(
            needs.outdated.iter().map(Dependency::described).collect::<Vec<_>>(),
            ["kube-state-metrics 6.4.1"]
        );
        // Without a lock, any version of the name is the one.
        let unlocked = chart_of(&[("Chart.yaml", CHART), ("charts/kube-state-metrics-6.3.0.tgz", "")]);
        let needs = super::needs(&unlocked.0);
        assert!(!needs.locked && needs.outdated.is_empty());
        assert_eq!(
            needs.absent.iter().map(|dependency| dependency.name.as_str()).collect::<Vec<_>>(),
            ["common", "vendored"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_or_at_charts_is_never_followed() {
        // Vendored charts elsewhere, reached through links: neither `charts/` nor a chart in it is read.
        let elsewhere = chart_of(&[("charts/vendored/Chart.yaml", "name: vendored\nversion: 2.0.0\n")]);
        let linked = chart_of(&[("Chart.yaml", CHART), ("Chart.lock", LOCK)]);
        std::os::unix::fs::symlink(elsewhere.0.join("charts"), linked.0.join("charts")).unwrap();
        assert!(needs(&linked.0).absent.iter().any(|dependency| dependency.name == "vendored"));
        let inside = chart_of(&[("Chart.yaml", CHART), ("Chart.lock", LOCK), ("charts/.keep", "")]);
        std::os::unix::fs::symlink(elsewhere.0.join("charts/vendored"), inside.0.join("charts/vendored")).unwrap();
        assert!(needs(&inside.0).absent.iter().any(|dependency| dependency.name == "vendored"));
        // Nor is an archive that is a link: Helm would read wherever it leads.
        let archive = chart_of(&[("vendored-2.0.0.tgz", "")]);
        let linked_archive = chart_of(&[("Chart.yaml", CHART), ("Chart.lock", LOCK), ("charts/.keep", "")]);
        std::os::unix::fs::symlink(
            archive.0.join("vendored-2.0.0.tgz"),
            linked_archive.0.join("charts/vendored-2.0.0.tgz"),
        )
        .unwrap();
        assert!(
            needs(&linked_archive.0)
                .absent
                .iter()
                .any(|dependency| dependency.name == "vendored")
        );
    }

    #[test]
    fn a_v1_charts_requirements_are_read_and_a_chart_without_dependencies_needs_none() {
        let root = chart_of(&[
            ("Chart.yaml", "apiVersion: v1\nname: old\nversion: 1.0.0\n"),
            (
                "requirements.yaml",
                "dependencies:\n  - name: redis\n    version: 1.2.3\n    repository: https://charts.example\n",
            ),
        ]);
        assert_eq!(needs(&root.0).absent[0].archive(), "redis-1.2.3.tgz");
        assert!(needs(&chart_of(&[("Chart.yaml", "apiVersion: v2\nname: plain\n")]).0).met());
        let stale = "dependencies:\n  - name: redis\n    version: 1.2.3\n    repository: https://charts.example\n";
        assert!(needs(&chart_of(&[("Chart.yaml", "apiVersion: v2\nname: moved\n"), ("requirements.yaml", stale)]).0).met());
        assert!(needs(&chart_of(&[("Chart.yaml", ": not yaml: [")]).0).met());
    }

    #[test]
    fn archives_are_told_apart_by_the_longest_name_and_aliases_by_their_own_pins() {
        let chart = "apiVersion: v2\nname: a\ndependencies:\n  - {name: foo, version: 1.0.0, repository: \"https://charts.example\"}\n  - {name: foo-2, version: 1.0.0, repository: \"https://charts.example\"}\n";
        let root = chart_of(&[("Chart.yaml", chart), ("charts/foo-2-1.0.0.tgz", ""), ("charts/foo-1.0.0.tgz", "")]);
        assert!(needs(&root.0).met(), "{:?}", needs(&root.0));
        let aliased = "apiVersion: v2\nname: a\ndependencies:\n  - {name: redis, alias: cache, version: 1.0.0, repository: \"https://charts.example\"}\n  - {name: redis, alias: queue, version: 2.0.0, repository: \"https://charts.example\"}\n";
        let lock = "dependencies:\n  - {name: redis, version: 1.0.0, repository: \"https://charts.example\"}\n  - {name: redis, version: 2.0.0, repository: \"https://charts.example\"}\n";
        let root = chart_of(&[("Chart.yaml", aliased), ("Chart.lock", lock), ("charts/redis-2.0.0.tgz", "")]);
        let needs = needs(&root.0);
        assert_eq!(
            needs.outdated.iter().map(Dependency::described).collect::<Vec<_>>(),
            ["redis 1.0.0"]
        );
    }

    #[test]
    fn a_dependency_is_fetched_from_where_its_lock_says() {
        // Helm builds from the lock's repository, so a local one in Chart.yaml locked to a registry is a remote fetch.
        let chart = chart_of(&[
            (
                "Chart.yaml",
                "name: app\ndependencies:\n  - name: common\n    version: 1.0.0\n    repository: file://../common\n",
            ),
            (
                "Chart.lock",
                "dependencies:\n  - name: common\n    version: 1.0.0\n    repository: oci://registry.example/charts\n",
            ),
        ]);
        let listed = needs(&chart.0).listed;
        assert_eq!(listed[0].repository, "oci://registry.example/charts");
        assert!(listed[0].remote() && !listed[0].local());
        // But an alias Helm resolves by its name stays, whatever URL the lock resolved it to.
        let aliased = chart_of(&[
            (
                "Chart.yaml",
                "name: app\ndependencies:\n  - name: common\n    version: 1.0.0\n    repository: '@stable'\n",
            ),
            (
                "Chart.lock",
                "dependencies:\n  - name: common\n    version: 1.0.0\n    repository: https://charts.example/stable\n",
            ),
        ]);
        assert_eq!(needs(&aliased.0).listed[0].repository, "@stable");
    }

    #[test]
    fn an_archive_whose_name_doesnt_say_whose_it_is_leaves_none_absent() {
        // `common.tgz` and `metrics-v6.4.1.tgz` may be any dependency's: Helm reads what each holds.
        for archive in ["charts/common.tgz", "charts/metrics-v6.4.1.tgz"] {
            let root = chart_of(&[("Chart.yaml", CHART), ("Chart.lock", LOCK), (archive, "")]);
            assert!(needs(&root.0).absent.is_empty(), "{archive}");
        }
    }

    #[test]
    fn a_dependency_only_the_lock_names_is_still_built() {
        // The chart's second dependency is written through a merge key, which isn't read; the lock still lists it.
        let chart = chart_of(&[
            (
                "Chart.yaml",
                "name: app\ndependencies:\n  - name: common\n    version: 1.0.0\n    repository: file://../common\n  - <<: {name: metrics, version: 6.4.1, repository: 'oci://registry.example/charts'}\n",
            ),
            (
                "Chart.lock",
                "dependencies:\n  - name: common\n    version: 1.0.0\n    repository: file://../common\n  - name: metrics\n    version: 6.4.1\n    repository: oci://registry.example/charts\n",
            ),
        ]);
        let needs = needs(&chart.0);
        assert!(
            needs
                .listed
                .iter()
                .any(|dependency| dependency.name == "metrics" && dependency.remote()),
            "{:?}",
            needs.listed
        );
    }

    #[test]
    fn a_dependency_whose_repository_isnt_read_is_fetched_from_where_its_lock_says() {
        // `<<: *remote` gives it its repository, which isn't read: the lock's still tells that building fetches it.
        let chart = "apiVersion: v2\nname: a\ndependencies:\n  - {name: redis, version: 1.0.0, <<: {repository: \"oci://registry.example/charts\"}}\n";
        let lock = "dependencies:\n  - {name: redis, version: 1.0.0, repository: \"oci://registry.example/charts\"}\n";
        let needs = needs(&chart_of(&[("Chart.yaml", chart), ("Chart.lock", lock)]).0);
        assert_eq!(needs.listed[0].repository, "oci://registry.example/charts");
        assert!(needs.listed[0].remote());
    }

    #[test]
    fn a_lock_that_leaves_a_dependency_out_pins_none() {
        let partial = "dependencies:\n  - name: kube-state-metrics\n    version: 6.4.1\n    repository: oci://registry.example/charts\n";
        let partly = needs(&chart_of(&[("Chart.yaml", CHART), ("Chart.lock", partial)]).0);
        assert!(!partly.locked);
        assert_eq!(partly.absent[0].version, "6.4.1", "what it pins is still the version looked for");
        assert!(!needs(&chart_of(&[("Chart.yaml", CHART), ("Chart.lock", "dependencies: []\n")]).0).locked);
        // Helm takes any version for one the lock gives none.
        let unversioned = LOCK.replace("version: 6.4.1", "version: \"\"");
        assert!(!needs(&chart_of(&[("Chart.yaml", CHART), ("Chart.lock", &unversioned)]).0).locked);
    }
}
