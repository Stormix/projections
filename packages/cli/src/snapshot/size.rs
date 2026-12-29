//! The image's size on each axis, independently: exactly a size (`--width`, `--height`), hugging the content up to a cap
//! (`--max-width`, `--max-height`), or, given neither, hugging it up to the hard limits (`width::widest`,
//! `hugging::tallest`). Sizes are CSS px of the image: a card frame's border box, or with `--frame none` the stage. An
//! exact box larger than its content leaves the content where its renderer puts it (graphs centred, tables at the top);
//! content larger than its box, on either axis, is drawn smaller to fit it, the same on both axes (`layout`), never cut
//! off. Like CSS, `--width` and `--height` set the size and `--max-width` and `--max-height` cap it; unlike a web page,
//! an image you don't size hugs its content in both directions, and content too big for its box is scaled down rather
//! than overflowing.

use anyhow::{Result, bail, ensure};

use super::{Frame, MAX_PIXELS, hugging, width};

/// Whether a capture fits the page to its content (`Request::fitted`): a card or bare frame does, unless it is drawn
/// unfitted; a page frame never does.
pub(super) fn hugs(frame: Frame, fitted: bool) -> bool {
    frame != Frame::Page && fitted
}

/// Fails for a capture drawn unfitted that isn't a bare frame of an exact size.
pub(super) fn check_fitted(size: Size, frame: Frame, fitted: bool) -> Result<()> {
    let exact = matches!(
        size,
        Size {
            width: Extent::Exact(_),
            height: Extent::Exact(_)
        }
    );
    ensure!(
        fitted || (frame == Frame::None && exact),
        "Only a bare frame of an exact size is drawn unfitted"
    );
    Ok(())
}

/// The page height, CSS px, a hugging image first opens at, before it grows to its content.
const FIRST_HEIGHT: u32 = 800;

/// How much more than an exact box's side its content may ask for, CSS px, and still be drawn at the zoom the box's
/// other side sets: what measuring the same content in another theme, or at a size rounded to whole pixels, differs by
/// (the box's room and its renderer's fit take it), so an exact image drawn alone is the one drawn from another theme's
/// layout at that size (`themes`).
const SLACK: f64 = 4.0;

/// The least width, CSS px, a hugging image gives its summary bar before the bar wraps: content narrower than this is
/// widened for a bar on one line up to it, and the bar wraps at wider content's own width rather than widening the
/// image past it (`content_width`). The width content that fills whatever width it is given opens at.
const SUMMARY_ROOM: u32 = width::NARROWEST;

/// The least and most a size given on either axis may be, CSS px.
const SMALLEST: u32 = 64;
const LARGEST: u32 = 4096;

/// One axis of the image's size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Extent {
    /// Exactly this many CSS px (`--width`, `--height`).
    Exact(u32),
    /// As much as the content takes, at most this many CSS px (`--max-width`, `--max-height`).
    Max(u32),
    /// As much as the content takes, up to the hard limits.
    Hug,
}

impl Extent {
    /// The extent the exact and the capping option of `axis` ask for: an error when both are given.
    pub fn given(exact: Option<u32>, max: Option<u32>, axis: &str) -> Result<Self> {
        match (exact, max) {
            (Some(_), Some(_)) => {
                bail!("--{axis} sets the image's {axis} and --max-{axis} caps it, so pass one of them, not both")
            }
            (Some(px), None) => Ok(Self::Exact(px)),
            (None, Some(px)) => Ok(Self::Max(px)),
            (None, None) => Ok(Self::Hug),
        }
    }

    /// The size given, exact or capping, CSS px.
    pub fn px(self) -> Option<u32> {
        match self {
            Self::Exact(px) | Self::Max(px) => Some(px),
            Self::Hug => None,
        }
    }

    /// The most the image is on this axis: the size given, else `hard`.
    fn limit(self, hard: u32) -> u32 {
        self.px().unwrap_or(hard)
    }
}

