//! Renders Kubernetes manifests with the user's own `helm` or `kustomize`, for the extractors that read them
//! (`kubernetes-resources`, `tetragon-policies`): without a shell, in the examined revision, and only with trust,
//! because a chart's post-renderers and a kustomization's plugins run code. Nothing is installed, and Helm is given
//! empty directories in place of the user's own cache, settings and plugins. Nothing is downloaded either, but a
//! chart's dependencies its `charts/` directory lacks, which `helm dependency build` fetches as the chart's lock pins
//! them only when the run allows it ([`helm_network`]).

mod bounds;
mod build;
mod dependencies;
mod failure;

use anyhow::{Context as _, Result, anyhow};
pub use dependencies::{Advice, Dependency, Needs, advice, advice_without_fetching, needs};
use failure::{Tool, failing, invalid, outside};
use projections_extractor_sdk::{Context, Network, Program, Scratch, path, relevance, strings, text};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// What a tool wrote.
pub struct Rendered {
    /// The command that rendered it, without its options: `helm template deploy/shop`.
    pub label: String,
    /// The manifests' YAML.
    pub text: String,
    argv: Vec<String>,
    purpose: &'static str,
    homes: &'static [(&'static str, bool)],
    tool: Tool,
    /// Where it runs: the revision's root, or the copy of the chart its dependencies were built in.
    dir: PathBuf,
    /// That copy, removed with the rendering.
    _copy: Option<Scratch>,
}

/// Where Helm keeps its cache, its settings, its repositories, its registry logins and its plugins: the user's own,
/// which are no part of a revision. Each names a directory (`true`) or a file, and Helm's more particular variables
/// are set as well as its homes, so one the definition grants doesn't lead back to the user's own.
pub(crate) const HELM_HOMES: &[(&str, bool)] = &[
    ("HELM_CACHE_HOME", true),
    ("HELM_CONFIG_HOME", true),
    ("HELM_DATA_HOME", true),
    ("HELM_PLUGINS", true),
    ("HELM_REPOSITORY_CACHE", true),
    ("HELM_REPOSITORY_CONFIG", false),
    ("HELM_REGISTRY_CONFIG", false),
];

/// What `argv` writes, run in `dir` for `purpose`, with new, empty directories for the tool's own `homes` (and files
/// there that don't exist, but for each of `written`, a home and what it holds), removed after it; with the base
/// environment and the definition's grants without them.
pub(crate) fn run_tool(
    cx: &Context,
    argv: &[String],
    purpose: &str,
    homes: &[(&str, bool)],
    written: &[(&str, String)],
    dir: &Path,
) -> Result<String> {
    let command = cx.tool(&argv[0]).args(&argv[1..]).dir(dir).purpose(purpose);
    if homes.is_empty() {
        return Ok(command.run()?.stdout);
    }
    // The run's own homes replace what the definition grants under any spelling: Windows reads `helm_plugins` and
    // `HELM_PLUGINS` as one variable, and would keep whichever came last.
    let mut environment = cx.environment(&cx.granted()?);
    environment.retain(|name, _| !homes.iter().any(|(home, _)| home.eq_ignore_ascii_case(name)));
    let mut scratch = None;
    {
        let directory = &scratch.insert(Scratch::temporary("helm")?).0;
        for (home, is_directory) in homes {
            let path = directory.join(home.to_ascii_lowercase());
            if *is_directory {
                std::fs::create_dir(&path).with_context(|| format!("Cannot create {}", path.display()))?;
            } else if let Some((_, text)) = written.iter().find(|(name, _)| name == home) {
                std::fs::write(&path, text).with_context(|| format!("Cannot write {}", path.display()))?;
            }
            environment.insert((*home).to_owned(), path.to_string_lossy().into_owned());
        }
    }
    Ok(command.env_clear().envs(environment).run()?.stdout)
}

impl Rendered {
    fn run(cx: &Context, label: String, argv: Vec<String>, tool: Tool, built: Built) -> Result<Self> {
        let (purpose, homes) = match tool {
            Tool::Helm => ("Rendering the chart's manifests", HELM_HOMES),
            Tool::Kustomize => ("Rendering the kustomization's manifests", &[][..]),
        };
        let rendered = Rendered {
            label,
            text: String::new(),
            argv,
            purpose,
            homes,
            tool,
            dir: built.dir,
            _copy: built.copy,
        };
        Ok(Rendered {
            text: rendered.again(cx)?,
            ..rendered
        })
    }

