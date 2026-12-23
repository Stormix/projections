//! Recording's edits to a rules file's text: each a scalar replaced, an entry
//! deleted or lines inserted, so its comments, layout and order stay.

use crate::yaml::{Document, Position, Style};
use serde_json::Value;
use std::cmp::Reverse;

type Result<T> = std::result::Result<T, String>;

enum Edit {
    /// Replace `length` characters at a 0-based line and character column.
    Replace {
        line: usize,
        column: usize,
        length: usize,
        text: String,
    },
    /// Delete lines `first..=last` (0-based).
    Delete { first: usize, last: usize },
    /// Insert lines after line `after` (0-based).
    Insert { after: usize, lines: Vec<String> },
}

impl Edit {
    fn line(&self) -> usize {
        match self {
            Edit::Replace { line, .. } => *line,
            Edit::Delete { first, .. } => *first,
            Edit::Insert { after, .. } => *after,
        }
    }
}

/// A scalar as YAML writes it: plain when that reads back as the same string, else single-quoted.
fn scalar(value: &Value) -> String {
    match value {
        Value::String(text) => {
            let plain = !text.is_empty()
                && text.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:@+".contains(c))
                && text
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphanumeric() || c == '.' || c == '/')
                && !text.contains(": ")
                && !matches!(text.as_str(), "true" | "false" | "null" | "~")
                && text.parse::<f64>().is_err();
            if plain {
                text.clone()
            } else {
                format!("'{}'", text.replace('\'', "''"))
            }
        }
        Value::Array(items) => format!("[{}]", items.iter().map(scalar).collect::<Vec<_>>().join(", ")),
        other => other.to_string(),
    }
}

/// The length in bytes of the quoted scalar `text` starts with, both quotes included: a single-quoted one escapes a
/// quote by doubling it, a double-quoted one any character with a backslash.
pub(super) fn quoted_length(text: &str) -> Option<usize> {
    let quote = text.chars().next()?;
    let mut characters = text.char_indices().skip(1).peekable();
    while let Some((index, character)) = characters.next() {
        if quote == '"' && character == '\\' {
            characters.next();
        } else if character == quote {
            if quote == '\'' && characters.peek().is_some_and(|(_, next)| *next == '\'') {
                characters.next();
                continue;
            }
            return Some(index + 1);
        }
    }
    None
}

fn indentation(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

pub(super) struct Writer<'a> {
    lines: Vec<&'a str>,
    document: &'a Document,
    edits: Vec<Edit>,
}

