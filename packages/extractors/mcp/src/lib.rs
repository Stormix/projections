//! The core of the `mcp-server` built-in, public so a team composes its own conventions on top of it rather than fork
//! it: the surface a Model Context Protocol server lists (its tools, resources, resource templates and prompts), read
//! by starting the server over stdio the way the repository configures it and asking it, as `api/v0` declarations.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Results`], each made by its factory: [`launch`]
//! ([`STAGE_LAUNCH`]) resolves how [`Options::server`] starts the server ([`Launch`]: its own `inputs.command`, or a
//! server an MCP client configuration in the repository names), [`list_stage`] ([`STAGE_LIST`]) starts it, once the
//! invocation is trusted, lists what it declares and stops it ([`Surface`]), and [`entities`] ([`STAGE_ENTITIES`])
//! draws a declaration for each tool, prompt, resource and resource template, with
//! the estimated tokens of the definition a client lists and the contract facts the `api-compatibility` comparator's
//! `mcp` rules read. A team's conventions are stages of its own: one after [`STAGE_LIST`] can leave out or change what
//! the server listed, and one after [`STAGE_ENTITIES`] can add to what each declaration shows. [`run`] runs a
//! composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_mcp::{STAGE_LIST, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The team's server lists its debugging tools only in development; they aren't part of what it ships.
//!     let shipped = Stage::new("shipped", |results| {
//!         results.surface.tools.retain(|tool| !tool["name"].as_str().unwrap_or_default().starts_with("debug_"));
//!         Ok(())
//!     });
//!     projections_extractor_mcp::run(|options| defaults(options).after(STAGE_LIST, [shipped]))
//! }
//! ```

pub mod detect;
mod draw;
mod failure;
mod launch;
mod options;
mod pipeline;
mod schema;
mod session;

pub use draw::{
    CONTENT, ECOSYSTEM, Estimator, MESSAGES, PROMPT, RESOURCE, RESOURCE_TEMPLATE, TOOL, declarations, listed_text, prompt, resource,
    resource_template, template_variables, tokens_value, tool,
};
pub use launch::{
    CONFIGURATION_FILES, Launch, ServerEntry, from_configuration, parse_jsonc, read_launch, server_entry, servers, stdio_entry,
};
pub use options::{Options, Server, options};
pub use pipeline::{Pipeline, STAGE_ENTITIES, STAGE_LAUNCH, STAGE_LIST, Servers, Stage, defaults, entities, launch, list_stage};
pub use schema::{
    CONSTRAINT_KEYWORDS, Constituent, DOCUMENTATION_KEYWORDS, Input, constituents, constraints, input_residue, inputs, parameter, residue,
    shape, type_ref, type_text,
};
pub use session::{Exchange, Finished, MAX_PAGES, METHOD_NOT_FOUND, PROTOCOL_VERSION, RpcError, Stdio, Stopped, Surface, Timeouts, list};

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, TokenEstimate, extraction};
use serde_json::{Map, Value, json};
use std::process::ExitCode;

/// The built-in's extractor ID.
pub const EXTRACTOR: &str = "mcp-server";

/// The schema of its extraction.
pub const SCHEMA: &str = "api/v0";

/// The token estimator a definition without `tokens` estimates with: version 1, pinned, so its estimates never move
/// with a release. A definition's `tokens` names another.
pub const TOKEN_ESTIMATOR: &str = "1";

/// What the extraction's metadata says its facts come from.
pub const SOURCE: &str = "The server's tools/list, resources/list, resources/templates/list and prompts/list answers";

/// The limitations the extraction's metadata always names.
pub const LIMITATIONS: [&str; 3] = [
    "The surface is what the server lists when started as the definition says, in the extractor's environment: a server that lists other tools for other settings, users or clients shows only these.",
    "Only stdio servers are started; a server reached over HTTP isn't.",
    "Token estimates are of each definition as listed, as compact JSON; a client's own framing of the definitions isn't counted.",
];

/// The variables the server runs with, beside the extractor's standard environment, those the definition grants and
/// those its configuration sets: no color, and a terminal that can't do anything else.
pub const ENVIRONMENT: [(&str, &str); 2] = [("NO_COLOR", "1"), ("TERM", "dumb")];

