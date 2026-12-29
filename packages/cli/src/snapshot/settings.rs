//! What a snapshot shows and how: its theme, comparison mode, focus and frame, and the checks on its view settings.

use std::time::Duration;

use anyhow::{Result, ensure};

use super::size::Size;

/// The largest snapshot edge, in device pixels.
pub const MAX_PIXELS: f64 = 8192.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Theme {
    Light,
    Dark,
}

impl Theme {
    pub fn name(self) -> &'static str {
        match self {
            Theme::Light => "light",
            Theme::Dark => "dark",
        }
    }
}

/// How a comparison is presented.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// One frame at a transition progress.
    Animated,
    /// The before and after revisions in two panes.
    SideBySide,
    /// One frame drawing the renderer's own static comparison.
    Diff,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Animated => "animated",
            Mode::SideBySide => "side-by-side",
            Mode::Diff => "diff",
        }
    }
}

/// Whose look the image is drawn in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Look {
    /// Projections' own.
    #[default]
    Projections,
    /// GitHub's colors and fonts, as a pull request artifact's page shows the view.
    Github,
}

/// How the image frames what it shows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Frame {
    /// One rounded card with a hairline border: the renderer's content, then its legend and the summary bar, divided
    /// by hairlines. Outside the rounded corners the image is transparent, or the matte.
    #[default]
    Card,
    /// The renderer's content alone, edge to edge, without the legend or the summary bar.
    None,
    /// The stage edge to edge, then the legend and the summary bar as bands below it, as the Inspector shows them:
    /// its sweep thumbnails.
    Page,
}

impl Frame {
    pub fn name(self) -> &'static str {
        match self {
            Frame::Card => "card",
            Frame::None => "none",
            Frame::Page => "page",
        }
    }
}

/// A matte colour, `#rgb` or `#rrggbb`, lowercased: what fills a card frame's corners instead of transparency, for
/// formats without alpha such as GIF.
pub fn matte(value: &str) -> Result<String> {
    let hex = value.strip_prefix('#').unwrap_or_default();
    ensure!(
        matches!(hex.len(), 3 | 6) && hex.bytes().all(|byte| byte.is_ascii_hexdigit()),
        "--matte must be a colour as #rgb or #rrggbb, for example #ffffff or #0d1117"
    );
    Ok(value.to_ascii_lowercase())
}

/// What a snapshot's renderers open their view on (`RendererFocus` in the renderer protocol).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Focus {
    /// `changes` (a comparison's changed items) or `all`; omitted, the view opens at its start, a diff included.
    pub on: Option<FocusOn>,
    /// The selection ID of one item to open on, centred with what it connects to.
    pub entity: Option<String>,
    /// Fit what is focused whatever its text size, instead of stopping at the renderer's smallest readable text.
    pub fit: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FocusOn {
    Changes,
    All,
}

impl FocusOn {
    pub fn name(self) -> &'static str {
        match self {
            FocusOn::Changes => "changes",
            FocusOn::All => "all",
        }
    }

    /// The snapshot page's query parameters for it. Everything is every item, not only what the Changes scope shows
    /// (`scope=all`): the page's `focus=all` alone frames what is drawn, as a fitted measure of that scope asks
    /// (`width::fitted`).
    pub fn parameters(self) -> &'static str {
        match self {
            FocusOn::Changes => "&focus=changes",
            FocusOn::All => "&focus=all&scope=all",
        }
    }
}

/// Rejects view settings that are out of range, before any work.
pub fn validate_settings(size: Size, scale: f64, progress: Option<f64>, timeout: Duration) -> Result<()> {
    ensure!(
        scale.is_finite() && (0.5..=4.0).contains(&scale),
        "--scale must be between 0.5 and 4"
    );
    size.validate(scale)?;
    ensure!((1..=600).contains(&timeout.as_secs()), "--timeout must be 1-600 seconds");
    if let Some(progress) = progress {
        ensure!(
            progress.is_finite() && (0.0..=1.0).contains(&progress),
            "--progress must be between 0 and 1"
        );
    }
    Ok(())
}

/// Whether a document's custom renderer, when its definition names one, draws it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CustomRenderer {
    /// The renderer the definition names: [`super::Request::renderer_bundle`], else the repository's at the definition
    /// revision, under the trust rule.
    #[default]
    Defined,
    /// Left out, as a pull request artifact's page leaves it: the built-in renderer for the extraction's schema draws
    /// the document, which stays as saved.
    LeftOut,
}
