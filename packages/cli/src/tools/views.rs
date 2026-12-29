//! The current view's defaults for the tools.

use super::surface::capitalized;
pub use super::surface::{Absent, VIEWER_ABSENT};
use super::*;

/// What the current view shows, for the tools' defaults: the viewer's state
/// and, when a page is open, what it reports.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ViewDefaults {
    pub projection: String,
    pub title: String,
    /// What it compares, in words: "Branch changes", or the revisions' subjects.
    pub compared: String,
    /// `(before, after)`; none while it shows a scenario.
    pub pair: Option<(Option<String>, String)>,
    /// The renderer scenario it shows instead of revisions.
    pub scenario: Option<String>,
    /// The definition's `extractor`, `comparator` and `renderer`.
    pub parts: Value,
    pub mode: Option<String>,
    pub progress: Option<f64>,
    pub theme: Option<String>,
    pub width: Option<u64>,
    pub height: Option<u64>,
    /// The revision whose definition extracts every side; the working tree's when none.
    pub definition_revision: Option<String>,
    /// The saved document it shows instead of revisions, and its custom renderer's built bundle.
    pub document: Option<String>,
    pub document_bundle: Option<String>,
    /// How notes name what shows the view: `the viewer` (the default), or a host's own, `the "Package map" tab`.
    pub surface: Option<String>,
}

impl ViewDefaults {
    /// How notes name what shows the view.
    pub fn named(&self) -> &str {
        self.surface.as_deref().unwrap_or("the viewer")
    }
}

/// The tools whose omitted projection (and revisions) default to the current view.
pub const VIEW_DEFAULTED: [&str; 5] = ["compare", "check", "set_part", "describe_part", "screenshot"];

pub(super) fn short_revision(reference: &str) -> &str {
    if [40, 64].contains(&reference.len()) && reference.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        &reference[..8]
    } else {
        reference
    }
}

/// A tool's input with what it omitted taken from what the viewer shows, and
/// a note saying where its projection and revisions came from, as VS Code's
/// `withTabDefaults` does for its projection tab: compare without revisions
/// compares the viewer's pair and says so; given revisions are said to be the
/// viewer's or not. Fails when a projection is needed and neither given nor shown.
pub fn with_view_defaults(tool: &str, input: Value, shown: Option<&ViewDefaults>) -> Result<(Value, Option<String>), String> {
    with_host_defaults(tool, input, shown, VIEWER_ABSENT)
}

/// [`with_view_defaults`] for any host that shows a view (VS Code's projection tabs too): one defaults pass, the host
/// naming its own surface ([`ViewDefaults::surface`]) and what its notes say when it shows nothing (`absent`).
pub fn with_host_defaults(
    tool: &str,
    mut input: Value,
    shown: Option<&ViewDefaults>,
    absent: Absent,
) -> Result<(Value, Option<String>), String> {
    let mut notes: Vec<String> = Vec::new();
    default_projection(tool, &mut input, shown, absent, &mut notes)?;
    // Its revisions apply to any projection; its view and theme to the one it shows.
    let same = shown.filter(|view| input["projection"].as_str() == Some(view.projection.as_str()));
    let given = input["before"].is_string() || input["after"].is_string();
    let scenario = tool == "screenshot" && super::screenshot::default_scenario(&mut input, same, &mut notes);
    if tool == "compare" || (tool == "screenshot" && !scenario) {
        default_revisions(tool, &mut input, shown, absent, &mut notes);
        // The viewer's pair compares with the definition the viewer applies
        // (to another projection, the working tree's, as it would), so it is
        // the comparison on the person's screen.
        if tool == "compare"
            && !given
            && input["before"].is_string()
            && input.get("definition").is_none()
            && input.get("definitionRevision").is_none()
        {
            let definition = same.and_then(|view| view.definition_revision.as_deref()).unwrap_or("working-tree");
            input["definitionRevision"] = json!(definition);
        }
    }
    // A screenshot of the projection shown is made with the definition the view applies, as `compare` of it is (to
    // another projection, the working tree's), so it is the picture on the person's screen.
    if tool == "screenshot"
        && let Some(view) = same
    {
        if input.get("definitionRevision").is_none()
            && let Some(definition) = view.definition_revision.as_deref()
        {
            input["definitionRevision"] = json!(definition);
        }
        default_screenshot(&mut input, view);
        super::screenshot::default_document(&mut input, view, [given, scenario], &mut notes);
    }

    if tool == "describe_part"
        && let Some(view) = shown
        && !input["id"].is_string()
        && let Some(part) = input["part"].as_str()
    {
        notes.push(shown_part(view, part));
    }
    Ok((input, (!notes.is_empty()).then(|| notes.join(" "))))
}

