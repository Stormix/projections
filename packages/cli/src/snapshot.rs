//! `--png` on `projections show` and `compare`: renders a projection's real renderer bundle in a
//! headless browser and returns a PNG.
//!
//! The document (an extraction or comparison the CLI computed, or a saved one)
//! is read by a headless page (`headless`) from the in-process Inspector
//! service in document mode, with the Inspector's page and renderer policies
//! (CSP, sandboxed frames), and no listener. Its chrome-free
//! `?view=snapshot` page presents the document through the host's stage and marks
//! `<html data-projections-snapshot="ready">` once every pane has acknowledged
//! painting the requested progress and fonts are loaded. The capture waits for
//! that marker, then for two identical consecutive screenshots.
//!
//! By default the page frames everything in one rounded card (`Frame::Card`) on
//! no background, captured with alpha so the image drops onto any page; a matte
//! fills the corners instead for formats without alpha.

use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

use crate::browser::{self, Browser, LaunchOptions, Page, Transport};
use crate::headless::{self, Host};
use crate::runtime::DefinitionSource;
use crate::service::InspectorOptions;

mod card;
mod drawn;
mod fitting;
mod height;
mod hugging;
mod late;
mod page;
mod paint;
mod raster;
mod readiness;
mod recording;
mod reuse;
mod scrolled;
mod settings;
mod size;
mod subjects;
mod themes;
mod width;

pub use drawn::{Drawn, measure_with};
pub use page::{PageRequest, page};
pub use recording::{PlaybackFrame, Recording, record};

pub use late::paint_timeout;
pub use settings::{CustomRenderer, Focus, FocusOn, Frame, Look, MAX_PIXELS, Mode, Theme, matte, validate_settings};
pub use size::{Extent, Size};
pub use themes::render_themes;
pub use width::{NARROWEST, READABLE};

/// What to render and how.
pub struct Request {
    /// A `projections.extraction` or `projections.comparison` document.
    pub document: Value,
    /// The repository a custom renderer bundle is read from.
    pub repo: PathBuf,
    /// Whether custom renderers, which are repository code, may run.
    pub trust: bool,
    /// Which revision's definition explains a comparison; it supplies the custom renderer.
    pub definition: DefinitionSource,
    /// The revision whose definition supplies the custom renderer, when it is not the document's own: one side of a
    /// comparison keeps the comparison's definition revision (see `side`).
    pub definition_revision: Option<String>,
    /// A saved document's custom renderer as a built bundle directory (see [`crate::document_renderer`]), served
    /// instead of the repository's.
    pub renderer_bundle: Option<PathBuf>,
    /// Whether the document's custom renderer draws it, or is left out for the built-in renderer for its schema.
    pub custom_renderer: CustomRenderer,
    /// The Inspector's browser assets.
    pub assets: PathBuf,
    /// The comparison mode; omitted, animated when the renderer supports it, else its default.
    pub mode: Option<Mode>,
    /// The animated transition's progress, 0 (before) to 1 (after, the default).
    pub progress: Option<f64>,
    /// Where the renderers open their view.
    pub focus: Focus,
    pub theme: Theme,
    /// Whose look it is drawn in.
    pub look: Look,
    /// Whether a card or bare frame is fitted to its content: hugging it, or drawn smaller to fit an exact size. False
    /// draws a bare frame at exactly its size, as a viewer opens it, whatever its content asks for.
    pub fitted: bool,
    pub frame: Frame,
    /// A card frame's corners in this colour (see `matte`) instead of transparent.
    pub matte: Option<String>,
    /// The image's size on each axis, CSS px: exact, capped or hugging its content (see `size`). A card or bare frame
    /// hugs and is drawn smaller to fit; `Frame::Page` is captured at its size as given, which must be exact.
    pub size: Size,
    /// Device pixels per CSS pixel.
    pub scale: f64,
    pub browser: PathBuf,
    pub transport: Transport,
    pub sandbox: browser::Sandbox,
    /// The longest the page may take to become ready.
    pub timeout: Duration,
    pub cancel: Arc<AtomicBool>,
}

pub struct Snapshot {
    pub png: Vec<u8>,
    /// For example that a custom renderer was withheld.
    pub notices: Vec<String>,
    /// For example that the image draws the content too small to read, or cuts it off at its width.
    pub warnings: Vec<String>,
    /// Why the image is not a complete capture, when it isn't: the renderer did not finish painting by `--timeout`, so
    /// it shows the page as it stood (`late::instead`). Never among `warnings`, so a caller can't present the image as
    /// complete by printing them alone: `--png` saves it and fails, and `check --png` fails its image step.
    pub incomplete: Option<String>,
}

