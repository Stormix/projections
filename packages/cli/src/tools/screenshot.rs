//! The `screenshot` tool: a projection rendered headless, with what it omits
//! taken from the current view.

use std::fmt::Write as _;

use super::{
    read::run_job,
    views::{projection_of, short_revision},
    *,
};

/// Renders a projection the way the viewer would show it, as a PNG.
pub(super) async fn screenshot(service: &Service, input: &Value) -> Answer {
    let projection = projection_of(input)?;
    // The definition the viewer extracts with: the working tree's, unless it was started with another. A scenario's
    // documents are made with the working tree's, so its renderer is the working tree's too.
    let definition = match input["scenario"] {
        Value::String(_) => "working-tree",
        _ => input["definitionRevision"].as_str().unwrap_or("working-tree"),
    }
    .to_owned();
    let saved = input["savedDocument"].as_str().map(std::path::PathBuf::from);
    let (document, before, after) = if let Some(path) = &saved {
        let read =
            crate::artifact::read_document(path).map_err(|error| Failure::from(format!("Can't read {}: {error:#}", path.display())))?;
        let name = |extraction: &Value| {
            short_revision(extraction["provenance"]["revision"]["commit"].as_str().unwrap_or("working-tree")).to_owned()
        };
        if read["format"] == "projections.comparison" {
            let (before, after) = (name(&read["before"]), name(&read["after"]));
            (read, Some(before), after)
        } else {
            let after = name(&read);
            (read, None, after)
        }
    } else {
        match input["scenario"].as_str() {
            Some(scenario) => {
                if input["before"].is_string() || input["after"].is_string() {
                    return Err(Failure::from("Give a scenario or revisions, not both"));
                }
                let (document, compared) = scenario_document(service, projection, scenario).await?;
                let label = format!("scenario {scenario}");
                (document, compared.then(|| label.clone()), label)
            }
            None => {
                let (before, after) = match (input["before"].as_str(), input["after"].as_str()) {
                    (Some(before), after) => (Some(before.to_owned()), after.unwrap_or("working-tree").to_owned()),
                    (None, Some(after)) => (None, after.to_owned()),
                    (None, None) => {
                        let pairs = get(service, &format!("/api/pairs?projection={}", encode(projection))).await?;
                        let default = &pairs["default"];
                        (
                            default["before"].as_str().map(str::to_owned),
                            default["after"].as_str().unwrap_or("working-tree").to_owned(),
                        )
                    }
                };
                let body = match &before {
                    Some(before) => {
                        json!({"projectionId": projection, "before": before, "after": after, "definitionRevision": definition})
                    }
                    None => {
                        json!({"projectionId": projection, "before": after, "definitionRevision": definition})
                    }
                };
                let job = run_job(service, &body).await?;
                (
                    job[if before.is_some() { "comparison" } else { "extraction" }].clone(),
                    before,
                    after,
                )
            }
        }
    };
    let mode = input["mode"].as_str().map(|mode| match mode {
        "animated" => crate::snapshot::Mode::Animated,
        "diff" => crate::snapshot::Mode::Diff,
        _ => crate::snapshot::Mode::SideBySide,
    });
    let theme = if input["colorMode"] == "dark" {
        crate::snapshot::Theme::Dark
    } else {
        crate::snapshot::Theme::Light
    };
    let px = |key: &str| input[key].as_u64().map(|px| px as u32);
    let size = crate::snapshot::Size {
        width: crate::snapshot::Extent::given(px("width"), px("maxWidth"), "width")?,
        height: crate::snapshot::Extent::given(px("height"), px("maxHeight"), "height")?,
    };
    // Only an animated frame has a progress; the other modes draw both ends.
    let progress = before
        .as_ref()
        .filter(|_| mode == Some(crate::snapshot::Mode::Animated))
        .and(input["progress"].as_f64());
    let focus = crate::snapshot::Focus {
        on: match input["focus"].as_str() {
            Some("changes") => Some(crate::snapshot::FocusOn::Changes),
            Some("all") => Some(crate::snapshot::FocusOn::All),
            _ => None,
        },
        entity: input["entity"].as_str().map(str::to_owned),
        fit: input["fit"].as_bool().unwrap_or(false),
    };
    let assets = crate::assets::inspector_assets()?;
    let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop = cancel.clone();
    let mut cancelled = OnDrop(Some(move || stop.store(true, std::sync::atomic::Ordering::SeqCst)));
    let rendered = crate::snapshot::render_with(
        crate::snapshot::Request {
            document,
            definition_revision: Some(definition.clone()),
            renderer_bundle: input["savedBundle"].as_str().map(std::path::PathBuf::from),
            custom_renderer: crate::snapshot::CustomRenderer::Defined,
            repo: service.repository().to_path_buf(),
            trust: service.trusted(),
            definition: if before.is_some() {
                crate::runtime::DefinitionSource::Head
            } else {
                crate::runtime::DefinitionSource::Base
            },
            assets: assets.path.clone(),
            mode: if before.is_some() { mode } else { None },
            progress,
            focus: crate::snapshot::Focus {
                // Changes need a comparison; one revision opens on everything.
                on: focus.on.filter(|_| before.is_some()),
                ..focus
            },
            theme,
            look: crate::snapshot::Look::Projections,
            fitted: true,
            frame: crate::snapshot::Frame::Card,
            matte: None,
            size,
            scale: 1.0,
            browser: crate::browser::find(None)?,
            transport: Default::default(),
            sandbox: crate::browser::Sandbox::from_environment(),
            timeout: Duration::from_secs(60),
            cancel,
        },
        service.browsers(),
    )
    .await?;
    cancelled.disarm();
    let pair = match &before {
        _ if input["scenario"].is_string() => after.clone(),
        Some(before) => format!("{} → {}", short_revision(before), short_revision(&after)),
        None => short_revision(&after).to_owned(),
    };
    let presented = match (before.is_some(), mode) {
        (false, _) => "one revision".to_owned(),
        (true, Some(mode)) => mode.name().to_owned(),
        (true, None) => "the renderer's default mode".to_owned(),
    };
    let follows = if rendered.incomplete.is_some() {
        "the image follows, incomplete: the renderer ran out of time"
    } else {
        "the image follows"
    };
    // The image's size, CSS px (it is drawn at one device pixel per CSS pixel): its PNG's header says.
    let (width, height) = png_size(&rendered.png).unwrap_or_default();
    let mut text = format!(
        "Rendered {projection} on {pair} ({presented}, {}, {width}×{height}): {follows}.\n",
        theme.name()
    );
    for notice in &rendered.notices {
        let _ = writeln!(text, "Note: {notice}");
    }
    for warning in rendered.warnings.iter().chain(&rendered.incomplete) {
        let _ = writeln!(text, "Warning: {warning}");
    }
    let mut outcome = Outcome::new(
        text,
        json!({"projection": projection, "scenario": input["scenario"], "before": before.filter(|_| !input["scenario"].is_string()),
            "after": (!input["scenario"].is_string()).then_some(&after), "mode": mode.map(|mode| mode.name()),
            "progress": progress, "theme": theme.name(), "colorMode": theme.name(), "width": width, "height": height,
            "notices": rendered.notices.iter().chain(&rendered.warnings).chain(&rendered.incomplete).collect::<Vec<_>>(),
            "complete": rendered.incomplete.is_none(), "bytes": rendered.png.len()}),
    );
    outcome.image = Some(rendered.png);
    Ok(outcome)
}