    /// What the same command writes when it runs again: where it differs, the output isn't the revision's alone.
    /// Each run has new, empty directories for the tool's own homes, and files there that don't exist, removed after it.
    pub fn again(&self, cx: &Context) -> Result<String> {
        run_tool(cx, &self.argv, self.purpose, self.homes, &[], &self.dir).map_err(|error| self.tool.failed(error))
    }
}

/// Where a chart renders once its dependencies are in its `charts/` directory: the revision's root, or a copy.
pub(crate) struct Built {
    pub(crate) dir: PathBuf,
    pub(crate) copy: Option<Scratch>,
}

impl Built {
    /// The revision's root, as it is.
    pub(crate) fn in_place(cx: &Context) -> Self {
        Self {
            dir: cx.root().to_path_buf(),
            copy: None,
        }
    }
}

/// `name` of `inputs`, when it is given.
fn given<'a>(inputs: &'a Value, name: &str) -> Option<&'a Value> {
    inputs.get(name).filter(|value| !value.is_null())
}

/// The text `name` of `settings`, the input `label`, when it is given.
fn field(settings: &Value, name: &str, label: &str) -> Result<Option<String>> {
    let label = format!("{label}.{name}");
    given(settings, name)
        .map(|value| text(value, &label).map(str::to_owned))
        .transpose()
        .map_err(|error| invalid(&label, error))
}

/// `relative`, the input `label`, as the tool is given it, once it is known to stay inside the repository: the checked
/// path from the repository's root, behind `./` so that no name reads as an option or as a URL to fetch.
fn inside(cx: &Context, relative: &str, label: &str) -> Result<String> {
    // No tool is given a name with a line break or another control character, which it may read only part of.
    if relative.chars().any(char::is_control) {
        return Err(control(
            label,
            anyhow!("A path to render may not have a control character: {relative:?}"),
        ));
    }
    let checked = path(cx.root(), relative, false, false).map_err(|error| outside(label, error))?;
    let within = checked.strip_prefix(cx.root()).ok().and_then(|within| within.to_str());
    let within = within
        .with_context(|| format!("Cannot name {relative} for the tool"))
        .map_err(|error| outside(label, error))?;
    let within = within.replace(std::path::MAIN_SEPARATOR, "/");
    // Helm trims the chart it is given, so a name with space around it would be checked as one path and read as
    // another: neither the name as written nor any folder of the checked path may have it (`charts/app /` is checked
    // as `charts/app `).
    if relative.trim() != relative || within.split('/').any(|part| part.trim() != part) {
        return Err(failing(
            &format!(
                "{label} names a path with white space around a name, which the tool would read as another path: rename the folder or file without it"
            ),
            anyhow!("A path to render may not have a name that begins or ends with white space: {relative:?}"),
        ));
    }
    Ok(format!("./{within}"))
}

/// The failure of the input `label`, a path with a control character, which a tool may read only part of, for `error`.
fn control(label: &str, error: anyhow::Error) -> anyhow::Error {
    failing(
        &format!(
            "{label} names a path with a control character, which the tool would read only in part: rename the folder or file without it"
        ),
        error,
    )
}

/// That the name `value`, `inputs.helm.{name}`, is one Kubernetes accepts (lowercase letters, digits and `-`, and `.`
/// between such parts where `dotted`, in at most `limit` characters), so it can't be read as an option.
fn named(value: &str, name: &str, limit: usize, dotted: bool) -> Result<String> {
    let part = |part: &str| {
        let plain = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
        let bytes = part.as_bytes();
        bytes.first().is_some_and(plain) && bytes.last().is_some_and(plain) && bytes.iter().all(|byte| plain(byte) || *byte == b'-')
    };
    let valid = value.len() <= limit && if dotted { value.split('.').all(part) } else { part(value) };
    if !valid {
        return Err(invalid(
            &format!("inputs.helm.{name}"),
            anyhow!(
                "inputs.helm.{name} must be lowercase letters, digits and -{}, starting and ending with a letter or digit, in at most {limit} characters",
                if dotted { " or ." } else { "" }
            ),
        ));
    }
    Ok(value.to_owned())
}