/// Rejects settings that can't apply to the document, before any work.
pub fn validate(request: &Request) -> Result<()> {
    validate_settings(request.size, request.scale, request.progress, request.timeout)?;
    size::check_fitted(request.size, request.frame, request.fitted)?;
    if let Some(color) = &request.matte {
        matte(color)?;
        ensure!(request.frame == Frame::Card, "--matte fills the corners of --frame card");
    }
    match request.document["format"].as_str() {
        Some("projections.comparison") => {
            if request.progress.is_some() {
                ensure!(
                    matches!(request.mode, None | Some(Mode::Animated)),
                    "--progress applies to animated comparisons, not --mode {}",
                    request.mode.map(Mode::name).unwrap_or_default()
                );
            }
        }
        Some("projections.extraction") => {
            ensure!(
                request.mode.is_none() && request.progress.is_none(),
                "--mode and --progress apply to comparisons (<BASE>..<HEAD>), not one revision"
            );
            ensure!(
                request.focus.on != Some(FocusOn::Changes),
                "--focus changes applies to comparisons (<BASE>..<HEAD>), not one revision"
            );
        }
        _ => bail!("Snapshots present a projections.extraction or projections.comparison document"),
    }
    Ok(())
}

/// The revision whose definition (and custom renderer) applies to a document:
/// a full commit, or `working-tree`.
pub fn definition_revision(document: &Value, source: DefinitionSource) -> Option<String> {
    let extraction = if document["format"] == "projections.comparison" {
        match source {
            DefinitionSource::Base => &document["before"],
            DefinitionSource::Head => &document["after"],
        }
    } else {
        document
    };
    let revision = &extraction["provenance"]["revision"];
    if revision["kind"] == "working-tree" {
        return Some("working-tree".to_owned());
    }
    revision["commit"]
        .as_str()
        .filter(|commit| {
            [40, 64].contains(&commit.len()) && commit.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .map(str::to_owned)
}

/// One side of a comparison as an extraction document, with the revision whose definition (and custom renderer)
/// the comparison applied to both sides, so the side is drawn by the renderer that explained the comparison.
pub fn side(comparison: &Value, after: bool, source: DefinitionSource) -> Result<(Value, Option<String>)> {
    ensure!(
        comparison["format"] == "projections.comparison",
        "--side selects one side of a comparison: <BASE>..<HEAD>, or a saved projections.comparison"
    );
    let name = if after { "after" } else { "before" };
    let part = comparison[name].clone();
    ensure!(part.is_object(), "The comparison has no {name} extraction");
    Ok((part, definition_revision(comparison, source)))
}

use crate::document_renderer::definition;

fn query(name: &str, value: &str) -> String {
    let encoded: String = value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect();
    format!("&{name}={encoded}")
}

/// Renders the document and returns the PNG. A card or bare frame is as large as its size asks (`size`): hugging the
/// renderer's content, or exactly a size, its content drawn smaller when it is larger than that.
pub async fn render(request: Request) -> Result<Snapshot> {
    render_with(request, &browser::Pool::single_use()).await
}

/// Renders as [`render`] does, in a browser from `browsers`, which keeps it for the next render.
pub async fn render_with(request: Request, browsers: &browser::Pool) -> Result<Snapshot> {
    let mut snapshots = render_themes(request, &[], browsers).await?;
    Ok(snapshots.remove(0))
}

const UNSETTLED: &str = "The renderer kept changing after it acknowledged painting; the snapshot shows its last frame";

struct Prepared {
    capture: Capture,
    /// Whether the document's custom renderer was withheld, so the page draws with the built-in one for its schema.
    withheld: bool,
    /// The service the capture's page reads, closed once it is captured.
    host: Arc<Host>,
    notices: Vec<String>,
}

/// Checks the request and serves its document: the snapshot page's URL (without a progress for `record`) and the host.
async fn prepare(request: Request) -> Result<Prepared> {
    validate(&request)?;
    let mut notices = Vec::new();
    let mut withheld = false;
    let mut parameters = format!(
        "?view=snapshot{}{}",
        query("theme", request.theme.name()),
        query("frame", request.frame.name())
    );
    if request.look == Look::Github {
        parameters += "&look=github";
    }
    if let Some(matte) = &request.matte {
        parameters += &query("matte", matte);
    }
    if let Some(mode) = request.mode {
        parameters += &query("mode", mode.name());
    }
    if let Some(progress) = request.progress {
        parameters += &query("progress", &progress.to_string());
    }
    if let Some(on) = request.focus.on {
        parameters += on.parameters();
    }
    if let Some(entity) = &request.focus.entity {
        ensure!(!entity.is_empty(), "--entity names an item by its ID");
        parameters += &query("entity", entity);
    }
    if request.focus.fit {
        parameters += "&fit=1";
    }
    parameters += &subjects::parameters(&request.repo, &request.document).await?;
    let bundle = crate::document_renderer::bundle(&request.document).map(str::to_owned);
    let left_out = bundle.is_some() && request.custom_renderer == CustomRenderer::LeftOut;
    if left_out {
        // The page draws with the built-in renderer for the extraction's schema, as for a renderer that needs --trust.
        withheld = true;
        parameters += "&withheld=1";
    } else if bundle.is_some() && request.renderer_bundle.is_some() {
        // A bundle directory serves the document's own renderer, whatever revision the page names.
        parameters += &query("definition", "working-tree");
    } else if let Some(bundle) = &bundle {
        let revision = request
            .definition_revision
            .clone()
            .or_else(|| definition_revision(&request.document, request.definition))
            .context("The document does not name the revision of its custom renderer")?;
        let (repo, trust, recorded) = (request.repo.clone(), request.trust, definition(&request.document).clone());
        // Found before the page waits for a renderer frame that would never load.
        let found = tokio::task::spawn_blocking(move || crate::document_renderer::from_repository(&repo, trust, &recorded, &revision))
            .await?
            .with_context(|| format!("Cannot draw with the custom renderer {bundle}"))?;
        parameters += &query("definition", &found.revision);
        if let Some(reason) = found.withheld {
            withheld = true;
            parameters += "&withheld=1";
            notices.push(format!("{reason}; the snapshot uses the built-in renderer for its schema instead"));
        }
    }
    let host = Arc::new(
        Host::new(InspectorOptions {
            repo: request.repo.clone(),
            trust: request.trust,
            document: Some(request.document.clone()),
            custom_renderers: bundle.is_some() && request.renderer_bundle.is_none() && !left_out,
            renderer_bundle: request.renderer_bundle.clone(),
            assets: request.assets.clone(),
            fixtures: None,
            executable: None,
            explore: None,
            candidates: Vec::new(),
            execution: Default::default(),
        })
        .await?,
    );
    let first = request.size.first(size::hugs(request.frame, request.fitted));
    let options = Capture {
        url: format!("{}/{parameters}", headless::ORIGIN),
        host: Some(host.clone()),
        handle: tokio::runtime::Handle::current(),
        browser: request.browser,
        transport: request.transport,
        sandbox: request.sandbox,
        theme: request.theme,
        transparent: request.frame == Frame::Card && request.matte.is_none(),
        width: first[0],
        height: first[1],
        scale: request.scale,
        zoom: 1.0,
        projection: hugging::projection(&request.document),
        hug: false,
        size: request.size,
        widened: None,
        image: None,
        bound: None,
        fills: false,
        grow_limit: None,
        focusable: hugging::unfocused(&request.focus),
        whole: size::whole(&request.focus),
        empty: hugging::empty(&request.document),
        entity: request.focus.entity.clone(),
        framed: false,
        missed: false,
        snapshot: true,
        step: None,
        also: Vec::new(),
        themed: Vec::new(),
        lent: Duration::ZERO,
        timeout: request.timeout,
        cancel: request.cancel,
    };
    Ok(Prepared {
        capture: options,
        withheld,
        host,
        notices,
    })
}

struct Capture {
    url: String,
    /// The in-process host that answers the page's requests; none for a page a server serves (the viewer's).
    host: Option<Arc<Host>>,
    handle: tokio::runtime::Handle,
    browser: PathBuf,
    transport: Transport,
    sandbox: browser::Sandbox,
    theme: Theme,
    /// Captures with alpha: the page has no background, so a card frame's corners stay transparent.
    transparent: bool,
    width: u32,
    height: u32,
    scale: f64,
    /// The share of its size the page is captured at, so a page wider than the image may be fits it (see `width`): the
    /// image's pixels per CSS pixel are `scale` times this. The page itself is drawn at `scale` (`hugging::metrics`).
    zoom: f64,
    /// The projection, as warnings name it.
    projection: String,
    /// Sizes the image to its content as `size` asks (the page's `hug`): the page fitted to the content (`fitting::fit`),
    /// widened when the content is cut off (`width::fit`), and the capture cropped to the image.
    hug: bool,
    /// The image's size on each axis (see `size`).
    size: Size,
    /// The page width, CSS px, a capture that cut the content off widened the page to (`width::widen`).
    widened: Option<u32>,
    /// The image's size, CSS px, once the page is fitted to it (`fitting::fit`): the capture's clip is this at `zoom`'s
    /// inverse. None for a capture of the whole page.
    image: Option<[u32; 2]>,
    /// The axis, and its limit, that drew the content smaller (`zoom` below 1), once the page is fitted.
    bound: Option<(size::Axis, u32)>,
    /// Whether the content fills even the largest page, so its renderer fits it there, smaller than its own size by more
    /// than the zoom says (`width::widen`).
    fills: bool,
    /// The most the page grows to its content's height, CSS px, when less than the tallest page: content whose height
    /// follows its width, at an exact width, is fitted to the box by its renderer, not drawn smaller (`fitting::fit`).
    grow_limit: Option<u32>,
    /// Whether the request asks for no `--focus` or `--fit` (see `hugging::unfocused`): a card the tallest snapshot cuts
    /// off may then suggest `--focus changes`, and one cut at its top or bottom is captured taller (`height`) unless the
    /// image is `framed` on an item.
    focusable: bool,
    /// Whether the request opens the image on all of the content (anything but `--focus changes`), whose own
    /// width a hugging image then takes (`size::measure`).
    whole: bool,
    /// Whether the document draws nothing: no entities or relationships, on either side of a comparison. Its renderers'
    /// empty state is never drawn smaller to fit (`fitting::measure`): there is nothing to shrink.
    empty: bool,
    /// The item the request opens the image on (`--entity`), when it names one.
    entity: Option<String>,
    /// Whether the renderer opened on that item, as it reported once the page was ready (`hugging::open`, the
    /// renderer's `drawn` report saying `focused`): it frames the item and what it connects to at a readable size and
    /// cuts the rest off on purpose, so the image is neither widened (`width::widen`) nor grown (`hugging::fit`) to the
    /// whole content, says nothing of what it cuts off, and nothing suggests `--entity` again
    /// (`hugging::Cropped::notice`). A renderer that doesn't say, or says it draws nothing the ID names, gets the
    /// capture's usual rules and warnings.
    framed: bool,
    /// Whether the renderer said it draws nothing the requested item's ID names, which the capture warns of.
    missed: bool,
    /// Whether the page marks its snapshot readiness (`data-projections-snapshot`, see `readiness`), which a capture
    /// that sees it lapse waits for again; the viewer's own page marks its readiness another way (see `page`).
    snapshot: bool,
    /// The sample of the playback a recording last asked the page to draw in place (`recording::step`), which only a
    /// mark for it is ready at (`readiness::readiness`); none for a page opened at the progress its URL names.
    step: Option<readiness::Step>,
    /// The other themes each capture is drawn in too, from the same layout (see `themes`).
    also: Vec<Theme>,
    /// The captures drawn in their other themes so far (`themes::captured`).
    themed: Vec<themes::Themed>,
    /// How long capturing the other themes has taken so far, which a fit's own time leaves out (`width::fit`).
    lent: Duration,
    timeout: Duration,
    cancel: Arc<AtomicBool>,
}

/// Waits `duration`, or bails when cancelled.
fn pause(cancel: &AtomicBool, duration: Duration) -> Result<()> {
    let end = Instant::now() + duration;
    while Instant::now() < end {
        ensure!(!cancel.load(Ordering::SeqCst), "Cancelled");
        thread::sleep(Duration::from_millis(20).min(end - Instant::now()));
    }
    Ok(())
}

/// The page's snapshot marker (`readiness::Mark`): `ready` (with the viewport, theme and recording step it was ready at), `failed` (with its
/// message) or empty (with what it waits for, when it says), which it also is while the page can't say yet (see `page::probe`).
fn page_state(browser: &mut Browser, session: &str, deadline: Instant) -> Result<readiness::Mark> {
    let text = page::probe(
        browser,
        session,
        "(({projectionsSnapshot, projectionsSnapshotError, projectionsSnapshotViewport, projectionsSnapshotWaiting, \
         projectionsSnapshotTheme, projectionsSnapshotStep}) => JSON.stringify([projectionsSnapshot ?? '', \
         projectionsSnapshotError ?? '', projectionsSnapshotViewport ?? '', projectionsSnapshotWaiting ?? '', \
         projectionsSnapshotTheme ?? '', projectionsSnapshotStep ?? '']))(document.documentElement.dataset)",
        deadline,
    )?;
    let value: Value = text
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(json!(["", "", "", "", "", ""]));
    let field = |index: usize| value[index].as_str().unwrap_or_default().to_owned();
    Ok(readiness::Mark {
        state: field(0),
        error: field(1),
        viewport: field(2),
        waiting: field(3),
        theme: field(4),
        step: field(5),
    })
}

/// Takes a browser from `browsers` and opens a page set up for capture: its size, density, theme and the served host.
fn open(options: &Capture, browsers: &browser::Pool) -> Result<(Browser, Page)> {
    let mut browser = browsers.take(LaunchOptions {
        executable: &options.browser,
        transport: options.transport,
        sandbox: options.sandbox,
        width: options.width,
        height: options.height,
        scale: options.scale,
        startup: options.timeout,
        cancel: options.cancel.clone(),
    })?;
    // From here: waiting for a launch slot doesn't spend the page's budget.
    let deadline = Instant::now() + options.timeout;
    let page = browser.open_page(deadline)?;
    let session = page.session.as_str();
    browser.call(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": options.width, "height": options.height,
            "deviceScaleFactor": options.scale, "mobile": false,
            "screenWidth": options.width, "screenHeight": options.height,
        }),
        Some(session),
        deadline,
    )?;
    themes::emulate_media(&mut browser, session, options.theme, deadline);
    // Best effort: older browsers may lack some of these.
    for (method, params) in [
        ("Emulation.setTimezoneOverride", json!({"timezoneId": "UTC"})),
        ("Emulation.setLocaleOverride", json!({"locale": "en-US"})),
        ("Emulation.setScrollbarsHidden", json!({"hidden": true})),
    ] {
        let _ = browser.call(method, params, Some(session), deadline);
    }
    if options.transparent {
        browser
            .call(
                "Emulation.setDefaultBackgroundColorOverride",
                json!({"color": {"r": 0, "g": 0, "b": 0, "a": 0}}),
                Some(session),
                deadline,
            )
            .context("The browser cannot capture a transparent background; pass --matte COLOR")?;
    }
    if let Some(host) = &options.host {
        host.attach(&mut browser, session, options.handle.clone(), deadline)?;
    }
    Ok((browser, page))
}

