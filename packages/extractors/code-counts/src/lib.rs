//! The core of the `code-statistics` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: files, code, comment and blank lines by language, counted with tokei's language definitions and line
//! counter, as `metrics/v0`.
//!
//! The built-in is [`defaults`], a composition of named stages over [`Statistics`], each made by its factory, the
//! definition's inputs read once into [`Options`] ([`options`]): [`STAGE_FILES`] ([`files`]) selects the files to count
//! and the language of each ([`File`]), [`STAGE_COUNTS`] ([`counts`]) reads and counts each one ([`Counted`]),
//! [`STAGE_LANGUAGES`] ([`languages`]) adds each file's counts to its language's ([`Tally`]) and [`STAGE_ENTITIES`]
//! ([`entities`]) draws an entity for each language. A team's conventions are stages of
//! its own: one after [`STAGE_FILES`] can leave files out or classify them as tests ([`File::test`]), one after
//! [`STAGE_COUNTS`] can count a file toward another group ([`Counted::language`]), and one after [`STAGE_LANGUAGES`] can
//! add to what each language's entity shows ([`Tally::data`]). [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_code_counts::{STAGE_FILES, Stage, defaults};
//!
//! fn main() -> std::process::ExitCode {
//!     // The team's third-party sources are copied in, not written here, so they aren't counted.
//!     let without_third_party = Stage::new("without-third-party", |statistics| {
//!         statistics.files.retain(|file| !file.path.starts_with("third_party/"));
//!         Ok(())
//!     });
//!     projections_extractor_code_counts::run(|options| defaults(options).after(STAGE_FILES, [without_third_party]))
//! }
//! ```

mod failure;
mod options;
mod pipeline;

pub use options::{Options, options};
pub use pipeline::{
    Pipeline, STAGE_COUNTS, STAGE_ENTITIES, STAGE_FILES, STAGE_LANGUAGES, Stage, StatisticsFamily, counts, defaults, entities, files,
    languages,
};
pub use tokei::LanguageType;

use anyhow::Result;
use projections_extractor_sdk::{Context, LabelFormat, extraction, label_format};
use serde_json::{Map, Value, json};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::ExitCode;
use std::str::FromStr;
use tokei::Config;

/// The built-in's extractor ID.
pub const EXTRACTOR: &str = "code-statistics";

/// The schema of its extraction.
pub const SCHEMA: &str = "metrics/v0";

/// The kind of each language's entity, and its ID's prefix (`language:<Name>`).
pub const KIND: &str = "language";

/// The pinned tokei release (see Cargo.toml); its language definitions decide every count.
pub const TOKEI: &str = "tokei 15.0.0";

/// The largest file counted, in bytes; a larger one is skipped as [`Skip::Oversize`].
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;

/// How many of a file's first bytes are read for a NUL, which makes it [`Skip::Binary`].
pub const SNIFFED_BYTES: usize = 8000;

/// The most counted paths a language's evidence lists.
pub const MAX_EVIDENCE: usize = 25;

/// The unit of each entity's headline `value`, its lines of code.
pub const UNIT: &str = "lines of code";

/// Dependency, output and lockfile paths, skipped unless `inputs.defaultExcludes` is `false`: a vendored tree or a
/// lockfile would dominate every count.
pub const DEFAULT_EXCLUDES: [&str; 19] = [
    "**/node_modules/**",
    "**/.git/**",
    "**/dist/**",
    "**/build/**",
    "**/out/**",
    "**/bin/**",
    "**/obj/**",
    "**/target/**",
    "**/vendor/**",
    "**/__pycache__/**",
    "**/.venv/**",
    "**/venv/**",
    "**/coverage/**",
    "**/.next/**",
    "**/.nuxt/**",
    "**/*.min.js",
    "**/*.min.css",
    "**/*.lock",
    "**/package-lock.json",
];

