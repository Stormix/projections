//! A hugging card as tall as its renderer's content. A renderer asks for the height it expects to draw its content at,
//! but can draw it larger than that: a graph that opens at its smallest readable text, while the height
//! it asked for fits the whole content at its width's fit, cuts the rest off at the frame's top and bottom. The page
//! is grown to the height the renderer asks for (`hugging::open`) and as wide as the content (`width::fit`); then content
//! running into a frame's top or bottom edge (`width::measure`) is cut off there. The page is opened again with its stage as tall as the tallest page lets it be (`tall`), where
//! the renderer draws the content whole, at the scale it opened at; the content's drawn height there, with room around
//! it, is the stage's height (`TALL`) the card is captured at, which an image less tall than that draws smaller to fit
//! (`fitting::fit`). A warning says when content is still cut off: past the tallest page.

use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use anyhow::Result;

use super::{
    Browser, Capture, evaluate_string, hugging, navigate, pause,
    width::{self, Drawn, EDGE_RUN, FAINT, NARROW, PADDING},
};

/// The snapshot page's query parameter giving a hugging card's stage its least height, CSS px (its `tall`).
const TALL: &str = "&tall=";

/// `url` without a stage height (`TALL`).
fn untall(url: &str) -> String {
    let Some(start) = url.find(TALL) else {
        return url.to_owned();
    };
    let rest = &url[start + TALL.len()..];
    let end = rest.find('&').map_or(url.len(), |index| start + TALL.len() + index);
    format!("{}{}", &url[..start], &url[end..])
}

/// A script defining a function that tells whether content runs into a frame's top or bottom, `width::measure`'s: from
/// a capture's pixels (`data`, `width` wide, `density` device px per CSS px), what the stage covers (`covered`), the
/// frame's inside `[x0, x1, y0, y1]` and the columns `[bx0, bx1]` clear of its rounded corners, 1 when it does, else 0.
/// It does where the topmost or bottommost row holding a run of content `EDGE_RUN` long (differing by more than `FAINT`
/// from the colour most of the frame's four edges have: a renderer cut off at its left can fill most of that edge with
/// the cards it cuts) and some background the stage doesn't cover goes on in the same colour through every row up to a
/// couple of rows further in, inside the frame, and is open outward too (`reaches`): it runs to the frame's edge, or meets
/// the background with nothing between (a fill the renderer's view ends), or gives way to something else that runs to
/// the frame's edge (a renderer's toolbar). That is a fill cut off there, at the frame's edge or at the renderer's view,
/// which can end above it, rather than a card's border or a line running along the row: a line's anti-aliased edges,
/// either side of its core, can share a colour, but not with the core between them. A band right across the frame (a
/// renderer's toolbar) is no card, and nor are the rows of a card that runs nearly the frame's width: the first row
/// showing background beside its fill (a bar's empty track, or a pixel of its text's anti-aliased edge) can be in the
/// middle of the fill, which is whole when, outward, it gives way to its border and then to the background.
pub(super) fn ends() -> String {
    format!(
        "((data, width, density, covered, [x0, x1, y0, y1], [bx0, bx1]) => {{ \
           const tally = new Map(), count = (x, y) => {{ \
             const at = 4 * (y * width + x), key = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2]; \
             tally.set(key, (tally.get(key) ?? 0) + 1); \
           }}; \
           for (let x = x0; x <= x1; x++) {{ count(x, y0); count(x, y1); }} \
           for (let y = y0; y <= y1; y++) {{ count(x0, y); count(x1, y); }} \
           const ground = [...tally].sort((a, b) => b[1] - a[1])[0][0]; \
           const pale = (x, y) => {{ \
             if (covered(x, y)) return false; \
             const at = 4 * (y * width + x); \
             return Math.max(Math.abs(data[at] - (ground >> 16)), Math.abs(data[at + 1] - ((ground >> 8) & 255)), Math.abs(data[at + 2] - (ground & 255))) > {FAINT}; \
           }}; \
           const same = (x, y, z) => {{ \
             const a = 4 * (y * width + x); \
             for (let w = y; w !== z; ) {{ \
               w += z > y ? 1 : -1; \
               const b = 4 * (w * width + x); \
               if (Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]), Math.abs(data[a + 2] - data[b + 2])) > {FAINT}) return false; \
             }} \
             return true; \
           }}; \
           const reach = Math.ceil({EDGE_RUN} * density), step = Math.max(2, Math.round(2 * density)); \
           const inside = w => w >= y0 && w <= y1; \
           const bare = (x, w) => !covered(x, w) && !pale(x, w); \
           const alike = (x, y, w) => {{ \
             const a = 4 * (y * width + x), b = 4 * (w * width + x); \
             return Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]), Math.abs(data[a + 2] - data[b + 2])) <= {FAINT}; \
           }}; \
           const reaches = (x, y, dir) => {{ \
             let w = y + dir; \
             while (inside(w) && alike(x, y, w)) w += dir; \
             if (!inside(w) || bare(x, w)) return true; \
             while (inside(w) && !bare(x, w)) w += dir; \
             return !inside(w); \
           }}; \
           const spans = (y, z = y, dir) => {{ \
             let longest = 0, open = 0; \
             for (let x = bx0, length = 0; x <= bx1; x++) {{ \
               open += !covered(x, y) && !pale(x, y); \
               length = pale(x, y) && same(x, y, z) && (dir === undefined || reaches(x, y, dir)) ? length + 1 : 0; \
               longest = Math.max(longest, length); \
             }} \
             return longest >= reach && open > 0; \
           }}; \
           let upper = y0; while (upper <= y1 && !spans(upper)) upper++; \
           let lower = y1; while (lower > upper && !spans(lower)) lower--; \
           return upper + step <= y1 && spans(upper, upper + step, -1) || lower - step >= y0 && spans(lower, lower - step, 1) ? 1 : 0; \
         }})"
    )
}

