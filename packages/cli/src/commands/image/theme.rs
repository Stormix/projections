//! `--theme` on `show` and `compare`: the theme the `--html` page is drawn in, a built-in theme's name or a theme seed as
//! `view --theme` takes one (decision 0079); or, deprecated, `light`, `dark` or both, the color modes images draw in
//! under `--color-mode`'s former name.

use std::path::Path;

use anyhow::{Result, ensure};

use super::{ColorMode, Png};

/// What one `--theme` gives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ThemeArgument {
    /// `light`, `dark` or both, comma-separated: `--color-mode`'s former form, deprecated.
    ColorModes(Vec<ColorMode>),
    /// A theme: as given until [`Png::resolve_theme`] reads it, then as the page's `?theme=` takes it
    /// (`view::theme::read`), a built-in theme's name or a seed's compact JSON.
    Theme(String),
}

/// One `--theme`: `light`, `dark` or a comma-separated list of them, else a theme as `view --theme` takes it (a built-in
/// theme's name, inline JSON or a JSON file), read once the command knows its -C directory ([`Png::resolve_theme`]). The
/// two never overlap: no built-in theme is named `light` or `dark`, JSON starts with `{`, and a seed file named `light`
/// or `dark` is `./light`.
pub(super) fn theme_argument(text: &str) -> Result<ThemeArgument, String> {
    let named: Option<Vec<ColorMode>> = text
        .split(',')
        .map(|name| match name.trim() {
            "light" => Some(ColorMode::Light),
            "dark" => Some(ColorMode::Dark),
            _ => None,
        })
        .collect();
    if let Some(modes) = named {
        return Ok(ThemeArgument::ColorModes(modes));
    }
    Ok(ThemeArgument::Theme(text.to_owned()))
}

impl Png {
    /// Reads and checks the theme `--theme` gives, a seed file's path as the -C directory `directory` has it, so a theme
    /// the page would refuse fails before any work.
    pub fn resolve_theme(&mut self, directory: &Path) -> Result<()> {
        for argument in &mut self.theme {
            if let ThemeArgument::Theme(theme) = argument {
                *theme = crate::view::theme::read(&crate::view::theme::in_directory(theme, directory))?;
            }
        }
        Ok(())
    }

    /// The color modes `--theme` gives in its deprecated form, `--color-mode`'s former name, in order.
    pub(super) fn former_color_modes(&self) -> Vec<ColorMode> {
        self.theme
            .iter()
            .flat_map(|argument| match argument {
                ThemeArgument::ColorModes(modes) => modes.clone(),
                ThemeArgument::Theme(_) => Vec::new(),
            })
            .collect()
    }

    /// The theme `--theme` gives the `--html` page, as the page's `?theme=` takes it.
    pub(super) fn page_theme(&self) -> Option<&str> {
        self.theme.iter().find_map(|argument| match argument {
            ThemeArgument::Theme(theme) => Some(theme.as_str()),
            ThemeArgument::ColorModes(_) => None,
        })
    }

    /// Fails when `--theme` is given twice over, or where nothing takes it: its former form, color modes, needs an image
    /// and no `--color-mode`, and a theme colors only the `--html` page.
    pub(super) fn check_theme(&self) -> Result<()> {
        let themes = self
            .theme
            .iter()
            .filter(|argument| matches!(argument, ThemeArgument::Theme(_)))
            .count();
        let former = self.theme.len() > themes;
        let images = self.png.is_some() || self.plays();
        ensure!(
            themes == 0 || (themes == 1 && !former),
            "--theme takes one theme: a built-in theme's name or a theme seed"
        );
        ensure!(
            !former || self.color_mode.is_empty(),
            "--theme light, dark or light,dark is --color-mode's former name: give --color-mode alone"
        );
        ensure!(
            !former || images,
            "--color-mode (formerly --theme light, dark or light,dark) is the color mode images draw in, so it needs --png, --apng or --frames"
        );
        if themes == 0 {
            return Ok(());
        }
        ensure!(
            !images,
            "A theme colors the --html page; --png, --apng and --frames don't take one, so write the image in another run"
        );
        ensure!(
            self.html.is_some(),
            "A theme colors the --html page, so --theme with one needs --html FILE{}",
            if self.pr_artifact.is_some() {
                "; the --pr-artifact page is drawn in GitHub's theme"
            } else {
                ""
            }
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_theme_is_a_built_in_name_or_a_seed_and_light_or_dark_is_the_former_color_mode() {
        assert_eq!(
            theme_argument("light,dark").unwrap(),
            ThemeArgument::ColorModes(vec![ColorMode::Light, ColorMode::Dark])
        );
        assert_eq!(theme_argument(" dark ").unwrap(), ThemeArgument::ColorModes(vec![ColorMode::Dark]));
        // Anything else is a theme, read once the command knows its -C directory.
        assert_eq!(theme_argument("site.json").unwrap(), ThemeArgument::Theme("site.json".into()));
        /// The image options `--theme given --html page.html` parse to.
        #[derive(clap::Parser)]
        struct Given {
            #[command(flatten)]
            png: Png,
        }
        let resolved = |given: &str, directory: &Path| {
            let mut png = <Given as clap::Parser>::parse_from(["projections", "--html", "page.html", "--theme", given]).png;
            png.resolve_theme(directory).map(|()| png.page_theme().unwrap().to_owned())
        };
        let directory = tempfile::tempdir().unwrap();
        assert_eq!(resolved("github", directory.path()).unwrap(), "github");
        assert_eq!(
            resolved(r##"{"dark": {"background": "#000"}}"##, directory.path()).unwrap(),
            r##"{"dark":{"background":"#000"}}"##
        );
        // A seed file's path is the -C directory's, and one named like a color mode is read by its path.
        std::fs::write(directory.path().join("light"), r##"{"light":{"background":"#fff"}}"##).unwrap();
        assert_eq!(
            resolved("./light", directory.path()).unwrap(),
            r##"{"light":{"background":"#fff"}}"##
        );
        // Neither: a word that names no built-in theme and no file, or a seed the page would refuse.
        let error = format!("{:#}", resolved("sepia", directory.path()).unwrap_err());
        assert!(error.contains("neither a built-in theme") && error.contains("projector"), "{error}");
        assert!(theme_argument("light,sepia").is_ok_and(|argument| matches!(argument, ThemeArgument::Theme(_))));
        let error = format!(
            "{:#}",
            resolved(r##"{"light": {"background": "white"}}"##, directory.path()).unwrap_err()
        );
        assert!(error.contains("theme.light.background isn't a color"), "{error}");
    }
}
