//! The `--pr-artifact` page: the `--html` page as a pull request's Artifacts tab shows it.

use serde_json::Value;

use super::{asset, html_text, license_comment, packed, title};
use crate::render;

mod constants;

use constants::MARK;

/// The indicator's layer: over the view's stage and chrome (none above 30), under its menus and tooltips (50).
const LOADING_LAYER: u32 = 40;

/// GitHub's canvas, light and dark (its `bgColor-default`), the page's first paint before its stylesheet loads.
const CANVAS_LIGHT: &str = "#ffffff";
const CANVAS_DARK: &str = "#0d1117";
/// GitHub's text (`fgColor-default`) and muted text (`fgColor-muted`), light and dark, as the host's GitHub theme has them.
const TEXT_LIGHT: &str = "#1f2328";
const TEXT_DARK: &str = "#f0f6fc";
const MUTED_LIGHT: &str = "#59636e";
const MUTED_DARK: &str = "#9198a1";
/// How long the fallback (the summary) waits to show, in case the page's scripts never run.
const FALLBACK_DELAY: &str = "2s";
/// How long the indicator shows before it adds that loading is taking longer than usual.
const SLOW_DELAY: &str = "15s";
/// One turn of the indicator's spinner, as the host's `LoadingStatus` turns.
const SPIN: &str = "900ms";
/// The indicator's fade over the drawing, as the Inspector's `loadingFadeMs` times it.
const LOADING_FADE: &str = "180ms ease-out";

/// What the indicator says: while the page loads, once that takes long, and when the page couldn't start.
const LOADING_LABEL: &str = "Loading projection…";
const SLOW_LABEL: &str = "This is taking longer than usual.";
const FAILED_LABEL: &str = "This projection couldn't load.";
/// What the fallback says above the summary.
const NO_SCRIPTS_LABEL: &str = "This projection needs JavaScript to draw.";

/// The indicator's spinner (a faint ring and a turning arc), its reduced-motion hourglass and the failure's warning
/// sign: the host's `LoadingStatus` icons.
const SPINNER: &str = r#"<svg class="projections-loading-spinner" aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="2"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>"#;
const HOURGLASS: &str = r#"<svg class="projections-loading-hourglass" aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M6 3h12M6 21h12M7.5 3 12 12l-4.5 9M16.5 3 12 12l4.5 9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>"#;
const WARNING: &str = r#"<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 8v5M12 16.5v.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M10.3 3.6 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>"#;

/// What a pull request artifact shows besides the viewer.
///
/// GitHub's preview runs the page's HTML in a frame that allows inline scripts but no WebAssembly, Workers, network
/// or `blob:` frames, and inserts it as the body's `innerHTML`, where `<script>` elements never run. So the page holds
/// the engine as JavaScript, loads renderer frames as `srcdoc`, takes GitHub's look, starts its scripts from one image's
/// `onload` (the only part that depends on how the preview inserts it), and shows a loading indicator from its first
/// paint, with no script, until the view has drawn. Where scripts never run, the comparison in words shows instead.
pub struct PrArtifact {
    /// The comparison in words, as the CLI prints it.
    pub summary: String,
    /// Whether the page's opening comment starts with the Projections mark ([`MARK`]), drawn in text.
    pub mark: bool,
}

impl PrArtifact {
    /// The page for `document`: the comparison (or extraction) in words, as the CLI prints it, its opening comment
    /// starting with the Projections mark when `mark` is set.
    pub fn of(document: &Value, mark: bool) -> Self {
        let summary = if document["format"] == "projections.comparison" {
            render::comparison(document, &[])
        } else {
            render::extraction(document)
        };
        Self { summary, mark }
    }
}

/// GitHub's preview policy for `embedded_html` artifacts, so the page behaves the same opened from a file.
const PR_ARTIFACT_POLICY: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/// What the opening comment tells a reader of GitHub's Code view, which shows a pull request artifact's source.
const PREVIEW: &str = "To explore it in the viewer, switch this artifact from Code to Preview.";