/// The image's size: its width and its height, each exact, capped or hugging.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Size {
    pub width: Extent,
    pub height: Extent,
}

impl Size {
    /// An image exactly `width` by `height` CSS px.
    pub const fn exact(width: u32, height: u32) -> Self {
        Self {
            width: Extent::Exact(width),
            height: Extent::Exact(height),
        }
    }

    /// An image that hugs its content in both directions.
    pub const fn hug() -> Self {
        Self {
            width: Extent::Hug,
            height: Extent::Hug,
        }
    }

    /// Rejects sizes out of range at `scale`.
    pub fn validate(self, scale: f64) -> Result<()> {
        for px in [self.width.px(), self.height.px()].into_iter().flatten() {
            ensure!(
                (SMALLEST..=LARGEST).contains(&px),
                "--width, --height, --max-width and --max-height must be {SMALLEST}-{LARGEST} CSS pixels"
            );
            ensure!(
                f64::from(px) * scale <= MAX_PIXELS,
                "The snapshot would exceed {MAX_PIXELS} pixels on a side; reduce --scale or the image's size"
            );
        }
        Ok(())
    }

    /// The page, CSS px, an image first opens at: its size where one is given, else `width::NARROWEST` wide and
    /// `FIRST_HEIGHT` tall, which a hugging image then fits to its content. An exact height opens at least
    /// `FIRST_HEIGHT` tall, so its renderer has room to lay its content out and ask for its height, which the page is
    /// then fitted to (`fitting::fit`), unless the page isn't fitted (`fitted` false: `Frame::Page`).
    pub fn first(self, fitted: bool) -> [u32; 2] {
        let height = match self.height {
            Extent::Exact(px) if fitted => px.max(FIRST_HEIGHT),
            Extent::Exact(px) => px,
            Extent::Max(px) => px,
            Extent::Hug => FIRST_HEIGHT,
        };
        [self.width.px().unwrap_or(width::NARROWEST), height]
    }

    /// The most the image is on each axis at `scale`, CSS px: the size given, else the hard limits.
    pub fn limits(self, scale: f64) -> [u32; 2] {
        [self.width.limit(width::widest(scale)), self.height.limit(hugging::tallest(scale))]
    }
}

/// Which axis's limit an image drawn smaller than its content was drawn smaller for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    Width,
    Height,
}

impl Axis {
    pub fn name(self) -> &'static str {
        match self {
            Self::Width => "width",
            Self::Height => "height",
        }
    }
}

/// How a page is laid out and captured to make an image (`layout`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layout {
    /// The page's size, CSS px.
    pub page: [u32; 2],
    /// The share of its size the page is captured at (`Capture::zoom`): 1, or less for content larger than the image.
    pub zoom: f64,
    /// The image's size, CSS px: the capture's clip is this divided by `zoom`.
    pub image: [u32; 2],
    /// The axis whose limit drew the content smaller, and that limit, when it was.
    pub bound: Option<(Axis, u32)>,
    /// Whether the zoom is larger than the content's fit, so the page is no larger than the largest page: an exact box
    /// far longer on one side than the content's shape, whose page at the content's zoom would be wider or taller than
    /// any page lays out. Its renderer is asked to fit the content to the page (`width::fitted`).
    pub fitted: bool,
}

