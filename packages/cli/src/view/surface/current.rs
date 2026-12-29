//! `current_view` for the viewer: what it shows, in the shape VS Code's
//! projection tabs say it (`packages/integrations/vscode/src/current-view/types.ts`).

use serde_json::{Value, json};

use super::{definition, page, viewer_words};
use crate::renderer_builds::{BuildState, Phase};
use crate::tools::{Outcome, capitalized};
use crate::view::{NamedView, Shared, control_state};

/// Answers `current_view` for a viewer this process runs; with `why`, says why no page counts as open when none does.
pub(super) async fn current(shared: &Shared, view_of: &NamedView, why: bool) -> Outcome {
    // What it shows, as the repository stands now: a commit since moved `HEAD`, or edits changed the counts.
    crate::view::show::redescribe(shared, view_of).await;
    let control = control_state(shared, view_of);
    let state = &control["state"];
    let others = others_line(&control);
    let Some(projection) = state["projection"].as_str() else {
        let mut text = format!(
            "{} is running ({}) but shows nothing yet. Show the person a projection with open_projection{}.\n",
            capitalized(&viewer_words(view_of)),
            control["url"].as_str().unwrap_or_default(),
            if view_of.is_default() {
                String::new()
            } else {
                format!(" and viewer {}", view_of.name)
            },
        );
        if let Some(others) = &others {
            text.push_str(others);
            text.push('\n');
        }
        return Outcome::new(
            text,
            json!({"shown": false, "viewer": control["viewer"], "url": control["url"], "viewers": control["viewers"]}),
        );
    };
    let document = view_of.document();
    let description = &state["description"];
    // The definition the view applies, as the description says: its metadata is that revision's.
    let revision = description["definition"]["revision"].as_str().unwrap_or("working-tree");
    let definition = match &document {
        Some(opened) => crate::document_renderer::definition(&opened.document).clone(),
        None => definition(shared, projection, revision).await,
    };
    let title = state["title"].as_str().unwrap_or(projection);
    let pages = control["pages"].as_u64().unwrap_or(0);
    let page = &control["page"];
    let view = &page["view"];
    let summary = &page["summary"];
    let mut lines = vec![heading(shared, view_of, &control, title, projection, pages)];
    if pages == 0 && why {
        lines.extend(crate::view::seen::explain(&control["seen"]));
    }
    if state["chosenBy"] == "person" {
        lines.push(
            "The person chose this projection themselves, from the page's title menu; it replaces the one you showed there.".to_owned(),
        );
    }
    if let Some(description) = definition["description"].as_str() {
        lines.push(format!("What it shows: {description}"));
    }
    match &document {
        Some(opened) => lines.push(format!(
            "Document: {}, a saved {}, drawn with {}. Nothing is extracted or compared: refresh reads the file again.",
            opened.path.display(),
            if opened.document["format"] == "projections.comparison" {
                "comparison"
            } else {
                "extraction"
            },
            opened.renderer_words()
        )),
        None => lines.push(definition_line(shared, projection, &definition)),
    }
    let compared = state["compared"].as_str().unwrap_or_default();
    let (before, after) = (state["before"].as_str(), state["after"].as_str().unwrap_or("working-tree"));
    let commit = |side: &Value| side["commit"].as_str().map(str::to_owned);
    lines.extend(crate::history::describe::showing_lines(description, state["scenario"].as_str()));
    let current_page = !page.is_null() && summary["projection"]["id"] == projection;
    // What the page reported, quoted as such (`page::quoted`).
    let mut reported = Vec::new();
    if current_page {
        page::describe(
            &mut reported,
            view,
            summary,
            description["definition"]["text"].as_str().unwrap_or("the working tree's"),
        );
    } else {
        lines.push(
            "No page shows it yet, so its mode, selection and counts aren't known: open the URL for the person, or screenshot renders it."
                .to_owned(),
        );
    }
    // The theme is the page's, whatever it shows: a page still loading the projection has already taken its link's seed
    // or ignored it, and reported so.
    if let Some(line) = theme_line(&page["theme"]) {
        reported.push(line);
    }
    page::quoted(&mut lines, &reported);
    let builds = shared.service.renderer_builds();
    let build = builds.as_ref().and_then(|builds| builds.state(projection));
    let bundled = builds.is_some_and(|builds| builds.bundled(projection));
    if let Some(build) = &build {
        lines.push(build_line(build, bundled));
    }
    lines.push(if document.is_some() {
        format!(
            "screenshot{} renders this document; compare, check and set_part work on the repository's projections, not on it.",
            if view_of.is_default() { String::new() } else { format!(" with viewer {}", view_of.name) }
        )
    } else if view_of.is_default() {
        "compare, check, screenshot and set_part default to this projection, and compare without before and after compares exactly these revisions."
            .to_owned()
    } else {
        format!("screenshot with viewer {} renders this view; compare, check and set_part default to the default viewer's projection.", view_of.name)
    });
    if let Some(others) = others {
        lines.push(others);
    }
    Outcome::new(
        format!("{}\n", lines.join("\n")),
        json!({
            "shown": true,
            "surface": "viewer",
            "viewer": control["viewer"],
            "url": control["url"],
            "chosenBy": state["chosenBy"],
            "viewers": control["viewers"],
            "pages": pages,
            "seen": control["seen"],
            "projection": projection,
            "title": title,
            "choice": state["choice"],
            "compared": compared,
            "before": before.map(|before| json!({"ref": before, "commit": commit(&description["before"])})),
            "after": json!({"ref": after, "commit": commit(&description["after"])}),
            "description": description,
            "scenario": state["scenario"],
            "mode": if current_page { view["mode"].clone() } else { state["mode"].clone() },
            "selection": if current_page { view["selection"].clone() } else { Value::Null },
            "page": if current_page { view.clone() } else { Value::Null },
            "failures": if current_page { summary["failures"].clone() } else { Value::Null },
            "document": document.as_ref().map(|opened| json!({
                "path": opened.path.display().to_string(),
                "format": opened.document["format"],
                "renderer": opened.bundle.as_ref().map_or_else(|| json!({"builtIn": definition["renderer"]}), |bundle| json!({"bundle": bundle.display().to_string()})),
            })),
            "rendererBuild": build.map(|build| json!({"phase": build.phase.name(), "error": build.error, "script": build.script, "package": build.package, "bundled": bundled})),
        }),
    )
}