/// What stages share: the revision they run in, how the server starts, what it lists, and the entities and metadata
/// they draw.
pub struct Results<'c> {
    /// The extractor's context: the revision's checkout and the definition's inputs.
    pub cx: &'c Context,
    /// How the server starts, by [`STAGE_LAUNCH`]: `None` before it, and after it when the revision lacks what the
    /// definition names, so nothing starts and the extraction is absent.
    pub launch: Option<Launch>,
    /// How long [`STAGE_LIST`] waits for the server.
    pub timeouts: Timeouts,
    /// What the server listed, by [`STAGE_LIST`].
    pub surface: Surface,
    /// The extraction's entities, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    /// The limitations the extraction's metadata names: [`LIMITATIONS`], and any a stage of a team's own adds.
    pub limitations: Vec<String>,
    /// More metadata of the extraction, beside its ecosystem, server, launch, source and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Results<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Results {
            cx,
            launch: None,
            timeouts: Timeouts::default(),
            surface: Surface::default(),
            entities: vec![],
            limitations: LIMITATIONS.map(str::to_owned).to_vec(),
            metadata: Map::new(),
        }
    }

    /// [`STAGE_LAUNCH`]: how `server` starts ([`Options::server`], [`read_launch`]).
    pub fn read_launch(&mut self, server: Option<&Server>) -> Result<()> {
        self.launch = read_launch(self.cx, server)?;
        Ok(())
    }

    /// [`STAGE_LIST`]: fails unless the invocation is trusted, then starts the server, lists its surface ([`list`]) and
    /// stops it, whether or not listing succeeded. What it wrote to stderr is a diagnostic. A revision without the
    /// server ([`Results::launch`] is `None`) lists nothing.
    pub fn list(&mut self) -> Result<()> {
        self.cx.require_trust()?;
        let Some(launch) = self.launch.as_ref() else {
            return Ok(());
        };
        let mut environment = self.cx.environment(&self.cx.granted()?);
        environment.extend(ENVIRONMENT.map(|(name, value)| (name.to_owned(), value.to_owned())));
        environment.extend(launch.environment.clone());
        let argv = launch.argv();
        let mut stdio = Stdio::start(&argv, &launch.directory, &environment, self.cx.max_tool_output(), self.timeouts)
            .with_context(|| format!("Could not start the MCP server ({})", argv[0]))
            .map_err(|error| {
                failure::failing(
                    "The MCP server didn't start: install its program, or fix the command that starts it",
                    None,
                    error,
                )
            })?;
        let listed = list(&mut stdio, env!("CARGO_PKG_VERSION"));
        for line in std::mem::take(&mut stdio.logs) {
            self.cx.diagnose(&line);
        }
        let strays = std::mem::take(&mut stdio.strays);
        let finished = stdio.finish();
        self.cx.diagnose(&finished.stderr);
        let surface = listed
            .with_context(|| format!("Could not list the MCP server's surface ({})", argv[0]))
            .map_err(|error| {
                // Why it stopped, as its stderr says, without credentials or the host's directories.
                let said = failure::server_said(&finished.stderr, &self.host_directories());
                failure::failing_said(
                    "The MCP server didn't list its tools, prompts and resources: fix the server, or the command that starts it",
                    error,
                    said.as_deref(),
                )
            })?;
        if let Some(first) = strays.first() {
            self.cx.warn(Diagnostic::new(format!(
                "The server wrote {} line(s) to stdout that aren't MCP messages, such as {first:?}; a stdio server writes only messages there",
                strays.len()
            )));
        }
        if finished.stopped != Stopped::Exited {
            self.cx.warn(Diagnostic::new(format!(
                "The server didn't exit within {} s of its input closing, so it was stopped",
                self.timeouts.shutdown.as_secs()
            )));
        }
        self.surface = relative(surface, &self.host_directories());
        Ok(())
    }

    /// The host directories this run examines the revision in: the project's, the repository's and the checkout's
    /// whose dependencies it borrows, each as given and canonical, longest first. An extraction never names them.
    pub fn host_directories(&self) -> Vec<(String, String)> {
        let project = self.cx.root().to_path_buf();
        let mut directories: Vec<(std::path::PathBuf, String)> = vec![(project.clone(), String::new())];
        if let Some(root) = self.cx.repository_root() {
            let up = project
                .strip_prefix(root)
                .map(|inside| inside.components().map(|_| "..").collect::<Vec<_>>().join("/"));
            directories.push((root.to_path_buf(), up.unwrap_or_default()));
        }
        if let Ok(checkout) = self.cx.checkout() {
            directories.push((checkout, String::new()));
        }
        let mut named: Vec<(String, String)> = directories
            .iter()
            .flat_map(|(path, relative)| {
                let canonical = projections_extractor_sdk::canonical(path).ok();
                std::iter::once(path.clone())
                    .chain(canonical)
                    .map(move |path| (path.to_string_lossy().into_owned(), relative.clone()))
            })
            .filter(|(path, _)| std::path::Path::new(path).parent().is_some())
            .collect();
        named.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then(a.0.cmp(&b.0)));
        named.dedup();
        named
    }

    /// Estimates the tokens of `text` with the definition's estimator ([`TOKEN_ESTIMATOR`] when it names none).
    pub fn estimate_tokens(&self, text: &str) -> Result<TokenEstimate> {
        let settings = &self.cx.definition()["tokens"];
        let version = settings["estimator"].as_str().unwrap_or(TOKEN_ESTIMATOR);
        Ok(projections_extractor_sdk::estimate_tokens(
            text,
            version,
            settings["family"].as_str(),
        )?)
    }

    /// [`STAGE_ENTITIES`]: a declaration for each tool, prompt, resource and resource template ([`declarations`]).
    pub fn draw(&mut self) -> Result<()> {
        let entities = declarations(&self.surface, &|text| self.estimate_tokens(text))?;
        self.entities.extend(entities);
        Ok(())
    }

    /// The extraction: the entities, and metadata naming the ecosystem, the server and its protocol version, how it
    /// was started, the source and the limitations. What the server lists is what it describes, so it is present whenever
    /// the server started, even with nothing listed.
    fn extraction(self) -> Value {
        let mut metadata = Map::new();
        metadata.insert("ecosystem".into(), json!(ECOSYSTEM));
        if !self.surface.server.is_null() {
            metadata.insert("server".into(), self.surface.server.clone());
        }
        if !self.surface.protocol_version.is_empty() {
            metadata.insert("protocolVersion".into(), json!(self.surface.protocol_version));
        }
        if let Some(instructions) = &self.surface.instructions {
            metadata.insert("instructions".into(), json!(instructions));
        }
        if let Some(launch) = &self.launch {
            metadata.insert("launch".into(), launch.named.clone());
        }
        metadata.extend(self.metadata);
        metadata.insert("source".into(), json!(SOURCE));
        metadata.insert("limitations".into(), json!(self.limitations));
        let started = self.launch.is_some();
        let mut extraction = extraction(SCHEMA, self.entities, vec![], Some(Value::Object(metadata)));
        // Without a server to start, the subject's anchor says it is absent (`Context::finish`).
        if started {
            extraction["presence"] = json!("present");
        }
        extraction
    }
}