/// The layout of an image of `size`, at most `limits`, whose content needs a page `content[0]` CSS px wide and a box
/// `content[1]` tall: one zoom that fits the content into the limits on both axes, never above 1; then each exact axis
/// as given, and each hugging one as large as the content drawn at that zoom. The page is the image at the zoom's
/// inverse: a box exactly sized larger than its content leaves the renderer room around it, and one smaller draws it
/// smaller, the same on both axes. No page side is larger than `largest` CSS px (`raster::largest_page`): an exact box
/// whose page would be is drawn at a larger zoom, its renderer fitting the content to the page (`Layout::fitted`).
pub fn layout(size: Size, limits: [u32; 2], content: [f64; 2], largest: u32) -> Layout {
    let need = |extent: Extent, content: f64| {
        match extent {
            Extent::Exact(px) => content.max(f64::from(px)),
            Extent::Max(_) | Extent::Hug => content,
        }
        .max(1.0)
    };
    let needs = [need(size.width, content[0]), need(size.height, content[1])];
    let fits = [f64::from(limits[0]) / needs[0], f64::from(limits[1]) / needs[1]];
    // An exact side whose content asks for no more than `SLACK` past what the other side's zoom gives it doesn't set the
    // zoom.
    let slack = |axis: usize, extent: Extent| match extent {
        Extent::Exact(_) => f64::from(limits[axis]) / (needs[axis] - SLACK).max(1.0),
        Extent::Max(_) | Extent::Hug => fits[axis],
    };
    let loose = [slack(0, size.width), slack(1, size.height)];
    let fit = match () {
        _ if loose[1] >= fits[0] => fits[0],
        _ if loose[0] >= fits[1] => fits[1],
        _ => fits[0].min(fits[1]),
    }
    .min(1.0);
    // An exact side is the page's at the zoom's inverse, which must be within the largest page.
    let least = [size.width, size.height]
        .iter()
        .filter_map(|extent| match extent {
            Extent::Exact(px) => Some(f64::from(*px) / f64::from(largest)),
            Extent::Max(_) | Extent::Hug => None,
        })
        .fold(0.0, f64::max);
    let zoom = fit.max(least).min(1.0);
    let bound = (zoom < 1.0).then(|| {
        if fits[0] <= fits[1] {
            (Axis::Width, limits[0])
        } else {
            (Axis::Height, limits[1])
        }
    });
    let most = (f64::from(largest) * zoom).floor() as u32;
    let image = |extent: Extent, need: f64, limit: u32| match extent {
        Extent::Exact(px) => px,
        Extent::Max(_) | Extent::Hug => ((need * zoom).ceil() as u32).min(limit).min(most),
    };
    let image = [image(size.width, needs[0], limits[0]), image(size.height, needs[1], limits[1])];
    let page = |image: u32| ((f64::from(image) / zoom).ceil() as u32).min(largest);
    Layout {
        page: [page(image[0]), page(image[1])],
        zoom,
        image,
        bound,
        fitted: zoom > fit,
    }
}

/// What a hugging image's page width is drawn from (`content_width`), CSS px.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Widths {
    /// The page width that draws the content whole at its own size, when every renderer reports its width (the page's
    /// `data-natural-width`): renderers whose content fills whatever width they are given report none.
    pub natural: Option<f64>,
    /// The page width the summary bar takes on one line (the page's `data-summary-width`).
    pub summary: Option<f64>,
    /// The page width a capture that cut the content off widened it to (`width::widen`), or that shows what a
    /// renderer scrolls sideways whole (a table wider than its frame, `scrolled::sideways`).
    pub widened: Option<u32>,
    /// The least page width the summary bar wraps to (the page's `data-summary-least`): its widest figure. A narrower
    /// image would cut a figure off, so the content is drawn smaller instead.
    pub least: Option<f64>,
}

/// The page width an image of `width`, at most `limit` CSS px wide, gives its content: the content's own width when its
/// renderers report one, else the width given, or `width::NARROWEST` for content that fills whatever width it is given,
/// as wide as it was widened to when that cut it off, and wide enough for the summary bar on one line up to the
/// content's own width or `SUMMARY_ROOM`, whichever is wider, and the limit (it wraps beyond), and for its widest figure
/// past it. An exact width is at least the width given (`layout`).
pub fn content_width(width: Extent, limit: u32, widths: Widths) -> f64 {
    let first = f64::from(width.px().unwrap_or(width::NARROWEST));
    let content = widths.natural.unwrap_or(first).max(widths.widened.map_or(0.0, f64::from));
    let own = match width {
        Extent::Exact(_) => content,
        Extent::Max(_) | Extent::Hug => {
            let room = content.max(f64::from(SUMMARY_ROOM)).min(f64::from(limit));
            content.max(widths.summary.unwrap_or(0.0).min(room))
        }
    };
    own.max(widths.least.unwrap_or(0.0))
}

