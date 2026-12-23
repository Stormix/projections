//! The core of the `repository-map` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the revision's tracked and untracked nonignored files as a directory tree, each file with its size and,
//! when asked, its lines, as `graph/v0`.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Layout`], each made by its factory, the
//! definition's inputs and entity limit read once into [`Options`] ([`options`]): [`STAGE_FILES`] ([`files`]) selects
//! the files to map, each with its size ([`File`]), [`STAGE_LINES`] ([`lines`]) counts each text file's lines when
//! `inputs.lines` asks ([`line_count`]), and [`STAGE_TREE`] ([`tree`]) draws the directories and files, each inside its
//! parent. A team's conventions are stages of its own:
//! one after [`STAGE_FILES`] can leave files out, and the directories only they were in aren't drawn; one before
//! [`STAGE_TREE`] can add to what each file's entity shows ([`File::data`]). [`main`] runs a composition as an
//! extractor.
//!
//! ```no_run
//! use projections_extractor_repository_layout::{STAGE_FILES, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The team's generators write under `generated/` directories, which aren't worth a place on the map.
//!     let without_generated = Stage::new("without-generated", |layout| {
//!         layout.files.retain(|file| !file.path.split('/').any(|segment| segment == "generated"));
//!         Ok(())
//!     });
//!     projections_extractor_repository_layout::main(|options| defaults(options).after(STAGE_FILES, [without_generated]))
//! }
//! ```

mod failure;
mod options;
mod pipeline;

pub use options::{Options, options, selects};
pub use pipeline::{Layouts, Pipeline, STAGE_FILES, STAGE_LINES, STAGE_TREE, Stage, defaults, files, lines, tree};

use anyhow::Result;
use projections_extractor_sdk::{Context, basename, extraction, fail, parent, relative_path};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use std::process::ExitCode;

/// The built-in's extractor ID.
pub const EXTRACTOR: &str = "repository-map";

/// The schema of its extraction.
pub const SCHEMA: &str = "graph/v0";

/// The kind of each directory's entity, and its ID's prefix (`directory:<path>`).
pub const DIRECTORY: &str = "directory";

/// The kind of each file's entity, and its ID's prefix (`file:<path>`), a symlink's too.
pub const FILE: &str = "file";

/// The kind of a symlink's entity.
pub const SYMLINK: &str = "symlink";

/// The kind of each relationship from a directory to what's in it, and its ID's prefix (`contains:<child's ID>`).
pub const CONTAINS: &str = "contains";

/// The path of the root directory.
pub const ROOT: &str = ".";

/// The directory Git keeps its own files in, never mapped wherever it is.
pub const GIT_DIRECTORY: &str = ".git";

/// The entity limit unless the definition's `execution.maxEntities` says otherwise.
pub const DEFAULT_MAX_ENTITIES: usize = 50_000;

/// The most a file is read to count its lines, in bytes.
pub const MAX_LINE_BYTES: usize = 256 * 1024 * 1024;

/// How many of a file's first bytes are read for a NUL, which makes it binary, as Git decides.
pub const SNIFFED_BYTES: usize = 8000;

/// Whether `path` is in a [`GIT_DIRECTORY`], at any depth.
pub fn in_git_directory(path: &str) -> bool {
    path.split('/').any(|segment| segment == GIT_DIRECTORY)
}

/// Lines in a text file: newline-terminated lines plus a final unterminated one. `None` for binary content (a NUL
/// byte in its first [`SNIFFED_BYTES`], as Git decides).
pub fn line_count(bytes: &[u8]) -> Option<u64> {
    if bytes[..bytes.len().min(SNIFFED_BYTES)].contains(&0) {
        return None;
    }
    let newlines = bytes.iter().filter(|byte| **byte == b'\n').count() as u64;
    Some(newlines + u64::from(bytes.last().is_some_and(|byte| *byte != b'\n')))
}

/// The ID of the directory `path`'s entity ([`ROOT`] for the root).
pub fn directory_id(path: &str) -> String {
    format!("{DIRECTORY}:{path}")
}

/// The ID of the file (or symlink) `path`'s entity.
pub fn file_id(path: &str) -> String {
    format!("{FILE}:{path}")
}

/// A file selected to be mapped: its size, whether it's a symlink, its lines and what more its entity shows.
#[derive(Debug, Clone)]
pub struct File {
    /// Its path, relative to the project.
    pub path: String,
    /// The size of the revision's blob, in bytes; a symlink's is its target path's.
    pub size: u64,
    /// Whether it's a symlink, which is mapped without being followed.
    pub symlink: bool,
    /// Its lines, by [`STAGE_LINES`]: `None` unless `inputs.lines` asks, and for a symlink or a binary file.
    pub lines: Option<u64>,
    /// More data its entity shows, beside its path, size and lines; a stage of a team's own adds to it.
    pub data: Map<String, Value>,
}