/// `surface` with every host directory it names (`directories`, each with the project-relative path it stands for, `""`
/// for the project) written relative to the project: a server that says where it runs (`Notes in
/// /home/me/notes/docs`) reads the same in every checkout (`Notes in docs`), and an extraction never names a host
/// directory, which the runner refuses.
pub fn relative(mut surface: Surface, directories: &[(String, String)]) -> Surface {
    let rewrite = |value: &mut Value| relative_value(value, directories);
    for list in [
        &mut surface.tools,
        &mut surface.resources,
        &mut surface.resource_templates,
        &mut surface.prompts,
    ] {
        list.iter_mut().for_each(rewrite);
    }
    rewrite(&mut surface.server);
    if let Some(instructions) = &mut surface.instructions {
        *instructions = relative_text(instructions, directories);
    }
    surface
}

fn relative_value(value: &mut Value, directories: &[(String, String)]) {
    match value {
        Value::String(text) => *text = relative_text(text, directories),
        Value::Array(items) => items.iter_mut().for_each(|item| relative_value(item, directories)),
        Value::Object(map) => {
            let entries = std::mem::take(map);
            for (key, mut item) in entries {
                relative_value(&mut item, directories);
                map.insert(relative_text(&key, directories), item);
            }
        }
        _ => {}
    }
}

/// `text` with each directory replaced by its project-relative path: `<dir>/x` (or `<dir>\x`) by `x` (or
/// `<relative>/x`), and `<dir>` alone by `.` (or `<relative>`).
fn relative_text(text: &str, directories: &[(String, String)]) -> String {
    let mut text = text.to_owned();
    for (directory, relative) in directories {
        if !text.contains(directory.as_str()) {
            continue;
        }
        let inside = if relative.is_empty() {
            String::new()
        } else {
            format!("{relative}/")
        };
        let itself = if relative.is_empty() { ".".to_owned() } else { relative.clone() };
        // Windows names what is inside it after a backslash.
        text = text.replace(&format!("{directory}/"), &inside);
        text = text.replace(&format!("{directory}\\"), &inside);
        text = replace_whole(&text, directory, &itself);
    }
    text
}

/// `text` with each `directory` not followed by more of a name (`/work/repo`, but not `/work/repo2`) replaced.
fn replace_whole(text: &str, directory: &str, with: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(directory) {
        let after = &rest[at + directory.len()..];
        let whole = after
            .chars()
            .next()
            .is_none_or(|c| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '.')));
        out.push_str(&rest[..at]);
        out.push_str(if whole { with } else { directory });
        rest = after;
    }
    out.push_str(rest);
    out
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into
/// [`Options`] first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut results = Results::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut results)?;
    }
    Ok(results.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_directories_read_relative_to_the_project() {
        // A project in `servers/notes` of a repository at `/work/repo`; the longest directory is replaced first.
        let directories = [
            ("/work/repo/servers/notes".to_owned(), String::new()),
            ("/work/repo".to_owned(), "../..".to_owned()),
        ];
        let surface = Surface {
            tools: vec![json!({"name": "read", "description": "Reads /work/repo/servers/notes/docs and /work/repo/README.md"})],
            instructions: Some("Runs in /work/repo/servers/notes".to_owned()),
            server: json!({"name": "notes", "/work/repo": "key"}),
            ..Surface::default()
        };
        let relative = relative(surface, &directories);
        assert_eq!(relative.tools[0]["description"], "Reads docs and ../../README.md");
        assert_eq!(relative.instructions.as_deref(), Some("Runs in ."));
        assert_eq!(relative.server, json!({"name": "notes", "../..": "key"}));
        // A sibling that only begins with the directory's name is another directory, and stays.
        assert_eq!(relative_text("/work/repo2/x", &directories), "/work/repo2/x");
    }
}