/// `inputs.helm` as an extractor read it: the chart's directory, and each other field when it is given.
pub struct Chart<'a> {
    pub chart: &'a str,
    /// `helmPath`, by default `helm`.
    pub helm_path: Option<&'a str>,
    /// `releaseName`, by default `release`.
    pub release_name: Option<&'a str>,
    pub namespace: Option<&'a str>,
    /// `values`: the values files, or globs of them, of which those the revision has are given to Helm.
    pub values: &'a [String],
}

/// `helm template` of the chart `inputs.helm` names (`{chart, values?, releaseName?, namespace?, helmPath?}`): see
/// [`render_chart`]. `None` without that input too.
pub fn helm_template(cx: &Context, inputs: &Value) -> Result<Option<Rendered>> {
    let Some(helm) = given(inputs, "helm") else {
        return Ok(None);
    };
    Tool::Helm.trusted(cx)?;
    let chart =
        field(helm, "chart", "inputs.helm")?.ok_or_else(|| invalid("inputs.helm.chart", anyhow!("inputs.helm.chart is required")))?;
    let values = given(helm, "values")
        .map(|files| strings(files, "inputs.helm.values"))
        .transpose()
        .map_err(|error| invalid("inputs.helm.values", error))?
        .unwrap_or_default();
    let (helm_path, release_name) = (field(helm, "helmPath", "inputs.helm")?, field(helm, "releaseName", "inputs.helm")?);
    let namespace = field(helm, "namespace", "inputs.helm")?;
    render_chart(
        cx,
        &Chart {
            chart: &chart,
            helm_path: helm_path.as_deref(),
            release_name: release_name.as_deref(),
            namespace: namespace.as_deref(),
            values: &values,
        },
    )
}

/// `helm template` of `chart`, with the values files the revision has; `None` when the revision has no such chart
/// (before it was added). The dependencies its `charts/` directory lacks are fetched when the run allows the network,
/// as [`helm_network`] declares it.
pub fn render_chart(cx: &Context, chart: &Chart<'_>) -> Result<Option<Rendered>> {
    render(cx, chart, Fetching::AsAllowed)
}

/// [`render_chart`] for an extractor whose network declaration isn't [`helm_network`]'s, such as one that also renders
/// a kustomization, whose remote bases the run allows without `--remote`: the chart's dependencies are never fetched,
/// and a chart that lacks one fails, saying so.
pub fn render_chart_without_fetching(cx: &Context, chart: &Chart<'_>) -> Result<Option<Rendered>> {
    render(cx, chart, Fetching::Never)
}

/// Whether rendering a chart may fetch its dependencies.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fetching {
    /// When the run allows the network ([`Context::network_allowed`]).
    AsAllowed,
    /// Never: the run's network permission isn't the chart's.
    Never,
}

fn render(cx: &Context, chart: &Chart<'_>, fetching: Fetching) -> Result<Option<Rendered>> {
    Tool::Helm.trusted(cx)?;
    let present = cx
        .subject_exists(chart.chart)
        .map_err(|error| outside("inputs.helm.chart", error))?;
    // A declared chart the revision lacks is a missing input even when `paths` selects other manifests.
    if !present {
        cx.missing_input(chart.chart);
    }
    // Every values file the revision lacks, and every glob that matches none of its files, is recorded as missing,
    // whether or not it has the chart.
    let (mut values, mut files) = (vec![], vec![]);
    for given in chart.values {
        values_name(given)?;
        for file in values_files(cx, given)? {
            values_name(&file)?;
            values.extend(["--values".into(), inside(cx, &file, "inputs.helm.values")?]);
            files.push(file);
        }
    }
    if !present {
        return Ok(None);
    }
    let release = chart.release_name.map(|name| named(name, "releaseName", 53, true)).transpose()?;
    let checked = inside(cx, chart.chart, "inputs.helm.chart")?;
    let mut argv = vec![
        chart.helm_path.unwrap_or("helm").to_owned(),
        "template".into(),
        release.unwrap_or_else(|| "release".into()),
        checked.clone(),
        "--skip-tests".into(),
        // What `helm install` creates includes the chart's crds/ directory, which `helm template` leaves out without it.
        "--include-crds".into(),
    ];
    if let Some(namespace) = chart.namespace {
        argv.extend(["--namespace".into(), named(namespace, "namespace", 63, false)?]);
    }
    argv.extend(values);
    let built = build::dependencies(cx, chart, &checked, &files, fetching)?;
    argv[0] = build::program_for(cx, &argv[0], &built);
    let label = format!("helm template {}", chart.chart);
    Rendered::run(cx, label, argv, Tool::Helm, built).map(Some)
}