/// Test files by common convention across ecosystems, unless `inputs.tests` names others.
pub const DEFAULT_TESTS: [&str; 10] = [
    "**/test/**",
    "**/tests/**",
    "**/__tests__/**",
    "**/spec/**",
    "**/*.test.*",
    "**/*.spec.*",
    "**/*_test.*",
    "**/*_spec.*",
    "**/test_*.py",
    "**/*Tests.cs",
];

/// The language tokei assigns a path by filename or extension.
///
/// tokei falls back to reading a shebang from extensionless files by opening the
/// path itself. Extractors read only through the host's no-follow reader, so the
/// path is placed under a NUL component that no file system can open: tokei sees
/// the real filename and extension, and its shebang probe always fails.
pub fn detect(relative: &str) -> Option<LanguageType> {
    let virtual_path = PathBuf::from("\0").join(relative);
    LanguageType::from_path(virtual_path, &Config::default())
}

/// The tokei language `name` names: its key (`Cpp`) or its display name in any case (`c++`). `label` names the input
/// in the error for any other name.
pub fn language(name: &str, label: &str) -> Result<LanguageType> {
    LanguageType::from_name(name)
        .or_else(|| LanguageType::from_str(name).ok())
        .ok_or_else(|| anyhow::anyhow!("{label} must name a tokei language, not \"{name}\""))
}

/// Orders paths by their UTF-16 code units, as the Engine orders strings.
pub fn by_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Why a selected file isn't counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// tokei recognizes neither its filename nor its extension.
    Unrecognized,
    /// A NUL is in its first [`SNIFFED_BYTES`].
    Binary,
    /// It's larger than [`MAX_FILE_BYTES`].
    Oversize,
    /// It can't be read, or is a symlink.
    Unreadable,
}

/// How many selected files were skipped, for each [`Skip`].
#[derive(Debug, Clone, Default)]
pub struct Skipped {
    pub unrecognized: u64,
    pub binary: u64,
    pub oversize: u64,
    pub unreadable: u64,
}

impl Skipped {
    /// Tallies one file skipped for `skip`.
    pub fn add(&mut self, skip: Skip) {
        let count = match skip {
            Skip::Unrecognized => &mut self.unrecognized,
            Skip::Binary => &mut self.binary,
            Skip::Oversize => &mut self.oversize,
            Skip::Unreadable => &mut self.unreadable,
        };
        *count += 1;
    }

    /// The tallies as the extraction's `metadata.skipped`.
    pub fn to_value(&self) -> Value {
        json!(BTreeMap::from([
            ("unrecognized", self.unrecognized),
            ("binary", self.binary),
            ("oversize", self.oversize),
            ("unreadable", self.unreadable),
        ]))
    }
}

/// Reads a file of the revision to count it, or says why it is skipped: a symlink or a file that can't be read is
/// [`Skip::Unreadable`], one larger than [`MAX_FILE_BYTES`] [`Skip::Oversize`], and one with a NUL in its first
/// [`SNIFFED_BYTES`] [`Skip::Binary`].
pub fn read(cx: &Context, relative: &str) -> std::result::Result<Vec<u8>, Skip> {
    let entry = cx.entry(relative).map_err(|_| Skip::Unreadable)?;
    if entry.symlink {
        return Err(Skip::Unreadable);
    }
    if entry.size > MAX_FILE_BYTES {
        return Err(Skip::Oversize);
    }
    let content = cx.read_bytes(relative, MAX_FILE_BYTES as usize).map_err(|_| Skip::Unreadable)?;
    if is_binary(&content) {
        return Err(Skip::Binary);
    }
    Ok(content)
}

/// Whether `content` is binary: a NUL is in its first [`SNIFFED_BYTES`].
pub fn is_binary(content: &[u8]) -> bool {
    content.iter().take(SNIFFED_BYTES).any(|byte| *byte == 0)
}

/// One file's physical lines, each exactly one of code, comment or blank.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Lines {
    pub code: u64,
    pub comment: u64,
    pub blank: u64,
}

