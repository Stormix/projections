//! `--html` on `projections show` and `compare`: one self-contained HTML file that presents the document as the
//! Inspector's chrome-free view does, with its real renderer, and opens from `file://` with no server and no network.
//!
//! The file holds the Inspector's export page (`export/page.js`, one module that imports nothing) and its stylesheet,
//! and, in one JSON script element the page reads, the document, the engine's Worker and Wasm modules, and the
//! renderer documents: the built-in renderers that can draw the document, and its custom renderer under the same trust
//! rule as `--png`. Those are gzipped, in base64 (see [`packed`]), which the page inflates in the browser. The page's content security policy admits only its own scripts (by nonce), Workers
//! started from `data:` URLs and renderer frames made from Blob documents, which run sandboxed under the renderer
//! policy; nothing may connect anywhere. Building the file runs no browser.

use std::path::{Path, PathBuf};

use std::io::Write;

use anyhow::{Context, Result, ensure};
use flate2::{Compression, write::GzEncoder};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

mod custom;
mod fonts;
mod pr_artifact;

use custom::custom_renderer;
#[cfg(test)]
use custom::declared_nests;
pub use custom::{carries_custom, oversize_notice};
pub use pr_artifact::PrArtifact;

use crate::{artifact, assets, document_renderer, runtime::DefinitionSource};

/// Larger than this, `--html` still writes the file, with a warning: a browser opens it slowly.
pub const LARGE_BYTES: usize = 32 * 1024 * 1024;
/// The largest page GitHub takes as a pull request artifact (an `embedded_html` artifact's body): 16 MiB. A page that
/// would be larger with its custom renderer is written without it, saying so.
pub const MAX_PR_ARTIFACT_BYTES: usize = 16 * 1024 * 1024;
/// What to export.
pub struct Request {
    /// A `projections.extraction` or `projections.comparison` document.
    pub document: Value,
    /// The repository a custom renderer bundle is read from.
    pub repo: PathBuf,
    /// Whether custom renderers, which are repository code, may run.
    pub trust: bool,
    /// Which revision's definition explains a comparison; it supplies the custom renderer.
    pub definition: DefinitionSource,
    /// The revision whose definition supplies the custom renderer, when it is not the document's own.
    pub definition_revision: Option<String>,
    /// A saved document's custom renderer as a built bundle directory, used instead of the repository's.
    pub renderer_bundle: Option<PathBuf>,
    /// Why the page leaves its custom renderer out, when the caller decided it does (a pull request artifact page too
    /// large with it): the page draws with the built-in renderer for its schema and says this.
    pub withhold: Option<String>,
    /// The theme the page is drawn in (`--theme THEME`, as `view::theme::read` gives it): a built-in theme's name, or a
    /// seed's compact JSON. A pull request artifact page is drawn in GitHub's, `github`, and takes none.
    pub theme: Option<String>,
    /// Where the page is shown.
    pub target: Target,
}

/// Where an exported page is shown.
pub enum Target {
    /// A browser, from `file://` or any static server.
    File,
    /// A pull request's Artifacts tab on GitHub (an `embedded_html` artifact).
    PrArtifact(PrArtifact),
}

pub struct Exported {
    pub html: Vec<u8>,
    /// For example that a custom renderer was withheld.
    pub notices: Vec<String>,
}