/// That `file`, a values file's name or a glob of them, is one Helm reads as a whole.
fn values_name(file: &str) -> Result<()> {
    // Helm reads `--values a,b` as two files, and only the first would be the checked one.
    if file.contains(',') {
        return Err(failing(
            "inputs.helm.values names a file with a comma, which Helm reads as two files: rename the file without it",
            anyhow!("inputs.helm.values may not name a file with a comma: {file}"),
        ));
    }
    // It reads the name only up to a line break too.
    if file.chars().any(char::is_control) {
        return Err(control(
            "inputs.helm.values",
            anyhow!("inputs.helm.values may not name a file with a control character: {file:?}"),
        ));
    }
    Ok(())
}

/// The files of the revision the entry `given` of `inputs.helm.values` names: the file itself when it exists, or, for a
/// glob (`charts/shop/ci/*-values.yaml`), each file it matches, in byte order, which is the order Helm reads them in. A
/// file the revision lacks, or a glob that matches none of its files, is recorded as missing and names none.
fn values_files(cx: &Context, given: &str) -> Result<Vec<String>> {
    if !given.contains(['*', '?']) {
        let exists = cx.input_exists(given).map_err(|error| outside("inputs.helm.values", error))?;
        return Ok(if exists { vec![given.to_owned()] } else { vec![] });
    }
    let pattern = given.trim_start_matches("./");
    let glob = projections_extractor_sdk::glob(pattern).map_err(|error| invalid("inputs.helm.values", error))?;
    let mut matched: Vec<String> = cx.files()?.iter().filter(|file| glob.is_match(file)).cloned().collect();
    // In byte order, whatever order the revision lists its files in: Helm's precedence follows it.
    matched.sort();
    if matched.is_empty() {
        cx.missing_input(given);
    }
    Ok(matched)
}

/// `kustomize build` of the kustomization `inputs.kustomize` names (`{path, kustomizePath?}`): see
/// [`render_kustomization`]. `None` without that input too.
pub fn kustomize_build(cx: &Context, inputs: &Value) -> Result<Option<Rendered>> {
    let Some(kustomize) = given(inputs, "kustomize") else {
        return Ok(None);
    };
    Tool::Kustomize.trusted(cx)?;
    let directory = field(kustomize, "path", "inputs.kustomize")?
        .ok_or_else(|| invalid("inputs.kustomize.path", anyhow!("inputs.kustomize.path is required")))?;
    let program = field(kustomize, "kustomizePath", "inputs.kustomize")?;
    render_kustomization(cx, &directory, program.as_deref())
}

/// `kustomize build` of `directory` with the `kustomize` at `program` (by default the one on the path); `None` when
/// the revision has no such directory.
pub fn render_kustomization(cx: &Context, directory: &str, program: Option<&str>) -> Result<Option<Rendered>> {
    Tool::Kustomize.trusted(cx)?;
    if !cx
        .subject_exists(directory)
        .map_err(|error| outside("inputs.kustomize.path", error))?
    {
        // A missing input even when `paths` selects other manifests.
        cx.missing_input(directory);
        return Ok(None);
    }
    let argv = vec![
        program.unwrap_or("kustomize").to_owned(),
        "build".into(),
        inside(cx, directory, "inputs.kustomize.path")?,
    ];
    let label = format!("kustomize build {directory}");
    Rendered::run(cx, label, argv, Tool::Kustomize, Built::in_place(cx)).map(Some)
}

/// The `helm` that `inputs` run, if they name a chart, which `projections doctor` and `explore` check is installed.
pub fn helm_program(inputs: &Value) -> Option<Program> {
    program(
        inputs,
        "helm",
        "helmPath",
        "helm.helmPath",
        "install Helm (https://helm.sh/docs/intro/install/)",
    )
}

