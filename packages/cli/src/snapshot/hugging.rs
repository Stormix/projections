//! A card frame (or bare stage) that hugs the renderer's content: the page sizes the card to it (`hug=1`), or fills its
//! height with it (`fill=1`, an exact `--height`), and the capture is cropped to the image (`size`). Content taller
//! than the viewport grows it first, up to the largest page (`tallest_page`), and the page is opened again at that
//! height (`open`); an image smaller than that draws it smaller to fit (`fitting::fit`). Past the largest page, the image
//! cuts the content off and says so, naming what opens on less of it: `--entity ID`, and `--focus changes` only where
//! that opens on something else (see `focusable`).

use std::time::Instant;

use anyhow::Result;
use serde_json::{Value, json};

use super::{Browser, Capture, MAX_PIXELS, drawn, evaluate_string, navigate, raster, wait_ready};

/// The tallest viewport a card grows to, in CSS pixels: what `--height` allows, and at most `MAX_PIXELS` device pixels.
pub(super) fn tallest(scale: f64) -> u32 {
    ((MAX_PIXELS / scale).floor() as u32).min(4096)
}

/// The tallest page a card grows to, in CSS pixels: the largest page its renderers' frames rasterize
/// (`raster::largest_page`). An image less tall than that draws it smaller to fit (`fitting::fit`).
pub(super) fn tallest_page(options: &Capture) -> u32 {
    raster::largest_page(options.scale)
}

/// The page's metrics, `Emulation.setDeviceMetricsOverride`'s, for a page `width` by `height` CSS px at the image's
/// density `scale` (the browser's own, `--force-device-scale-factor`). The density rule: the page is always drawn at the
/// browser's density, never lower, whatever its zoom (`Capture::zoom`), which scales its capture instead
/// (`capture_clip`). A page drawn at a lower density reached the renderers' frames, each in a process of its own,
/// inconsistently: on CI's macOS runners a renderer's frame now and then took the page's density as its own and laid
/// itself out at its frame's size divided by it (16,769 by 409 CSS px in a frame 8,188 by 199 at 0.488), so it never
/// painted at its frame's size, or rasterized four times the pixels, and the capture waited out its timeout.
fn metrics(width: u32, height: u32, scale: f64) -> Value {
    json!({
        "width": width, "height": height, "deviceScaleFactor": scale, "mobile": false,
        "screenWidth": width, "screenHeight": height,
    })
}

/// A capture's clip: `width` by `height` CSS px from the page's top left, scaled by its `zoom` (`Capture::zoom`), so a
/// page wider than the image may be is captured that wide (see `metrics`).
fn capture_clip(width: u32, height: f64, zoom: f64) -> Value {
    json!({"x": 0, "y": 0, "width": width, "height": height, "scale": zoom})
}

