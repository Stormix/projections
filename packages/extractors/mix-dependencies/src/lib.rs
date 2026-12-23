//! The packages a Mix project locks: `mix.lock` with the dependencies each
//! `mix.exs` declares (an umbrella's applications too), read from the
//! revision's files with no Elixir, no Mix and no network.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md): everything it extracts is the public
//! `projections-extractor-mix` library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own conventions on top runs it. This crate only
//! describes it.

use anyhow::Result;
use projections_extractor_mix::{defaults, extract};
use projections_extractor_sdk::{Context, Descriptor, Trust};
use serde_json::{Value, json};

pub const ID: &str = "mix-dependencies";

/// The application a project's `mix.exs` names (`app: :notifier`, or a quoted `app: :"acme-client"`), as the extractor
/// reads it: `None` for an umbrella's, which names none. `projections explore` ranks a nested project whose manifest
/// names it before one whose doesn't.
pub fn application(text: &str) -> Option<String> {
    projections_extractor_mix::parse_manifest(text).app
}

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Mix dependencies",
        description: "The Hex and Git packages a mix.lock locks, what each depends on and which each mix.exs declares",
        schema: "graph/v0",
        renderer: "dependencies",
        trust: Trust::None,
        access: projections_extractor_sdk::Access::Files,
        determinism: projections_extractor_sdk::Determinism::Pure,
        inputs: json!({"root": "Repository-relative project or umbrella directory holding mix.exs and mix.lock; default \".\""}),
        template_inputs: None,
        template_execution: None,
        detects: &["mix.lock", "**/mix.lock"],
    }
}

pub fn requires_trust(_inputs: &Value) -> bool {
    false
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    under_input(inputs, "root", &["**/mix.exs", "mix.lock"])
}

/// The default pipeline of the `mix` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
