use crate::contract::messages;
use crate::say::{quoted, say};
use crate::source::{FileEntry, GitObjects, Reader, listed_files, scope_path, within};
use crate::{DEFAULT_STDOUT, MAX_STDOUT, Output, PROTOCOL_VERSION, parse_json, strings};
use anyhow::{Context as _, Result, bail, ensure};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use subject::Subject;

mod missing;
mod subject;
mod tokens;

pub use crate::contract::MAX_REQUEST_BYTES;
/// Diagnostics stay short: the runner shows the start and end of a longer stderr.
const MAX_DIAGNOSTIC_BYTES: usize = 32 * 1024;
/// The variable in which the runner lists, comma-separated, the toolchain cache variables it pointed at caches
/// Projections keeps (`GOCACHE,GOMODCACHE`), so an extractor can tell them from a cache the user set and granted.
pub const TOOLCHAIN_CACHES: &str = "PROJECTIONS_TOOLCHAIN_CACHES";

/// The variable naming a custom extractor's own cache directory for its projection, the request's
/// `cache.directory`: kept across runs and revisions for what it builds and downloads, never its extractions.
pub const EXTRACTOR_CACHE: &str = "PROJECTIONS_EXTRACTOR_CACHE";

/// One tool run: what a [`crate::ToolCommand`] hands to the tool runner.
pub struct Invocation<'a> {
    pub argv: &'a [String],
    pub cwd: &'a Path,
    pub stdin: Option<&'a str>,
    pub environment: &'a BTreeMap<String, String>,
    /// The most the tool may write to stdout: [`Context::max_tool_output`].
    pub max_stdout: usize,
}

/// Two extractions to compare, and the comparator to compare them with: what
/// [`Context::compare`] hands to the comparison service.
pub struct ComparisonRequest<'a> {
    pub before: &'a Value,
    pub after: &'a Value,
    /// The comparator's options; `{}` for none.
    pub options: &'a Value,
    /// A comparator file (`*.comparator.yaml`): the path diagnostics name and
    /// its bytes, read from the examined revision. `None` for the default
    /// comparator.
    pub file: Option<(&'a str, &'a [u8])>,
}