/// The projection the viewer shows, for a tool that names none.
fn default_projection(
    tool: &str,
    input: &mut Value,
    shown: Option<&ViewDefaults>,
    absent: Absent,
    notes: &mut Vec<String>,
) -> Result<(), String> {
    // A saved document is its own projection.
    if input["document"].is_string() {
        return Ok(());
    }
    match shown {
        Some(view) if tool == "check" => {
            if !input["projections"].is_array() {
                input["projections"] = json!([view.projection]);
                notes.push(format!(
                    "Checked the projection {} shows ({}); name projections to check others.",
                    view.named(),
                    view.projection
                ));
            }
        }
        Some(view) if tool != "describe_part" => {
            if !input["projection"].is_string() {
                input["projection"] = json!(view.projection);
                notes.push(format!("Projection: {}, the one {} shows.", view.projection, view.named()));
            }
        }
        None if matches!(tool, "compare" | "set_part" | "screenshot") && !input["projection"].is_string() => {
            return Err(format!(
                "Name a projection: {} to take it from (list_projections lists them)",
                absent.missing
            ));
        }
        _ => {}
    }
    Ok(())
}

/// The revisions the viewer shows for `compare` and `screenshot` when none
/// are given, and a note saying whether the revisions are the viewer's.
fn default_revisions(tool: &str, input: &mut Value, shown: Option<&ViewDefaults>, absent: Absent, notes: &mut Vec<String>) {
    let named = shown.map_or("the viewer", ViewDefaults::named);
    let pair = shown.and_then(|view| view.pair.clone());
    let shown_text = pair.as_ref().and_then(|(before, after)| {
        before
            .as_deref()
            .map(|before| format!("{} → {}", short_revision(before), short_revision(after)))
    });
    let choice = shown.map(|view| view.compared.clone()).unwrap_or_default();
    let given = input["before"].is_string() || input["after"].is_string();
    match (&pair, given) {
        (Some((Some(before), after)), false) => {
            input["before"] = json!(before);
            input["after"] = json!(after);
            notes.push(format!(
                "Revisions: {}, the ones {named} shows ({choice}). This is the comparison on the person's screen.",
                shown_text.unwrap_or_default()
            ));
        }
        (Some((None, after)), false) if tool == "screenshot" => {
            input["after"] = json!(after);
            notes.push(format!(
                "Revision: {}, the one {named} shows ({choice}).",
                short_revision(after)
            ));
        }
        (Some((None, after)), false) => notes.push(format!(
            "{} shows one revision ({choice}: {}) and compares nothing, so these are the revisions Projections suggests: not what is on the person's screen.",
            capitalized(named),
            short_revision(after)
        )),
        (None, false) => notes.push(format!(
            "Revisions: the ones Projections suggests ({}).",
            if shown.is_some() {
                format!("{named} shows a scenario")
            } else {
                absent.suggested.to_owned()
            }
        )),
        (pair, true) => {
            if let Some((Some(before), after)) = pair {
                let asked = (
                    input["before"].as_str(),
                    input["after"].as_str().unwrap_or("working-tree"),
                );
                let matches = (asked.0 == Some(before.as_str())
                    || asked.0 == Some(short_revision(before)))
                    && (asked.1 == after || asked.1 == short_revision(after));
                notes.push(if matches {
                    format!(
                        "Revisions: {}, the ones {named} shows.",
                        shown_text.unwrap_or_default()
                    )
                } else {
                    format!(
                        "Revisions: as asked. Not the comparison {named} shows ({choice}: {}): don't present it as the one on screen.",
                        shown_text.unwrap_or_default()
                    )
                });
            }
        }
    }
}

/// The viewer's mode, progress, theme and size, for a screenshot of the
/// projection it shows.
fn default_screenshot(input: &mut Value, view: &ViewDefaults) {
    // The view's width exactly, and its height as the most the image is, which hugs its content up to it; unless the
    // request sizes that axis itself.
    let (sized_across, sized_down) = (input.get("maxWidth").is_some(), input.get("height").is_some());
    let mut fill = |key: &str, value: Value| {
        if input.get(key).is_none() && !value.is_null() {
            input[key] = value;
        }
    };
    fill("mode", json!(view.mode.as_deref().filter(|mode| *mode != "swipe")));
    fill("progress", json!(view.progress));
    fill("colorMode", json!(view.theme));
    fill(
        "width",
        json!(view.width.filter(|_| !sized_across).map(|width| width.clamp(320, 2560))),
    );
    fill(
        "maxHeight",
        json!(view.height.filter(|_| !sized_down).map(|height| height.clamp(240, 1600))),
    );
}

/// A note naming the part the shown projection uses, for `describe_part`
/// without an ID.
fn shown_part(view: &ViewDefaults, part: &str) -> String {
    let value = &view.parts[part];
    format!(
        "The projection {} shows ({}) uses {}; pass its ID to describe it.",
        view.named(),
        view.projection,
        if value.is_null() {
            format!("the default {part}")
        } else {
            format!("the {part} {}", part_text(part, value))
        }
    )
}

/// The projection a tool was given; tools that default it to the current view
/// have it by now, unless nothing is shown.
pub(super) fn projection_of(input: &Value) -> Result<&str, Failure> {
    input["projection"]
        .as_str()
        .ok_or_else(|| Failure::from("Name a projection: nothing is shown to take it from (list_projections lists them)"))
}
