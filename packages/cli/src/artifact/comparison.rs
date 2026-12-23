//! Comparing extractions with the default or a custom comparator, and
//! validating comparison documents.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

use super::attribution::{attribution, check_saved_attribution, ordered_notices};
use super::builtin::{builtin_comparator, definition_builtin};
use super::missing::missing_input_notices;
use super::{byte_sha256, extraction::sha256_digest, fields, validate_extraction};
use projections_engine::Pairing;

/// A comparator that failed as it ran, in the runtime's words: `Comparator {comparator} failed ({code}): {message}`.
/// Its `code` is the runtime's, which names the kind of failure apart from the details of this run, such as the
/// memory limit an input's size gave it.
#[derive(Debug)]
pub struct ComparatorFailed {
    /// The comparator, as the message names it: its file, or `Default comparator`.
    pub comparator: String,
    /// The runtime's error code (`memory-limit`, `out-of-fuel`, `comparator-error`, ...).
    pub code: &'static str,
    /// What the runtime said.
    pub message: String,
}

impl ComparatorFailed {
    fn new(comparator: String, error: &projections_comparator_runtime::ComparatorError) -> Self {
        Self {
            comparator,
            code: error.code(),
            message: error.to_string(),
        }
    }

    /// Whether it ran out of something the runtime bounds (memory, fuel, output), which says nothing about the two
    /// extractions but their size.
    pub fn out_of_bounds(&self) -> bool {
        OUT_OF_BOUNDS.contains(&self.code)
    }
}

/// The runtime's codes for a comparator that ran out of something it bounds.
const OUT_OF_BOUNDS: [&str; 5] = ["memory-limit", "out-of-fuel", "table-limit", "input-too-large", "output-too-large"];

impl std::fmt::Display for ComparatorFailed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} failed ({}): {}", self.comparator, self.code, self.message)
    }
}

impl std::error::Error for ComparatorFailed {}

/// The default comparator module embedded in this executable, loaded once. It
/// runs in the comparator runtime, sandboxed with the same limits as rules.
fn default_module() -> Result<&'static projections_comparator_runtime::ComparatorModule> {
    static MODULE: std::sync::OnceLock<Result<projections_comparator_runtime::ComparatorModule, String>> = std::sync::OnceLock::new();
    MODULE
        .get_or_init(|| {
            let bytes = crate::assets::default_comparator_module().ok_or_else(|| {
                "The default comparator module is not embedded in this build; build it first with npm run tools -- build packages/engine/js"
                    .to_owned()
            })?;
            projections_comparator_runtime::ComparatorModule::load(bytes)
                .map_err(|error| format!("The embedded default comparator module is invalid ({}): {error}", error.code()))
        })
        .as_ref()
        .map_err(|message| anyhow::anyhow!("{message}"))
}

/// The default comparator's identity: its module digest. Viewers rerun the same
/// module to verify a comparison.
pub fn default_comparator() -> Result<Value> {
    Ok(json!({"id": DEFAULT_COMPARATOR, "digest": default_module()?.digest()}))
}

/// The comparator ID recorded for the default comparator.
pub const DEFAULT_COMPARATOR: &str = "default";

/// The custom comparator a definition names, if any: its comparator file's
/// path, from either form (`"comparator": "<path>"` or `{"file": "<path>"}`).
/// A built-in comparator's ID is not a path ([`comparator_rules`] covers both).
pub fn custom_comparator(definition: &Value) -> Option<&str> {
    let comparator = &definition["comparator"];
    comparator
        .as_str()
        .filter(|id| builtin_comparator(id).is_none())
        .or_else(|| comparator["file"].as_str())
}

/// The comparator file the rules interpreter runs for a definition: a custom
/// comparator's (its path, with `rules`, the file read from the definition's
/// revision) or a built-in comparator's (its ID, with the file this executable
/// embeds); `None` for the default comparator. The ID is what the comparison records.
pub fn comparator_rules<'a>(definition: &'a Value, rules: Option<&'a [u8]>) -> Option<(&'a str, Option<&'a [u8]>)> {
    if let Some(builtin) = definition_builtin(definition) {
        return Some((builtin.id, Some(rules.unwrap_or(builtin.rules))));
    }
    custom_comparator(definition).map(|path| (path, rules))
}

