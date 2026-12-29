//! A card frame as wide as the renderer's content. Renderers that fit their content to their frame's width open at
//! their smallest readable text when fitting would draw it smaller, and cut off what doesn't fit.
//!
//! Once the image is captured at the width asked for (or `NARROWEST`), the page's estimate of the width its content
//! asks for (`data-requested-width`, each pane's reported aspect times the height it asks for, see the Inspector's
//! `requestedWidth`) tells whether it may have been cut off, and so does content running into a frame's edge, which the
//! estimate misses for a renderer that opens on part of its content (what a focus names) and reports that part's shape.
//! The estimate can overstate it (a renderer can keep a frame taller than its content), so the page is then opened
//! again wider (`measure_at`), where its renderer draws the content whole at its own size, and the content's drawn box
//! measured from the page's pixels there and at the first width (`measure`): its height gives the scale it opened at,
//! and so the width it had, which says whether its frame cut it off. A frame can cut off the tallest of the content
//! too, which makes that scale too small, so the page is also opened at the first width asking its renderers to fit the
//! content whole (`fitted`): content drawn otherwise there was cut off. Then the page is opened again, fresh, as wide
//! as the content at its own size, up to the largest page (`raster::largest_page`), and a page wider than the image may
//! be (`size::layout`: the width given, else `widest`) is captured scaled down so the image is that wide
//! (`Capture::zoom`; the page itself is always drawn at the image's density, see `hugging::metrics`): the content scaled
//! down rather than cut off, with a warning below `READABLE` (`fitting::too_small`). Renderers that report their content's
//! own width (`data-natural-width`) are given it before the first capture (`fitting::fit`), so this only catches what that
//! misses.
//! Content that fills even the largest page, where its renderer opens at its smallest readable text and cuts off the
//! rest, is opened fitted to it.

use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use serde_json::json;

use super::{Browser, Capture, MAX_PIXELS, evaluate_string, hugging, late, navigate, paint, pause, raster, reuse, scrolled};

/// The width, CSS px, a hugging image first opens at, and the width it gives content that fills whatever width it is
/// given (a renderer that reports no width of its own, see `size::content_width`).
pub const NARROWEST: u32 = 1280;

/// The widest a fitted snapshot's image is, in CSS pixels, before content wider than it is scaled down to fit.
const WIDEST_IMAGE: u32 = 4000;

/// The smallest share of its own size the image draws a renderer's content at before it warns that the text may be too
/// small to read. At 0.6, body text (the theme's 14 px `font-size`) is drawn at 8.4 px, just above the smallest text a
/// renderer ever opens at (the SDK's 8 px `openingFloorPx`, adopted after fitted graphs drew their text at 2 to 6 px);
/// any smaller and body text falls below that floor, and the theme's smallest (12 px) text to 7 px or less.
pub const READABLE: f64 = 0.6;

/// Room, CSS px, a fitted frame leaves on each side of its content's drawn extent: a renderer's padding around it.
pub(super) const PADDING: f64 = 40.0;

/// How many levels a channel of a pixel differs from the background's for `measure` to count it as content: more than
/// the faint patterns a renderer draws on its background (the graph renderers' dot grid is 17 levels darker), less than
/// a border or text.
const DIFFERS: u8 = 24;

/// How many levels a channel of a pixel differs from the background's for `measure` to count it as part of something
/// drawn at a frame's edge: less than `DIFFERS`, so a card's faint fill and border count too.
pub(super) const FAINT: u8 = 2;

/// How long a run of pixels that differ from a frame's background (`FAINT`), CSS px, shows content running into one of
/// the frame's edges, cut off there: along the edge, as a card cut off there draws, or in from one edge but not the
/// opposite one, as a line leading off it does (a rule right across the frame meets both). Longer than the dots of a
/// background pattern, shorter than a card.
pub(super) const EDGE_RUN: f64 = 8.0;