/// Where [`STAGE_LINES`] stopped counting lines: at the file that took the map past the entity limit it was made with
/// ([`Layout::lines_stopped`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinesStopped {
    /// How many files, from the first, it counted the lines of.
    pub files: usize,
    /// The entity limit it stopped at.
    pub limit: usize,
}

/// What stages share: the revision they read, the files selected, and the entities, relationships and metadata they
/// draw.
pub struct Layout<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// The files to map, in the revision's order, by [`STAGE_FILES`].
    pub files: Vec<File>,
    /// The extraction's entities, by [`STAGE_TREE`].
    pub entities: Vec<Value>,
    /// The extraction's relationships, by [`STAGE_TREE`].
    pub relationships: Vec<Value>,
    /// The extraction's metadata, which the built-in writes none of; a stage of a team's own adds to it.
    pub metadata: Map<String, Value>,
    /// The error the revision's files stopped at: a path that leaves the repository (by [`STAGE_FILES`]) or a file whose
    /// lines can't be read (by [`STAGE_LINES`]). Only the files before it are kept, and [`STAGE_TREE`] fails with it once
    /// they are drawn, so an error an earlier file meets, such as the entity limit, is the one the extraction fails
    /// with, as when each file is read and drawn in turn.
    pub stopped: Option<anyhow::Error>,
    /// Where [`STAGE_LINES`] stopped counting lines, at its entity limit, when files are left after it: [`STAGE_TREE`]
    /// draws none of those, so a file is never drawn without the lines asked for.
    pub lines_stopped: Option<LinesStopped>,
}

impl<'c> Layout<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Layout {
            cx,
            files: vec![],
            entities: vec![],
            relationships: vec![],
            metadata: Map::new(),
            stopped: None,
            lines_stopped: None,
        }
    }

    /// [`STAGE_FILES`]: the revision's files the globs `include` and `exclude` select ([`selects`]), in its order, each
    /// with its size. A file it can't stat is left out, and the files stop at the first path that leaves the repository
    /// ([`Layout::stopped`]).
    pub fn select_files(&mut self, include: &[Regex], exclude: &[Regex]) -> Result<()> {
        let cx = self.cx;
        for path in cx.files()? {
            if !selects(include, exclude, path) {
                continue;
            }
            if let Err(error) = relative_path(path) {
                self.stopped = Some(error);
                break;
            }
            let Ok(entry) = cx.entry(path) else {
                continue;
            };
            self.files.push(File {
                path: path.clone(),
                size: entry.size,
                symlink: entry.symlink,
                lines: None,
                data: Map::new(),
            });
        }
        Ok(())
    }

    /// Fails, as [`STAGE_TREE`] would once it drew them, when the files alone are more entities than `limit`
    /// ([`Options::limit`]) allows: each file is one, beside the root. The built-in doesn't call it. A team's stage after
    /// [`STAGE_FILES`] can, to fail before any file is read, though then the limit wins over an error a file before it
    /// would meet.
    pub fn check_file_limit(&self, limit: usize) -> Result<()> {
        if self.files.len() >= limit {
            return Err(too_many(limit));
        }
        Ok(())
    }

    /// [`STAGE_LINES`]: when `count` asks ([`Options::lines`]), counts each file's lines ([`line_count`]), but a
    /// symlink's, which isn't followed. The files stop at the first whose lines can't be read ([`Layout::stopped`]).
    /// Reading stops at the file that takes the map past the entity `limit`, where [`STAGE_TREE`] fails: that file is
    /// read, so an error reading it still comes first, and none after it is. A stage that leaves files out belongs
    /// before this one.
    pub fn count_lines(&mut self, count: bool, limit: usize) -> Result<()> {
        if !count {
            return Ok(());
        }
        let mut drawn = BTreeSet::from([ROOT.to_owned()]);
        let mut entities = 1;
        for index in 0..self.files.len() {
            let file = &mut self.files[index];
            entities += new_directories(parent(&file.path), &mut drawn) + 1;
            if !file.symlink {
                match self.cx.read_bytes(&file.path, MAX_LINE_BYTES) {
                    Ok(bytes) => file.lines = line_count(&bytes),
                    Err(error) => {
                        self.stopped = Some(failure::failing(
                            "A file's lines can't be read: leave it out with inputs.exclude, or set inputs.lines to false",
                            Some(&file.path),
                            error,
                        ));
                        self.files.truncate(index);
                        break;
                    }
                }
            }
            if entities > limit {
                if index + 1 < self.files.len() {
                    self.lines_stopped = Some(LinesStopped { files: index + 1, limit });
                }
                break;
            }
        }
        Ok(())
    }

    /// [`STAGE_TREE`]: the root directory, then each file after the directories it's in that aren't drawn yet, each
    /// inside its parent, so only the directories some file is in are drawn. Fails once the entities are more than
    /// `limit` ([`Options::limit`]), else with the error the files stopped at, if any ([`Layout::stopped`]). A file
    /// after those [`STAGE_LINES`] counted, when it stopped at a lower limit ([`Layout::lines_stopped`]), isn't drawn:
    /// the composition fails, so make both stages with the same limit.
    pub fn draw(&mut self, limit: usize) -> Result<()> {
        self.entities.push(json!({"id":directory_id(ROOT),"kind":DIRECTORY,"label":ROOT}));
        let mut directories = BTreeSet::from([ROOT.to_owned()]);
        for (index, file) in self.files.iter().enumerate() {
            if let Some(stopped) = self.lines_stopped
                && index >= stopped.files
            {
                return Err(fail(
                    format!(
                        "{STAGE_LINES} stopped counting lines at its entity limit ({}), but {STAGE_TREE} draws more files: make both stages with the same limit",
                        stopped.limit
                    ),
                    None,
                ));
            }
            let path = &file.path;
            let p = parent(path);
            add_directory(p, &mut directories, &mut self.entities, &mut self.relationships);
            let mut data = json!({"path":path,"size":file.size});
            if let Some(lines) = file.lines {
                data["lines"] = json!(lines);
            }
            for (field, value) in &file.data {
                data[field] = value.clone();
            }
            let kind = if file.symlink { SYMLINK } else { FILE };
            self.entities.push(json!({"id":file_id(path),"kind":kind,
                "label":basename(path),"data":data,"evidence":[{"kind":"file","source":path}]}));
            self.relationships
                .push(json!({"id":format!("{CONTAINS}:{}", file_id(path)),"from":directory_id(p),"to":file_id(path),"kind":CONTAINS}));
            if self.entities.len() > limit {
                return Err(too_many(limit));
            }
        }
        self.stopped.take().map_or(Ok(()), Err)
    }

    /// The extraction: the entities and relationships, and the metadata when there's any. The repository is what it
    /// describes, so it is always present.
    fn extraction(self) -> Value {
        let metadata = (!self.metadata.is_empty()).then_some(Value::Object(self.metadata));
        let mut extraction = extraction(SCHEMA, self.entities, self.relationships, metadata);
        extraction["presence"] = json!("present");
        extraction
    }
}

