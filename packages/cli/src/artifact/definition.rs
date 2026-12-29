//! Projection definitions: validation, defaults and the files they name.

use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

use super::tokens;
use super::{
    FieldError,
    builtin::{builtin_alternative, normalized_builtin},
    default_comparator_options, fields, identifier, object, parse,
    presentation::presentation_defaults,
    project_glob_fields, text,
    values::{repository_path, reproducibility, safe_positive_integer, strings},
};

/// Where custom comparators are documented, for messages about the forms they replaced.
pub const COMPARATOR_DOCS: &str = concat!(crate::docs_base!(), "docs/guides/comparators.md");

/// Where composing a built-in's stages is documented, for the message about `extractor.upstream`, which it replaced.
pub const STAGE_COMPOSITION_DOCS: &str = concat!(
    crate::docs_base!(),
    "docs/guides/write-an-extractor.md#7-add-your-own-stages-on-top"
);

/// A comparator file's path: relative to the project, named `comparator.yaml`
/// or ending in `.comparator.yaml` (or `.yml`).
fn comparator_file<'a>(value: &'a Value, label: &str) -> Result<&'a str> {
    let path = repository_path(value, label)?;
    if !projections_comparator_runtime::is_comparator_file(path) {
        return Err(FieldError {
            pointer: format!("/{}", label.replace('.', "/")),
            message: format!(
                "{label} must name {}a comparator file: `comparator.yaml` in the projection's folder, or a name ending in `.comparator.yaml` or `.comparator.yml` (for example `{}`). See {COMPARATOR_DOCS}",
                builtin_alternative(label),
                suggested_comparator_file(path)
            ),
        }
        .into());
    }
    Ok(path)
}

/// The comparator file name a wrongly named path most likely means.
fn suggested_comparator_file(path: &str) -> String {
    let stem = [".rules.yaml", ".rules.yml", ".yaml", ".yml", ".json"]
        .iter()
        .find_map(|suffix| path.strip_suffix(suffix))
        .unwrap_or(path);
    format!("{stem}.comparator.yaml")
}

pub(super) fn sources(value: &Value, normalized: &mut Value, label: &str) -> Result<()> {
    if let Some(paths) = value.get("sources") {
        let paths = strings(paths, &format!("{label}.sources"))?;
        let paths = paths.as_array().unwrap();
        ensure!(paths.len() <= 256, "{label}.sources allows at most 256 paths");
        for (index, path) in paths.iter().enumerate() {
            repository_path(path, &format!("{label}.sources[{index}]"))?;
        }
        normalized["sources"] = json!(paths);
    }
    Ok(())
}

/// Every repository path whose content belongs to the definition's components
/// (declared relative to its project; see [`crate::project::check`]).
/// A custom comparator's comparator file always belongs to it, declared or not.
pub fn definition_sources(definition: &Value) -> Vec<String> {
    component_sources(definition, &["extractor", "comparator", "renderer"])
}

/// The [`definition_sources`] of the components that produce extractions and
/// comparisons, the extractor and the comparator: what the definition digest
/// covers, so it identifies exactly what explains a comparison. A renderer
/// only draws them, so editing its sources never makes extractions incomparable.
pub fn extraction_sources(definition: &Value) -> Vec<String> {
    component_sources(definition, &["extractor", "comparator"])
}