/// What rendering the chart `inputs` name reaches over the network: the repositories its lock names, from which
/// `helm dependency build` fetches the dependencies its `charts/` directory lacks, only when remote use is on by name
/// (`--remote`) or the definition says it uses the network. Offline, and by default, nothing is fetched.
pub fn helm_network(inputs: &Value) -> Option<Network> {
    given(inputs, "helm").map(|_| {
        Network::registry(
            "the chart repositories its Chart.lock names, for the dependencies its charts/ directory lacks (helm dependency build)",
        )
        .only_with_remote()
    })
}

/// The `kustomize` that `inputs` run, if they name a kustomization.
pub fn kustomize_program(inputs: &Value) -> Option<Program> {
    program(
        inputs,
        "kustomize",
        "kustomizePath",
        "kustomize.kustomizePath",
        "install kustomize (https://kubectl.docs.kubernetes.io/installation/kustomize/)",
    )
}

fn program(inputs: &Value, name: &str, path: &str, input: &'static str, install: &'static str) -> Option<Program> {
    let program = given(inputs, name)?.get(path).and_then(Value::as_str).unwrap_or(name);
    Some(Program {
        input: Some(input),
        ..Program::fixed(program, install)
    })
}

/// The relevance hints of what `inputs` render: the chart or kustomization, and the chart's values files, which may be
/// globs (`envs/*-values.yaml`).
pub fn relevance(inputs: &Value) -> Vec<String> {
    let mut hints: Vec<String> = [("helm", "chart"), ("kustomize", "path")]
        .iter()
        .filter_map(|(tool, directory)| relevance::path(&inputs[*tool], directory))
        .collect();
    hints.extend(relevance::globs(&inputs["helm"], &["values"]));
    hints
}

#[cfg(test)]
mod tests {
    use super::*;
    use projections_extractor_sdk::{Output, testing};
    use serde_json::json;
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    #[test]
    fn values_globs_are_relevance_globs() {
        let hints = relevance(&json!({"helm": {"chart": "charts/app", "values": ["envs/*-values.yaml"]}}));
        assert!(hints.contains(&"envs/*-values.yaml".to_owned()), "{hints:?}");
    }

    #[test]
    fn a_values_glob_names_its_files_in_byte_order() {
        let root = Scratch::temporary("values-order").unwrap();
        let definition = json!({"id": "p", "extractor": "kubernetes-resources", "inputs": {}});
        let cx = testing::context(&root.0, definition).with_files(vec!["ci/b-values.yaml".into(), "ci/a-values.yaml".into()]);
        assert_eq!(
            values_files(&cx, "ci/*-values.yaml").unwrap(),
            ["ci/a-values.yaml", "ci/b-values.yaml"]
        );
    }

    #[test]
    fn helm_runs_with_empty_homes_of_its_own_that_are_removed_after_it() {
        let root = Scratch::temporary("rendering-test").unwrap();
        std::fs::create_dir(root.0.join("chart")).unwrap();
        std::fs::write(root.0.join("chart/Chart.yaml"), "name: chart\n").unwrap();
        let seen = Arc::new(Mutex::new(Vec::<Vec<PathBuf>>::new()));
        let recorded = seen.clone();
        let inputs = json!({"helm": {"chart": "chart"}});
        let execution = json!({"environment": ["HELM_REPOSITORY_CONFIG", "helm_plugins"]});
        let definition = json!({"id": "p", "extractor": "kubernetes-resources", "inputs": inputs, "execution": execution});
        let cx = testing::trusted(&root.0, definition)
            .with_files(vec!["chart/Chart.yaml".into()])
            // A variable the definition grants is still the run's own, not the user's.
            .with_environment(BTreeMap::from([
                ("HELM_REPOSITORY_CONFIG".into(), "the-users-own/repositories.yaml".into()),
                ("helm_plugins".into(), "the-users-own/plugins".into()),
            ]))
            .with_tools(move |call| {
                let homes: Vec<PathBuf> = HELM_HOMES.iter().map(|(home, _)| PathBuf::from(&call.environment[*home])).collect();
                for (home, (_, is_directory)) in homes.iter().zip(HELM_HOMES) {
                    let empty = if *is_directory {
                        home.is_dir() && std::fs::read_dir(home).unwrap().next().is_none()
                    } else {
                        !home.exists() && home.parent().is_some_and(|parent| parent.is_dir())
                    };
                    assert!(empty, "{}", home.display());
                    assert!(!home.starts_with(call.cwd), "outside the examined revision");
                }
                let own = |name: &String| HELM_HOMES.iter().any(|(home, _)| home.eq_ignore_ascii_case(name));
                assert_eq!(
                    call.environment.keys().filter(|name| own(name)).count(),
                    HELM_HOMES.len(),
                    "one of each"
                );
                recorded.lock().unwrap().push(homes);
                Ok(Output {
                    stdout: String::new(),
                    stderr: String::new(),
                })
            });
        let rendered = helm_template(&cx, &inputs).unwrap().unwrap();
        rendered.again(&cx).unwrap();
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert_ne!(seen[0], seen[1], "each run has its own");
        assert!(seen.iter().flatten().all(|home| !home.exists()));
    }