/// The rules comparator module embedded in this executable, compiled once.
pub fn rules_interpreter() -> Result<projections_comparator_runtime::ComparatorModule> {
    use projections_comparator_runtime::ComparatorModule;
    static INTERPRETER: std::sync::OnceLock<std::result::Result<ComparatorModule, String>> = std::sync::OnceLock::new();
    INTERPRETER
        .get_or_init(|| {
            let bytes = crate::assets::rules_comparator_module().ok_or_else(|| {
                "The rules comparator module is not embedded in this build; build it first with npm run tools -- build packages/comparators/runtime/js"
                    .to_owned()
            })?;
            ComparatorModule::load(bytes).map_err(|error| format!("The embedded rules comparator module is invalid: {error}"))
        })
        .clone()
        .map_err(|error| anyhow::anyhow!(error))
}

/// Loads a custom comparator: a comparator file, run by the embedded rules
/// interpreter module. Each comparator file is checked once per content and cached.
pub fn load_comparator(path: &str, bytes: &[u8]) -> Result<projections_comparator_runtime::ComparatorModule> {
    use projections_comparator_runtime::ComparatorModule;
    type Checked = std::collections::HashMap<String, ComparatorModule>;
    static CHECKED: std::sync::Mutex<Option<Checked>> = std::sync::Mutex::new(None);
    let key = byte_sha256(bytes);
    if let Some(checked) = CHECKED.lock().ok().and_then(|cache| cache.as_ref()?.get(&key).cloned()) {
        return Ok(checked);
    }
    let checked = ComparatorModule::rules(&rules_interpreter()?, bytes)
        .map_err(|error| anyhow::anyhow!("Comparator file {path} is invalid ({}): {error}", error.code()))?;
    if let Ok(mut cache) = CHECKED.lock() {
        let cache = cache.get_or_insert_with(Checked::new);
        // A long-running Inspector sees each edit of a comparator file; keep the cache bounded.
        if cache.len() >= 64 {
            cache.clear();
        }
        cache.insert(key, checked.clone());
    }
    Ok(checked)
}

/// The comparison the default comparator module produces with `options`, run
/// in the comparator runtime and validated by the Engine. The default
/// comparator produces the baseline, so it gets an empty one.
pub fn default_comparison(before: &Value, after: &Value, options: &Value) -> Result<Value> {
    use projections_comparator_runtime::Limits;
    let input = json!({"protocolVersion": 0, "before": before, "after": after,
        "baseline": {}, "options": options});
    let comparison = default_module()?
        .compare_scaled(&input, &Limits::default())
        .map_err(|error| ComparatorFailed::new("Default comparator".to_owned(), &error))?;
    projections_engine::validate_comparison(before, after, &comparison).map_err(|failure| {
        anyhow::anyhow!(
            "Default comparator produced an invalid comparison: {}",
            failure.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
        )
    })
}

/// Checks default comparator options the way the module does: by running it on
/// two empty extractions, which rejects invalid options before comparing anything.
pub fn default_comparator_options(options: &Value) -> Result<()> {
    let empty = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": [], "relationships": []});
    default_comparison(&empty, &empty, options)
        .map(|_| ())
        .context("comparator.options are invalid for the default comparator")
}

/// Runs a custom comparator, a comparator file, on two normalized extractions and
/// validates its result with the Engine. Any failure is explicit; the baseline
/// is never substituted for failed rules.
pub fn run_custom_comparator(path: &str, rules: &[u8], before: &Value, after: &Value, options: &Value) -> Result<(Value, Value)> {
    run_comparator_file(path, path, rules, before, after, options)
}