/// The page's policy. Renderer frames are Blob documents, which inherit it as well as their own renderer policy, so
/// it admits what that policy grants them; their scripts carry the page's nonce.
fn policy(nonce: &str) -> String {
    format!(
        "default-src 'none'; script-src 'nonce-{nonce}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src data: blob:; frame-src blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    )
}

/// An Inspector asset this build embeds, or an error saying the build lacks it.
fn asset(name: &str) -> Result<Vec<u8>> {
    assets::inspector_asset(name).with_context(|| {
        format!("This build of Projections lacks the Inspector's {name}; build the Inspector's browser client before the CLI")
    })
}

fn text_asset(name: &str) -> Result<String> {
    String::from_utf8(asset(name)?).with_context(|| format!("The Inspector's {name} isn't UTF-8"))
}

/// Which built-in renderers a page carries besides those that can draw its document, for a custom renderer that nests
/// them (`document-request`).
#[derive(Clone, Debug, PartialEq, Eq)]
enum Nested {
    /// No custom renderer: none.
    None,
    /// Every built-in renderer, as an `--html` page carries for a custom renderer, which may ask for any.
    All,
    /// Only those the custom renderer's manifest declares (`nests`), by name or a name one handles: a pull request
    /// artifact page keeps within GitHub's size limit this way.
    Declared(Vec<String>),
}

/// The licenses of everything the page bundles: Projections' own (MIT), the Inspector build's third-party notices
/// (the page script, the Engine, the fonts and the built-in renderers), and a custom renderer's, when its build wrote
/// them.
fn notices(custom: Option<&[u8]>) -> Result<String> {
    let mut text = format!("{LICENSE}\n{}", text_asset("THIRD_PARTY_NOTICES.txt")?);
    if let Some(custom) = custom {
        text.push_str("\n\n===== The custom renderer's own notices =====\n\n");
        text.push_str(&String::from_utf8_lossy(custom));
    }
    Ok(text)
}

const LICENSE: &str = include_str!("../../../LICENSE");

/// The comment that opens the page: what it bundles under which licenses, and where their notices are.
fn license_comment() -> String {
    format!(
        "<!--\nMade with Projections {}. This page bundles Projections, under the MIT license below, and third-party code\nunder its own licenses. The element #projections-notices holds every license and notice, gzipped in base64\n(`base64 -d | gunzip` reads it).\n\n{}-->",
        crate::VERSION,
        LICENSE.replace("--", "- -")
    )
}

/// The built-in renderers the page offers: the Inspector build's catalog, narrowed to the renderers that can draw the
/// document (see [`needed`]), and each one's document by name.
fn builtin_renderers(document: &Value, nested: &Nested) -> Result<(Value, serde_json::Map<String, Value>)> {
    let mut catalog: Value =
        serde_json::from_slice(&asset("renderers/index.json")?).context("The Inspector's renderers/index.json is invalid")?;
    ensure!(
        catalog["format"] == "projections.renderers" && catalog["renderers"].is_array(),
        "The Inspector's renderers/index.json is invalid"
    );
    let manifests = catalog["renderers"].as_array().cloned().unwrap_or_default();
    let names = needed(&manifests, document, nested);
    let fonts = fonts::of_script(&text_asset("export/page.js")?);
    let kept: Vec<Value> = manifests
        .into_iter()
        .filter(|manifest| manifest["name"].as_str().is_some_and(|name| names.contains(name)))
        .collect();
    let mut documents = serde_json::Map::new();
    for manifest in &kept {
        let name = manifest["name"]
            .as_str()
            .filter(|name| crate::headless::asset_path(name) && !name.contains('/'))
            .context("The Inspector's renderers/index.json names an invalid renderer")?;
        let html = text_asset(&format!("renderers/{name}/index.html"))?;
        documents.insert(name.to_owned(), json!(packed(fonts::shared(&html, &fonts).as_bytes())?));
    }
    catalog["renderers"] = Value::Array(kept);
    Ok((catalog, documents))
}

/// The names of the built-in renderers the page needs, as the host chooses one (`resolveRenderer`): the one the
/// definition names (by name, else the first that handles it), and the one for the extraction's schema that the host
/// falls back to (named for its family, else handling it, else declaring it accepts the schema). A renderer can present
/// other built-in renderers' documents in frames of its own (`requestDocument`), as the gallery does, and a custom
/// renderer may name any of them, so either brings them all, unless the custom renderer declares the ones it nests
/// ([`Nested::Declared`]).
fn needed(manifests: &[Value], document: &Value, nested: &Nested) -> std::collections::BTreeSet<String> {
    let name = |manifest: &Value| manifest["name"].as_str().unwrap_or_default().to_owned();
    if *nested == Nested::All {
        return manifests.iter().map(name).collect();
    }
    let handles = |manifest: &Value, wanted: &str| {
        manifest["handles"]
            .as_array()
            .is_some_and(|list| list.iter().any(|item| item == wanted))
    };
    let mut names = std::collections::BTreeSet::new();
    if let Nested::Declared(declared) = nested {
        for wanted in declared {
            if let Some(found) = manifests
                .iter()
                .find(|manifest| manifest["name"] == wanted.as_str())
                .or_else(|| manifests.iter().find(|manifest| handles(manifest, wanted)))
            {
                names.insert(name(found));
            }
        }
    }
    let sides: Vec<&Value> = if document["format"] == "projections.comparison" {
        vec![&document["before"], &document["after"]]
    } else {
        vec![document]
    };
    for side in sides {
        if let Some(requested) = side["projection"]["renderer"].as_str()
            && let Some(found) = manifests
                .iter()
                .find(|manifest| manifest["name"] == requested)
                .or_else(|| manifests.iter().find(|manifest| handles(manifest, requested)))
        {
            names.insert(name(found));
        }
        let Some(schema) = side["extraction"]["schema"].as_str() else {
            continue;
        };
        let family = schema.split('/').next().unwrap_or_default();
        let accepts = |manifest: &Value| {
            manifest["accepts"]
                .as_array()
                .is_none_or(|accepted| accepted.iter().any(|item| item["schema"] == schema))
        };
        let fitting: Vec<&Value> = manifests.iter().filter(|manifest| accepts(manifest)).collect();
        let declared = |manifest: &&&Value| {
            manifest["accepts"]
                .as_array()
                .is_some_and(|accepted| accepted.iter().any(|item| item["schema"] == schema))
        };
        if let Some(found) = fitting
            .iter()
            .find(|manifest| manifest["name"] == family)
            .or_else(|| fitting.iter().find(|manifest| handles(manifest, family)))
            .or_else(|| fitting.iter().find(declared))
        {
            names.insert(name(found));
        }
    }
    if names.contains("gallery") {
        names.extend(manifests.iter().map(name));
    }
    names
}

/// `bytes` gzipped, in base64, for the page to inflate (`DecompressionStream`): the Wasm modules, the renderers' scripts
/// and the document's JSON shrink to a third or less.
fn packed(bytes: &[u8]) -> Result<String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(bytes)?;
    Ok(artifact::base64(&encoder.finish()?))
}