impl<'a> Writer<'a> {
    pub(super) fn new(text: &'a str, document: &'a Document) -> Writer<'a> {
        Writer {
            lines: text.split('\n').collect(),
            document,
            edits: Vec::new(),
        }
    }

    fn position(&self, pointer: &str) -> Result<Position> {
        self.document
            .positions
            .get(pointer)
            .copied()
            .ok_or_else(|| format!("The rules file has no value at {pointer}"))
    }

    /// Writes `value` at `pointer` unless it's there already.
    pub(super) fn set(&mut self, pointer: &str, value: &Value) -> Result<()> {
        if self.document.value.pointer(pointer) == Some(value) {
            return Ok(());
        }
        self.replace(pointer, value)
    }

    /// Replaces the plain or quoted scalar at `pointer` with `value`.
    fn replace(&mut self, pointer: &str, value: &Value) -> Result<()> {
        let position = self.position(pointer)?;
        let Style::Inline { quoted } = position.style else {
            return Err(format!("The value at {pointer} is a block scalar; change it by hand"));
        };
        let (line, column) = (position.line - 1, position.column - 1);
        let current = self.document.value.pointer(pointer).ok_or("value")?;
        let written: String = match (current, quoted) {
            (Value::String(text), false) => text.clone(),
            (Value::String(_), true) => {
                let rest: String = self.lines[line].chars().skip(column).collect();
                rest[..quoted_length(&rest).ok_or("closing quote")?].to_owned()
            }
            (other, _) => other.to_string(),
        };
        let rest: String = self.lines[line].chars().skip(column).collect();
        if !rest.starts_with(&written) {
            return Err(format!("The value at {pointer} isn't written as expected; change it by hand"));
        }
        self.edits.push(Edit::Replace {
            line,
            column,
            length: written.chars().count(),
            text: scalar(value),
        });
        Ok(())
    }

    /// The first and last lines (0-based) of sequence item `pointer`, and its `- ` indentation.
    fn item(&self, pointer: &str) -> Result<(usize, usize, usize)> {
        let prefix = format!("{pointer}/");
        let first_value = self
            .document
            .positions
            .iter()
            .filter(|(path, _)| path.starts_with(&prefix))
            .map(|(_, position)| position.line - 1)
            .min()
            .ok_or_else(|| format!("The rules file has no entry at {pointer}"))?;
        let start = (0..=first_value)
            .rev()
            .find(|&line| self.lines[line].trim_start().starts_with("- "))
            .ok_or_else(|| format!("The entry at {pointer} isn't a block sequence item; change it by hand"))?;
        let indent = indentation(self.lines[start]);
        let mut end = start;
        for (line, &text) in self.lines.iter().enumerate().skip(start + 1) {
            let trimmed = text.trim_start();
            // A comment indented past the entry's `- ` is the entry's; another doesn't end it, nor belong to it.
            if trimmed.starts_with('#') {
                if indentation(text) > indent {
                    end = line;
                }
                continue;
            }
            if trimmed.is_empty() {
                continue;
            }
            if indentation(text) <= indent {
                break;
            }
            end = line;
        }
        Ok((start, end, indent))
    }

    pub(super) fn delete_item(&mut self, pointer: &str) -> Result<()> {
        let (mut first, last, indent) = self.item(pointer)?;
        // Comments directly above an entry, at its indentation, belong to it.
        while let Some(above) = first.checked_sub(1)
            && self.lines[above].trim_start().starts_with('#')
            && indentation(self.lines[above]) == indent
        {
            first = above;
        }
        self.edits.push(Edit::Delete { first, last });
        Ok(())
    }

    /// Deletes a rule's `exceptions` key, from its line through its last entry.
    pub(super) fn delete_exceptions(&mut self, rule: &str, entries: usize) -> Result<()> {
        let (first, _, _) = self.item(&format!("{rule}/exceptions/0"))?;
        let (_, last, _) = self.item(&format!("{rule}/exceptions/{}", entries - 1))?;
        let key = (0..first)
            .rev()
            .find(|&line| self.lines[line].trim_start().starts_with("exceptions:"))
            .ok_or("exceptions key")?;
        self.edits.push(Edit::Delete { first: key, last });
        Ok(())
    }

    /// Appends an exact entry, with an empty reason, for each violation's keys
    /// to a rule's exceptions, or under a new `exceptions` key when it keeps none.
    pub(super) fn append(&mut self, rule: &str, kept: Option<usize>, violations: &[&Value]) -> Result<()> {
        if let Some(entries) = kept {
            let (_, last, indent) = self.item(&format!("{rule}/exceptions/{}", entries - 1))?;
            let lines = violations.iter().flat_map(|violation| entry(violation, indent)).collect();
            self.edits.push(Edit::Insert { after: last, lines });
            return Ok(());
        }
        // A new `exceptions:` key, after the rule's last line, at its keys' indentation.
        let (_, last, indent) = self.item(rule)?;
        let keys = indent + 2;
        let mut lines = vec![format!("{}exceptions:", " ".repeat(keys))];
        lines.extend(violations.iter().flat_map(|violation| entry(violation, keys + 2)));
        self.edits.push(Edit::Insert { after: last, lines });
        Ok(())
    }

    /// Writes `recorded-with`: the extractor and identity version the exceptions now hold for.
    pub(super) fn recorded_with(&mut self, extractor: &str, version: &str) -> Result<()> {
        let wanted = serde_json::json!({"extractor": extractor, "version": version});
        match self.document.value.get("recorded-with") {
            Some(current) if *current == wanted => Ok(()),
            Some(_) => {
                self.replace("/recorded-with/extractor", &wanted["extractor"])?;
                self.replace("/recorded-with/version", &wanted["version"])
            }
            None => {
                let line = self.position("/version")?.line - 1;
                self.edits.push(Edit::Insert {
                    after: line,
                    lines: vec![format!(
                        "recorded-with: {{extractor: {}, version: {}}}",
                        scalar(&wanted["extractor"]),
                        format_args!("'{}'", version.replace('\'', "''"))
                    )],
                });
                Ok(())
            }
        }
    }

    /// The text with every edit applied.
    pub(super) fn finish(self) -> String {
        apply(&self.lines, self.edits)
    }
}

/// The YAML lines of an exact entry for a violation, with an empty reason.
fn entry(violation: &Value, indent: usize) -> Vec<String> {
    let keys = ["from", "to", "entity", "field", "value", "members"];
    let mut lines = Vec::new();
    for key in keys {
        let Some(value) = violation.get(key) else { continue };
        let marker = if lines.is_empty() { "- " } else { "  " };
        lines.push(format!("{}{marker}{key}: {}", " ".repeat(indent), scalar(value)));
    }
    lines.push(format!("{}  reason: ''", " ".repeat(indent)));
    lines
}

fn apply(lines: &[&str], mut edits: Vec<Edit>) -> String {
    let mut lines: Vec<String> = lines.iter().map(|line| (*line).to_owned()).collect();
    // Bottom up, and right to left within a line, so earlier positions stay valid. An insert after a line goes in
    // before an edit of that line: it lands below the line, so a delete of the line still removes only the line.
    edits.sort_by_key(|edit| {
        let column = match edit {
            Edit::Insert { .. } => None,
            Edit::Replace { column, .. } => Some(Reverse(*column)),
            Edit::Delete { .. } => Some(Reverse(0)),
        };
        (Reverse(edit.line()), column)
    });
    for edit in edits {
        match edit {
            Edit::Replace {
                line,
                column,
                length,
                text,
            } => {
                let characters: Vec<char> = lines[line].chars().collect();
                let mut replaced: String = characters[..column].iter().collect();
                replaced.push_str(&text);
                replaced.extend(&characters[column + length..]);
                lines[line] = replaced;
            }
            Edit::Delete { first, last } => {
                lines.drain(first..=last);
            }
            Edit::Insert { after, lines: inserted } => {
                let at = (after + 1).min(lines.len());
                lines.splice(at..at, inserted);
            }
        }
    }
    lines.join("\n")
}