/// [`run_custom_comparator`] for the definition's comparator `path` with the
/// rules read from `file`, which its diagnostics name.
fn run_comparator_file(path: &str, file: &str, rules: &[u8], before: &Value, after: &Value, options: &Value) -> Result<(Value, Value)> {
    use projections_comparator_runtime::Limits;
    let loaded = load_comparator(file, rules)?;
    // The rules interpreter computes the default baseline itself, natively.
    let input = json!({"protocolVersion": 0, "before": before, "after": after,
        "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": options});
    let comparison = loaded
        .compare_scaled(&input, &Limits::rules())
        .map_err(|error| ComparatorFailed::new(format!("Comparator {file}"), &error))?;
    let comparison = projections_engine::validate_comparison(before, after, &comparison).map_err(|failure| {
        anyhow::anyhow!(
            "Comparator {file} produced an invalid comparison: {}",
            failure.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
        )
    })?;
    Ok((comparison, json!({"id": path, "digest": loaded.digest()})))
}

/// [`run_custom_comparator`] with rule coverage: the validated comparison,
/// or why there is none, and the `projections.rules-coverage` report of what
/// the rules ran, which a failed comparison has too.
pub fn run_custom_comparator_with_coverage(
    path: &str,
    rules: &[u8],
    before: &Value,
    after: &Value,
    options: &Value,
) -> (Result<Value>, Option<Value>) {
    use projections_comparator_runtime::Limits;
    let loaded = match load_comparator(path, rules) {
        Ok(loaded) => loaded,
        Err(error) => return (Err(error), None),
    };
    let input = json!({"protocolVersion": 0, "before": before, "after": after,
        "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": options});
    let (comparison, coverage) = loaded.compare_with_coverage(&input, &Limits::rules());
    let comparison = comparison
        .map_err(|error| anyhow::anyhow!("Comparator {path} failed ({}): {error}", error.code()))
        .and_then(|comparison| {
            projections_engine::validate_comparison(before, after, &comparison).map_err(|failure| {
                anyhow::anyhow!(
                    "Comparator {path} produced an invalid comparison: {}",
                    failure.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
                )
            })
        });
    (comparison, coverage)
}

/// Explains why two extractions can't be compared, or `None` when they can:
/// the engine pairs them ([`projections_engine::pairing`]), and they must share
/// one domain schema.
pub fn pairing_mismatch(before: &Value, after: &Value) -> Option<String> {
    let (old, new) = (&before["provenance"], &after["provenance"]);
    let differ = |why: String| {
        Some(format!(
            "Compared extractions come from different projection definitions ({} and {}): {why}. Extract both revisions with one definition",
            old["definitionDigest"], new["definitionDigest"],
        ))
    };
    match projections_engine::pairing(before, after) {
        Err(failure) => return Some(format!("Compared extractions can't be paired: {}", failure[0])),
        Ok(Pairing::Same) => {}
        Ok(Pairing::Projection) => {
            return Some(format!(
                "Compared extractions come from different projections ({} and {})",
                before["projection"]["id"], after["projection"]["id"]
            ));
        }
        Ok(Pairing::Definition(differing)) => {
            return differ(format!("the projection definition itself differs ({})", differing.join(", ")));
        }
        Ok(Pairing::Components) => return differ("the declared sources of the definition's extractor or comparator differ".into()),
    }
    if before["extraction"]["schema"] != after["extraction"]["schema"] {
        return Some("Compared extractions must share one domain schema".into());
    }
    None
}

/// Compares two saved extractions of one projection definition with its
/// default comparator.
pub fn compare_extractions(before: &Value, after: &Value) -> Result<Value> {
    compare_extractions_with(before, after, None)
}

/// Compares two saved extractions of one projection definition with its
/// comparator. A custom comparator's comparator file must be supplied; it comes
/// from the definition's revision.
pub fn compare_extractions_with(before: &Value, after: &Value, rules: Option<&[u8]>) -> Result<Value> {
    compare_extractions_from(before, after, rules, None)
}