/// `text` as JSON inside a `<script>` element: every `<` escaped, so nothing in it ends the element or opens a comment.
fn script_json(value: &Value) -> Result<String> {
    Ok(serde_json::to_string(value)?.replace('<', "\\u003c"))
}

/// Script or style `text` inside its element: `</script`, `</style` and `<!--` would end the element or change how the
/// parser reads it, so their `<` is escaped as JavaScript's `\x3C` (in the strings and patterns these appear in) or
/// CSS's `\3C ` (in its strings).
fn raw_text(text: &str, escape: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('<') {
        escaped.push_str(&rest[..index]);
        let after = &rest[index + 1..];
        let starts = |prefix: &str| {
            after
                .as_bytes()
                .get(..prefix.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(prefix.as_bytes()))
        };
        if starts("!--") || starts("/script") || starts("/style") {
            escaped.push_str(escape);
        } else {
            escaped.push('<');
        }
        rest = after;
    }
    escaped.push_str(rest);
    escaped
}

fn html_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The page's title: the projection's, and what it presents.
fn title(document: &Value) -> String {
    let comparison = document["format"] == "projections.comparison";
    let projection = if comparison {
        &document["after"]["projection"]
    } else {
        &document["projection"]
    };
    let name = projection["title"]
        .as_str()
        .filter(|title| !title.is_empty())
        .or_else(|| projection["id"].as_str())
        .unwrap_or("Projection");
    format!("{name} · {}", if comparison { "Comparison" } else { "Projection" })
}

/// The theme a page is written with, as its data holds it: `{"name": …}` for a built-in theme, else `{"seed": …}`.
fn written_theme(theme: &str) -> Result<Value> {
    if crate::view::theme::is_built_in(theme) {
        Ok(json!({"name": theme}))
    } else {
        Ok(json!({"seed": serde_json::from_str::<Value>(theme).context("The theme seed isn't JSON")?}))
    }
}