/// Where a pull request artifact's reader learns more about Projections.
const HOMEPAGE: &str = "https://github.com/githubnext/projections";

/// Inflates the page script and the viewer's stylesheet, gzipped in base64 in `#projections-page` and
/// `#projections-style`, adds the stylesheet and runs the script as an inline module, which GitHub's policy allows
/// (`script-src 'unsafe-inline'`). A classic script, so it runs where the loader copies it as well as where the page
/// opens from a file. It decodes the base64 in a plain loop: `Uint8Array.from` with a function calls it once a byte,
/// which is slower by tens of milliseconds for the page script.
const PR_ARTIFACT_BOOT: &str = concat!(
    "(()=>{const b=i=>{const s=atob(document.getElementById(i).textContent),u=new Uint8Array(s.length);",
    "for(let k=s.length;k--;)u[k]=s.charCodeAt(k);return u};",
    "const t=i=>new Response(new Blob([b(i)]).stream().pipeThrough(new DecompressionStream('gzip'))).text();",
    "Promise.all([t('projections-page'),t('projections-style')]).then(([p,c])=>{const s=document.createElement('style');",
    "s.textContent=c;document.head.append(s);const m=document.createElement('script');m.type='module';m.textContent=p;",
    "document.body.append(m)})})()",
);

/// Starts the page's scripts where GitHub's preview inserted them as `innerHTML`, where they never run: an image's
/// `onload` handler does, and replaces each `data-projections-boot` script with a copy, which runs. Where the scripts
/// already ran (a browser opening the file), the page's runtime is there and it does nothing.
const PR_ARTIFACT_LOADER: &str = r#"<img alt="" hidden src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" onload="if(!window.projectionsExport)for(const s of document.querySelectorAll('script[data-projections-boot]')){const n=document.createElement('script');n.type=s.type;n.textContent=s.textContent;s.replaceWith(n)}">"#;

/// A revision as a reader recognizes it: a commit's first 12 characters, else its ref.
fn revision(extraction: &Value) -> Option<String> {
    let revision = &extraction["provenance"]["revision"];
    let name = match revision["commit"].as_str() {
        Some(commit) => format!("commit {}", &commit[..commit.len().min(12)]),
        None => revision["ref"].as_str()?.to_owned(),
    };
    Some(if revision["dirty"] == true {
        format!("{name} with uncommitted changes")
    } else {
        name
    })
}

/// The first thing GitHub's Code view shows of a pull request artifact, where a reader lands first: the Projections
/// mark, when `mark` is set, then what the file is, for someone deciding whether to trust it, the comparison in brief
/// ([`render::brief`]), and how to see the viewer.
fn comment(document: &Value, mark: bool) -> String {
    let comparison = document["format"] == "projections.comparison";
    let projection = if comparison {
        &document["after"]["projection"]
    } else {
        &document["projection"]
    };
    let id = projection["id"].as_str().unwrap_or("projection");
    let name = projection["title"].as_str().filter(|title| !title.is_empty()).unwrap_or(id);
    let what = if comparison {
        match (revision(&document["before"]), revision(&document["after"])) {
            (Some(before), Some(after)) => format!(", comparing {before} with {after}"),
            _ => String::new(),
        }
    } else {
        revision(document).map(|revision| format!(", at {revision}")).unwrap_or_default()
    };
    let mark = if mark { format!("{}\n\n", MARK.join("\n")) } else { String::new() };
    let brief = render::brief(document).join("\n");
    // `html_text` escapes `>`, so no text from the document can end the comment, and the mark has no `--`.
    format!(
        "<!--\n{mark}A Projections viewer, published as a pull request artifact: {name} (projection {id}){what}.\n\n{brief}\n\n{PREVIEW}\nMade with Projections {version}. It makes no network requests: everything it shows is in this file.\nMore: {HOMEPAGE}\n-->",
        name = html_text(name),
        id = html_text(id),
        what = html_text(&what),
        brief = html_text(&brief),
        version = html_text(crate::VERSION),
    )
}