/// The hugging card's stage height, CSS px, once the page lays it out.
fn stage(browser: &mut Browser, session: &str, deadline: Instant) -> Result<Option<f64>> {
    let text = evaluate_string(
        browser,
        session,
        "String(document.querySelector('#snapshot [data-requested-height]')?.getBoundingClientRect().height ?? '')",
        deadline,
    )?;
    Ok(text.parse::<f64>().ok().filter(|height| height.is_finite() && *height > 0.0))
}

/// The stage height, CSS px, that gives each frame room for its content's drawn height (`drawn`) and `PADDING` above
/// and below it, from the `stage` height they were drawn in: what the frame that lacks most still lacks (or has to
/// spare), twice over when the frames are stacked, as each row gets half of what the stage grows by.
fn whole(drawn: &Drawn, stage: f64) -> f64 {
    let rows = if drawn.frames.len() == 2 && (drawn.frames[0][1] - drawn.frames[1][1]).abs() > 1.0 {
        2.0
    } else {
        1.0
    };
    let lack = drawn
        .frames
        .iter()
        .zip(&drawn.boxes)
        .map(|(frame, [_, height])| height + 2.0 * PADDING - frame[3])
        .fold(f64::NEG_INFINITY, f64::max);
    stage + rows * lack
}

/// What follows a hugging card's capture whose content runs into a frame's top or bottom edge (see `lengthen`).
#[derive(Debug, Default)]
struct Lengthened {
    /// Whether to capture the card again, at the page and stage height this set in `options`.
    again: bool,
    /// Whether the content may still run into an edge there: the capture again is checked (`cut`), and warned of.
    recheck: bool,
    /// A warning that the image cuts the content off.
    warning: Option<String>,
}

