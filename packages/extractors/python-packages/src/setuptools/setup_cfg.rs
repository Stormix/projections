//! What `setup.cfg` declares, read as Python's `configparser` reads it for setuptools.

use super::without_comment;

/// A `setup.cfg` value: the line its key is on, its nonempty lines (the key's own, then each continuation line)
/// without comment lines, and whether it continues past its key's line, which makes it a list of lines rather than of
/// `;`-separated items.
#[derive(Clone, Debug, Default)]
pub(super) struct CfgValue {
    pub(super) line: usize,
    pub(super) lines: Vec<(usize, String)>,
    pub(super) multiline: bool,
}

impl CfgValue {
    /// The value as one line of text, when it is one and isn't empty: a metadata value such as `name`.
    pub(super) fn text(&self) -> Option<&str> {
        match self.lines.as_slice() {
            [(_, text)] if !self.multiline && !text.is_empty() => Some(text),
            _ => None,
        }
    }
}

/// What `setup.cfg` declares: `[metadata] name`, `[options] python_requires` and `install_requires`, and each extra of
/// `[options.extras_require]`.
#[derive(Debug, Default)]
pub(super) struct SetupCfg {
    pub(super) name: Option<CfgValue>,
    pub(super) python_requires: Option<CfgValue>,
    pub(super) install_requires: Option<CfgValue>,
    pub(super) extras_require: Vec<(String, CfgValue)>,
}

impl SetupCfg {
    fn finish(&mut self, section: &str, current: Option<(String, CfgValue)>) {
        let Some((key, mut value)) = current else {
            return;
        };
        value.lines.retain(|(_, text)| !text.is_empty());
        match section {
            "metadata" if key == "name" => self.name = Some(value),
            "options" if key == "python_requires" => self.python_requires = Some(value),
            "options" if key == "install_requires" => self.install_requires = Some(value),
            "options.extras_require" => {
                self.extras_require.retain(|(extra, _)| *extra != key);
                self.extras_require.push((key, value));
            }
            _ => {}
        }
    }
}

/// Reads `setup.cfg` as Python's `configparser` does for setuptools: sections, `key = value` (or `key: value`) with
/// keys in any case and `-` for `_`, and whole-line `#` and `;` comments, which (like blank lines) don't end a value.
/// A line indented deeper than its option's continues its value; one indented no deeper starts the next option.
pub(super) fn setup_cfg(text: &str) -> SetupCfg {
    let mut cfg = SetupCfg::default();
    let mut section = String::new();
    // The option being read, and how deep its own line is indented.
    let mut current: Option<(String, CfgValue, usize)> = None;
    for (index, raw) in text.lines().enumerate() {
        let number = index + 1;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with(['#', ';']) {
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();
        if let Some((_, value, _)) = current.as_mut().filter(|(.., depth)| indent > *depth) {
            value.lines.push((number, without_comment(trimmed).to_owned()));
            value.multiline = true;
            continue;
        }
        cfg.finish(&section, current.take().map(|(key, value, _)| (key, value)));
        if let Some(name) = trimmed.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            section = name.trim().to_lowercase();
            continue;
        }
        let Some(at) = trimmed.find(['=', ':']) else {
            continue;
        };
        let key = trimmed[..at].trim().to_lowercase().replace('-', "_");
        let value = CfgValue {
            line: number,
            lines: vec![(number, without_comment(&trimmed[at + 1..]).to_owned())],
            multiline: false,
        };
        current = Some((key, value, indent));
    }
    cfg.finish(&section, current.take().map(|(key, value, _)| (key, value)));
    cfg
}