fn navigate(browser: &mut Browser, session: &str, url: &str, deadline: Instant) -> Result<()> {
    let navigated = browser.call("Page.navigate", json!({"url": url}), Some(session), deadline)?;
    if let Some(error) = navigated["errorText"].as_str() {
        bail!("The browser could not open the snapshot page: {error}");
    }
    Ok(())
}

/// Captures a hugging card (`capture_hugging`), again as tall as its content when that ran into its top or bottom
/// (`height::capture`).
#[allow(clippy::type_complexity)]
fn capture_card(browser: &mut Browser, session: &str, options: &mut Capture) -> Result<(Vec<u8>, bool, Option<String>, Option<String>)> {
    height::capture(browser, session, options, capture_hugging)
}

/// Opens the snapshot page and captures it once it has painted, a hugging card first given the height its content asks
/// for, where its renderer draws it (`hugging::open`): the PNG, whether two consecutive captures matched, and a notice
/// when the image cuts the content's height off, suggesting `--focus changes` only where it opens on something else
/// (`hugging::focusable`).
fn capture_hugging(browser: &mut Browser, session: &str, options: &mut Capture) -> Result<(Vec<u8>, bool, Option<String>)> {
    let deadline = Instant::now() + options.timeout;
    let mut stages = || -> Result<(Vec<u8>, bool, Option<String>)> {
        let opened = hugging::open(browser, session, options, deadline)?;
        let cropped = fitting::fit(browser, session, options, opened, deadline)?;
        let (png, settled) = stable_capture(browser, session, options, deadline)?;
        let notice = cropped
            .map(|cropped| hugging::notice(browser, session, options, &cropped, deadline))
            .transpose()?;
        Ok((png, settled, notice))
    };
    // Out of time after the page was ready (capturing it, or settling its frames), it is out of time all the same.
    let captured = stages().map_err(|error| late::past(error, options, deadline))?;
    // In its other themes too, before anything measures the page or opens it again, each in a time of its own.
    themes::captured(browser, session, options, &captured.0)?;
    Ok(captured)
}