/// What the page carries for its viewer, each as its element holds it: the export data (JSON), and the notices, the
/// page script and the viewer's stylesheet, each gzipped in base64.
struct Parts<'a> {
    data: &'a str,
    notices: &'a str,
    script: &'a str,
    style: &'a str,
}

/// The page for a pull request's Artifacts tab, with its export `data` and `notices`. The page script and the viewer's
/// stylesheet are gzipped too, which the page's boot script inflates and runs: a third of their size, which GitHub
/// must download whole before it shows the page.
pub(super) fn html(document: &Value, artifact: &PrArtifact, data: &str, notices: &str) -> anyhow::Result<String> {
    let parts = Parts {
        data,
        notices,
        script: &packed(&asset("export/page.js")?)?,
        style: &packed(&asset("mount.css")?)?,
    };
    Ok(page(document, artifact, &parts))
}

/// The page for a pull request's Artifacts tab: the comparison in words first, which shows only where its scripts never
/// run, and the loading indicator, which shows from the first paint until the view has drawn; then the viewer.
fn page(document: &Value, artifact: &PrArtifact, parts: &Parts) -> String {
    let Parts {
        data,
        notices,
        script,
        style,
    } = parts;
    format!(
        r#"{comment}
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<style>
:root, html, body {{ color-scheme: light dark !important; background: {CANVAS_LIGHT} !important; color: {TEXT_LIGHT}; }}
@media (prefers-color-scheme: dark) {{ :root, html, body {{ background: {CANVAS_DARK} !important; color: {TEXT_DARK}; }} }}
html, body {{ margin: 0; min-height: 100%; }}
@keyframes projections-reveal {{ from {{ visibility: hidden; }} }}
@keyframes projections-yield {{ to {{ visibility: hidden; }} }}
@keyframes projections-spin {{ to {{ transform: rotate(1turn); }} }}
.projections-fallback {{ display: flex; flex-direction: column; gap: 16px; margin: 0; padding: 16px; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; animation: projections-reveal 0s {FALLBACK_DELAY} both; }}
.projections-fallback p {{ margin: 0; }}
.projections-fallback pre {{ margin: 0; white-space: pre-wrap; font: 12px/1.5 ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; }}
.projections-loading {{ position: fixed; inset: 0; z-index: {LOADING_LAYER}; display: flex; align-items: center; justify-content: center; box-sizing: border-box; padding: 16px; pointer-events: none; transition: opacity {LOADING_FADE}; }}
.projections-loading {{ background: {CANVAS_LIGHT}; color: {MUTED_LIGHT}; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; text-align: center; }}
@media (prefers-color-scheme: dark) {{ .projections-loading {{ background: {CANVAS_DARK}; color: {MUTED_DARK}; }} }}
.projections-loading[data-leaving] {{ opacity: 0; }}
body:has(> #root > .projections-fallback) > .projections-loading {{ animation: projections-yield 0s {FALLBACK_DELAY} both; }}
.projections-loading-content {{ position: relative; display: flex; flex-direction: column; align-items: center; gap: 8px; max-width: 40ch; }}
.projections-loading-spinner {{ flex: none; animation: projections-spin {SPIN} linear infinite; }}
.projections-loading-hourglass {{ display: none; flex: none; }}
.projections-loading-slow {{ position: absolute; inset-block-start: 100%; margin-block-start: 8px; white-space: nowrap; font-size: 0.875em; animation: projections-reveal 0s {SLOW_DELAY} both; }}
.projections-loading-failure {{ display: none; flex-direction: column; align-items: center; gap: 8px; max-width: 48ch; }}
.projections-loading-failure strong {{ color: {TEXT_LIGHT}; font-weight: 600; }}
@media (prefers-color-scheme: dark) {{ .projections-loading-failure strong {{ color: {TEXT_DARK}; }} }}
.projections-loading-reason {{ font-size: 0.875em; overflow-wrap: anywhere; }}
.projections-loading[data-failed] {{ pointer-events: auto; }}
.projections-loading[data-failed] .projections-loading-content {{ display: none; }}
.projections-loading[data-failed] .projections-loading-failure {{ display: flex; }}
@media (prefers-reduced-motion: reduce) {{ .projections-loading {{ transition: none; }} .projections-loading-spinner {{ display: none; }} .projections-loading-hourglass {{ display: block; }} }}
</style>
<meta http-equiv="Content-Security-Policy" content="{PR_ARTIFACT_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Projections {version}">
<title>{title}</title>
</head>
<body>
<div id="root"><div class="projections-fallback"><p>{NO_SCRIPTS_LABEL}</p><pre>{summary}</pre></div></div>
<div class="projections-loading" role="status" aria-live="polite"><div class="projections-loading-content">{SPINNER}{HOURGLASS}<span class="projections-loading-label">{LOADING_LABEL}</span><span class="projections-loading-slow">{SLOW_LABEL}</span></div><div class="projections-loading-failure">{WARNING}<strong>{FAILED_LABEL}</strong><span class="projections-loading-reason"></span></div></div>
{license}
<script type="application/json" id="projections-export">{data}</script>
<script type="application/gzip" id="projections-notices">{notices}</script>
<script type="application/gzip" id="projections-style">{style}</script>
<script type="application/gzip" id="projections-page">{script}</script>
<script data-projections-boot>{PR_ARTIFACT_BOOT}</script>
<script>window.projectionsExport = true</script>
{PR_ARTIFACT_LOADER}
</body>
</html>
"#,
        comment = comment(document, artifact.mark),
        version = html_text(crate::VERSION),
        title = html_text(&title(document)),
        summary = html_text(&artifact.summary),
        license = license_comment(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_pull_request_artifact_opens_on_what_it_is_then_the_comparison_in_words() {
        let side = |commit: &str| json!({"projection": {"id": "deps", "title": "Deps -->"}, "provenance": {"revision": {"kind": "commit", "commit": commit}}});
        let document = json!({"format": "projections.comparison", "before": side("aaaaaaaaaaaaaaaa"), "after": side("bbbbbbbbbbbbbbbb")});
        let artifact = PrArtifact {
            summary: "Added <x>".into(),
            mark: true,
        };
        let comment = comment(&document, true);
        assert!(
            comment.contains("(projection deps), comparing commit aaaaaaaaaaaa with commit bbbbbbbbbbbb."),
            "{comment}"
        );
        assert!(comment.contains("no network requests") && comment.ends_with("More: https://github.com/githubnext/projections\n-->"));
        // A title can't end the comment early.
        assert_eq!(comment.matches("-->").count(), 1, "{comment}");
        let parts = Parts {
            data: "{}",
            notices: "",
            script: "c2NyaXB0",
            style: "c3R5bGU=",
        };
        let html = page(&document, &artifact, &parts);
        // The comment comes first, before the doctype, which a comment may precede without changing how the page parses.
        assert!(html.starts_with(&format!("{comment}\n<!doctype html>\n")));
        // The summary comes before the long lines: the viewer's style and every script.
        let summary = html.find("Added &lt;x&gt;").unwrap();
        for after in ["c3R5bGU=", "c2NyaXB0", "<script"] {
            assert!(summary < html.find(after).unwrap(), "{after}");
        }
    }

    #[test]
    fn a_pull_request_artifact_shows_its_loading_indicator_before_any_script_and_no_still() {
        let document = json!({"format": "projections.extraction", "projection": {"id": "deps"}});
        let artifact = PrArtifact {
            summary: "1 change".into(),
            mark: false,
        };
        let parts = Parts {
            data: "{}",
            notices: "",
            script: "c2NyaXB0",
            style: "c3R5bGU=",
        };
        let html = page(&document, &artifact, &parts);
        // In the HTML, styled by the page's own first stylesheet: no script draws it.
        let indicator = html
            .find(r#"<div class="projections-loading" role="status" aria-live="polite">"#)
            .expect(&html);
        assert!(html.find(".projections-loading {").unwrap() < indicator);
        assert!(indicator < html.find("<script").unwrap());
        assert!(html.contains(r#"<span class="projections-loading-label">Loading projection…</span>"#));
        assert!(html.contains("This is taking longer than usual.") && html.contains("This projection couldn't load."));
        // Over the whole page, toolbar included, so the view's chrome never settles in sight; static under reduced motion.
        assert!(html.contains(".projections-loading { position: fixed; inset: 0;"));
        assert!(html.contains("@media (prefers-reduced-motion: reduce) { .projections-loading { transition: none; } .projections-loading-spinner { display: none; }"));
        // Where scripts never run, it gives way to the summary in words; the page holds no picture.
        assert!(html.contains("<p>This projection needs JavaScript to draw.</p><pre>1 change</pre>"));
        assert!(!html.contains("<picture") && !html.contains("<img alt=\"The comparison"));
    }

    #[test]
    fn the_opening_comment_says_what_changed_and_how_to_see_the_viewer() {
        // 11 packages added, after a relationship the comparator put first; one package's label is markup.
        let package = |n: usize| {
            let label = if n == 0 { "<b>".to_owned() } else { format!("pkg-{n}") };
            json!({"id": format!("p{n}"), "kind": "package", "label": label})
        };
        let entities: Vec<Value> = (0..11).map(package).collect();
        let extraction = |entities: Vec<Value>, relationships: Value| json!({"schema": "graph/v0", "entities": entities, "relationships": relationships});
        let side = |extraction: Value| json!({"projection": {"id": "deps"}, "extraction": extraction});
        let relationship = json!([{"id": "r", "from": "p1", "to": "p2", "kind": "uses"}]);
        let mut changes = vec![json!({"id": "c-r", "collection": "relationships", "status": "added", "after": ["r"]})];
        changes.extend(
            (0..11).map(|n| json!({"id": format!("c{n}"), "collection": "entities", "status": "added", "after": [format!("p{n}")]})),
        );
        let order: Vec<Value> = changes.iter().map(|change| change["id"].clone()).collect();
        let document = json!({
            "format": "projections.comparison",
            "before": side(extraction(vec![package(1), package(2)], json!([]))),
            "after": side(extraction(entities, relationship)),
            "comparison": {"changes": changes, "steps": [{"kind": "add", "changes": order}]},
        });
        let comment = comment(&document, false);
        let lines: Vec<&str> = comment.lines().collect();
        let counts = lines.iter().position(|line| *line == "12 changes: 12 added.").expect(&comment);
        // The first few by name and kind, the items before the relationship the comparator put first, then how many
        // more; the label is escaped.
        assert_eq!(lines[counts + 1], "  + &lt;b&gt; (package)");
        assert_eq!(lines[counts + 4], "  + pkg-3 (package)");
        assert_eq!(lines[counts + 5], "    …and 8 more added.");
        assert!(lines.contains(&PREVIEW), "{comment}");
        assert_eq!(comment.matches("-->").count(), 1, "{comment}");
    }

    #[test]
    fn the_opening_comment_starts_with_the_mark_unless_it_is_left_out() {
        for line in MARK {
            assert!(line.chars().count() <= constants::MARK_COLUMNS, "{line:?}");
            assert_eq!(line.trim_end(), *line, "trailing spaces: {line:?}");
            assert!(line.chars().all(|character| character == '#' || character == ' '), "{line:?}");
        }
        let document = json!({"projection": {"id": "deps"}, "provenance": {"revision": {"kind": "commit", "commit": "a".repeat(40)}}});
        let marked = comment(&document, true);
        let plain = comment(&document, false);
        let text = plain.strip_prefix("<!--\n").unwrap();
        assert!(text.starts_with("A Projections viewer"), "{plain}");
        assert_eq!(marked, format!("<!--\n{}\n\n{text}", MARK.join("\n")));
        // Only the comment's own delimiters: `--` anywhere else would end it.
        assert_eq!(marked.matches("--").count(), 2, "{marked}");
    }
}