impl Lines {
    /// All of them: `code + comment + blank`.
    pub fn total(&self) -> u64 {
        self.code + self.comment + self.blank
    }
}

/// Counts `content` as `language`, as tokei does with documentation strings counted as comments. A line holding both
/// code and a comment is code, and code embedded in another language counts as the host file's.
pub fn count(language: LanguageType, content: &[u8]) -> Lines {
    let config = Config {
        treat_doc_strings_as_comments: Some(true),
        ..Config::default()
    };
    let stats = language.parse_from_slice(content, &config).summarise();
    Lines {
        code: stats.code as u64,
        comment: stats.comments as u64,
        blank: stats.blanks as u64,
    }
}

/// Files and their lines, summed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Totals {
    pub files: u64,
    pub code: u64,
    pub comment: u64,
    pub blank: u64,
}

impl Totals {
    /// Adds one file's `lines`.
    pub fn add(&mut self, lines: Lines) {
        self.files += 1;
        self.code += lines.code;
        self.comment += lines.comment;
        self.blank += lines.blank;
    }

    /// All the lines: `code + comment + blank`.
    pub fn lines(&self) -> u64 {
        self.code + self.comment + self.blank
    }
}

/// A file selected to be counted, with its language and whether it's a test.
#[derive(Debug, Clone)]
pub struct File {
    /// Its path, relative to the project.
    pub path: String,
    pub language: LanguageType,
    /// Whether it's a test ([`Options::is_test`]); a stage of a team's own may classify it otherwise.
    pub test: bool,
}

/// A file counted: its lines and bytes, and the group they count toward.
#[derive(Debug, Clone)]
pub struct Counted {
    pub path: String,
    /// The name of the group its counts are added to, tokei's name for its language; a stage of a team's own may count
    /// it toward another.
    pub language: String,
    pub test: bool,
    pub lines: Lines,
    pub bytes: u64,
}

/// One language's counts: every file's, the tests' among them, and what its entity shows.
#[derive(Debug, Clone, Default)]
pub struct Tally {
    pub all: Totals,
    /// The files classified as tests, included in [`Tally::all`].
    pub tests: Totals,
    pub bytes: u64,
    /// The paths counted, in order; its evidence lists the first [`MAX_EVIDENCE`].
    pub paths: Vec<String>,
    /// More data its entity shows, beside its counts; a stage of a team's own adds to it.
    pub data: Map<String, Value>,
}

impl Tally {
    /// Adds the file `counted`.
    pub fn add(&mut self, counted: &Counted) {
        self.all.add(counted.lines);
        if counted.test {
            self.tests.add(counted.lines);
        }
        self.bytes += counted.bytes;
        self.paths.push(counted.path.clone());
    }
}

/// What stages share: the revision they read, the files selected and counted, each language's counts, and the
/// entities and metadata they draw.
pub struct Statistics<'c> {
    /// The extractor's context: the revision's files.
    pub cx: &'c Context,
    /// The files to count, in path order, by [`STAGE_FILES`].
    pub files: Vec<File>,
    /// Each file counted, in path order, by [`STAGE_COUNTS`].
    pub counted: Vec<Counted>,
    /// Each language's counts, by name, by [`STAGE_LANGUAGES`].
    pub languages: BTreeMap<String, Tally>,
    /// The files skipped, by [`STAGE_FILES`] and [`STAGE_COUNTS`].
    pub skipped: Skipped,
    /// The extraction's entities, by [`STAGE_ENTITIES`].
    pub entities: Vec<Value>,
    /// More metadata of the extraction, beside its counter, counting, skips and limitations.
    pub metadata: Map<String, Value>,
}