/// The snapshot page's query parameter for the room, CSS px, around the card frame (its `room`).
const ROOM: &str = "&room=";

/// `url` asking for `room` CSS px around the card frame: none past the page's own pixel. A page captured smaller
/// (`Capture::zoom`) keeps a whole pixel of the image's around the card, so its anti-aliased edge is never cut.
pub(super) fn with_room(url: &str, zoom: f64) -> String {
    let base = match url.find(ROOM) {
        Some(start) => {
            let rest = &url[start + ROOM.len()..];
            let end = rest.find('&').map_or(url.len(), |index| start + ROOM.len() + index);
            format!("{}{}", &url[..start], &url[end..])
        }
        None => url.to_owned(),
    };
    let room = room(zoom) as u32;
    if room > 1 { format!("{base}{ROOM}{room}") } else { base }
}

/// Whether `focus` opens the image on all of the content: anything but `--focus changes`. With no focus, or only `--fit`,
/// every view opens at its start (a diff included), and `--fit` fits all of it.
pub(super) fn whole(focus: &super::Focus) -> bool {
    focus.on != Some(super::FocusOn::Changes)
}

/// The room, CSS px, a page captured at `zoom` keeps around the card frame: a whole pixel of the image's.
pub(super) fn room(zoom: f64) -> f64 {
    (1.0 / zoom).ceil()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: [u32; 2] = [4000, 4096];
    /// The largest page at `--scale 1`.
    const LARGEST: u32 = 8192;

    #[test]
    fn both_the_size_and_its_cap_on_one_axis_is_an_error() {
        assert_eq!(Extent::given(Some(640), None, "width").unwrap(), Extent::Exact(640));
        assert_eq!(Extent::given(None, Some(640), "width").unwrap(), Extent::Max(640));
        assert_eq!(Extent::given(None, None, "height").unwrap(), Extent::Hug);
        let error = Extent::given(Some(640), Some(800), "height").unwrap_err().to_string();
        assert!(
            error.contains("--height") && error.contains("--max-height") && error.contains("not both"),
            "{error}"
        );
    }

    #[test]
    fn sizes_are_checked_whether_exact_or_capping() {
        assert!(Size::exact(480, 320).validate(1.0).is_ok());
        assert!(
            Size {
                width: Extent::Max(63),
                height: Extent::Hug
            }
            .validate(1.0)
            .is_err()
        );
        assert!(
            Size {
                width: Extent::Hug,
                height: Extent::Max(4097)
            }
            .validate(1.0)
            .is_err()
        );
        assert!(
            Size {
                width: Extent::Exact(4096),
                height: Extent::Hug
            }
            .validate(3.0)
            .is_err()
        );
        assert!(Size::hug().validate(4.0).is_ok());
    }

    #[test]
    fn an_exact_axis_is_its_size_whatever_the_content() {
        let size = Size::exact(1200, 630);
        // Smaller content sits in the box: the page is the box.
        let small = layout(size, size.limits(1.0), [600.0, 300.0], LARGEST);
        assert_eq!(
            (small.image, small.page, small.zoom, small.bound),
            ([1200, 630], [1200, 630], 1.0, None)
        );
        // Larger content is drawn smaller, the same on both axes, and the box keeps its size.
        let large = layout(size, size.limits(1.0), [2400.0, 900.0], LARGEST);
        assert_eq!(
            (large.image, large.zoom, large.bound),
            ([1200, 630], 0.5, Some((Axis::Width, 1200)))
        );
        assert_eq!(large.page, [2400, 1260], "the page is the box at the zoom's inverse");
    }

    #[test]
    fn a_capped_axis_hugs_up_to_its_cap() {
        let size = Size {
            width: Extent::Max(800),
            height: Extent::Max(600),
        };
        let small = layout(size, size.limits(1.0), [480.5, 268.0], LARGEST);
        assert_eq!((small.image, small.zoom), ([481, 268], 1.0));
        let wide = layout(size, size.limits(1.0), [1600.0, 400.0], LARGEST);
        assert_eq!((wide.image, wide.zoom, wide.bound), ([800, 200], 0.5, Some((Axis::Width, 800))));
        let tall = layout(size, size.limits(1.0), [400.0, 1200.0], LARGEST);
        assert_eq!((tall.image, tall.zoom, tall.bound), ([200, 600], 0.5, Some((Axis::Height, 600))));
    }

    #[test]
    fn a_hugging_axis_hugs_up_to_the_hard_limits() {
        let hug = layout(Size::hug(), LIMITS, [640.0, 268.0], LARGEST);
        assert_eq!((hug.image, hug.page, hug.zoom), ([640, 268], [640, 268], 1.0));
        let huge = layout(Size::hug(), LIMITS, [8000.0, 1000.0], LARGEST);
        assert_eq!((huge.image, huge.zoom, huge.bound), ([4000, 500], 0.5, Some((Axis::Width, 4000))));
    }

    #[test]
    fn axes_mix_independently() {
        // Exact width, hugging height: as wide as asked, as tall as the content at that width.
        let size = Size {
            width: Extent::Exact(1200),
            height: Extent::Hug,
        };
        let layout = layout(size, size.limits(1.0), [700.0, 380.0], LARGEST);
        assert_eq!((layout.image, layout.zoom), ([1200, 380], 1.0));
        // Content taller than the hard limit draws the exact width's page wider, so the image stays 1200 px wide.
        let tall = super::layout(size, size.limits(1.0), [700.0, 8192.0], LARGEST);
        assert_eq!((tall.image, tall.bound), ([1200, 4096], Some((Axis::Height, 4096))));
        assert_eq!(tall.page, [2400, 8192]);
    }

    #[test]
    fn a_box_far_longer_than_its_content_keeps_its_size_within_the_largest_page() {
        // At the content's zoom, the page would be 75,000 px wide: drawn at a larger zoom instead, its renderer fitting
        // the content to a page no wider than the largest.
        let size = Size::exact(1200, 64);
        let laid = layout(size, size.limits(1.0), [700.0, 4000.0], LARGEST);
        assert_eq!(laid.image, [1200, 64]);
        assert!(laid.page[0] <= LARGEST && laid.page[1] <= LARGEST, "{laid:?}");
        assert!(
            laid.fitted && (f64::from(laid.page[0]) * laid.zoom - 1200.0).abs() < 1.0,
            "{laid:?}"
        );
        // Within the largest page, the content's own zoom stands.
        assert!(!layout(size, size.limits(1.0), [700.0, 100.0], LARGEST).fitted);
    }

    #[test]
    fn content_a_few_pixels_past_an_exact_side_takes_the_other_side_s_zoom() {
        // 900 px wide content 2121 px wide is drawn at 900 / 2121; a height that asks for 2 px more than that zoom gives
        // it (as the same content can, measured in another theme) leaves the zoom as the width sets it.
        let size = Size::exact(900, 400);
        let zoom = 900.0 / 2121.0;
        let laid = layout(size, size.limits(1.0), [2121.0, 400.0 / zoom + 2.0], LARGEST);
        assert_eq!((laid.zoom, laid.image), (zoom, [900, 400]));
        // More than that draws it smaller.
        assert!(layout(size, size.limits(1.0), [2121.0, 400.0 / zoom + 40.0], LARGEST).zoom < zoom);
    }

    #[test]
    fn only_an_image_opened_on_all_of_the_content_takes_its_own_width() {
        let focus = |on, fit| super::super::Focus { on, entity: None, fit };
        assert!(whole(&focus(None, false)));
        assert!(whole(&focus(Some(super::super::FocusOn::All), false)));
        assert!(whole(&focus(Some(super::super::FocusOn::All), true)));
        assert!(!whole(&focus(Some(super::super::FocusOn::Changes), false)));
        assert!(whole(&focus(None, true)), "--fit alone fits all of the content");
    }

    #[test]
    fn a_page_drawn_smaller_keeps_a_whole_pixel_of_room_around_the_card() {
        assert_eq!(with_room("http://x/?view=snapshot&hug=1", 1.0), "http://x/?view=snapshot&hug=1");
        assert_eq!(
            with_room("http://x/?view=snapshot&hug=1", 0.4),
            "http://x/?view=snapshot&hug=1&room=3"
        );
        assert_eq!(
            with_room("http://x/?view=snapshot&room=3&hug=1", 0.9),
            "http://x/?view=snapshot&hug=1&room=2"
        );
        assert_eq!(
            with_room("http://x/?view=snapshot&room=3&hug=1", 1.0),
            "http://x/?view=snapshot&hug=1"
        );
    }

    #[test]
    fn a_summary_bar_wider_than_the_content_wraps_at_the_content_s_width() {
        // A bar of many kinds, 2,600 px on one line, under content 1,900 px wide: the image is the content's width, and
        // the bar wraps there.
        let wide = Widths {
            natural: Some(1900.0),
            summary: Some(2600.0),
            widened: None,
            least: Some(180.0),
        };
        assert_eq!(content_width(Extent::Hug, 4000, wide), 1900.0);
        assert_eq!(content_width(Extent::Max(3000), 3000, wide), 1900.0);
        // Content narrower than `SUMMARY_ROOM` gives the bar that much before it wraps.
        let narrow = Widths {
            natural: Some(600.0),
            ..wide
        };
        assert_eq!(content_width(Extent::Hug, 4000, narrow), f64::from(SUMMARY_ROOM));
        // A cap narrower than that wraps it at the cap.
        assert_eq!(content_width(Extent::Max(900), 900, narrow), 900.0);
        // Content that fills whatever width it is given opens at `SUMMARY_ROOM`, and its bar wraps there.
        let fills = Widths { natural: None, ..wide };
        assert_eq!(content_width(Extent::Hug, 4000, fills), f64::from(SUMMARY_ROOM));
    }

    #[test]
    fn a_hugging_width_is_the_content_s_own_at_least_the_summary_s() {
        let natural = Widths {
            natural: Some(612.0),
            summary: Some(700.0),
            widened: None,
            least: None,
        };
        assert_eq!(
            content_width(Extent::Hug, 4000, natural),
            700.0,
            "a bar that fits within `SUMMARY_ROOM` sets the least width, on one line"
        );
        // At a cap narrower than the summary, the bar wraps: it doesn't widen the content past the cap.
        assert_eq!(content_width(Extent::Max(480), 480, natural), 612.0);
        // An exact width ignores the summary, which wraps in it.
        assert_eq!(content_width(Extent::Exact(480), 480, natural), 612.0);
        // Content that fills whatever width it is given: the width given, else the narrowest default.
        let fills = Widths::default();
        assert_eq!(content_width(Extent::Hug, 4000, fills), f64::from(width::NARROWEST));
        assert_eq!(content_width(Extent::Max(900), 900, fills), 900.0);
        // Content a capture found cut off is as wide as it was widened to.
        let widened = Widths {
            widened: Some(2200),
            ..natural
        };
        assert_eq!(content_width(Extent::Hug, 4000, widened), 2200.0);
        // A summary figure wider than the cap draws the content smaller rather than cutting the figure off.
        let figure = Widths {
            natural: None,
            least: Some(520.0),
            ..natural
        };
        assert_eq!(content_width(Extent::Max(480), 480, figure), 520.0);
        assert_eq!(content_width(Extent::Exact(400), 400, figure), 520.0);
    }
}