/// What colors the page, when its link has a theme (`?theme=`): the built-in theme it names, the seed, or why the page
/// ignored it.
fn theme_line(theme: &Value) -> Option<String> {
    if let Some(name) = theme["builtIn"].as_str() {
        return Some(format!("Theme: the built-in theme {name}, which the page's link names (?theme=)."));
    } else if theme["seeded"] == true {
        return Some("Theme: the theme seed in the page's link (?theme=) colors it.".to_owned());
    }
    theme["ignored"].as_str().map(|error| {
        format!("Theme: the page ignored the theme seed in its link and keeps its own theme: {error}. Show it again with a valid --theme.")
    })
}

/// The other viewers the server has, and what each shows; none when it has only this one.
fn others_line(control: &Value) -> Option<String> {
    let others: Vec<String> = control["viewers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|other| other["name"] != control["viewer"])
        .filter(|other| other["name"] != crate::view::DEFAULT_VIEWER || !other["projection"].is_null())
        .map(|other| {
            let name = other["name"].as_str().unwrap_or_default();
            let shows = match other["projection"].as_str() {
                Some(projection) => format!("{projection} ({})", other["compared"].as_str().unwrap_or_default()),
                None => "nothing".to_owned(),
            };
            let pages = match other["pages"].as_u64().unwrap_or(0) {
                0 => "no page open".to_owned(),
                1 => "one page open".to_owned(),
                count => format!("{count} pages open"),
            };
            format!("{name} shows {shows} at {}, {pages}", other["url"].as_str().unwrap_or_default())
        })
        .collect();
    (!others.is_empty()).then(|| format!("Other viewers (current_view with viewer reads one): {}.", others.join("; ")))
}

/// Where the viewer shows what, and how many pages are open.
fn heading(shared: &Shared, view_of: &NamedView, control: &Value, title: &str, projection: &str, pages: u64) -> String {
    let folder = shared
        .service
        .repository()
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    format!(
        "{} shows \"{title}\" (projection {projection}) in {folder}, at {}; {}.",
        capitalized(&viewer_words(view_of)),
        control["url"].as_str().unwrap_or_default(),
        match pages {
            0 => "no page is open".to_owned(),
            1 => "one page is open".to_owned(),
            count => format!("{count} pages are open, mirroring one another"),
        }
    )
}

/// The file that defines the projection and its parts.
fn definition_line(shared: &Shared, projection: &str, definition: &Value) -> String {
    let parts: Vec<String> = [("extractor", &definition["extractor"]), ("renderer", &definition["renderer"])]
        .iter()
        .filter(|(_, value)| !value.is_null())
        .map(|(name, value)| format!("{name} {}", crate::tools::part_text(name, value)))
        .chain(std::iter::once(match &definition["comparator"] {
            Value::Null => "the default comparator".to_owned(),
            value => format!("comparator {}", crate::tools::part_text("comparator", value)),
        }))
        .collect();
    let file = definition_file(shared.service.repository(), projection);
    format!(
        "Definition: {}; {}.",
        file.as_deref().unwrap_or("a built-in default"),
        parts.join(", ")
    )
}

/// The repository-relative file that defines `projection`, as VS Code finds it.
fn definition_file(root: &std::path::Path, projection: &str) -> Option<String> {
    crate::project::directories().into_iter().find_map(|directory| {
        crate::layout::definition_files_on_disk(root, &directory)
            .into_iter()
            .find_map(|(path, _)| {
                let value: Value = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
                let relative = path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
                (value["id"] == projection).then_some(relative)
            })
    })
}

/// What the page tells its reader about a failed build ([`BuildState::shown_to_reader`]).
fn page_says(build: &BuildState, bundled: bool) -> &'static str {
    if !build.shown_to_reader(bundled) {
        "Nothing ran, so the page shows the renderer's bundle as it is and says nothing of the build."
    } else if bundled {
        "The page shows the renderer's last bundle, which may not have the latest sources, and says only that the renderer didn't rebuild."
    } else {
        "The page says only that the renderer didn't build."
    }
}

/// The shown projection's custom renderer build.
fn build_line(build: &BuildState, bundled: bool) -> String {
    let how = format!(
        "npm run {}{}",
        build.script.as_deref().unwrap_or("build"),
        build.package.as_deref().map(|package| format!(" in {package}")).unwrap_or_default()
    );
    match build.phase {
        Phase::Building => format!("Renderer build: building ({how})."),
        Phase::Built => format!("Renderer build: built ({how}); the page reloads the renderer when its bundle changes."),
        Phase::Failed => format!(
            "Renderer build: failed ({how}): {}. {}",
            build.error.as_deref().unwrap_or("see its output").trim_end_matches('.'),
            page_says(build, bundled)
        ),
        Phase::Untrusted => format!(
            "Renderer build: saving its sources would rebuild it ({how}), which runs repository code: the viewer runs without --trust. {}",
            page::RESTART_WITH_TRUST
        ),
    }
}