/// After a hugging card is captured as tall and wide as its content asks for: whether its content runs into a frame's
/// top or bottom edge and, when the request lets the card grow, the stage height (`TALL`, set in `options.url`, with the
/// page as tall as it may be) that shows it whole, to capture it again at; else, or when its content needs more than
/// the tallest page, a warning. Content that the tallest stage draws no taller than the card did isn't cut off by its
/// height: the card is captured again as it was. A card that opens on a focus the request asks for is left as it is.
fn lengthen(browser: &mut Browser, session: &str, options: &mut Capture) -> Result<Lengthened> {
    // A focus the request asks for (`--focus`, `--fit`, or `--entity` the renderer opened on) frames part of the content
    // on purpose.
    if !options.hug || !options.focusable || options.framed {
        return Ok(Lengthened::default());
    }
    let deadline = Instant::now() + options.timeout;
    if !cut(browser, session, options, deadline)? {
        return Ok(Lengthened::default());
    }
    // An exact box its renderer fits the content to (`Capture::grow_limit`) can't grow to it.
    if options.grow_limit.is_some() && matches!(options.size.height, super::Extent::Exact(_)) {
        return Ok(Lengthened {
            warning: Some(format!(
                "The image cuts off the top or bottom of {}, which may hide changed items: its content needs more than \
                 the {} px of height it has at this width; {NARROW}",
                options.projection,
                options.image.map_or(options.height, |[_, height]| height)
            )),
            ..Lengthened::default()
        });
    }
    let Some(first) = stage(browser, session, deadline)? else {
        return Ok(Lengthened::default());
    };
    // The stage as tall as the tallest page lets it be, opened afresh there: its renderer draws all of the content's
    // height at the scale it opens at.
    let most = options
        .grow_limit
        .unwrap_or_else(|| hugging::tallest_page(options))
        .min(hugging::tallest_page(options));
    let url = untall(&options.url);
    options.height = most;
    hugging::resize(browser, session, options, deadline)?;
    navigate(browser, session, &format!("{url}{TALL}{most}"), deadline)?;
    pause(&options.cancel, Duration::from_millis(300))?;
    hugging::settle(browser, session, options, deadline)?;
    let again = Lengthened {
        again: true,
        ..Lengthened::default()
    };
    let (Some(drawn), Some(tallest)) = (
        width::steady(browser, session, options, deadline)?,
        stage(browser, session, deadline)?,
    ) else {
        options.url = url;
        return Ok(again);
    };
    let needed = whole(&drawn, tallest);
    if needed <= first + 1.0 {
        // No taller there, unless the renderer's view cuts it off even so: then the card is checked again as it was.
        options.url = url;
        return Ok(Lengthened {
            recheck: drawn.ends.contains(&true),
            ..again
        });
    }
    if needed > tallest {
        // Taller than even the tallest stage: the card shows as much of it as it can.
        options.url = format!("{url}{TALL}{}", tallest.floor());
        let chrome = f64::from(most) - tallest;
        return Ok(Lengthened {
            warning: Some(format!(
                "The image cuts off the top or bottom of {}, which may hide changed items: its content {} the image can \
                 give it; {NARROW}",
                options.projection,
                width::needs(needed + chrome, most, "height")
            )),
            ..again
        });
    }
    // The stage it needs is no taller than the tallest, so the card grows only to that, and is checked again there:
    // content the renderer's view cuts off even at the tallest stage is warned of without a height it would need.
    options.url = format!("{url}{TALL}{}", needed.ceil());
    Ok(Lengthened { recheck: true, ..again })
}

/// The warning for a card whose height `capture` could not check.
fn unmeasured(error: &anyhow::Error) -> String {
    format!("Could not tell whether the image cuts its content off at its height: {error:#}")
}

/// The warning for content a card grown to its height (`lengthen`) still cuts off at its top or bottom.
fn still_cut(options: &Capture) -> String {
    format!(
        "The image cuts off the top or bottom of {}, which may hide changed items; {NARROW}",
        options.projection
    )
}

/// Whether the content runs into a frame's top or bottom edge, as the page draws it now.
fn cut(browser: &mut Browser, session: &str, options: &Capture, deadline: Instant) -> Result<bool> {
    Ok(width::measure(browser, session, options, deadline)?.is_some_and(|drawn| drawn.ends.contains(&true)))
}