/// How many directories drawing `directory` adds, as [`add_directory`] draws them, marking them in `directories`: it
/// and its parents that aren't drawn yet.
fn new_directories(directory: &str, directories: &mut BTreeSet<String>) -> usize {
    if directories.contains(directory) {
        return 0;
    }
    let added = new_directories(parent(directory), directories);
    directories.insert(directory.to_owned());
    added + 1
}

/// Draws `directory` inside its parent, and its parents before it, unless it's drawn already.
fn add_directory(directory: &str, directories: &mut BTreeSet<String>, entities: &mut Vec<Value>, relationships: &mut Vec<Value>) {
    if directories.contains(directory) {
        return;
    }
    let p = parent(directory);
    add_directory(p, directories, entities, relationships);
    directories.insert(directory.to_owned());
    entities.push(json!({"id":directory_id(directory),"kind":DIRECTORY,"label":basename(directory),"data":{"path":directory}}));
    relationships.push(
        json!({"id":format!("{CONTAINS}:{}", directory_id(directory)),"from":directory_id(p),
        "to":directory_id(directory),"kind":CONTAINS}),
    );
}

/// The failure of a map with more entities than `limit`.
fn too_many(limit: usize) -> anyhow::Error {
    fail(
        format!(
            "The repository has more than {limit} files and folders, the projection's entity limit: narrow it with inputs.include or inputs.exclude globs, or raise execution.maxEntities (up to 250000)"
        ),
        None,
    )
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs and entity limit read
/// into [`Options`] first (after the revision's files are listed, so a list that can't be read is the error before any
/// input): the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    cx.files()?;
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut layout = Layout::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut layout)?;
    }
    // A composition without the tree still fails where the files stopped.
    if let Some(error) = layout.stopped.take() {
        return Err(error);
    }
    Ok(layout.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::main`]). The built-in is `main(defaults)`; an extension's is
/// `main(|options| defaults(options)…)` with stages of its own.
pub fn main(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::main(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests {
    use super::line_count;

    #[test]
    fn counts_terminated_and_unterminated_lines_and_skips_binary() {
        assert_eq!(line_count(b""), Some(0));
        assert_eq!(line_count(b"one\ntwo\n"), Some(2));
        assert_eq!(line_count(b"one\ntwo"), Some(2));
        assert_eq!(line_count(b"\n\n"), Some(2));
        assert_eq!(line_count(b"a\0b\n"), None);
    }
}
