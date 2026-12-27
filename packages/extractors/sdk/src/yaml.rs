//! YAML input read into JSON with granit-parser, a parser written in safe Rust
//! that accepts what libyaml accepts (see `.decisions/0052-yaml-with-granit-parser.md`).
//!
//! Values read as they did with serde_yaml 0.9, which the extractors used
//! before: plain scalars resolve by YAML 1.2's core schema (see [`scalar`]),
//! anchors and aliases expand, `<<` is an ordinary key (no merging), and a
//! document nests at most 128 levels. Aliases may jump at most 100 times per
//! event of their document, which bounds alias bombs. Duplicate mapping keys,
//! nonfinite numbers, local tags (`!name`) and keys JSON can't hold are
//! rejected. Indentation is as lenient as libyaml's: a flow collection may
//! close on a line of its own at its key's indentation (`paths: [` … `]` with
//! `]` under `paths`), as GitHub Actions workflows often do.

pub(crate) mod build;
mod scalar;

use anyhow::{Context, Result, bail};
use build::{Document, Node};
use serde_json::Value;

/// Parses one YAML document into JSON, rejecting duplicate keys and nonfinite numbers.
pub fn parse_yaml(source: &str, label: &str) -> Result<Value> {
    let mut documents = Document::stream(source);
    let document = documents.next().unwrap_or_else(|| Ok(Document::default()));
    let node = document
        .and_then(|document| document.root())
        .with_context(|| format!("Invalid YAML in {label}"))?;
    if documents.next().is_some() {
        bail!("Invalid YAML in {label}: a YAML stream with more than one document isn't supported");
    }
    node.into_json()
        .with_context(|| format!("YAML keys in {label} must be JSON-compatible"))
}

/// [`parse_yaml`] of a document that may be hostile, such as text embedded in another file: it fails once the document
/// has more than `nodes` nodes (each scalar, mapping keys included, each sequence and each mapping, and the copies
/// aliases make of them), or its scalars hold more than `bytes` bytes of text (each copy an alias makes counted again),
/// before building more. So a small text whose aliases expand to a great many values, or copy one long value many
/// times, can't take the memory they would.
pub fn parse_yaml_within(source: &str, label: &str, nodes: usize, bytes: usize) -> Result<Value> {
    let mut documents = Document::stream(source);
    let document = documents.next().unwrap_or_else(|| Ok(Document::default()));
    let node = document
        .and_then(|document| document.root_within(nodes, bytes))
        .with_context(|| format!("Invalid YAML in {label}"))?;
    if documents.next().is_some() {
        bail!("Invalid YAML in {label}: a YAML stream with more than one document isn't supported");
    }
    node.into_json()
        .with_context(|| format!("YAML keys in {label} must be JSON-compatible"))
}

/// Parses every document of a multi-document YAML stream into JSON, in order.
/// Empty documents (such as a trailing `---`) become `null`.
pub fn parse_yaml_documents(source: &str, label: &str) -> Result<Vec<Value>> {
    Document::stream(source)
        .enumerate()
        .map(|(index, document)| {
            let node = document
                .and_then(|document| document.root())
                .with_context(|| format!("Invalid YAML in {label} (document {})", index + 1))?;
            node.into_json()
                .with_context(|| format!("YAML keys in {label} must be JSON-compatible"))
        })
        .collect()
}

/// A scalar mapping key as the JSON key it reads as (`200` for `200`, `true` for `true`), or `None` for one JSON
/// can't hold or a local tag (`!name`) [`parse_yaml`] rejects.
pub(crate) fn key_text(text: &str, plain: bool, tag: Option<&str>) -> Option<String> {
    if tag.is_some_and(|tag| tag.starts_with('!')) {
        return None;
    }
    let scalar = scalar::resolve(text.to_owned(), plain, tag).ok()?;
    Node::Scalar(scalar).into_key().ok()
}

#[cfg(test)]
mod tests;