/// Captures a hugging card (`capture_hugging`), and when its content runs into a frame's top or bottom edge, again as
/// tall as the content where the request lets it (`lengthen`): the PNG, whether two consecutive captures
/// matched, a notice when the image cuts the content's height off, and a warning when it cuts its top or bottom off.
#[allow(clippy::type_complexity)]
pub(super) fn capture(
    browser: &mut Browser,
    session: &str,
    options: &mut Capture,
    mut capture_hugging: impl FnMut(&mut Browser, &str, &mut Capture) -> Result<(Vec<u8>, bool, Option<String>)>,
) -> Result<(Vec<u8>, bool, Option<String>, Option<String>)> {
    // A card captured again (as wider) is opened afresh as its renderer asks, and lengthened again if it needs to be.
    options.url = untall(&options.url);
    let (png, settled, notice) = capture_hugging(browser, session, options)?;
    // Content taller than the card may grow to is cut off at its foot already, and the notice says so.
    if notice.is_some() {
        return Ok((png, settled, notice, None));
    }
    let (height, url) = (options.height, options.url.clone());
    let lengthened = match lengthen(browser, session, options) {
        Ok(lengthened) => lengthened,
        Err(error) if options.cancel.load(Ordering::SeqCst) => return Err(error),
        // The image is captured: measuring its content further only adds to it, so a failure there doesn't fail it. The
        // page is opened again as it was captured, if it can be, for what measures it next (`width::fit`).
        Err(error) => {
            (options.height, options.url) = (height, url);
            let _ = hugging::resize(browser, session, options, Instant::now() + options.timeout)
                .and_then(|()| capture_hugging(browser, session, options));
            return Ok((png, settled, notice, Some(unmeasured(&error))));
        }
    };
    if !lengthened.again {
        return Ok((png, settled, notice, lengthened.warning));
    }
    let (png, settled, notice) = capture_hugging(browser, session, options)?;
    let deadline = Instant::now() + options.timeout;
    let warning = match lengthened.warning {
        None if lengthened.recheck => match cut(browser, session, options, deadline) {
            Ok(cut) => cut.then(|| still_cut(options)),
            Err(error) if options.cancel.load(Ordering::SeqCst) => return Err(error),
            // As above: the image is captured, so a failure to measure it again doesn't fail it.
            Err(error) => Some(unmeasured(&error)),
        },
        warning => warning,
    };
    Ok((png, settled, notice, warning))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untall_drops_only_the_stage_height() {
        assert_eq!(untall("http://x/?view=snapshot&hug=1&tall=900"), "http://x/?view=snapshot&hug=1");
        assert_eq!(untall("http://x/?view=snapshot&tall=900&hug=1"), "http://x/?view=snapshot&hug=1");
        assert_eq!(untall("http://x/?view=snapshot&hug=1"), "http://x/?view=snapshot&hug=1");
    }

    #[test]
    fn whole_gives_the_frame_that_lacks_most_its_content_and_padding() {
        let drawn = |frames: Vec<[f64; 4]>, boxes: Vec<[f64; 2]>| Drawn {
            ends: vec![false; frames.len()],
            edges: vec![false; frames.len()],
            frames,
            boxes,
        };
        // One frame 4000 px tall drawing 1300 px of content: the stage shrinks by what the frame has to spare.
        let one = drawn(vec![[0.0, 0.0, 1280.0, 4000.0]], vec![[1200.0, 1300.0]]);
        assert_eq!(whole(&one, 4000.0), 1300.0 + 2.0 * PADDING);
        // Stacked panes each get half of what the stage changes by.
        let stacked = drawn(
            vec![[0.0, 0.0, 1280.0, 1990.0], [0.0, 2010.0, 1280.0, 1990.0]],
            vec![[1200.0, 900.0], [1200.0, 1000.0]],
        );
        assert_eq!(whole(&stacked, 4000.0), 4000.0 - 2.0 * (1990.0 - 1000.0 - 2.0 * PADDING));
    }
}