/// Builds the page for `request`'s document.
pub fn export(request: &Request) -> Result<Exported> {
    ensure!(
        matches!(
            request.document["format"].as_str(),
            Some("projections.extraction" | "projections.comparison")
        ),
        "--html presents a projections.extraction or projections.comparison document"
    );
    let artifact = match &request.target {
        Target::PrArtifact(artifact) => Some(artifact),
        Target::File => None,
    };
    let (custom, withheld) = match &request.withhold {
        Some(reason) => (None, Some(reason.clone())),
        None => custom_renderer(request)?,
    };
    let nested = match (&custom, artifact) {
        (None, _) => Nested::None,
        (Some(custom), Some(_)) => Nested::Declared(custom.nests.clone()),
        (Some(_), None) => Nested::All,
    };
    let (catalog, documents) = builtin_renderers(&request.document, &nested)?;
    let notices = packed(notices(custom.as_ref().and_then(|custom| custom.notices.as_deref()))?.as_bytes())?;
    let engine = match artifact {
        // No comparator, and no comparator's digest: the page presents the comparison as saved, and the only comparator
        // it names is the one the comparison records, which made it.
        Some(_) => json!({"script": packed(&asset("engine/engine.factory.js")?)?}),
        None => json!({
            "worker": packed(&asset("export/engine-worker.js")?)?,
            "wasm": packed(&asset("engine/engine.wasm")?)?,
            "comparator": packed(&asset("engine/default-comparator.wasm")?)?,
        }),
    };
    let mut data = json!({
        "format": "projections.html-export",
        "version": 0,
        "document": packed(&serde_json::to_vec(&request.document)?)?,
        "engine": engine,
        "renderers": {"catalog": catalog, "documents": documents},
    });
    if let Some(custom) = custom {
        // A pull request artifact's supplied bundle is the base branch's renderer, which the page's About says.
        if artifact.is_some() && request.renderer_bundle.is_some() {
            data["origin"] = json!(custom.merged_origin(&request.document));
        }
        data["custom"] = json!(packed(custom.html.as_bytes())?);
    } else if let Some(reason) = &withheld
        && document_renderer::bundle(&request.document).is_some()
    {
        // The page says why its renderer is the built-in one, in its own words rather than a generic notice.
        data["withheld"] = json!(reason);
    }
    if let (Some(theme), None) = (&request.theme, artifact) {
        data["theme"] = written_theme(theme)?;
    }
    if artifact.is_some() {
        data["theme"] = json!({"name": "github"});
        data["revisionsNamed"] = json!(true);
        data["frames"] = json!("srcdoc");
        data["details"] = json!("panel");
    }
    let data = script_json(&data)?;
    let html = match artifact {
        Some(artifact) => pr_artifact::html(&request.document, artifact, &data, &notices)?,
        None => {
            let script = raw_text(&text_asset("export/page.js")?, "\\x3C");
            let style = raw_text(&text_asset("mount.css")?, "\\3C ");
            file_html(&request.document, &data, &notices, &script, &style)
        }
    };
    // The page adds what it shows instead (the host's notice); the command's note says it.
    let notices = match (&request.withhold, withheld) {
        (Some(_), Some(reason)) => vec![format!("{reason} The page uses the built-in renderer for its schema instead.")],
        (_, withheld) => withheld.into_iter().collect(),
    };
    Ok(Exported {
        html: html.into_bytes(),
        notices,
    })
}

