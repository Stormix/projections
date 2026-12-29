//! Extraction documents: validation and provenance.

use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

use super::{
    FieldError, fields, identifier, object, text, validate_definition, validate_execution,
    values::{hex, reproducibility, strings},
};

/// The revision's path in a saved extraction, where its errors point.
const REVISION_POINTER: &str = "/provenance/revision";

/// A saved extraction's revision, checked by the engine's one rule
/// ([`projections_engine::revision`]) that every host applies too.
pub(super) fn revision(value: &Value) -> Result<Value> {
    projections_engine::validate_revision(value, REVISION_POINTER).map_err(|failure| {
        let diagnostic = &failure[0];
        FieldError {
            pointer: diagnostic.path.clone(),
            message: format!("provenance.revision: {}", diagnostic.message),
        }
        .into()
    })
}

pub(super) fn sha256_digest(value: &Value, label: &str) -> Result<String> {
    let digest = value.as_str().with_context(|| format!("{label} must be sha256:<lowercase hex>"))?;
    ensure!(
        digest.strip_prefix("sha256:").is_some_and(|hex_digest| hex(hex_digest, &[64])),
        "{label} must be sha256:<lowercase hex>"
    );
    Ok(digest.to_owned())
}

/// The extractor identity a definition records in provenance.
pub fn extractor_id(definition: &Value) -> &str {
    crate::extractors::builtin(definition).unwrap_or("executable")
}

/// Validates a saved extraction (`projections.extraction` version 0).
pub fn validate_extraction(value: &Value) -> Result<Value> {
    fields(
        value,
        &["format", "version", "projection", "extraction", "provenance", "digest"],
        "Extraction document",
    )?;
    ensure!(
        value["format"] == "projections.extraction" && value["version"].as_f64() == Some(0.0),
        "Unsupported extraction document format/version"
    );
    fields(&value["projection"], &["id", "title", "renderer"], "projection")?;
    let provenance = &value["provenance"];
    fields(
        provenance,
        &[
            "revision",
            "extractor",
            "definition",
            "definitionDigest",
            "reproducibility",
            "limitations",
            "toolchain",
            "execution",
            "configuration",
            "generated",
        ],
        "provenance",
    )?;
    fields(&provenance["extractor"], &["id", "version", "release"], "extractor")?;
    let definition = validate_definition(&provenance["definition"])?;
    let metadata = json!({
        "id": identifier(&value["projection"]["id"], "projection.id")?,
        "title": text(&value["projection"]["title"], "projection.title")?,
        "renderer": definition["renderer"],
    });
    let title = definition.get("title").unwrap_or(&definition["id"]);
    ensure!(
        definition["id"] == metadata["id"] && definition["renderer"] == value["projection"]["renderer"] && title == &metadata["title"],
        "Extraction projection metadata differs from its definition"
    );
    let extractor = text(&provenance["extractor"]["id"], "extractor.id")?;
    ensure!(
        extractor == extractor_id(&definition),
        "Extractor provenance differs from the definition"
    );
    let mut normalized_provenance = json!({
        "revision": revision(&provenance["revision"])?,
        "definition": definition,
        "definitionDigest": sha256_digest(&provenance["definitionDigest"], "provenance.definitionDigest")?,
        "extractor": {
            "id": extractor,
            "version": text(&provenance["extractor"]["version"], "extractor.version")?,
        },
        "reproducibility": reproducibility(&provenance["reproducibility"], "provenance reproducibility")?,
        "limitations": strings(&provenance["limitations"], "limitations")?,
    });
    if let Some(release) = provenance["extractor"].get("release") {
        let release = text(release, "extractor.release")?;
        ensure!(
            release.chars().count() <= MAX_RELEASE_LENGTH,
            "extractor.release is at most {MAX_RELEASE_LENGTH} characters"
        );
        normalized_provenance["extractor"]["release"] = json!(release);
    }
    if let Some(configuration) = provenance.get("configuration") {
        normalized_provenance["configuration"] = validate_configuration(configuration)?;
    }
    if let Some(toolchain) = provenance.get("toolchain") {
        let mut normalized = Map::new();
        for (name, version) in object(toolchain, "toolchain")? {
            text(&json!(name), "toolchain name")?;
            normalized.insert(name.clone(), json!(text(version, "toolchain version")?));
        }
        normalized_provenance["toolchain"] = Value::Object(normalized);
    }
    if let Some(execution) = provenance.get("execution") {
        normalized_provenance["execution"] = validate_execution(execution)?;
    }
    if let Some(generated) = provenance.get("generated") {
        normalized_provenance["generated"] = validate_generated(generated)?;
    }
    let extraction = crate::engine("normalize", json!({"extraction": value["extraction"]}))?;
    let canonical = crate::engine("canonicalize", json!({"extraction": extraction}))?;
    let digest = value["digest"]
        .as_str()
        .context("Extraction digest mismatch: the document has no digest")?;
    ensure!(
        hex(digest, &[64]) && canonical["digest"].as_str() == Some(digest),
        "Extraction digest mismatch: {DIGEST_MISMATCH}"
    );
    Ok(json!({
        "format": "projections.extraction", "version": 0,
        "projection": metadata, "extraction": extraction,
        "provenance": normalized_provenance, "digest": digest,
    }))
}