/// A string-valued expression evaluated in the page.
fn evaluate_string(browser: &mut Browser, session: &str, expression: &str, deadline: Instant) -> Result<String> {
    let result = browser.call(
        "Runtime.evaluate",
        json!({"expression": expression, "returnByValue": true}),
        Some(session),
        deadline,
    )?;
    Ok(result["result"]["value"].as_str().unwrap_or_default().to_owned())
}

/// Waits until the page reports it painted at the viewport `options` sets (the capture readiness rule,
/// `readiness::readiness`), failing when it reports a failure, or with `readiness::Unready` when the deadline passes.
fn wait_ready(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<()> {
    let mut last = readiness::Mark::default();
    let unready = |last: &readiness::Mark| {
        readiness::unready(
            last,
            options.width,
            options.height,
            options.theme,
            options.step.as_ref(),
            options.timeout,
        )
    };
    loop {
        if Instant::now() >= deadline {
            return Err(unready(&last).into());
        }
        last = match page_state(browser, session, deadline) {
            Ok(mark) => mark,
            // Out of time while reading the page: why it wasn't ready says more than the browser's timeout.
            Err(_) if Instant::now() >= deadline => return Err(unready(&last).into()),
            Err(error) => return Err(error),
        };
        match readiness::readiness(&last, options.width, options.height, options.theme, options.step.as_ref()) {
            readiness::Readiness::Ready => return Ok(()),
            readiness::Readiness::Failed(message) => return Err(readiness::PageFailed(message).into()),
            readiness::Readiness::Waiting => pause(&options.cancel, READING_INTERVAL)?,
        }
    }
}

/// How long `wait_ready` waits between readings of the page's marker.
const READING_INTERVAL: Duration = Duration::from_millis(100);

/// How many captures `stable_capture` takes at most, since the page was last ready, to find two consecutive ones alike.
const STABLE_ATTEMPTS: usize = 10;

/// Same input, same image: waits for fonts and for every frame of the page to show what it painted (`paint::settle`),
/// then takes captures until two consecutive ones match, each taken while the page is still ready (`readiness`): a snapshot page
/// that stops being ready (a renderer asked for a new height, or its frame resized) is waited for again, and its
/// captures from before don't count. Returns the PNG and whether they matched.
fn stable_capture(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<(Vec<u8>, bool)> {
    let cancel = &options.cancel;
    let mut previous: Option<Vec<u8>> = None;
    let mut attempts = 0;
    while attempts < STABLE_ATTEMPTS {
        attempts += 1;
        browser.call(
            "Runtime.evaluate",
            json!({"expression": "document.fonts.ready.then(() => true)", "awaitPromise": true, "returnByValue": true}),
            Some(session),
            deadline,
        )?;
        paint::settle(browser, session, deadline)?;
        let parameters = hugging::capture_parameters(browser, session, options, deadline)?;
        let shot = browser.call("Page.captureScreenshot", parameters, Some(session), deadline)?;
        let png = browser::base64_decode(shot["data"].as_str().context("No screenshot data")?)?;
        ensure!(png.starts_with(b"\x89PNG\r\n\x1a\n"), "The browser returned no PNG");
        match readiness::readiness(
            &page_state(browser, session, deadline)?,
            options.width,
            options.height,
            options.theme,
            options.step.as_ref(),
        ) {
            readiness::Readiness::Failed(message) => return Err(readiness::PageFailed(message).into()),
            readiness::Readiness::Waiting if options.snapshot => {
                // Captures from before it lapsed don't count, nor do the attempts they took; `deadline` still bounds it.
                wait_ready(browser, session, options, deadline)?;
                previous = None;
                attempts = 0;
                continue;
            }
            _ => {}
        }
        if previous.as_ref() == Some(&png) {
            return Ok((png, true));
        }
        previous = Some(png);
        pause(cancel, Duration::from_millis(150))?;
    }
    Ok((previous.context("No screenshot")?, false))
}