/// The page for a browser: its scripts allowed by a nonce, a digest of what it holds, so the same document exports
/// the same file.
fn file_html(document: &Value, data: &str, notices: &str, script: &str, style: &str) -> String {
    let nonce = hex(&Sha256::new().chain_update(data).chain_update(script).finalize()[..16]);
    format!(
        r#"<!doctype html>
{comment}
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Projections {version}">
<title>{title}</title>
<style>{style}
html, body {{ margin: 0; min-height: 100%; }}
</style>
</head>
<body>
<div id="root"></div>
<script type="application/json" id="projections-export">{data}</script>
<script type="application/gzip" id="projections-notices">{notices}</script>
<script type="module" nonce="{nonce}">{script}</script>
</body>
</html>
"#,
        comment = license_comment(),
        policy = policy(&nonce),
        version = html_text(crate::VERSION),
        title = html_text(&title(document)),
    )
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `bytes` for people: `840 KB`, `1.2 MB`.
pub fn size(bytes: usize) -> String {
    match bytes {
        0..1_000 => format!("{bytes} B"),
        1_000..1_000_000 => format!("{} KB", bytes / 1_000),
        _ => format!("{:.1} MB", bytes as f64 / 1_000_000.0),
    }
}

/// Writes the page for `request` to the new file `path`; returns its notices and size.
pub fn write(path: &Path, request: &Request) -> Result<(Vec<String>, usize)> {
    let exported = export(request)?;
    crate::create_file(path, &exported.html)?;
    Ok((exported.notices, exported.html.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_text_never_ends_its_element() {
        let script = r#"const a = "</script><!-- x"; const b = '</SCRIPT>'; a < b"#;
        let escaped = raw_text(script, "\\x3C");
        assert_eq!(escaped, r#"const a = "\x3C/script>\x3C!-- x"; const b = '\x3C/SCRIPT>'; a < b"#);
        assert_eq!(
            raw_text("a::after{content:'</style>'}", "\\3C "),
            "a::after{content:'\\3C /style>'}"
        );
    }

    #[test]
    fn script_json_escapes_every_angle_bracket() {
        let text = script_json(&json!({"html": "</script><!--"})).unwrap();
        assert!(!text.contains('<'), "{text}");
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["html"], "</script><!--");
    }

    #[test]
    fn only_the_renderers_that_can_draw_the_document_are_kept() {
        let manifests = vec![
            json!({"name": "graph", "handles": ["graph", "dependencies"], "accepts": [{"schema": "graph/v0"}]}),
            json!({"name": "text-diff", "handles": ["text-diff"], "accepts": [{"schema": "graph/v0"}]}),
            json!({"name": "database", "handles": ["database"], "accepts": [{"schema": "database/v0"}]}),
            json!({"name": "gallery", "handles": ["gallery"], "accepts": [{"schema": "graph/v0"}]}),
        ];
        let side = |renderer: Value, schema: &str| json!({"projection": {"renderer": renderer}, "extraction": {"schema": schema}});
        let comparison = |renderer: Value, schema: &str| json!({"format": "projections.comparison", "before": side(renderer.clone(), schema), "after": side(renderer, schema)});
        let names = |document: &Value, custom: bool| {
            let nested = if custom { Nested::All } else { Nested::None };
            needed(&manifests, document, &nested).into_iter().collect::<Vec<_>>()
        };
        // Named by what it handles, with the schema's own renderer to fall back to.
        assert_eq!(names(&comparison(json!("dependencies"), "graph/v0"), false), ["graph"]);
        assert_eq!(names(&comparison(json!("text-diff"), "graph/v0"), false), ["graph", "text-diff"]);
        // A renderer that doesn't present the schema still comes, as the host says so and falls back.
        assert_eq!(names(&comparison(json!("database"), "graph/v0"), false), ["database", "graph"]);
        // A custom renderer may present any built-in one; one withheld falls back to the schema's.
        let custom = json!({"bundle": "r/dist"});
        assert_eq!(names(&comparison(custom.clone(), "graph/v0"), true).len(), 4);
        assert_eq!(names(&comparison(custom, "graph/v0"), false), ["graph"]);
        // The gallery draws the others.
        assert_eq!(names(&side(json!("gallery"), "graph/v0"), false).len(), 4);
    }

    #[test]
    fn a_custom_renderer_that_declares_its_nests_brings_only_those() {
        let manifests = vec![
            json!({"name": "graph", "handles": ["graph", "dag"], "accepts": [{"schema": "graph/v0"}]}),
            json!({"name": "text-diff", "handles": ["text-diff"], "accepts": [{"schema": "graph/v0"}]}),
            json!({"name": "database", "handles": ["database"], "accepts": [{"schema": "database/v0"}]}),
            json!({"name": "api", "handles": ["api"], "accepts": [{"schema": "api/v0"}]}),
        ];
        let side = json!({"projection": {"renderer": {"bundle": "r/dist"}}, "extraction": {"schema": "graph/v0"}});
        let names = |declared: &[&str]| {
            let nested = Nested::Declared(declared.iter().map(|name| (*name).to_owned()).collect());
            needed(&manifests, &side, &nested).into_iter().collect::<Vec<_>>()
        };
        // The schema's renderer, the host's fallback, always comes; the declared ones by name or a name one handles.
        assert_eq!(names(&[]), ["graph"]);
        assert_eq!(names(&["database"]), ["database", "graph"]);
        assert_eq!(names(&["dag", "api"]), ["api", "graph"]);
        // A name no built-in renderer answers to brings nothing.
        assert_eq!(names(&["unknown"]), ["graph"]);
    }

    #[test]
    fn a_custom_renderers_manifest_declares_its_nests() {
        let manifest = |nests: Value| {
            serde_json::to_vec(
                &json!({"format": "projections.renderer", "version": 0, "name": "x", "title": "X", "handles": [], "nests": nests}),
            )
            .ok()
        };
        assert_eq!(declared_nests(manifest(json!(["graph", "api"]))).unwrap(), ["graph", "api"]);
        assert!(declared_nests(None).unwrap().is_empty());
        for invalid in [json!([]), json!(["graph", "graph"]), json!(["Graph"]), json!(["a/b"])] {
            assert!(declared_nests(manifest(invalid.clone())).is_err(), "{invalid}");
        }
    }

    #[test]
    fn packed_bytes_are_gzip_in_base64() {
        let text = packed(b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
        // The gzip magic number, 1f 8b, in base64.
        assert!(text.starts_with("H4sI"), "{text}");
        assert!(text.len() < 40, "{text}");
    }

    #[test]
    fn sizes_read_as_people_say_them() {
        assert_eq!(size(512), "512 B");
        assert_eq!(size(840_200), "840 KB");
        assert_eq!(size(1_234_567), "1.2 MB");
    }

    #[test]
    fn the_title_names_the_projection_and_what_it_presents() {
        let comparison = json!({"format": "projections.comparison", "after": {"projection": {"id": "deps", "title": "A <b>"}}});
        assert_eq!(html_text(&title(&comparison)), "A &lt;b&gt; · Comparison");
        let extraction = json!({"format": "projections.extraction", "projection": {"id": "deps"}});
        assert_eq!(title(&extraction), "deps · Projection");
    }
}