/// Why a saved extraction's digest doesn't match it, and what to do instead.
pub const DIGEST_MISMATCH: &str = "its extraction was changed after it was saved. To use a hand-edited extraction, name its projection with -p ID (compare --before-extraction … -p ID, show --from … -p ID): the extraction is then taken as extractor output and digested again";

/// The largest integer JavaScript represents exactly.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The longest `provenance.extractor.release`.
const MAX_RELEASE_LENGTH: usize = 100;
/// The most globs `provenance.configuration.declared` lists.
const MAX_DECLARED_CONFIGURATION: usize = 64;
/// The most files `provenance.configuration.files` lists.
const MAX_CONFIGURATION_FILES: usize = 1_000;
/// The longest configuration file path, as the schema's repository paths are.
const MAX_CONFIGURATION_PATH: usize = 1_024;

/// `provenance.configuration`: the configuration globs that applied, each
/// once, and the files they matched, each once with its lowercase SHA-256, in
/// byte order. The engine compares two of them ([`projections_engine::attribution`]).
fn validate_configuration(value: &Value) -> Result<Value> {
    fields(value, &["declared", "files"], "provenance.configuration")?;
    let declared = strings(&value["declared"], "provenance.configuration.declared")?;
    let globs = declared.as_array().map_or(&[][..], Vec::as_slice);
    ensure!(
        globs.len() <= MAX_DECLARED_CONFIGURATION,
        "provenance.configuration.declared lists at most {MAX_DECLARED_CONFIGURATION} globs"
    );
    ensure!(
        globs
            .iter()
            .all(|glob| glob.as_str().is_some_and(|glob| glob.chars().count() <= MAX_CONFIGURATION_PATH)),
        "provenance.configuration.declared holds globs of at most {MAX_CONFIGURATION_PATH} characters"
    );
    let files = value["files"]
        .as_array()
        .context("provenance.configuration.files must be an array")?;
    ensure!(
        files.len() <= MAX_CONFIGURATION_FILES,
        "provenance.configuration.files lists at most {MAX_CONFIGURATION_FILES} files"
    );
    let mut paths = Vec::with_capacity(files.len());
    let mut normalized = Vec::with_capacity(files.len());
    for file in files {
        fields(file, &["path", "sha256"], "provenance.configuration.files[]")?;
        let path = text(&file["path"], "provenance.configuration.files[].path")?;
        ensure!(
            path.chars().count() <= MAX_CONFIGURATION_PATH,
            "provenance.configuration.files[].path is at most {MAX_CONFIGURATION_PATH} characters"
        );
        let digest = text(&file["sha256"], "provenance.configuration.files[].sha256")?;
        ensure!(
            hex(digest, &[64]),
            "provenance.configuration.files[].sha256 must be lowercase hex SHA-256"
        );
        paths.push(path);
        normalized.push(json!({"path": path, "sha256": digest}));
    }
    ensure!(
        paths.windows(2).all(|pair| pair[0] < pair[1]),
        "provenance.configuration.files lists each path once, in byte order"
    );
    Ok(json!({"declared": declared, "files": normalized}))
}

/// `provenance.generated`: how many generated values the extraction holds, how
/// many the generation store supplied, and from which stores.
fn validate_generated(value: &Value) -> Result<Value> {
    fields(value, &["values", "reused", "sources"], "provenance.generated")?;
    let count = |key: &str| {
        value[key]
            .as_u64()
            .filter(|count| *count <= MAX_SAFE_INTEGER)
            .with_context(|| format!("provenance.generated.{key} must be a nonnegative integer"))
    };
    let (values, reused) = (count("values")?, count("reused")?);
    ensure!(reused <= values, "provenance.generated.reused can't exceed its values");
    let mut sources = Vec::new();
    for source in value["sources"]
        .as_array()
        .context("provenance.generated.sources must be an array")?
    {
        let source = source
            .as_str()
            .filter(|source| ["local", "ci"].contains(source))
            .context("provenance.generated.sources are local or ci")?;
        ensure!(!sources.contains(&source), "provenance.generated.sources are listed once");
        sources.push(source);
    }
    sources.sort();
    Ok(json!({"values": values, "reused": reused, "sources": sources}))
}