/// The saved document the viewer shows is what a screenshot of it renders, unless it names revisions or a scenario
/// (`elsewhere`: given revisions, a scenario): nothing is extracted. Added after validation, so only the viewer's own document is ever read this way.
pub(super) fn default_document(input: &mut Value, view: &super::ViewDefaults, elsewhere: [bool; 2], notes: &mut Vec<String>) {
    if let Some(document) = view.document.as_ref().filter(|_| !elsewhere.contains(&true)) {
        input["savedDocument"] = json!(document);
        input["savedBundle"] = json!(view.document_bundle);
        notes.retain(|note| !note.starts_with("Revision"));
        notes.push(format!(
            "Document: the saved document {} shows; nothing is extracted.",
            view.named()
        ));
    }
}

/// Whether a screenshot renders a scenario: the one it names, else, when it names no revisions, the one the viewer
/// shows of its projection (`same`), which a note says.
pub(super) fn default_scenario(input: &mut Value, same: Option<&super::ViewDefaults>, notes: &mut Vec<String>) -> bool {
    if input["scenario"].is_string() {
        return true;
    }
    let shown = same.and_then(|view| Some((view.scenario.as_deref()?, view.named())));
    match shown {
        Some((scenario, named)) if !input["before"].is_string() && !input["after"].is_string() => {
            input["scenario"] = json!(scenario);
            notes.push(format!("Scenario: {scenario}, the one {named} shows."));
            true
        }
        _ => false,
    }
}

/// A renderer scenario as a document to render, the working tree's definition applied (`GET /api/scenarios`): a
/// comparison of its two extractions, compared as the page compares them, or its one extraction; and whether it compares.
async fn scenario_document(service: &Service, projection: &str, scenario: &str) -> Result<(Value, bool), Failure> {
    let scenarios = get(service, &format!("/api/scenarios?projection={}", encode(projection))).await?;
    let Some(found) = scenarios["scenarios"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| item["id"] == scenario)
    else {
        return Err(Failure::from(format!("The projection {projection} has no scenario {scenario}")));
    };
    if let Some(error) = found["error"].as_str() {
        return Err(Failure::from(format!("The scenario {scenario} can't be shown: {error}")));
    }
    if found["before"].is_null() {
        return Ok((found["after"].clone(), false));
    }
    let rules = match crate::project::comparator_file(&found["before"]["provenance"]["definition"]) {
        Some(file) => Some(
            crate::runtime::read_regular(&service.repository().join(&file), 64 * 1024 * 1024)
                .map_err(|error| Failure::from(format!("Cannot read the comparator {file}: {error:#}")))?,
        ),
        None => None,
    };
    let comparison = crate::artifact::compare_extractions_with(&found["before"], &found["after"], rules.as_deref())?;
    Ok((comparison, true))
}

/// A PNG's width and height, from its header.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    let header = png.get(16..24)?;
    Some((
        u32::from_be_bytes(header[..4].try_into().ok()?),
        u32::from_be_bytes(header[4..].try_into().ok()?),
    ))
}