fn component_sources(definition: &Value, components: &[&str]) -> Vec<String> {
    let mut paths: Vec<String> = components
        .iter()
        .filter_map(|component| definition[component]["sources"].as_array())
        .flatten()
        .chain(definition["comparator"].get("file"))
        .chain(super::scripted::script_source(definition, components))
        .filter_map(|path| crate::project::resolve(path.as_str()?).ok())
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

/// Validates a definition and returns its normalized form. `$schema`, which names the definition schema for editors, is
/// accepted and left out of the normalized form, so it never reaches the definition digest.
pub fn validate_definition(value: &Value) -> Result<Value> {
    fields(
        value,
        &[
            "$schema",
            "id",
            "title",
            "description",
            "extractor",
            "comparator",
            "renderer",
            "inputs",
            "correspondence",
            "execution",
            "relevance",
            "configuration",
            "tokens",
            "presentation",
        ],
        "Projection definition",
    )?;
    let id = identifier(&value["id"], "projection.id")?;
    let renderer = normalized_renderer(value)?;
    let extractor = super::scripted::normalized_or(value, normalized_extractor)?;
    let mut result = json!({"id": id, "renderer": renderer, "extractor": extractor});
    for key in ["title", "description"] {
        if let Some(value) = value.get(key) {
            result[key] = json!(text(value, key)?);
        }
    }
    if let Some(comparator) = value.get("comparator") {
        result["comparator"] = normalized_comparator(comparator)?;
    }
    if let Some(inputs) = value.get("inputs") {
        let inputs = parse(&serde_json::to_string(inputs)?)?;
        object(&inputs, "inputs")?;
        if let Some(id) = crate::extractors::builtin(&result) {
            super::builtin_inputs::check(id, &inputs, "")?;
        }
        result["inputs"] = inputs;
    }
    if let Some(correspondence) = value.get("correspondence") {
        result["correspondence"] = normalized_correspondence(correspondence)?;
    }
    if let Some(execution) = value.get("execution") {
        result["execution"] = normalized_execution(execution)?;
    }
    project_glob_fields(value, &mut result)?;
    tokens::normalize(value, &mut result)?;
    if let Some(presentation) = value.get("presentation") {
        result["presentation"] = presentation_defaults(presentation)?;
    }
    Ok(result)
}

/// A definition's `renderer`: a built-in renderer's name, a custom renderer's package (`source`), or its built bundle.
fn normalized_renderer(value: &Value) -> Result<Value> {
    let renderer = &value["renderer"];
    if renderer.is_string() {
        return Ok(json!(identifier(renderer, "projection.renderer")?));
    }
    let key = ["source", "bundle"]
        .into_iter()
        .find(|key| renderer.get(key).is_some())
        .unwrap_or("bundle");
    fields(renderer, &[key, "sources"], "renderer")?;
    let mut normalized = json!({key: repository_path(&renderer[key], &format!("renderer.{key}"))?});
    sources(renderer, &mut normalized, "renderer")?;
    Ok(normalized)
}

/// A definition's `extractor`: a built-in extractor's ID, or a command. One composed by a Starlark script is
/// [`super::scripted::normalized`]'s.
fn normalized_extractor(value: &Value) -> Result<Value> {
    Ok(if value["extractor"].is_string() {
        json!(text(&value["extractor"], "extractor")?)
    } else {
        if value["extractor"].get("upstream").is_some() {
            return Err(FieldError {
                pointer: "/extractor/upstream".to_owned(),
                message: format!(
                    "`extractor.upstream` was removed: an extractor no longer receives other extractions. Build on a built-in by composing its stages within your extractor instead. See {STAGE_COMPOSITION_DOCS}"
                ),
            }
            .into());
        }
        fields(&value["extractor"], &["command", "access", "linkFree", "sources"], "extractor")?;
        let command = value["extractor"]["command"]
            .as_array()
            .context("extractor.command must contain 1-256 executable argv elements")?;
        ensure!(
            !command.is_empty() && command.len() <= 256,
            "extractor.command must contain 1-256 executable argv elements"
        );
        for (index, argument) in command.iter().enumerate() {
            let argument = argument.as_str().context("Invalid executable argv")?;
            ensure!(
                !argument.contains('\0') && (index != 0 || !argument.is_empty()),
                "Invalid executable argv"
            );
        }
        let mut extractor = json!({"command": command});
        super::prepare_fields::copy_access(&value["extractor"], &mut extractor)?;
        super::prepare_fields::copy_link_free(&value["extractor"], &mut extractor)?;
        sources(&value["extractor"], &mut extractor, "extractor")?;
        extractor
    })
}

/// A definition's `comparator`: a built-in comparator's ID or an object with
/// `builtin` names a built-in comparator; any other string or an object with
/// `file` is a custom comparator; an object with neither is the default comparator.
fn normalized_comparator(comparator: &Value) -> Result<Value> {
    normalized_builtin(comparator)?.map_or_else(|| normalized_file_or_default(comparator), Ok)
}

/// A definition's `comparator` that names no built-in comparator: a comparator file, or the default comparator.
fn normalized_file_or_default(comparator: &Value) -> Result<Value> {
    Ok(if comparator.is_string() {
        json!({"file": comparator_file(comparator, "comparator")?})
    } else {
        object(comparator, "comparator")?;
        if comparator.get("module").is_some() {
            return Err(FieldError {
                pointer: "/comparator/module".to_owned(),
                message: format!(
                    "Module comparators were removed; name a comparator file instead: `\"comparator\": \"<path>.comparator.yaml\"`. See {COMPARATOR_DOCS}"
                ),
            }
            .into());
        }
        if comparator.get("rules").is_some() {
            return Err(FieldError {
                pointer: "/comparator/rules".to_owned(),
                message: format!(
                    "`comparator.rules` was renamed: name the file directly, `\"comparator\": \"<path>.comparator.yaml\"`, or `{{\"file\": \"<path>.comparator.yaml\", \"options\": {{...}}}}`; comparator files end in `.comparator.yaml`. See {COMPARATOR_DOCS}"
                ),
            }
            .into());
        }
        if let Some(file) = comparator.get("file") {
            fields(comparator, &["file", "sources", "options"], "comparator")?;
            let mut normalized = json!({"file": comparator_file(file, "comparator.file")?});
            sources(comparator, &mut normalized, "comparator")?;
            if let Some(options) = comparator.get("options") {
                let options = parse(&serde_json::to_string(options)?)?;
                object(&options, "comparator.options")?;
                normalized["options"] = options;
            }
            normalized
        } else {
            fields(comparator, &["options"], "comparator")?;
            match comparator.get("options") {
                Some(options) => {
                    default_comparator_options(options)?;
                    json!({"options": options})
                }
                None => json!({}),
            }
        }
    })
}

/// A definition's `correspondence`: aliases by entity ID.
fn normalized_correspondence(correspondence: &Value) -> Result<Value> {
    let mut normalized = Map::new();
    for (id, aliases) in object(correspondence, "correspondence")? {
        text(&json!(id), "correspondence ID")?;
        normalized.insert(id.clone(), strings(aliases, "correspondence aliases")?);
    }
    Ok(Value::Object(normalized))
}

/// A definition's `execution` settings.
fn normalized_execution(execution: &Value) -> Result<Value> {
    fields(
        execution,
        &[
            "timeoutMs",
            "environment",
            "network",
            "reproducibility",
            "determinism",
            "scope",
            "buildOutputs",
            "prepare",
            "maxOutputBytes",
            "maxEntities",
        ],
        "execution",
    )?;
    let mut normalized = json!({});
    if let Some(timeout) = execution.get("timeoutMs") {
        let timeout = safe_positive_integer(timeout, crate::runtime::MAX_TIMEOUT_MS as f64, "execution.timeoutMs")?;
        normalized["timeoutMs"] = json!(timeout as u64);
    }
    if let Some(environment) = execution.get("environment") {
        normalized["environment"] = strings(environment, "execution.environment")?;
        for name in normalized["environment"].as_array().unwrap() {
            let name = name.as_str().unwrap();
            ensure!(
                name.as_bytes()[0].is_ascii_alphabetic() || name.starts_with('_'),
                "Invalid environment allowlist name"
            );
            ensure!(
                name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'),
                "Invalid environment allowlist name"
            );
        }
    }
    let limits = [
        ("maxOutputBytes", crate::runtime::limits::MAX_OUTPUT_BYTES),
        ("maxEntities", crate::runtime::limits::MAX_ENTITIES),
    ];
    for (name, ceiling) in limits {
        if let Some(value) = execution.get(name) {
            let value = safe_positive_integer(value, ceiling as f64, &format!("execution.{name}"))?;
            normalized[name] = json!(value as u64);
        }
    }
    if let Some(network) = execution.get("network") {
        ensure!(network.is_boolean(), "execution.network must be boolean");
        normalized["network"] = network.clone();
    }
    if let Some(value) = execution.get("reproducibility") {
        normalized["reproducibility"] = json!(reproducibility(value, "execution.reproducibility")?);
    }
    if let Some(value) = execution.get("determinism") {
        ensure!(
            value.as_str().and_then(projections_extractor_sdk::Determinism::parse).is_some(),
            "execution.determinism must be pure, environmental or observed"
        );
        normalized["determinism"] = value.clone();
    }
    if let Some(value) = execution.get("scope") {
        normalized["scope"] = scope(value)?;
    }
    if let Some(value) = execution.get("buildOutputs") {
        normalized["buildOutputs"] = build_outputs(value)?;
    }
    super::prepare_fields::copy_prepare(execution, &mut normalized)?;
    Ok(normalized)
}

/// `execution.buildOutputs`: 1–50 distinct globs relative to the project, in
/// their declared order, naming files a build step produces. They stay inside
/// the project: no `.` or `..` segments.
pub fn build_outputs(value: &Value) -> Result<Value> {
    let globs = value.as_array().context("execution.buildOutputs must be an array of globs")?;
    ensure!((1..=50).contains(&globs.len()), "execution.buildOutputs lists 1-50 globs");
    let mut seen = std::collections::BTreeSet::new();
    for glob in globs {
        let glob = text(glob, "execution.buildOutputs[]")?;
        ensure!(
            glob.len() <= 1024
                && !glob.starts_with('/')
                && !glob.contains(['\\', '\0'])
                && glob.split('/').all(|part| !part.is_empty() && part != "." && part != ".."),
            "execution.buildOutputs holds globs relative to the project, inside it: {glob}"
        );
        globset::GlobBuilder::new(glob)
            .literal_separator(true)
            .build()
            .with_context(|| format!("execution.buildOutputs has an invalid glob {glob}"))?;
        ensure!(seen.insert(glob), "execution.buildOutputs lists {glob} twice");
    }
    Ok(value.clone())
}

/// A scope: 1–100 files, directories or globs relative to the project,
/// `/`-separated, normalized without a trailing slash, sorted and unique. `.` is
/// the project itself, and leading `..` segments widen it beyond a nested
/// project. A glob (`*` and `?` within a segment, `**` across them, `[…]` and
/// `{a,b}`) names what it matches in each revision
/// ([`crate::runtime::scope`]).
pub fn scope(value: &Value) -> Result<Value> {
    let paths = value.as_array().context("execution.scope must be an array of project paths")?;
    ensure!((1..=100).contains(&paths.len()), "execution.scope lists 1-100 paths");
    let mut normalized = std::collections::BTreeSet::new();
    for path in paths {
        let text = text(path, "execution.scope[]")?;
        let path = if text == "." || text == "./" {
            "."
        } else {
            text.trim_end_matches('/')
        };
        ensure!(
            !path.is_empty()
                && path.len() <= 1024
                && !path.starts_with('/')
                && crate::runtime::scope::valid(path)
                && (path == "." || super::values::project_relative(path)),
            "execution.scope paths are files, directories or valid globs relative to the project (`.` is the project; `../` leaves it): {path}"
        );
        normalized.insert(path.to_owned());
    }
    Ok(json!(normalized.into_iter().collect::<Vec<_>>()))
}