/// Room, CSS px, `measure` leaves around what the stage draws over the frames, for the shadow and anti-aliasing at its
/// edges.
const COVER_MARGIN: f64 = 4.0;

/// The suggestion every warning ends with.
pub(super) const NARROW: &str = "--entity ID or --focus changes narrows the view";

/// The widest image at `scale`: `WIDEST_IMAGE`, and at most `MAX_PIXELS` device pixels.
pub(super) fn widest(scale: f64) -> u32 {
    ((MAX_PIXELS / scale).floor() as u32).min(WIDEST_IMAGE)
}

/// The page width the renderers' content asks for, by the page's estimate, once the page knows it.
fn estimate(browser: &mut Browser, session: &str, deadline: Instant) -> Result<Option<f64>> {
    let text = evaluate_string(
        browser,
        session,
        "document.querySelector('#snapshot [data-requested-width]')?.dataset.requestedWidth ?? ''",
        deadline,
    )?;
    Ok(text.parse::<f64>().ok().filter(|width| width.is_finite() && *width > 0.0))
}

/// The renderers' frames on the page, left to right or top to bottom: each one's left edge, top edge, width and height.
pub(super) fn frames(browser: &mut Browser, session: &str, deadline: Instant) -> Result<Vec<[f64; 4]>> {
    let text = evaluate_string(
        browser,
        session,
        "JSON.stringify([...document.querySelectorAll('#snapshot .ph-frame-host')].map(frame => { \
         const box = frame.getBoundingClientRect(); return [box.left, box.top, box.width, box.height] }))",
        deadline,
    )?;
    serde_json::from_str(&text).context("The snapshot page described its frames wrongly")
}

/// What the stage draws over the renderers' frames (`data-stage-cover`: side by side's and swipe's chips, the summary
/// and legend at its foot), which is not their content: each one's left edge, top edge, width and height.
fn covers(browser: &mut Browser, session: &str, deadline: Instant) -> Result<Vec<[f64; 4]>> {
    let text = evaluate_string(
        browser,
        session,
        "JSON.stringify([...document.querySelectorAll('#snapshot [data-stage-cover]')].map(cover => { \
         const box = cover.getBoundingClientRect(); return [box.left, box.top, box.width, box.height] }) \
         .filter(([, , width, height]) => width > 0 && height > 0))",
        deadline,
    )?;
    serde_json::from_str(&text).context("The snapshot page described what covers its frames wrongly")
}

/// The page's URL asking its renderers to fit the content whole, whatever size that draws its text at: everything, or
/// what the request focuses on.
fn fitted(options: &Capture) -> String {
    fitted_url(&options.url, options.focusable)
}

/// `url` asking its renderers to fit the content whole (`fitted`), adding `focus=all` when the request asks for no
/// focus (`focusable`), so an explicit one stays.
pub(super) fn fitted_url(url: &str, focusable: bool) -> String {
    if url.contains("&fit=1") {
        url.to_owned()
    } else if focusable {
        // Asked for no focus, everything: said outright, as `--focus all --fit` would.
        format!("{url}&focus=all&fit=1")
    } else {
        format!("{url}&fit=1")
    }
}

/// The renderers' content as a capture of the page draws it (see `measure`).
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Drawn {
    /// The renderers' frames on the page (`frames`).
    pub frames: Vec<[f64; 4]>,
    /// The content's drawn box in each frame, `[width, height]` in CSS px.
    pub boxes: Vec<[f64; 2]>,
    /// Whether the content in each frame runs into its left or right edge (`EDGE_RUN`).
    pub edges: Vec<bool>,
    /// Whether the content in each frame runs into its top or bottom edge (`EDGE_RUN`).
    pub ends: Vec<bool>,
}