impl<'c> Statistics<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Statistics {
            cx,
            files: vec![],
            counted: vec![],
            languages: BTreeMap::new(),
            skipped: Skipped::default(),
            entities: vec![],
            metadata: Map::new(),
        }
    }

    /// [`STAGE_FILES`]: the revision's files `options` select, in UTF-16 order, each with its language and whether
    /// it's a test. A file of no language tokei knows is skipped as [`Skip::Unrecognized`].
    pub fn select_files(&mut self, options: &Options) -> Result<()> {
        let mut ordered = self.cx.files()?.to_vec();
        ordered.sort_by(|a, b| by_utf16(a, b));
        for path in ordered {
            if !options.selects(&path) {
                continue;
            }
            let Some(language) = options.language(&path) else {
                self.skipped.add(Skip::Unrecognized);
                continue;
            };
            let test = options.is_test(&path);
            self.files.push(File { path, language, test });
        }
        Ok(())
    }

    /// [`STAGE_COUNTS`]: reads and counts each file ([`read`], [`count`]), skipping those it can't.
    pub fn count_files(&mut self) -> Result<()> {
        for file in &self.files {
            let content = match read(self.cx, &file.path) {
                Ok(content) => content,
                Err(skip) => {
                    self.skipped.add(skip);
                    continue;
                }
            };
            self.counted.push(Counted {
                path: file.path.clone(),
                language: file.language.name().to_owned(),
                test: file.test,
                lines: count(file.language, &content),
                bytes: content.len() as u64,
            });
        }
        Ok(())
    }

    /// [`STAGE_LANGUAGES`]: adds each counted file to its language's counts.
    pub fn add_up(&mut self) -> Result<()> {
        for counted in &self.counted {
            self.languages.entry(counted.language.clone()).or_default().add(counted);
        }
        Ok(())
    }

    /// [`STAGE_ENTITIES`]: an entity for each language, `language:<Name>`, with its counts, its tests' and its data,
    /// and evidence naming the first [`MAX_EVIDENCE`] paths counted.
    pub fn draw(&mut self) -> Result<()> {
        for (language, t) in &self.languages {
            let evidence: Vec<Value> = t
                .paths
                .iter()
                .take(MAX_EVIDENCE)
                .map(|path| json!({"kind":"counted-file","source":path}))
                .collect();
            let mut data = json!({"language":language,"files":t.all.files,"code":t.all.code,"comment":t.all.comment,
                "blank":t.all.blank,"lines":t.all.lines(),"bytes":t.bytes,
                "testFiles":t.tests.files,"testCode":t.tests.code,"testComment":t.tests.comment,
                "testBlank":t.tests.blank,"testLines":t.tests.lines(),
                "value":t.all.code,"unit":UNIT});
            for (field, value) in &t.data {
                data[field] = value.clone();
            }
            // A language is named in words (`TypeScript`, `Visual Basic`).
            let entity = json!({
                "id":format!("{KIND}:{language}"),"kind":KIND,"label":language,
                "data":data,"confidence":"derived","evidence":evidence,
            });
            self.entities.push(label_format(entity, LabelFormat::Text));
        }
        Ok(())
    }

    /// The extraction: the entities, and metadata naming the counter, how it counts, the files skipped and the
    /// limitations. The repository is what it describes, so it is always present.
    fn extraction(self) -> Value {
        let mut metadata = self.metadata;
        metadata.insert("counter".into(), json!(TOKEI));
        metadata.insert("counting".into(), json!("Physical lines per file, classified by tokei. A line holding both code and a comment counts as code; documentation strings count as comments; code embedded in another language counts as its host file's language."));
        metadata.insert("skipped".into(), self.skipped.to_value());
        metadata.insert(
            "limitations".into(),
            json!([
                "Only files tokei recognizes by filename or extension are counted; every other file, including an extensionless script recognizable only by its shebang, is ignored rather than guessed at.",
                "Test files are classified by path globs, not by their contents."
            ]),
        );
        let mut extraction = extraction(SCHEMA, self.entities, vec![], Some(Value::Object(metadata)));
        extraction["presence"] = json!("present");
        extraction
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut statistics = Statistics::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut statistics)?;
    }
    Ok(statistics.extraction())
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}
