//! The known divergences: where the model and a real database are known to disagree, each with what each side has
//! and why, in `known-divergences.txt`. A divergence it doesn't list fails, a listed path whose sides change fails
//! too, and so does one it lists that no longer diverges, so fixing one means removing its line.

use std::path::{Path, PathBuf};

/// The file, beside this module.
pub fn path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/databases/known-divergences.txt")
}

/// One listed divergence.
#[derive(Debug)]
pub struct Known {
    pub case: String,
    /// `postgresql`, `sqlite`, or an engine with a major version (`postgresql 16`) for one only it has.
    pub engine: String,
    /// The divergence as the test shows it: `<path>: model <value>, database <value>`.
    pub divergence: String,
    pub line: usize,
    /// The line as the file has it.
    pub text: String,
}

/// The separator between a line's fields.
pub const SEPARATOR: &str = " | ";

/// A line's case, engine, divergence and reason. The divergence is what's between the engine and the last separator,
/// so it can hold one itself (`check (("flags" | 4) > 0)`); a reason can't.
fn fields(line: &str) -> Option<(&str, &str, &str, &str)> {
    let mut head = line.splitn(3, SEPARATOR);
    let (case, engine, rest) = (head.next()?, head.next()?, head.next()?);
    let (divergence, reason) = rest.rsplit_once(SEPARATOR)?;
    Some((case, engine, divergence, reason))
}

/// Every listed divergence; a line that isn't `case | engine | divergence | reason` fails the test.
pub fn load() -> Vec<Known> {
    let file = path();
    let text = std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{}: {error}", file.display()));
    text.lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty() && !line.starts_with('#'))
        .map(|(at, line)| {
            let Some((case, engine, divergence, reason)) = fields(line) else {
                panic!("{}:{}: not `case | engine | divergence | reason`: {line}", file.display(), at + 1);
            };
            assert!(
                !reason.trim().is_empty(),
                "{}:{}: a known divergence says why",
                file.display(),
                at + 1
            );
            Known {
                case: case.trim().to_owned(),
                engine: engine.trim().to_owned(),
                divergence: divergence.trim().to_owned(),
                line: at + 1,
                text: line.to_owned(),
            }
        })
        .collect()
}

impl Known {
    /// Whether it's of the engine named `engine` at major version `version`.
    pub fn of(&self, engine: &str, version: u32) -> bool {
        self.engine == engine || self.engine == format!("{engine} {version}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_divergence_can_hold_the_separator() {
        let line = "cases/c | postgresql | t / check ((\"flags\" | 4) > 0): model \"check\", database (none) | why";
        assert_eq!(
            fields(line),
            Some((
                "cases/c",
                "postgresql",
                "t / check ((\"flags\" | 4) > 0): model \"check\", database (none)",
                "why"
            ))
        );
        assert_eq!(fields("cases/c | postgresql | no reason"), None);
    }
}