/// The renderers' frames on the page and the content drawn in each (`Drawn`), from a capture of the page: the columns
/// and rows that differ from the frame's background (the colour most of its left edge has), leaving out a band 16 px
/// wide along its edges for the columns' and rows' far ends, which a card's rounded corners clip, and what the stage
/// draws over the frames (`covers`), and whether it runs into the frame's top or bottom (`height::ends`). The capture is
/// at the page's own density, whatever the image's zoom, where the edges it looks for are as sharp as the page draws
/// them, and at most `MAX_PIXELS` wide (`raster::largest_page`); its pixels are read in the page, from the capture's own
/// bytes.
pub(super) fn measure(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<Option<Drawn>> {
    let frames = frames(browser, session, deadline)?;
    if frames.is_empty() {
        return Ok(None);
    }
    let covers = covers(browser, session, deadline)?;
    paint::settle(browser, session, deadline)?;
    let shot = browser.call(
        "Page.captureScreenshot",
        json!({"format": "png", "fromSurface": true, "captureBeyondViewport": false}),
        Some(session),
        deadline,
    )?;
    let data = shot["data"].as_str().context("No screenshot data")?;
    let expression = format!(
        "(async () => {{ \
           const bytes = Uint8Array.from(atob({data}), character => character.charCodeAt(0)); \
           const bitmap = await createImageBitmap(new Blob([bytes], {{type: 'image/png'}})); \
           const canvas = new OffscreenCanvas(bitmap.width, bitmap.height); \
           const context = canvas.getContext('2d'); \
           context.drawImage(bitmap, 0, 0); \
           const {{data, width}} = context.getImageData(0, 0, bitmap.width, bitmap.height); \
           const density = bitmap.width / {page}; \
           const covers = {covers}.map(([left, top, across, down]) => [ \
             Math.floor((left - {COVER_MARGIN}) * density), Math.floor((top - {COVER_MARGIN}) * density), \
             Math.ceil((left + across + {COVER_MARGIN}) * density), Math.ceil((top + down + {COVER_MARGIN}) * density)]); \
           const covered = (x, y) => covers.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1); \
           const ends = {ends}; \
           return JSON.stringify({frames}.map(([left, top, across, down]) => {{ \
             const inset = Math.min(16, across / 3, down / 3); \
             const x0 = Math.ceil(left * density) + 1, x1 = Math.floor((left + across) * density) - 2; \
             const y0 = Math.ceil(top * density) + 1, y1 = Math.floor((top + down) * density) - 2; \
             const bx0 = Math.ceil((left + inset) * density), bx1 = Math.floor((left + across - inset) * density); \
             const by0 = Math.ceil((top + inset) * density), by1 = Math.floor((top + down - inset) * density); \
             if (bx1 <= bx0 || by1 <= by0) return null; \
             const counts = new Map(); \
             for (let y = by0; y <= by1; y++) {{ \
               const at = 4 * (y * width + x0), key = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2]; \
               counts.set(key, (counts.get(key) ?? 0) + 1); \
             }} \
             const key = [...counts].sort((a, b) => b[1] - a[1])[0][0]; \
             const red = key >> 16, green = (key >> 8) & 255, blue = key & 255; \
             const differs = (x, y) => {{ \
               if (covered(x, y)) return false; \
               const at = 4 * (y * width + x); \
               return Math.abs(data[at] - red) > {DIFFERS} || Math.abs(data[at + 1] - green) > {DIFFERS} || Math.abs(data[at + 2] - blue) > {DIFFERS}; \
             }}; \
             const column = x => {{ for (let y = by0; y <= by1; y++) if (differs(x, y)) return true; return false; }}; \
             const row = y => {{ for (let x = bx0; x <= bx1; x++) if (differs(x, y)) return true; return false; }}; \
             const faint = (x, y) => {{ \
               if (covered(x, y)) return false; \
               const at = 4 * (y * width + x); \
               return Math.abs(data[at] - red) > {FAINT} || Math.abs(data[at + 1] - green) > {FAINT} || Math.abs(data[at + 2] - blue) > {FAINT}; \
             }}; \
             const run = x => {{ \
               let longest = 0, length = 0; \
               for (let y = by0; y <= by1; y++) {{ length = faint(x, y) ? length + 1 : 0; longest = Math.max(longest, length); }} \
               return longest / density; \
             }}; \
             const reach = Math.ceil({EDGE_RUN} * density); \
             const line = (from, step, y) => {{ \
               for (let x = from, length = 0; x >= x0 && x <= x1; x += step) {{ \
                 if (!faint(x, y)) return false; \
                 if (++length >= reach) return true; \
               }} \
               return false; \
             }}; \
             let crosses = false; \
             for (let y = by0; y <= by1 && !crosses; y++) crosses = line(x0, 1, y) !== line(x1, -1, y); \
             const edge = crosses || Math.max(run(x0), run(x1)) >= {EDGE_RUN} ? 1 : 0; \
             const end = ends(data, width, density, covered, [x0, x1, y0, y1], [bx0, bx1]); \
             let first = x0; while (first <= x1 && !column(first)) first++; \
             if (first > x1) return [0, 0, edge, end]; \
             let last = x1; while (last > first && !column(last)) last--; \
             let high = y0; while (high <= y1 && !row(high)) high++; \
             let low = y1; while (low > high && !row(low)) low--; \
             return [(last - first + 1) / density, Math.max(0, low - high + 1) / density, edge, end]; \
           }})); \
         }})()",
        data = serde_json::to_string(data)?,
        page = options.width,
        frames = serde_json::to_string(&frames)?,
        covers = serde_json::to_string(&covers)?,
        ends = super::height::ends(),
    );
    let result = browser.call(
        "Runtime.evaluate",
        json!({"expression": expression, "awaitPromise": true, "returnByValue": true}),
        Some(session),
        deadline,
    )?;
    let measured: Vec<Option<[f64; 4]>> = serde_json::from_str(result["result"]["value"].as_str().unwrap_or("[]"))
        .context("The snapshot page measured its content wrongly")?;
    Ok(measured.into_iter().collect::<Option<Vec<_>>>().map(|measured| Drawn {
        boxes: measured.iter().map(|[width, height, ..]| [*width, *height]).collect(),
        edges: measured.iter().map(|[_, _, edge, _]| *edge > 0.0).collect(),
        ends: measured.iter().map(|[.., end]| *end > 0.0).collect(),
        frames,
    }))
}

/// How many times `steady` measures the page at most, `STEADY_PAUSE` apart, before it takes the last measure.
const STEADY_TRIES: usize = 12;

/// How long `steady` waits between measures.
const STEADY_PAUSE: Duration = Duration::from_millis(250);

/// The page's content measured (`measure`) once its renderers have drawn it again after the page changed: the page
/// stays ready while a renderer lays out a resized frame, which on a wide page can leave the frame blank or show the
/// drawing it had for a while, so the page is measured until two measures in a row agree and every pane drew something
/// (or, half the tries in, until two agree: a pane may draw nothing).
pub(super) fn steady(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<Option<Drawn>> {
    // One pixel of the capture, CSS px.
    let pixel = 1.0 / (options.scale * options.zoom);
    let mut last: Option<Drawn> = None;
    for tries in 0..STEADY_TRIES {
        let measured = measure(browser, session, options, deadline)?;
        if let (Some(now), Some(before)) = (&measured, &last) {
            let drawn = now.boxes.iter().all(|[width, height]| *width > 0.0 && *height > 0.0);
            let agree = now.frames == before.frames
                && (&now.edges, &now.ends) == (&before.edges, &before.ends)
                && now.boxes.len() == before.boxes.len()
                && now
                    .boxes
                    .iter()
                    .zip(&before.boxes)
                    .all(|(a, b)| a.iter().zip(b).all(|(a, b)| (a - b).abs() <= pixel));
            if agree && (drawn || tries >= STEADY_TRIES / 2) {
                return Ok(measured);
            }
        }
        last = measured;
        pause(&options.cancel, STEADY_PAUSE)?;
        hugging::settle(browser, session, options, deadline)?;
    }
    Ok(last)
}

/// The zoom a probe (`measure_at`) takes its page at: none. It is measured from a capture at the page's own density
/// (`measure`), and grows as tall as the largest page allows, not as an image scaled down could
/// (`hugging::tallest_page`); its page is at most the largest page (`raster::largest_page`), `MAX_PIXELS` device pixels
/// wide, as wide as any capture may be.
const PROBE_ZOOM: f64 = 1.0;

/// Opens the page afresh `width` wide, unzoomed (`PROBE_ZOOM`), and as tall as its renderers ask
/// for there, up to the tallest page, whatever height the image may have: a renderer fits its content to both of its
/// frame's sides, so a frame shorter than the content draws it smaller, and its width measured there is less than its
/// own. Measures the content there (`steady`).
///
/// Opened afresh (`hugging::open`), as the captured image is, not resized: the page stays ready while its renderer lays
/// out a resized frame and asks for its new height, so a page resized and grown at once can be grown by the height its
/// renderer asked for at the last width, or not at all, and measured, steadily, while its renderer still draws the
/// content fitted to the shorter frame (smaller and so narrower) or as it drew it at the last width. Measured there, the
/// content's own width was the image's own, give or take, so how much wider the image was drawn changed from run to
/// run on a busy machine. Opened afresh, the page is ready only once its renderer has painted its frame at this width,
/// and is opened again at each height it grows to, so it is measured at a height it opened at.
pub(super) fn measure_at(
    browser: &mut Browser,
    session: &str,
    options: &mut Capture,
    width: u32,
    deadline: Instant,
) -> Result<Option<Drawn>> {
    // As tall as the page grew to before, at most the tallest page: a card that has grown to its content's height there
    // isn't opened shorter, to grow and open again.
    options.width = width;
    options.zoom = PROBE_ZOOM;
    options.height = options.height.min(hugging::tallest_page(options));
    hugging::resize(browser, session, options, deadline)?;
    hugging::open(browser, session, options, deadline)?;
    steady(browser, session, options, deadline)
}

/// What a hugging card's content needs, when its frame cut it off (see `needed`).
pub(super) struct Needed {
    /// The page width that shows the content whole, as its renderer opened on it.
    pub whole: f64,
    /// The page width that draws it at its own size.
    pub full: f64,
    /// Whether it fills even the largest page (`raster::largest_page`), which cuts it off unless its renderer is asked
    /// to fit it (`fitted`).
    pub fills: bool,
}

/// Whether two drawn boxes of the content, `[width, height]`, measured `pixel` CSS px apart, are the same: within a pixel
/// at either end of each side, what measuring the same drawing twice can differ by, and no more, so a drawing at another
/// scale, however near, differs.
fn same(a: [f64; 2], b: [f64; 2], pixel: f64) -> bool {
    a.iter().zip(&b).all(|(a, b)| (a - b).abs() <= 2.0 * pixel)
}

/// What a hugging card's content needs, once captured (see the module), when it was cut off. Opens the page again
/// wider, and fitted, to tell, which the captured image no longer depends on.
fn needed(
    browser: &mut Browser,
    session: &str,
    options: &mut Capture,
    cache: &mut Option<reuse::Widest>,
    deadline: Instant,
) -> Result<Option<Needed>> {
    let (start, zoom, height) = (options.width, options.zoom, options.height);
    let page = f64::from(start);
    // One pixel of the first capture, CSS px.
    let pixel = 1.0 / (options.scale * zoom);
    // An estimate within the page can still leave content cut off: a renderer that opens on part of it (a graph at its
    // smallest readable text, from its start) cuts what is around that part off at the frame's edges. A focus the
    // request asks for (`--focus`, `--entity`) frames part of it on purpose, so then only the estimate tells.
    let Some(estimate) = estimate(browser, session, deadline)?.filter(|estimate| *estimate > page || options.focusable) else {
        return Ok(None);
    };
    let Some(Drawn {
        frames,
        boxes: opened,
        edges,
        ..
    }) = steady(browser, session, options, deadline)?.filter(|drawn| estimate > page || drawn.edges.contains(&true))
    else {
        return Ok(None);
    };
    let count = frames.len();
    // Panes side by side each get half of what the page grows by; stacked panes and swipe's layers all of it.
    let columns = if count == 2 && (frames[0][0] - frames[1][0]).abs() > 1.0 {
        2.0
    } else {
        1.0
    };
    // Its own size: on the widest page its renderer fits it to that, at most at full size; then measured again on a
    // page just wide enough for every pane's, drawn at a higher density, for a finer measure of its height.
    let Some(reuse::Widest {
        drawn: Drawn {
            frames: widest_frames,
            boxes: widest,
            ..
        },
        pixel: widest_pixel,
        ..
    }) = reuse::widest_measure(browser, session, options, cache, deadline)?.filter(|widest| widest.drawn.boxes.len() == count)
    else {
        return Ok(None);
    };
    let fills = widest_frames
        .iter()
        .zip(&widest)
        .any(|(frame, [width, _])| width + 2.0 * PADDING >= frame[2] - 2.0);
    let lack = frames
        .iter()
        .zip(widest.iter().zip(&opened))
        .map(|(frame, ([widest, _], [opened, _]))| widest.max(*opened) + 4.0 * PADDING - frame[2])
        .fold(0.0, f64::max);
    let probe = ((page + columns * lack).ceil() as u32).clamp(start, raster::largest_page(options.scale));
    let captured = reuse::Captured {
        width: start,
        boxes: &opened,
        pixel,
    };
    let Some((probed, probe_pixel)) =
        reuse::probe_measure(browser, session, options, probe, captured, deadline)?.filter(|(boxes, _)| boxes.len() == count)
    else {
        return Ok(None);
    };
    let own_pixel = widest_pixel.max(probe_pixel);
    // No page draws the content larger than its own size: where the probe still cuts a pane off or fits it smaller,
    // the widest page's coarser measure is the larger, and elsewhere the probe's finer one.
    let own: Vec<[f64; 2]> = probed
        .iter()
        .zip(&widest)
        .map(|(probed, widest)| [probed[0].max(widest[0]), probed[1].max(widest[1])])
        .collect();
    // Content that runs into a frame's edge is cut off there, however much of it the frame shows.
    let (mut whole, mut full, mut cut) = (f64::NEG_INFINITY, f64::NEG_INFINITY, edges.contains(&true));
    for ((frame, [opened_span, opened_height]), [own_width, own_height]) in frames.iter().zip(&opened).zip(&own) {
        if *own_height <= 0.0 || *own_width <= 0.0 || *opened_height <= 0.0 {
            continue;
        }
        // The scale it opened at, from its height, which the frame's width doesn't cut.
        let scale = (opened_height / own_height).min(1.0);
        let opened_width = own_width * scale;
        // Drawn at that scale, the content is wider than what the frame shows of it, on either side, by more than
        // measuring it can be off by: a pixel of each measure, and the scale's error across its width.
        let error = pixel + own_pixel + opened_width * (pixel / opened_height + own_pixel / own_height);
        cut |= opened_width - opened_span > error;
        whole = whole.max(opened_width + 2.0 * PADDING - frame[2]);
        full = full.max(own_width + 2.0 * PADDING - frame[2]);
    }
    let mut whole = page + columns * whole.max(0.0);
    if !cut {
        // The frame can cut off the content's tallest parts too, which leaves too little height for that scale: opened
        // at the first width asking its renderers to fit it whole, content drawn other than it opened was cut off, as
        // wide as the page's estimate says. It is opened at the first capture's density, which keeps a page wider than
        // the image from drawing a larger capture.
        (options.width, options.zoom, options.height) = (start, zoom, height);
        hugging::resize(browser, session, options, deadline)?;
        navigate(browser, session, &fitted(options), deadline)?;
        pause(&options.cancel, Duration::from_millis(300))?;
        hugging::settle(browser, session, options, deadline)?;
        let Some(Drawn {
            frames: whole_frames,
            boxes: whole_boxes,
            ..
        }) = steady(browser, session, options, deadline)?.filter(|drawn| drawn.boxes.len() == count)
        else {
            return Ok(None);
        };
        // Fitted, side by side's panes can be arranged otherwise, in frames of other sizes, which tells nothing.
        let arranged = frames
            .iter()
            .zip(&whole_frames)
            .all(|(a, b)| a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 1.0));
        cut = arranged
            && opened
                .iter()
                .zip(&whole_boxes)
                .any(|(opened, fitted)| !same(*opened, *fitted, pixel));
        whole = whole.max(estimate);
    }
    Ok(cut.then(|| Needed {
        whole,
        full: page + columns * full.max(0.0),
        fills,
    }))
}

/// After a hugging card is captured, when its content was cut off at its width: whether to capture it again on a page
/// as wide as the content at its own size (and fitted, when it fills even the largest page), which `fitting::fit` then
/// draws smaller to fit the image, set in `options`; or a warning that it is cut off when it can't be drawn wider, or
/// this is the `last` time it may be.
fn widen(
    browser: &mut Browser,
    session: &str,
    options: &mut Capture,
    last: bool,
    cache: &mut Option<reuse::Widest>,
    deadline: Instant,
) -> Result<(bool, Option<String>)> {
    // An image opened on one item (`--entity`) is framed on it, the rest cut off on purpose: drawing the whole content
    // would draw the item too small to read.
    if !options.hug || options.framed {
        return Ok((false, None));
    }
    let given = options.width;
    // Read from the page as it was captured, before measuring opens it again.
    let sideways = scrolled::sideways(browser, session, deadline)?;
    // Measuring lays the page out otherwise (`measure_at`); the image keeps the page and zoom it was captured at.
    let captured = (options.width, options.height, options.zoom);
    let needed = needed(browser, session, options, cache, deadline);
    (options.width, options.height, options.zoom) = captured;
    let Some(Needed { whole, full, fills }) = scrolled::needed(sideways.as_ref(), given, needed?) else {
        return Ok((false, None));
    };
    let projection = &options.projection;
    // Which columns a scrolling table hides, when one does.
    let hiding = scrolled::hiding(sideways.as_ref());
    // At its own size, which the image may draw smaller; content that fills even the largest page, fitted to it by its
    // renderer, smaller still.
    // Content cut off though it measures no wider than the page (its renderer lays it out otherwise at another width)
    // is given more each time, so the image converges on a width that shows it whole, or on the largest page.
    let largest = raster::largest_page(options.scale);
    let width = (full.ceil() as u32).clamp(stepped(given, largest), largest);
    let url = if fills { fitted(options) } else { options.url.clone() };
    if last || (width <= given && url == options.url) {
        // Widened as often as it may be, or already as wide, and as fitted, as it can be drawn.
        return Ok((
            false,
            Some(format!(
                "The image cuts off part of {projection}, which may hide changed items: its content {} the image can give \
                 it{hiding}; {NARROW}",
                needs(whole, given, "width")
            )),
        ));
    }
    // The page keeps the height it grew to, so the card isn't grown there again; `fitting::fit` sets the zoom.
    options.width = width;
    options.widened = Some(width);
    options.fills = fills;
    options.url = url;
    Ok((true, None))
}

/// The least width, CSS px, a card captured again after `given` is: an eighth more, at least 64 px, up to the `largest`
/// page.
fn stepped(given: u32, largest: u32) -> u32 {
    (given + (given / 8).max(64)).min(largest)
}

/// What content cut off at `given` px of `extent` (width or height) needs, by its measured `whole`: about that, when it
/// is more, or more than `given`, when measuring says no more (a renderer that lays its content out otherwise at another
/// size), never as much as it is given.
pub(super) fn needs(whole: f64, given: u32, extent: &str) -> String {
    if whole.round() > f64::from(given) {
        format!("needs about {} px of {extent}, more than the {given} px", whole.round())
    } else {
        format!("needs more than the {given} px of {extent}")
    }
}

/// How many times `fit` captures a card again, wider each time, at most: a page given more width can arrange its panes
/// otherwise (side by side's stacked panes go left and right), which can cut the content off again.
const WIDENINGS: usize = 3;

/// After a hugging card is captured (`first`) at the width asked for, with at most `height`: `first`, or when its
/// content was cut off and the request lets it, the card captured again by `capture`, opened afresh at the content's
/// width (a renderer keeps the view it opened on as its frame resizes), and checked again, until it isn't cut off; and
/// a warning when the image cuts the content off or draws it too small to read (see `widen`). A wider capture out of
/// time (`readiness::Unready`) leaves the image it had, with its warning and one saying so.
pub(super) fn fit<T>(
    browser: &mut Browser,
    session: &str,
    options: &mut Capture,
    first: T,
    mut capture: impl FnMut(&mut Browser, &str, &mut Capture) -> Result<T>,
) -> Result<(T, Vec<String>)> {
    let mut deadline = Instant::now() + options.timeout;
    let (mut captured, mut drawn) = (first, None);
    // The content measured on the largest page, once for every widening.
    let mut widest = None;
    for widening in 0..=WIDENINGS {
        // What the capture so far draws too small to read, unless a wider one draws it smaller still.
        let (again, warning) = match widen(browser, session, options, widening == WIDENINGS, &mut widest, deadline) {
            Ok(fitted) => fitted,
            Err(error) if options.cancel.load(Ordering::SeqCst) => return Err(error),
            // The image is captured: measuring its content further only adds to it, so a failure there doesn't fail it.
            Err(error) => (
                false,
                Some(format!(
                    "Could not tell whether the image cuts its content off at its width: {error:#}"
                )),
            ),
        };
        if !again {
            return Ok((captured, warning.or(drawn).into_iter().collect()));
        }
        // Resizing past the deadline runs out of time as capturing does (`late::past`), and keeps the narrower image too.
        let lent = options.lent;
        let wider = hugging::resize(browser, session, options, deadline)
            .map_err(|error| late::past(error, options, deadline))
            .and_then(|()| capture(browser, session, options));
        // Capturing the other themes (`themes::captured`) takes none of the fit's time.
        deadline += options.lent.saturating_sub(lent);
        captured = match wider {
            Ok(wider) => wider,
            Err(error) => return late::narrower(error, options.cancel.load(Ordering::SeqCst), captured, drawn),
        };
        drawn = warning;
    }
    unreachable!("the last widening doesn't capture again")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A warning names how much width content needs only when that is more than it has; when measuring says no more,
    /// it says only that it needs more, never "about 1353 px, more than the 1353 px".
    #[test]
    fn content_cut_off_needs_more_than_it_has() {
        assert_eq!(needs(2087.4, 1280, "width"), "needs about 2087 px of width, more than the 1280 px");
        // Widths measured as the image's own, as GitHub Actions and workspace dependency graphs were.
        for (whole, width) in [(1353.0, 1353), (1352.6, 1353), (1200.0, 1353), (1709.0, 1709), (2552.4, 2552)] {
            assert_eq!(needs(whole, width, "width"), format!("needs more than the {width} px of width"));
        }
    }

    /// Captured again, a card is always wider, up to the widest page.
    #[test]
    fn a_card_captured_again_is_wider() {
        assert_eq!(stepped(1280, 8192), 1440);
        assert_eq!(stepped(320, 8192), 384);
        assert_eq!(stepped(8182, 8192), 8192);
    }
}