    /// A revision with an umbrella chart lacking a dependency from a registry, run in `mode` with the network, whose
    /// tools' runs `with_tools` records.
    /// Each tool's run: its arguments and where it ran.
    type Calls = Arc<Mutex<Vec<(Vec<String>, PathBuf)>>>;

    fn umbrella(mode: &str, helm: Value) -> (Scratch, Context, Calls) {
        let root = Scratch::temporary("rendering-test").unwrap();
        let chart = "apiVersion: v2\nname: stack\ndependencies:\n  - {name: metrics, version: 6.4.1, repository: \"oci://registry.example/charts\"}\n";
        let lock = "dependencies:\n  - {name: metrics, version: 6.4.1, repository: \"oci://registry.example/charts\"}\n";
        std::fs::create_dir_all(root.0.join("stack")).unwrap();
        std::fs::write(root.0.join("stack/Chart.yaml"), chart).unwrap();
        std::fs::write(root.0.join("stack/Chart.lock"), lock).unwrap();
        let definition = json!({"id": "p", "extractor": "kubernetes-resources", "inputs": {"helm": helm}});
        let mut request = testing::request(&root.0, definition, true);
        request["repository"]["mode"] = json!(mode);
        request["capabilities"]["network"] = json!(true);
        let calls = Arc::new(Mutex::new(vec![]));
        let recorded = calls.clone();
        let cx = Context::new("kubernetes-resources", request)
            .unwrap()
            .with_environment(Default::default())
            .with_files(vec!["stack/Chart.lock".into(), "stack/Chart.yaml".into()])
            .with_tools(move |call| {
                recorded.lock().unwrap().push((call.argv.to_vec(), call.cwd.to_path_buf()));
                if call.argv[0] == "git" {
                    anyhow::bail!("git check-ignore exited with exit code 1");
                }
                Ok(Output {
                    stdout: String::new(),
                    stderr: String::new(),
                })
            });
        (root, cx, calls)
    }

    #[test]
    fn a_helm_path_in_the_repository_runs_from_it_when_the_chart_renders_in_a_copy() {
        let (root, cx, calls) = umbrella("in-place", json!({"chart": "stack", "helmPath": "tools/helm"}));
        helm_template(&cx, &cx.definition()["inputs"].clone()).unwrap().unwrap();
        let calls = calls.lock().unwrap();
        let installed = projections_extractor_sdk::canonical(&root.0).unwrap().join("tools/helm");
        assert_eq!(calls[0].0[0], "git");
        for (argv, cwd) in &calls[1..] {
            assert_ne!(*cwd, projections_extractor_sdk::canonical(&root.0).unwrap(), "it runs in a copy");
            assert_eq!(PathBuf::from(&argv[0]), installed, "{argv:?}");
        }
    }

    #[test]
    fn a_chart_beside_a_kustomization_never_fetches_its_dependencies() {
        let (_root, cx, calls) = umbrella("materialized", json!({"chart": "stack"}));
        let chart = Chart {
            chart: "stack",
            helm_path: None,
            release_name: None,
            namespace: None,
            values: &[],
        };
        let failed = render_chart_without_fetching(&cx, &chart).err().unwrap();
        let summary = projections_extractor_sdk::Failed::summarized(&failed, projections_extractor_sdk::Summaries::Sdk).summary;
        assert!(summary.contains("not beside a kustomization"), "{summary}");
        assert!(calls.lock().unwrap().is_empty());
    }
}