/// Sizes the page to `options`: its width and height, at the image's density (`metrics`).
pub(super) fn resize(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<()> {
    browser.call(
        "Emulation.setDeviceMetricsOverride",
        metrics(options.width, options.height, options.scale),
        Some(session),
        deadline,
    )?;
    Ok(())
}

/// Waits for the page to lay itself out at its new size, in its next frames, and to be ready again.
pub(super) fn settle(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<()> {
    browser.call(
        "Runtime.evaluate",
        json!({
            "expression": "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
            "awaitPromise": true,
            "returnByValue": true,
        }),
        Some(session),
        deadline,
    )?;
    wait_ready(browser, session, options, deadline)
}

/// How many CSS pixels more the renderer asks for than the page gives its stage: the page marks the height a hugging
/// card's stage asks for (`data-requested-height`), and a viewport too short for it shrinks the stage below that.
pub(super) fn shortfall(browser: &mut Browser, session: &str, deadline: Instant) -> Result<f64> {
    let text = evaluate_string(
        browser,
        session,
        "(() => { const stage = document.querySelector('#snapshot [data-requested-height]'); \
         return stage ? String(Number(stage.dataset.requestedHeight) - stage.getBoundingClientRect().height) : '' })()",
        deadline,
    )?;
    Ok(text.parse::<f64>().ok().filter(|short| short.is_finite()).unwrap_or(0.0))
}

/// An image that cuts the renderer's content off or draws it smaller.
pub(super) struct Cropped {
    /// CSS px of height the content asked for.
    pub needed: u32,
    /// The viewport height the card grew to.
    pub grown: u32,
    /// The tallest page at this scale (`tallest_page`), when the content asked for more than it.
    pub tallest: Option<u32>,
}

impl Cropped {
    /// What the image says: how much it cut off and, past the tallest snapshot, what opens on less of it, naming
    /// `--focus changes` only when `focus`, and nothing when the image is opened on one item already (`framed`).
    pub fn notice(&self, focus: bool, framed: bool) -> String {
        let limit = match self.tallest {
            Some(tallest) if framed => format!("the tallest page a snapshot lays out, {tallest} px at this --scale"),
            Some(tallest) => format!(
                "the tallest page a snapshot lays out, {tallest} px at this --scale; {} opens on less of it",
                if focus { "--focus changes or --entity ID" } else { "--entity ID" }
            ),
            None => format!("the {} px it grew to", self.grown),
        };
        format!(
            "The image cuts the renderer's content off or draws it smaller: it asked for {} px of height, more than {limit}",
            self.needed
        )
    }
}

/// How warnings name the document's projection: its title and ID, or its ID.
pub(super) fn projection(document: &Value) -> String {
    let shown = if document["format"] == "projections.comparison" {
        &document["after"]["projection"]
    } else {
        &document["projection"]
    };
    match (shown["id"].as_str(), shown["title"].as_str().filter(|title| !title.is_empty())) {
        (Some(id), Some(title)) if title != id => format!("the {title} projection ({id})"),
        (Some(id), _) => format!("the {id} projection"),
        _ => "the projection".to_owned(),
    }
}

/// Whether `document` draws nothing: its extraction, or each side of a comparison, holds no entities or relationships.
pub(super) fn empty(document: &Value) -> bool {
    let bare = |extraction: &Value| {
        ["entities", "relationships"]
            .iter()
            .all(|items| extraction[items].as_array().is_none_or(Vec::is_empty))
    };
    if document["format"] == "projections.comparison" {
        bare(&document["before"]["extraction"]) && bare(&document["after"]["extraction"])
    } else {
        bare(&document["extraction"])
    }
}

/// Whether `--focus changes` opens a document presented in `mode` (the snapshot page's) on something else: a comparison,
/// in any mode, which without it opens at its start.
pub(super) fn focusable(mode: &str) -> bool {
    !matches!(mode, "extraction" | "")
}

/// Whether a snapshot asked for no focus, neither `--focus` nor `--fit` (which fits all of the content): only
/// then may its notice suggest one. `--entity` is left to the renderer: an item it opens on frames the image
/// (`Capture::framed`), and one it doesn't leaves the image as unfocused as without it.
pub(super) fn unfocused(focus: &super::Focus) -> bool {
    focus.on.is_none() && !focus.fit
}

/// What a hugging card that cuts its content off says (`Cropped::notice`), suggesting `--focus changes` only where
/// `options.focusable` and the mode the page presents is `focusable`.
pub(super) fn notice(browser: &mut Browser, session: &str, options: &Capture, cropped: &Cropped, deadline: Instant) -> Result<String> {
    let focus = options.focusable && cropped.tallest.is_some() && {
        let mode = evaluate_string(
            browser,
            session,
            "document.querySelector('#snapshot')?.dataset.mode ?? ''",
            deadline,
        )?;
        focusable(&mode)
    };
    Ok(cropped.notice(focus, options.framed))
}

/// Grows the page to the height its renderer asks for, at most `most` CSS px: a renderer can ask again once its stage
/// grows, so a few rounds.
pub(super) fn grow(browser: &mut Browser, session: &str, options: &mut Capture, most: u32, deadline: Instant) -> Result<()> {
    for _ in 0..3 {
        let short = shortfall(browser, session, deadline)?;
        if short < 1.0 || options.height >= most {
            break;
        }
        options.height = (options.height + short.ceil() as u32).min(most);
        resize(browser, session, options, deadline)?;
        settle(browser, session, options, deadline)?;
    }
    Ok(())
}

/// Gives a hugging card the height its content asks for: grows the viewport to it when `growing` (at most the tallest
/// page), then says when the page still cuts the content off and no height could fit it. A card opened on one item
/// (`Capture::framed`) keeps the viewport's height, framed on the item, and says nothing of the rest.
fn fit(browser: &mut Browser, session: &str, options: &mut Capture, growing: bool, deadline: Instant) -> Result<Option<Cropped>> {
    if !options.hug {
        return Ok(None);
    }
    let most = if growing && !options.framed {
        options
            .grow_limit
            .map_or(tallest_page(options), |most| most.min(tallest_page(options)))
            .max(options.height)
    } else {
        options.height
    };
    grow(browser, session, options, most, deadline)?;
    let short = shortfall(browser, session, deadline)?;
    let needed = options.height + short.ceil() as u32;
    let tallest_page = tallest_page(options);
    // An exact height its renderer fits the content to (`Capture::grow_limit`) says nothing here: `height::lengthen`
    // warns when that cuts it off.
    let fitted = options.grow_limit.is_some() && matches!(options.size.height, super::Extent::Exact(_));
    if short < 1.0 || options.framed || fitted {
        return Ok(None);
    }
    Ok(Some(Cropped {
        needed,
        grown: options.height,
        tallest: (needed > tallest_page).then_some(tallest_page),
    }))
}

/// How many times `open` opens the page at most: again each time it grows, as a renderer can ask for more once its
/// stage grows. The last opening keeps its height.
const OPENINGS: usize = 3;

/// Opens the page (`options.url`) and, once it has painted, gives a hugging card the height its content asks for
/// (`fit`), opening it afresh at that height whenever it grows, as a renderer keeps the view it opened on as its frame
/// resizes. Each opening is ready only once its renderers have painted at the size the page has (`wait_ready`, the
/// capture readiness rule), however long a renderer takes to lay its grown frame out. The last opening doesn't grow,
/// so the page is always captured at a height it opened at, and says when that cuts the content off.
pub(super) fn open(browser: &mut Browser, session: &str, options: &mut Capture, deadline: Instant) -> Result<Option<Cropped>> {
    for opening in 1..=OPENINGS {
        navigate(browser, session, &options.url, deadline)?;
        wait_ready(browser, session, options, deadline)?;
        opened_on(browser, session, options, deadline)?;
        let opened = options.height;
        let cropped = fit(browser, session, options, opening < OPENINGS, deadline)?;
        if options.height == opened {
            return Ok(cropped);
        }
    }
    unreachable!("the last opening doesn't grow")
}

/// Whether the image is framed on the item `--entity` names (`Capture::framed`): only when the renderer said it opened
/// on it (`drawn::focused`). One that says the ID names nothing it draws opened as it would without it, which the
/// capture warns of (`Capture::missed`).
fn opened_on(browser: &mut Browser, session: &str, options: &mut Capture, deadline: Instant) -> Result<()> {
    if options.entity.is_none() {
        return Ok(());
    }
    let focused = drawn::focused(browser, session, deadline)?;
    options.framed = focused == Some(true);
    options.missed = focused == Some(false);
    Ok(())
}

/// Asks the page for a hugging card (or bare stage), when `hug`: one that fills the page's height when the image's
/// height is exact (`fill=1`).
pub(super) fn hug(options: &mut Capture, hug: bool) {
    if hug {
        options.url += "&hug=1";
        if matches!(options.size.height, super::Extent::Exact(_)) {
            options.url += "&fill=1";
        }
        options.hug = true;
    }
}

/// The bottom edge, CSS px, of the box the image is (`data-snapshot-box`: the card, or the bare stage), once the page
/// lays it out.
pub(super) fn box_bottom(browser: &mut Browser, session: &str, deadline: Instant) -> Result<Option<f64>> {
    let bottom = evaluate_string(
        browser,
        session,
        "String(document.querySelector('#snapshot [data-snapshot-box]')?.getBoundingClientRect().bottom ?? '')",
        deadline,
    )?;
    Ok(bottom.parse::<f64>().ok().filter(|bottom| bottom.is_finite()))
}

/// A screenshot of the whole viewport, scaled by the page's zoom (`capture_clip`).
pub(super) fn viewport_capture(options: &Capture) -> Value {
    let mut parameters = json!({"format": "png", "fromSurface": true, "captureBeyondViewport": false});
    if options.zoom < 1.0 {
        parameters["clip"] = capture_clip(options.width, f64::from(options.height), options.zoom);
    }
    parameters
}

/// The screenshot's parameters: the whole viewport (`viewport_capture`), or the image its page was fitted to
/// (`Capture::image`) at the page's zoom: a hugging box's height from the top, as the page lays it out now (with the
/// whole image pixel of room below its edge that the page keeps, `size::room`), at most the most the image's height may
/// be at that zoom: a box that grew since its page was fitted (a renderer drawn at another width asking for another
/// height) is captured whole, not cut at the height it was laid out for.
pub(super) fn capture_parameters(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<Value> {
    let mut parameters = viewport_capture(options);
    let Some([width, height]) = options.image else {
        return Ok(parameters);
    };
    let mut height = f64::from(height) / options.zoom;
    if options.hug
        && !matches!(options.size.height, super::Extent::Exact(_))
        && let Some(bottom) = box_bottom(browser, session, deadline)?
    {
        let most = f64::from(options.size.limits(options.scale)[1]) / options.zoom;
        height = (bottom + super::size::room(options.zoom)).ceil().min(most);
    }
    let clip = |extent: f64, page: u32| extent.min(f64::from(page)).max(1.0);
    parameters["clip"] = json!({
        "x": 0, "y": 0,
        "width": clip(f64::from(width) / options.zoom, options.width),
        "height": clip(height, options.height),
        "scale": options.zoom,
    });
    Ok(parameters)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::{self, LaunchOptions, Pool, Sandbox, Transport};
    use std::{
        sync::{Arc, atomic::AtomicBool},
        thread,
        time::Duration,
    };

    /// The page's width and height, CSS px: as wide as the largest page at `--scale 1`.
    const PAGE: [u32; 2] = [8192, 400];
    /// The image's width, px: the widest image (`width::WIDEST_IMAGE`), which the page is captured scaled down to.
    const IMAGE: u32 = 4000;
    /// The frame's background, `#efeee9`, and how many levels a channel differs from it for a pixel to count as drawn.
    const BACKGROUND: [u8; 3] = [0xef, 0xee, 0xe9];
    const DRAWN: u8 = 24;

    /// A page whose sandboxed frame (out of process, as a renderer's is) draws a card at its right end once it knows
    /// its size, and tells the page its viewport and density, as a renderer reports the size it painted at.
    fn page() -> String {
        let frame = "<body style='margin:0;background:#efeee9'><script>\
            requestAnimationFrame(() => requestAnimationFrame(() => {\
              document.body.innerHTML = `<div style='position:absolute;right:16px;top:16px;width:200px;height:100px;background:#0969da'></div>`;\
              requestAnimationFrame(() => requestAnimationFrame(() =>\
                parent.postMessage({width: innerWidth, density: devicePixelRatio}, '*')));\
            }));\
            </script></body>";
        let page = format!(
            "<body style='margin:0'><iframe sandbox='allow-scripts' \
             style='border:0;display:block;width:100vw;height:100vh' srcdoc=\"{frame}\"></iframe><script>\
             addEventListener('message', event => {{ window.painted = {{...event.data, page: devicePixelRatio, \
             frame: document.querySelector('iframe').clientWidth}} }})</script></body>"
        );
        format!("data:text/html;base64,{}", browser::base64_encode(page.as_bytes()))
    }

    /// The decoded capture's width, and whether its rightmost tenth draws the frame's card.
    fn card_at_right(png: &[u8]) -> (u32, bool) {
        let mut decoder = png::Decoder::new(png);
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut reader = decoder.read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size()];
        let frame = reader.next_frame(&mut buffer).unwrap();
        let (width, height, channels) = (frame.width as usize, frame.height as usize, frame.color_type.samples());
        let drawn = (0..height).any(|y| {
            (width - width / 10..width).any(|x| {
                let at = (y * width + x) * channels;
                buffer[at..at + 3].iter().zip(BACKGROUND).any(|(a, b)| a.abs_diff(b) > DRAWN)
            })
        });
        (frame.width, drawn)
    }

    /// The density rule (`metrics`): a page wider than the image is drawn at the browser's density, its renderer's
    /// out-of-process frame laid out at the frame's own size, and captured scaled down to the image's width
    /// (`capture_clip`), its frame's drawing included.
    #[test]
    fn a_page_wider_than_the_image_is_drawn_at_the_browser_density_and_captured_smaller() {
        let executable = match browser::find(None) {
            Ok(executable) => executable,
            Err(error) => {
                assert!(std::env::var_os("CI").is_none(), "{error}");
                eprintln!("skipping: {error}");
                return;
            }
        };
        let pool = Pool::single_use();
        let mut browser = pool
            .take(LaunchOptions {
                executable: &executable,
                transport: Transport::default(),
                width: PAGE[0],
                height: PAGE[1],
                scale: 1.0,
                sandbox: Sandbox::from_environment(),
                startup: Duration::from_secs(60),
                cancel: Arc::new(AtomicBool::new(false)),
            })
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(60);
        let page_session = browser.open_page(deadline).unwrap();
        let session = page_session.session.clone();
        browser
            .call(
                "Emulation.setDeviceMetricsOverride",
                metrics(PAGE[0], PAGE[1], 1.0),
                Some(&session),
                deadline,
            )
            .unwrap();
        browser
            .call("Page.navigate", json!({"url": page()}), Some(&session), deadline)
            .unwrap();
        let painted = || json!({"expression": "JSON.stringify(window.painted ?? null)", "returnByValue": true});
        let report = loop {
            let text = browser.call("Runtime.evaluate", painted(), Some(&session), deadline).unwrap()["result"]["value"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let report: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            if !report.is_null() {
                break report;
            }
            assert!(Instant::now() < deadline, "the frame never painted");
            thread::sleep(Duration::from_millis(20));
        };
        let zoom = f64::from(IMAGE) / f64::from(PAGE[0]);
        let mut parameters = json!({"format": "png", "fromSurface": true, "captureBeyondViewport": false});
        parameters["clip"] = capture_clip(PAGE[0], f64::from(PAGE[1]), zoom);
        let shot = browser
            .call("Page.captureScreenshot", parameters, Some(&session), deadline)
            .unwrap();
        let png = browser::base64_decode(shot["data"].as_str().unwrap()).unwrap();
        let _ = pool.give(browser, page_session);
        assert_eq!(report["page"], 1.0, "the page is drawn at the browser's density: {report}");
        assert_eq!(report["density"], 1.0, "so is the renderer's frame: {report}");
        assert_eq!(
            report["width"], report["frame"],
            "the renderer's frame lays out at its own size: {report}"
        );
        assert_eq!(
            card_at_right(&png),
            (IMAGE, true),
            "captured {IMAGE} px wide, the frame's card at its right end"
        );
    }
}