/// [`compare_extractions_with`], the custom comparator's rules read from
/// `file` (`--comparator FILE`), which its diagnostics name, rather than from
/// the definition's comparator path. A comparator file supplied for a
/// definition with the default comparator applies in its place, recorded by its
/// file name, and the comparison's first notice says so ([`override_notice`]).
pub fn compare_extractions_from(before: &Value, after: &Value, rules: Option<&[u8]>, file: Option<&str>) -> Result<Value> {
    let before = validate_extraction(before)?;
    let after = validate_extraction(after)?;
    if let Some(mismatch) = pairing_mismatch(&before, &after) {
        bail!("{mismatch}");
    }
    let definition = &before["provenance"]["definition"];
    let options = definition["comparator"].get("options").cloned().unwrap_or_else(|| json!({}));
    let (comparison, comparator) = match comparator_rules(definition, rules) {
        Some((path, rules)) => {
            let rules = rules.with_context(|| {
                format!(
                    "Projection {} uses the custom comparator {path}; supply that file from the definition's revision (--comparator FILE)",
                    before["projection"]["id"]
                )
            })?;
            run_comparator_file(
                path,
                file.unwrap_or(path),
                rules,
                &before["extraction"],
                &after["extraction"],
                &options,
            )?
        }
        None => match rules {
            Some(rules) => {
                let name = overriding_name(file.unwrap_or(SUPPLIED_COMPARATOR));
                ensure!(
                    projections_comparator_runtime::is_comparator_file(name),
                    "Projection {} uses the default comparator, and {name} isn't named as a comparator file is (comparator.yaml, or a name ending in .comparator.yaml or .comparator.yml) to apply in its place",
                    before["projection"]["id"]
                );
                run_comparator_file(
                    name,
                    file.unwrap_or(name),
                    rules,
                    &before["extraction"],
                    &after["extraction"],
                    &options,
                )?
            }
            None => (
                default_comparison(&before["extraction"], &after["extraction"], &options)?,
                default_comparator()?,
            ),
        },
    };
    let mut notices = missing_input_notices(&before, &after);
    if overrides(definition, &comparator["id"]) {
        notices.insert(0, override_notice(text_of(&comparator["id"])));
    }
    let mut document = json!({
        "format": "projections.comparison", "version": 0,
        "before": before, "after": after, "comparison": comparison,
        "comparator": comparator,
    });
    set_attribution(&mut document);
    set_notices(&mut document, &notices);
    Ok(document)
}

/// What a supplied comparator file is called when no path names it.
const SUPPLIED_COMPARATOR: &str = "comparator.yaml";

/// A comparator file applied over a definition's default comparator, as a
/// comparison records it: its file name alone, since a saved document holds no
/// path of the machine that made it.
fn overriding_name(file: &str) -> &str {
    std::path::Path::new(file)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(file)
}

/// Whether comparator `id` is a comparator file applied in place of
/// `definition`'s default comparator (`compare --comparator` for a definition
/// that names none), rather than the comparator the definition names: a
/// comparator file's name, never another comparator's ID.
fn overrides(definition: &Value, id: &Value) -> bool {
    custom_comparator(definition).is_none()
        && definition_builtin(definition).is_none()
        && id.as_str().is_some_and(projections_comparator_runtime::is_comparator_file)
}

/// The notice a comparison by a comparator file its definition doesn't name
/// leads with, when `document` is one.
pub fn override_notice_of(document: &Value) -> Option<String> {
    let id = &document["comparator"]["id"];
    overrides(&document["before"]["provenance"]["definition"], id).then(|| override_notice(text_of(id)))
}

/// The notice a comparison by a comparator file its definition doesn't name
/// leads with.
fn override_notice(name: &str) -> String {
    format!(
        "Compared with the comparator file `{name}` in place of the definition's default comparator: the definition names no comparator file."
    )
}