type Tools = dyn Fn(&Invocation<'_>) -> Result<Output> + Send + Sync;
type Comparisons = dyn Fn(&ComparisonRequest<'_>) -> Result<Value> + Send + Sync;
type Helpers = dyn Fn() -> Result<Option<PathBuf>> + Send + Sync;

/// One extractor invocation: the public extractor request and what this process
/// was given. An extractor reads everything it needs from here, so it works the
/// same whoever starts it.
pub struct Context {
    extractor: String,
    request: Value,
    reader: Reader,
    /// The definition's project, relative to the repository's root; empty for the root.
    project: String,
    /// The project's directory, when the revision is on disk.
    project_root: Option<PathBuf>,
    scope: Option<Vec<String>>,
    /// Build output on disk the revision's files include, repository-relative.
    build_outputs: Vec<String>,
    /// The file listing the revision's own files, which the runner wrote
    /// before any prepare step ran (`repository.files`).
    listing: Option<PathBuf>,
    environment: BTreeMap<String, String>,
    /// The revision's files in the scope, repository-relative.
    repository_files: OnceLock<Vec<String>>,
    /// Those in the project, project-relative.
    files: OnceLock<Vec<String>>,
    tools: Box<Tools>,
    helpers: Box<Helpers>,
    comparisons: Option<Box<Comparisons>>,
    diagnostics: Mutex<String>,
    /// The diagnostics kept whole ([`Context::diagnose_whole`]).
    whole: Mutex<String>,
    /// What it reported with [`Context::warn`], or a tool it ran reported, in order.
    warnings: crate::report::Warnings,
    missing: Mutex<BTreeSet<String>>,
    subject: Mutex<Subject>,
}

impl Context {
    /// The context for `request`, run by the extractor named `extractor`, with
    /// this process's environment, running tools as child processes and with no
    /// helper directory.
    pub fn new(extractor: &str, mut request: Value) -> Result<Self> {
        ensure!(request.is_object(), messages::REQUEST_NOT_OBJECT);
        let version = PROTOCOL_VERSION.to_string();
        match request.get("protocolVersion") {
            None => bail!(say(messages::REQUEST_NO_PROTOCOL_VERSION, &[("protocolVersion", &version)])),
            Some(given) if *given != PROTOCOL_VERSION => bail!(say(
                messages::REQUEST_PROTOCOL_VERSION,
                &[("version", &quoted(given)), ("protocolVersion", &version)]
            )),
            Some(_) => {}
        }
        ensure!(
            request["projection"]["definition"].is_object(),
            "Extractor request has no projection definition"
        );
        let mode = request["repository"]["mode"].as_str().unwrap_or("materialized").to_owned();
        let reader = if mode == "git-objects" {
            let git = &request["repository"]["git"];
            let directory = git["directory"]
                .as_str()
                .context("A git-objects request names no repository.git.directory")?;
            let tree = git["tree"].as_str().context("A git-objects request names no repository.git.tree")?;
            Reader::Objects(Box::new(GitObjects::open(Path::new(directory), tree)?))
        } else {
            ensure!(
                ["materialized", "in-place", "workspace"].contains(&mode.as_str()),
                "Unknown repository.mode {mode}"
            );
            let root = request["repository"]["root"]
                .as_str()
                .context("Extractor request has no repository root")?;
            ensure!(Path::new(root).is_absolute(), "Extractor repository root must be absolute");
            let root = crate::canonical(Path::new(root)).context("Cannot resolve extractor repository root")?;
            // Tools resolve paths to their canonical spelling, so the request a helper
            // receives names the canonical root too.
            request["repository"]["root"] = Value::String(root.to_str().context("Extractor repository root is not UTF-8")?.to_owned());
            // A copy without the runner's listing is read from disk; with one, the listing is the revision, in every
            // mode: what a prepare step left on disk is no part of it (docs/contracts/extractors.md).
            Reader::Directory {
                root,
                listed: mode != "materialized" || request["repository"]["files"].get("file").is_some(),
            }
        };
        let project = match request["repository"].get("project") {
            None | Some(Value::Null) => String::new(),
            Some(value) => {
                let text = value.as_str().context("repository.project must be a string")?;
                let project = crate::project_path("", text)?;
                ensure!(
                    project == text,
                    "repository.project must be a normalized repository-relative directory: {text}"
                );
                project
            }
        };
        let project_root = reader.root().map(|root| project_directory(root, &project));
        let scope = match request["repository"].get("scope") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                strings(value, "repository.scope")?
                    .iter()
                    .map(|path| scope_path(path))
                    .collect::<Result<Vec<_>>>()?,
            ),
        };
        let build_outputs = match request["repository"].get("buildOutputs") {
            None | Some(Value::Null) => Vec::new(),
            Some(value) => {
                ensure!(
                    reader.root().is_some(),
                    "repository.buildOutputs names files on disk, so a git-objects request can't have them"
                );
                strings(value, "repository.buildOutputs")?
                    .iter()
                    .map(|path| scope_path(path))
                    .collect::<Result<Vec<_>>>()?
            }
        };
        let listing = match request["repository"]["files"].get("file") {
            None | Some(Value::Null) => None,
            Some(value) => {
                ensure!(
                    reader.root().is_some(),
                    "repository.files lists files on disk, so a git-objects request can't have it"
                );
                let file = value.as_str().context("repository.files.file must be a string")?;
                ensure!(Path::new(file).is_absolute(), "repository.files.file must be an absolute path");
                Some(PathBuf::from(file))
            }
        };
        // A tool named without a directory is found as the runner finds a program, for this run's trust.
        let lookup = crate::process::Lookup::of(&request);
        Ok(Self {
            extractor: extractor.to_owned(),
            request,
            reader,
            project,
            project_root,
            scope,
            build_outputs,
            listing,
            environment: std::env::vars().collect(),
            repository_files: OnceLock::new(),
            files: OnceLock::new(),
            tools: Box::new(move |invocation| crate::process::run_invocation(invocation, &lookup)),
            helpers: Box::new(|| Ok(None)),
            comparisons: None,
            diagnostics: Mutex::default(),
            whole: Mutex::default(),
            warnings: crate::report::Warnings::default(),
            missing: Mutex::default(),
            subject: Mutex::default(),
        })
    }

    /// The context for the request on stdin.
    pub fn read(extractor: &str) -> Result<Self> {
        let mut raw = Vec::new();
        std::io::stdin().lock().take(MAX_REQUEST_BYTES as u64 + 1).read_to_end(&mut raw)?;
        ensure!(
            raw.len() <= MAX_REQUEST_BYTES,
            "Extractor request exceeds {} MiB",
            MAX_REQUEST_BYTES / (1024 * 1024)
        );
        let text = std::str::from_utf8(&raw).context("Extractor request is not UTF-8")?;
        let request =
            parse_json(text).map_err(|error| anyhow::anyhow!(say(messages::REQUEST_NOT_JSON, &[("error", &format!("{error:#}"))])))?;
        // Where the request asks for the document, even when it can't become a context: its failure goes there too.
        crate::publish::remember(&request);
        Self::new(extractor, request)
    }

    /// Replaces the environment variables this extractor reads.
    pub fn with_environment(mut self, environment: BTreeMap<String, String>) -> Self {
        self.environment = environment;
        self
    }

    /// Runs tools with `tools` instead of as child processes.
    pub fn with_tools(mut self, tools: impl Fn(&Invocation<'_>) -> Result<Output> + Send + Sync + 'static) -> Self {
        self.tools = Box::new(tools);
        self
    }

    /// Locates the extractor's own helper files: `resolve` returns their
    /// directory, or `None` when they are in their source locations. It runs on
    /// each [`Context::helper`] lookup, so it can verify the files every time.
    pub fn with_helpers(mut self, resolve: impl Fn() -> Result<Option<PathBuf>> + Send + Sync + 'static) -> Self {
        self.helpers = Box::new(resolve);
        self
    }

    /// Compares extractions with `comparisons`, the runner's comparator
    /// sandbox, for [`Context::compare`]. Without it, `compare` fails.
    pub fn with_comparisons(mut self, comparisons: impl Fn(&ComparisonRequest<'_>) -> Result<Value> + Send + Sync + 'static) -> Self {
        self.comparisons = Some(Box::new(comparisons));
        self
    }

    /// The comparison of two extractions (normalized, of one domain schema) by
    /// the default comparator or a comparator file, validated against them: for
    /// an extractor whose data includes comparisons, such as fixture scenarios.
    /// The runner computes it in the same sandbox as any comparison, so it runs
    /// no repository code and needs no trust. Only runners that provide the
    /// service (the `projections` CLI, for its built-in extractors) can; others
    /// fail with an error saying so.
    pub fn compare(&self, request: &ComparisonRequest<'_>) -> Result<Value> {
        let compare = self
            .comparisons
            .as_ref()
            .context("Comparing extractions needs a runner that provides comparisons, such as the projections CLI")?;
        compare(request)
    }

    /// Uses `files` (repository-relative) as the revision's files instead of
    /// walking the root.
    pub fn with_files(self, files: Vec<String>) -> Self {
        let _ = self.repository_files.set(files);
        self
    }

    /// The name of the extractor this process runs.
    pub fn extractor(&self) -> &str {
        &self.extractor
    }

    /// The request, with its repository root canonicalized.
    pub fn request(&self) -> &Value {
        &self.request
    }

    /// The project's directory in the examined revision, canonicalized: in a
    /// temporary materialization, a workspace or the user's checkout read in
    /// place. It is the revision's root unless the definition belongs to a
    /// nested project (`repository.project`).
    ///
    /// # Panics
    ///
    /// When the revision is read from Git's object store (`repository.mode`
    /// `git-objects`), which the runner does only for a built-in that declares
    /// `access: files`. Such an extractor reads through [`Context::read_source`],
    /// [`Context::entry`] and [`Context::files`] instead.
    pub fn root(&self) -> &Path {
        self.project_root.as_deref().unwrap_or_else(|| {
            panic!(
                "{} reads the revision from Git objects, with no directory on disk; read files through the Context",
                self.extractor
            )
        })
    }

    /// The project's directory, or `None` when the revision is read from Git objects.
    pub fn directory(&self) -> Option<&Path> {
        self.project_root.as_deref()
    }

    /// The examined revision's root directory, or `None` when it is read from Git objects.
    pub fn repository_root(&self) -> Option<&Path> {
        self.reader.root()
    }

    /// The definition's project, relative to the repository's root
    /// (`repository.project`); empty for the root.
    pub fn project(&self) -> &str {
        &self.project
    }

    /// `relative`, a path in the project (`..` may leave it, but not the
    /// repository), as a repository-relative path.
    pub fn repository_path(&self, relative: &str) -> Result<String> {
        crate::project_path(&self.project, relative)
    }

    /// How the runner gave this extractor the revision: `materialized`,
    /// `in-place`, `workspace` or `git-objects`.
    pub fn mode(&self) -> &str {
        self.request["repository"]["mode"].as_str().unwrap_or("materialized")
    }

    /// The projection definition.
    pub fn definition(&self) -> &Value {
        &self.request["projection"]["definition"]
    }

    /// The declared scope, when the runner enforces one: repository-relative
    /// files and directories. Files outside it aren't listed and can't be read.
    pub fn scope(&self) -> Option<&[String]> {
        self.scope.as_deref()
    }

    /// The project's files, as project-relative POSIX paths in byte order: the
    /// revision's own files, what Git lists for it (a commit's tree; in the
    /// working tree, tracked files and untracked ones it doesn't ignore), with
    /// the build outputs the definition declares; only those in the scope when
    /// one is declared. The runner lists them before any prepare step runs
    /// (`repository.files`), so they are the same in every workspace mode, and
    /// installed dependencies and generated files are never among them, though
    /// they stay on disk to read by path. Files outside the project aren't
    /// listed, but a scope that includes them lets them be read with `..` paths.
    pub fn files(&self) -> Result<&[String]> {
        if let Some(files) = self.files.get() {
            return Ok(files);
        }
        let all = self.repository_files()?;
        let files = if self.project.is_empty() {
            all.to_vec()
        } else {
            let prefix = format!("{}/", self.project);
            all.iter()
                .filter_map(|file| file.strip_prefix(&prefix).map(str::to_owned))
                .collect()
        };
        Ok(self.files.get_or_init(|| files))
    }

    /// The examined revision's files in the scope, repository-relative, in byte order.
    pub fn repository_files(&self) -> Result<&[String]> {
        if let Some(files) = self.repository_files.get() {
            return Ok(files);
        }
        let mut files = match &self.listing {
            Some(listing) => listed_files(listing)?,
            None => self.reader.list()?,
        };
        if !self.build_outputs.is_empty() {
            files.extend(self.build_outputs.iter().cloned());
            files.sort();
            files.dedup();
        }
        if let Some(scope) = &self.scope {
            files.retain(|file| within(scope, file));
        }
        Ok(self.repository_files.get_or_init(|| files))
    }

    /// Fails when a scope is declared and `normalized` is outside it.
    fn in_scope(&self, normalized: &str) -> Result<()> {
        if let Some(scope) = &self.scope
            && !within(scope, normalized)
        {
            bail!(
                "{} read {normalized}, outside its declared scope ({}); declare it in the definition's scope",
                self.extractor,
                scope.join(", ")
            );
        }
        Ok(())
    }

    /// Fails unless `relative` (in the project) is one of the revision's files,
    /// naming it; returns its repository-relative path.
    fn readable(&self, relative: &str) -> Result<String> {
        let normalized = self.repository_path(relative)?;
        self.in_scope(&normalized)?;
        let listed = !matches!(self.reader, Reader::Directory { listed: false, .. }) || self.scope.is_some();
        if listed && self.repository_files()?.binary_search(&normalized).is_err() {
            bail!("{normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)");
        }
        Ok(normalized)
    }

    /// Whether `relative` is a file or directory of the examined revision: one
    /// of its files, or a directory some file is inside. A path Git ignores in a
    /// checkout isn't part of the revision.
    pub fn exists(&self, relative: &str) -> Result<bool> {
        let normalized = self.repository_path(relative)?;
        if normalized.is_empty() || normalized == self.project {
            return Ok(true);
        }
        // Outside a declared scope the revision's files aren't known: that's an error, not absence.
        self.in_scope(&normalized)?;
        if let (Reader::Directory { root, listed: false }, None) = (&self.reader, &self.scope) {
            return Ok(std::fs::symlink_metadata(crate::path(root, &normalized, true, true)?).is_ok());
        }
        Ok(self.repository_files()?.binary_search(&normalized).is_ok() || self.is_repository_dir(&normalized)?)
    }

    /// `extraction` with the missing inputs recorded during the run
    /// ([`Context::missing_inputs`]: the subject's anchors only when none of
    /// them exists, or when it reports `presence` as `absent` itself) added to
    /// its `missingInputs` (their union with those it gives, in byte order, as
    /// the TypeScript, Python, Go and .NET helpers add them), and, when the
    /// extractor checked its subject's anchors ([`Context::subject_exists`])
    /// and doesn't report `presence` itself, its `presence`: `absent` when none
    /// exists, else `present`. A `missingInputs` that isn't an array of strings is left as
    /// given, for the runner to report. Fails when none exists but the extractor
    /// returned items: an absent subject has none. It is the extraction's
    /// writer: each number past JavaScript's safe-integer range in its free-form
    /// data, and each integer [`crate::numbers::parse`] kept, becomes an exact
    /// number, `{"exactNumber": "9223372036854775807"}`, and a real object that
    /// looks like one is escaped with `~` ("Exact numbers" and "Reserved forms"
    /// in the extractions contract). [`crate::serve`] applies it to what
    /// an extractor returns, and [`crate::testing::extract`] to what a test
    /// extracts.
    pub fn finish(&self, mut extraction: Value) -> Result<Value> {
        let missing = self.missing_with_anchors(extraction["presence"] == "absent");
        let Some(object) = extraction.as_object_mut() else {
            return Ok(extraction);
        };
        if !missing.is_empty() {
            missing::add(object, missing);
        }
        self.report_presence(object)?;
        crate::numbers::write(object);
        Ok(extraction)
    }

    /// One of the revision's files: whether it is a symlink, and its size.
    pub fn entry(&self, relative: &str) -> Result<FileEntry> {
        let relative = self.readable(relative)?;
        self.reader.entry(&relative)
    }

    /// Whether `relative` (in the project) is a directory of the revision: some file is inside it.
    pub fn is_dir(&self, relative: &str) -> Result<bool> {
        let normalized = self.repository_path(relative)?;
        self.is_repository_dir(&normalized)
    }

    /// Whether the repository-relative `normalized` is a directory of the revision.
    fn is_repository_dir(&self, normalized: &str) -> Result<bool> {
        if let (Reader::Directory { root, listed: false }, None) = (&self.reader, &self.scope) {
            return Ok(crate::path(root, normalized, false, false)?.is_dir());
        }
        if normalized.is_empty() {
            return Ok(true);
        }
        let prefix = format!("{normalized}/");
        Ok(self.repository_files()?.iter().any(|file| file.starts_with(&prefix)))
    }

    /// The bytes of a regular file of the revision, at most `maximum`; never
    /// through a symlink.
    pub fn read_bytes(&self, relative: &str, maximum: usize) -> Result<Vec<u8>> {
        let relative = self.readable(relative)?;
        self.reader.read(&relative, maximum)
    }

    /// A UTF-8 file of the revision (at most 32 MiB), as [`crate::read_source`] reads one.
    pub fn read_source(&self, relative: &str) -> Result<String> {
        String::from_utf8(self.read_bytes(relative, 32 * 1024 * 1024)?)
            .with_context(|| format!("Cannot read UTF-8 extractor input {relative}"))
    }

    /// A JSON file of the revision, parsed by the Engine. A leading byte order
    /// mark is ignored, as Node, npm and .NET ignore it.
    pub fn read_json(&self, relative: &str) -> Result<Value> {
        parse_json(crate::paths::without_bom(&self.read_source(relative)?)).with_context(|| format!("Cannot read JSON input {relative}"))
    }

    /// The generation store's snapshot the runner handed this run
    /// (`request.generations.file`), or an empty one: the first run,
    /// `--regenerate`, or an unreadable file. Reuse a value for an equal
    /// basis with [`crate::Generations::generate`].
    pub fn generations(&self) -> crate::Generations {
        self.request["generations"]["file"]
            .as_str()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .map(|text| crate::Generations::parse(&text))
            .unwrap_or_default()
    }

    /// Whether the invocation explicitly trusts repository code and ecosystem tools.
    pub fn trusted(&self) -> bool {
        self.request["capabilities"]["trusted"] == true
    }

    /// Whether the extractor may use the network (`capabilities.network`): when it declares a need and the run isn't
    /// offline. A built-in whose tools have an offline mode runs them in it when this is false.
    pub fn network_allowed(&self) -> bool {
        self.request["capabilities"]["network"] == true
    }

    /// Fails unless the invocation is trusted; call it immediately before running
    /// ecosystem tools or repository code.
    pub fn require_trust(&self) -> Result<()> {
        ensure!(
            self.trusted(),
            "{} executes ecosystem tools or repository code; review it and pass --trust.",
            self.definition()["id"].as_str().unwrap_or("Extractor")
        );
        Ok(())
    }

    /// The custom extractor's own cache directory for its projection
    /// (`cache.directory`, also in [`EXTRACTOR_CACHE`]): kept across runs and
    /// revisions for what it builds and downloads, never its extractions. `None`
    /// for a built-in and under container isolation.
    pub fn cache_directory(&self) -> Option<PathBuf> {
        self.request["cache"]["directory"]
            .as_str()
            .filter(|directory| !directory.is_empty())
            .map(PathBuf::from)
    }

    /// Where the project's dependencies (such as `node_modules`) are installed
    /// for this run: the project's directory in the root itself in place or in
    /// a prepared workspace, or in the user's working checkout when a
    /// materialized revision borrows them.
    pub fn checkout(&self) -> Result<PathBuf> {
        match self.request["repository"]["checkout"].as_str() {
            Some(checkout) => Ok(project_directory(Path::new(checkout), &self.project)),
            None => bail!(
                "{} resolves the project's installed packages, which this run does not provide (container isolation and Git-object reads omit them)",
                self.extractor
            ),
        }
    }

    /// The base tool environment (a UTF-8 locale, UTC, `PATH`, `SystemRoot`, the
    /// temporary directory the runner gives the extractor in `TMPDIR`, `TMP` and
    /// `TEMP`, and on Windows the machine's locations and the user folders' stand-ins
    /// in [`crate::WINDOWS_BASE`]) plus each of `names` this process received.
    pub fn environment(&self, names: &[String]) -> BTreeMap<String, String> {
        let mut environment = BTreeMap::from([
            ("LANG".into(), "C.UTF-8".into()),
            ("LC_ALL".into(), "C.UTF-8".into()),
            ("TZ".into(), "UTC".into()),
        ]);
        for name in crate::environment::base().chain(names.iter().map(String::as_str)) {
            if let Some((received, value)) = crate::environment::received(&self.environment, name, cfg!(windows)) {
                environment.insert(received.clone(), value.clone());
            }
        }
        environment
    }

    /// The names the definition grants through `execution.environment`.
    pub fn granted(&self) -> Result<Vec<String>> {
        match self.definition()["execution"].get("environment") {
            Some(names) => strings(names, "execution.environment"),
            None => Ok(vec![]),
        }
    }

    /// The most a tool may write to stdout: what the extractor itself may write,
    /// the definition's `execution.maxOutputBytes` ([`DEFAULT_STDOUT`] unless it
    /// says otherwise, never over [`MAX_STDOUT`]). A tool whose output becomes the
    /// extraction can't usefully write more, and the setting that raises one
    /// raises both.
    pub fn max_tool_output(&self) -> usize {
        self.definition()["execution"]["maxOutputBytes"]
            .as_u64()
            .map_or(DEFAULT_STDOUT, |bytes| usize::try_from(bytes).unwrap_or(MAX_STDOUT))
            .clamp(1, MAX_STDOUT)
    }

    /// Runs `invocation` with the tool runner, records its stderr as a diagnostic, reads a failure report it writes
    /// ([`crate::report::reported_by_tool`]), and gives a failure `purpose` as its context: what [`crate::ToolCommand`]
    /// runs.
    pub(crate) fn invoke_tool(&self, invocation: &Invocation<'_>, purpose: Option<&str>) -> Result<Output> {
        let argv = invocation.argv;
        ensure!(
            !argv.is_empty() && !argv[0].is_empty() && argv.iter().all(|part| !part.contains('\0')),
            "Extractor command must be a nonempty argv without NULs"
        );
        let output =
            (self.tools)(invocation).map_err(|error| crate::report::purposed(purpose, crate::report::reported_by_tool(self, error)))?;
        self.diagnose(&output.stderr);
        Ok(output)
    }

    /// Reports `warning` about the examined revision without failing: written with the extraction (or its failure
    /// report) as one of its `warnings`, which the runner records among the saved extraction's limitations, and on
    /// stderr. At most [`crate::MAX_WARNINGS`] are kept.
    pub fn warn(&self, warning: crate::Diagnostic) {
        self.diagnose(&format!("warning: {warning}"));
        self.warnings.push(warning);
    }

    /// The warnings reported so far, in order.
    pub fn warnings(&self) -> Vec<crate::Diagnostic> {
        self.warnings.list()
    }

    /// The extractor's helper directory, or `None` when its helpers are in their
    /// source locations.
    pub fn helper_directory(&self) -> Result<Option<PathBuf>> {
        (self.helpers)()
    }

    /// Locates a helper file or directory: `installed` relative to the helper
    /// directory, or `source`, its location in a source checkout.
    pub fn helper(&self, installed: &str, source: PathBuf) -> Result<PathBuf> {
        Ok(match self.helper_directory()? {
            Some(directory) => directory.join(installed),
            None => source,
        })
    }

    /// Adds text to the diagnostics written to stderr when the extractor finishes, without the credentials of its
    /// URLs: removed before the diagnostics are cut to their end, which could keep a password without the `scheme://`
    /// that marks it as one.
    pub fn diagnose(&self, text: &str) {
        if text.is_empty() {
            return;
        }
        let text = crate::redaction::without_credentials(text);
        let mut diagnostics = self.diagnostics.lock().expect("diagnostics lock");
        diagnostics.push_str(&text);
        if !text.ends_with('\n') {
            diagnostics.push('\n');
        }
        // The latest are kept: a tool's error comes after its warnings.
        if diagnostics.len() > MAX_DIAGNOSTIC_BYTES {
            *diagnostics = crate::process::end(&diagnostics, MAX_DIAGNOSTIC_BYTES);
        }
    }

    /// Adds text to the diagnostics written to stderr when the extractor finishes, whole, without the credentials of
    /// its URLs: for what a failure says is in the run's log, such as all a failed helper wrote, which
    /// [`Context::diagnose`] would cut to the end of the diagnostics. It comes before the rest of the diagnostics, in
    /// the order it was added. Its size is what its writer kept, such as a tool's stderr as [`Context::run`] keeps it
    /// ([`crate::MAX_STDERR`]); the runner keeps the last 1 MiB of an extractor's stderr.
    pub fn diagnose_whole(&self, text: &str) {
        if text.is_empty() {
            return;
        }
        let text = crate::redaction::without_credentials(text);
        let mut whole = self.whole.lock().expect("diagnostics lock");
        whole.push_str(&text);
        if !text.ends_with('\n') {
            whole.push('\n');
        }
    }

    /// The diagnostics recorded so far: those kept whole ([`Context::diagnose_whole`]), then the last 32 KiB of the
    /// rest ([`Context::diagnose`]).
    pub fn diagnostics(&self) -> String {
        let whole = self.whole.lock().expect("diagnostics lock").clone();
        whole + &self.diagnostics.lock().expect("diagnostics lock")
    }
}

/// `project` (repository-relative) in the directory `root`; `root` itself for the root.
fn project_directory(root: &Path, project: &str) -> PathBuf {
    if project.is_empty() {
        root.to_path_buf()
    } else {
        root.join(project)
    }
}
