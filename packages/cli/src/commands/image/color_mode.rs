//! The color mode images draw in (`--color-mode`), and the deprecated `--theme` that named it before (decision 0079:
//! a color mode is light or dark, and a theme is what Projections looks like in both).

use std::sync::atomic::{AtomicBool, Ordering};

use clap::ValueEnum;

use crate::snapshot;

/// Light or dark: which of a theme's two variants an image draws in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum ColorMode {
    Light,
    Dark,
}

impl ColorMode {
    pub(in crate::commands) fn name(self) -> &'static str {
        match self {
            ColorMode::Light => "light",
            ColorMode::Dark => "dark",
        }
    }

    pub(in crate::commands) fn snapshot(self) -> snapshot::Theme {
        match self {
            ColorMode::Light => snapshot::Theme::Light,
            ColorMode::Dark => snapshot::Theme::Dark,
        }
    }
}

/// Whether the deprecation of `--theme` for a color mode has been said, so a run says it once.
static THEME_DEPRECATION_SAID: AtomicBool = AtomicBool::new(false);

/// Warns, once a run, that `--theme light|dark|light,dark` is deprecated in favor of `--color-mode`.
fn theme_deprecated() {
    if !THEME_DEPRECATION_SAID.swap(true, Ordering::SeqCst) {
        eprintln!(
            "projections: warning: --theme light, dark or light,dark is deprecated and will be removed in a later minor release: use --color-mode"
        );
    }
}

/// The color modes given: `--color-mode`'s, or the deprecated `--theme`'s, which warns.
pub(super) fn given<'a>(color_mode: &'a [ColorMode], theme: &'a [ColorMode]) -> &'a [ColorMode] {
    if theme.is_empty() {
        color_mode
    } else {
        theme_deprecated();
        theme
    }
}

/// One color mode given (`view screenshot`): `--color-mode`'s, or the deprecated `--theme`'s, which warns.
pub(in crate::commands) fn chosen_color_mode(color_mode: Option<ColorMode>, theme: Option<ColorMode>) -> Option<ColorMode> {
    given(color_mode.as_slice(), theme.as_slice()).first().copied()
}