fn text_of(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

/// Records on a comparison document whether what produced its extractions
/// differs besides the code ([`attribution`]), derived from its sides' provenance.
fn set_attribution(document: &mut Value) {
    match attribution(&document["before"], &document["after"]) {
        Some(attribution) => document["attribution"] = attribution,
        None => {
            if let Some(object) = document.as_object_mut() {
                object.remove("attribution");
            }
        }
    }
}

/// A comparison document's notices.
pub fn notices(document: &Value) -> Vec<String> {
    document["notices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn json_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len() && left.iter().zip(right).all(|(left, right)| json_equal(left, right))
        }
        (Value::Object(left), Value::Object(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .all(|(key, left)| right.get(key).is_some_and(|right| json_equal(left, right)))
        }
        _ => left == right,
    }
}

/// The summary line of a comparison that adds or removes what its projection
/// describes, in the words hosts lead their summary bar with: `Added in this
/// change: 7 items.` (the side that has it, counted once rather than as that
/// many added changes), `Removed in this change: 7 items.`, or `Not in either
/// revision.`. None while it is present on both sides or a side's presence is
/// unknown ([`projections_engine::presence_change`]: reported presence, or the
/// legacy inference for an extraction that omits it).
pub fn presence_summary(document: &Value) -> Option<String> {
    use projections_engine::Transition;
    let (before, after) = (&document["before"], &document["after"]);
    let change = projections_engine::presence_change(&before["extraction"], &after["extraction"])
        .ok()?
        .change;
    let size = |side: &Value| {
        let items = ["entities", "relationships"]
            .iter()
            .map(|collection| side["extraction"][collection].as_array().map_or(0, Vec::len))
            .sum::<usize>();
        format!("{items} item{}", if items == 1 { "" } else { "s" })
    };
    match change {
        Transition::Added => Some(format!("Added in this change: {}.", size(after))),
        Transition::Removed => Some(format!("Removed in this change: {}.", size(before))),
        Transition::Absent => Some("Not in either revision.".to_owned()),
        Transition::Present | Transition::Unknown => None,
    }
}

/// At most this many notices accompany a comparison.
pub const MAX_NOTICES: usize = 20;
/// The most characters one notice of a comparison holds.
pub const MAX_NOTICE_CHARS: usize = 4096;

/// Records how the compared revisions define the projection differently on a
/// comparison document. Notices are informational; an empty list is omitted.
/// Its attribution notices ([`document_attribution_notices`]) are always among
/// them, wherever `notices` put them or whether it had them
/// ([`ordered_notices`]): the lead first, since it qualifies every change, and
/// the note last. Past [`MAX_NOTICES`], the others are cut from the end.
pub fn set_notices(document: &mut Value, notices: &[String]) {
    let notices = ordered_notices(document, notices, MAX_NOTICES);
    if notices.is_empty() {
        if let Some(object) = document.as_object_mut() {
            object.remove("notices");
        }
    } else {
        document["notices"] = json!(notices);
    }
}

/// A saved comparison's optional notices: at most `MAX_NOTICES` nonempty strings.
fn comparison_notices(value: &Value) -> Result<Vec<String>> {
    let Some(notices) = value.get("notices") else {
        return Ok(Vec::new());
    };
    let notices = notices.as_array().context("Comparison notices must be an array")?;
    ensure!(notices.len() <= MAX_NOTICES, "Comparison has more than {MAX_NOTICES} notices");
    notices
        .iter()
        .map(|notice| {
            let notice = notice
                .as_str()
                .filter(|text| !text.trim().is_empty() && text.chars().count() <= MAX_NOTICE_CHARS)
                .with_context(|| format!("Comparison notices must be nonempty strings of at most {MAX_NOTICE_CHARS} characters"))?;
            Ok(notice.to_owned())
        })
        .collect()
}

/// A saved comparison whose comparator can't be rerun here, as saved: its extractions validated and paired, and its
/// changes checked against them by the Engine.
fn as_saved(value: &Value, notices: Vec<String>) -> Result<Value> {
    let before = validate_extraction(&value["before"])?;
    let after = validate_extraction(&value["after"])?;
    if let Some(mismatch) = pairing_mismatch(&before, &after) {
        bail!("{mismatch}");
    }
    sha256_digest(&value["comparator"]["digest"], "comparator.digest")?;
    let comparison =
        projections_engine::validate_comparison(&before["extraction"], &after["extraction"], &value["comparison"]).map_err(|failure| {
            anyhow::anyhow!(
                "Comparison is inconsistent with its extractions: {}",
                failure.iter().map(ToString::to_string).collect::<Vec<_>>().join("; ")
            )
        })?;
    let mut validated = json!({
        "format": "projections.comparison", "version": 0,
        "before": before, "after": after, "comparison": comparison,
        "comparator": value["comparator"],
    });
    set_attribution(&mut validated);
    set_notices(&mut validated, &notices);
    Ok(validated)
}

/// Validates a saved comparison by rerunning its comparator, never trusting its claims.
pub fn validate_comparison(value: &Value) -> Result<Value> {
    validate_comparison_with(value, None)
}

/// Validates a saved comparison. The default comparator, and a custom
/// comparator whose comparator file is supplied, are rerun and must reproduce it.
/// Without the rules, a custom comparison is still checked by the Engine
/// against both extractions, so it can't hide or invent changes, but its order
/// and summaries can't be reproduced. Notices are informational and kept as
/// they are; its `attribution` is derived again from its extractions, never
/// taken as saved, and its notices follow it.
pub fn validate_comparison_with(value: &Value, rules: Option<&[u8]>) -> Result<Value> {
    checked_comparison(value, rules).map(|(comparison, _)| comparison)
}

/// A saved comparison validated as [`validate_comparison_with`] does, and whether its comparator was rerun and
/// reproduced it (`false` when it was checked against its extractions as saved: a custom comparator without its
/// file, or another version's default or built-in comparator, whose notice says so).
pub fn checked_comparison(value: &Value, rules: Option<&[u8]>) -> Result<(Value, bool)> {
    fields(
        value,
        &[
            "format",
            "version",
            "before",
            "after",
            "comparison",
            "comparator",
            "attribution",
            "notices",
        ],
        "Comparison",
    )?;
    ensure!(
        value["format"] == "projections.comparison" && value["version"].as_f64() == Some(0.0),
        "Unsupported comparison format/version"
    );
    fields(&value["comparator"], &["id", "digest"], "comparator")?;
    if let Some(attribution) = value.get("attribution") {
        check_saved_attribution(attribution)?;
    }
    let notices = comparison_notices(value)?;
    let custom = custom_comparator(&value["before"]["provenance"]["definition"]);
    if let (Some(path), None) = (custom, rules) {
        ensure!(
            value["comparator"]["id"] == path,
            "Comparison names comparator {} but its definition uses {path}",
            value["comparator"]["id"]
        );
        return Ok((as_saved(value, notices)?, false));
    }
    // A comparator file applied over the definition's default comparator: rerun when it is supplied again, else
    // checked against its extractions as a custom comparator's is.
    let overridden = overrides(&value["before"]["provenance"]["definition"], &value["comparator"]["id"]);
    if overridden && rules.is_none() {
        return Ok((as_saved(value, notices)?, false));
    }
    let file = value["comparator"]["id"].as_str().filter(|_| overridden);
    let mut comparison = compare_extractions_from(&value["before"], &value["after"], rules, file)?;
    // Another version's default or built-in comparator (a document saved by another CLI) can't be reproduced, but it
    // is checked against its extractions as a custom comparator's is: it can't hide or invent changes.
    let id = &value["comparator"]["id"];
    let embedded = definition_builtin(&value["before"]["provenance"]["definition"]).map_or(DEFAULT_COMPARATOR, |builtin| builtin.id);
    if rules.is_none() && *id == embedded && value["comparator"] != comparison["comparator"] {
        // First of the saved notices, so it survives their limit ([`MAX_NOTICES`]): it says why this wasn't reproduced.
        let mut notices = notices;
        notices.insert(
            0,
            format!(
            "Another version of the {} comparator ({}) compared these extractions: this is the comparison as saved, checked against them. Compare them again to apply this version's.",
            id.as_str().unwrap_or_default(),
            value["comparator"]["digest"].as_str().unwrap_or_default()
            ),
        );
        return Ok((as_saved(value, notices)?, false));
    }
    ensure!(
        value["comparator"] == comparison["comparator"],
        "Comparison was produced by a different comparator ({}); compare the extractions again",
        value["comparator"]
    );
    ensure!(
        json_equal(&value["comparison"], &comparison["comparison"]),
        "Comparison does not match the comparator result"
    );
    set_notices(&mut comparison, &notices);
    Ok((comparison, true))
}
