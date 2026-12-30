//! The tool runner: [`Context::tool`] starts a [`ToolCommand`], which runs a program from an argument list, never through
//! a shell (.decisions/0033-no-shell-string-parsing.md), after checking trust, with the base environment and the
//! definition's granted variables, its stdout bounded by [`Context::max_tool_output`] and its stderr recorded as a
//! diagnostic, as every SDK's runner does (TypeScript's and Python's `Request.run`, Go's and .NET's `Request.Run` with a
//! `ToolCommand`).

use crate::{Context, Invocation, Output, TooMuchOutput, parse_json, tool_failure};
use anyhow::{Context as _, Result};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// A tool to run, without a shell: the program and its arguments, what the extractor is doing by running it, where it
/// runs, what it reads on stdin, its environment and how much it may write to stdout. Start one with [`Context::tool`]
/// and finish it with [`ToolCommand::run`]:
///
/// ```no_run
/// # fn packages(cx: &projections_extractor_sdk::Context) -> anyhow::Result<String> {
/// let listing = cx.tool("npm").args(["ls", "--json"]).purpose("Reading the project's packages").run()?;
/// # Ok(listing.stdout)
/// # }
/// ```
#[must_use = "a tool runs only when one of its run methods is called"]
pub struct ToolCommand<'cx> {
    cx: &'cx Context,
    tool: String,
    args: Vec<String>,
    purpose: Option<String>,
    dir: Option<PathBuf>,
    stdin: Option<String>,
    env: BTreeMap<String, String>,
    env_clear: bool,
    max_stdout: Option<usize>,
    skip_trust_check: bool,
}

impl Context {
    /// A [`ToolCommand`] running `tool`, a path or a name found on the tool's `PATH` as the runner finds a program
    /// (never in a relative directory, and without trust never in the repository: see the `programs` module), in the
    /// project's directory
    /// ([`Context::root`]), after checking trust, with [`Context::environment`] of the definition's grants, and nothing
    /// else until its builder methods say so.
    pub fn tool(&self, tool: impl Into<String>) -> ToolCommand<'_> {
        ToolCommand {
            cx: self,
            tool: tool.into(),
            args: Vec::new(),
            purpose: None,
            dir: None,
            stdin: None,
            env: BTreeMap::new(),
            env_clear: false,
            max_stdout: None,
            skip_trust_check: false,
        }
    }
}

impl<'cx> ToolCommand<'cx> {
    /// It, with `arg` after its arguments so far, passed as it is.
    pub fn arg(mut self, arg: impl Into<String>) -> Self {
        self.args.push(arg.into());
        self
    }

    /// It, with `args` after its arguments so far, each passed as it is.
    pub fn args(mut self, args: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    /// It, with what the extractor is doing by running it, in your words: when it fails, the failure's summary leads
    /// with it, in either [`crate::Summaries`] mode (`"Reading the project's packages"` gives `Reading the project's
    /// packages failed: npm exited with exit code 1`), said once and on one line, its whitespace runs made single
    /// spaces; a blank one is none, so `.purpose(purpose.unwrap_or_default())` passes an optional one. You are responsible for it holding no tool output and no secret: the summary is
    /// shared beyond the run's log. The error is still the tool's ([`crate::Failure`], [`crate::TooMuchOutput`]), with
    /// the purpose as its context.
    pub fn purpose(mut self, purpose: impl Into<String>) -> Self {
        self.purpose = Some(purpose.into());
        self
    }

    /// It, run in `dir` rather than the project's directory.
    pub fn dir(mut self, dir: impl AsRef<Path>) -> Self {
        self.dir = Some(dir.as_ref().to_path_buf());
        self
    }

    /// It, reading `stdin` on stdin, as UTF-8; it reads nothing without it.
    pub fn stdin(mut self, stdin: impl Into<String>) -> Self {
        self.stdin = Some(stdin.into());
        self
    }

    /// It, with the variable `name` set to `value` over the base environment and the definition's grants.
    pub fn env(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.env.insert(name.into(), value.into());
        self
    }

    /// It, with each of `variables` set as [`ToolCommand::env`] sets one.
    pub fn envs(mut self, variables: impl IntoIterator<Item = (impl Into<String>, impl Into<String>)>) -> Self {
        self.env
            .extend(variables.into_iter().map(|(name, value)| (name.into(), value.into())));
        self
    }

    /// It, with exactly the variables [`ToolCommand::env`] and [`ToolCommand::envs`] set: not the base environment nor
    /// the definition's grants, as for a tool whose environment the extractor builds itself.
    pub fn env_clear(mut self) -> Self {
        self.env_clear = true;
        self
    }

    /// It, its stdout bounded to `bytes`: never more than [`Context::max_tool_output`]. A tool that writes more fails
    /// with [`TooMuchOutput`], which names this limit when it is the lower one.
    pub fn max_stdout(mut self, bytes: usize) -> Self {
        self.max_stdout = Some(bytes);
        self
    }

    /// It, run without checking trust: only for a tool that runs no repository code.
    pub fn skip_trust_check(mut self) -> Self {
        self.skip_trust_check = true;
        self
    }

    /// Runs it and waits for it: what it wrote, its stdout and the end of its stderr. When it fails, the error says
    /// which tool failed (`Extractor tool npm failed`), and for one that didn't start, that it should be installed.
    pub fn run(self) -> Result<Output> {
        let tool = self.tool.clone();
        self.run_reporting().map_err(|error| tool_failure(&tool, error))
    }

    /// [`ToolCommand::run`] without its generic tool-installation advice, for a helper whose own error output already
    /// says what is missing.
    pub fn run_reporting(self) -> Result<Output> {
        let cx = self.cx;
        if !self.skip_trust_check {
            cx.require_trust()?;
        }
        let environment = if self.env_clear {
            self.env
        } else {
            let mut environment = cx.environment(&cx.granted()?);
            environment.extend(self.env);
            environment
        };
        let argv: Vec<String> = std::iter::once(self.tool).chain(self.args).collect();
        let cwd = self.dir.unwrap_or_else(|| cx.root().to_path_buf());
        let limit = cx.max_tool_output();
        // The command's own limit, when it is lower than the extraction's and so the one the tool is held to.
        let cap = self.max_stdout.filter(|bytes| *bytes < limit);
        let invocation = Invocation {
            argv: &argv,
            cwd: &cwd,
            stdin: self.stdin.as_deref(),
            environment: &environment,
            max_stdout: cap.unwrap_or(limit),
        };
        cx.invoke_tool(&invocation, self.purpose.as_deref())
            .map_err(|error| held_to(error, cap, limit))
    }

    /// [`ToolCommand::run`] for a tool that writes JSON: its stdout, parsed by the Engine.
    pub fn run_json(self) -> Result<Value> {
        let output = self.run()?;
        parse_json(&output.stdout).context("Extractor tool did not produce valid JSON")
    }
}

/// `error`, saying that the command's own limit, `cap`, held the tool when it did, and the extraction's, `limit`.
fn held_to(mut error: anyhow::Error, cap: Option<usize>, limit: usize) -> anyhow::Error {
    if let Some(over) = error.downcast_mut::<TooMuchOutput>()
        && cap == Some(over.limit)
    {
        over.extraction_limit = Some(limit);
    }
    error
}

/// `argv` as a [`ToolCommand`] of `cx`'s, run in `cwd`, reading `stdin` when it has it, with `purpose` when it has one.
fn command<'cx>(cx: &'cx Context, cwd: &Path, argv: &[String], stdin: Option<&str>, purpose: Option<&str>) -> ToolCommand<'cx> {
    let (tool, args) = argv.split_first().map_or(("", &[][..]), |(tool, args)| (tool.as_str(), args));
    let command = cx
        .tool(tool)
        .args(args.iter().cloned())
        .dir(cwd)
        .purpose(purpose.unwrap_or_default());
    match stdin {
        Some(stdin) => command.stdin(stdin),
        None => command,
    }
}

/// `command`, run without checking trust unless `requires_trust`.
fn trusted_if(command: ToolCommand<'_>, requires_trust: bool) -> ToolCommand<'_> {
    if requires_trust { command } else { command.skip_trust_check() }
}

/// Runs a tool with the base environment, the definition's granted variables and
/// `overrides`, after checking trust when `requires_trust`, and returns its stdout.
/// A failure's summary leads with `purpose`, as [`ToolCommand::purpose`] says.
///
/// Deprecated: use [`Context::tool`]. `argv`'s first part is the program, and the rest its `args`:
///
/// ```no_run
/// # use std::{collections::BTreeMap, path::Path};
/// # fn migrated(cx: &projections_extractor_sdk::Context, cwd: &Path, argv: Vec<String>, stdin: Option<&str>,
/// #     overrides: BTreeMap<String, String>, requires_trust: bool, purpose: Option<&str>) -> anyhow::Result<String> {
/// let (program, args) = argv.split_first().expect("a program");
/// let mut command = cx.tool(program).args(args).dir(cwd).envs(overrides).purpose(purpose.unwrap_or_default());
/// if let Some(stdin) = stdin {
///     command = command.stdin(stdin);
/// }
/// if !requires_trust {
///     command = command.skip_trust_check();
/// }
/// let stdout = command.run()?.stdout;
/// # Ok(stdout)
/// # }
/// ```
#[deprecated(
    since = "0.11.0",
    note = "use `cx.tool(program).args(args).dir(cwd).envs(overrides).purpose(purpose.unwrap_or_default())` (`Context::tool`; `args` excludes the program), adding `.stdin(s)` when `stdin` is `Some(s)` and `.skip_trust_check()` unless `requires_trust`, then `.run()?.stdout`"
)]
pub fn execute(
    cx: &Context,
    cwd: &Path,
    argv: Vec<String>,
    stdin: Option<&str>,
    overrides: BTreeMap<String, String>,
    requires_trust: bool,
    purpose: Option<&str>,
) -> Result<String> {
    Ok(trusted_if(command(cx, cwd, &argv, stdin, purpose).envs(overrides), requires_trust)
        .run()?
        .stdout)
}

/// `execute` without its generic tool-installation advice, for helpers whose own
/// error output already says what is missing.
///
/// Deprecated: use [`Context::tool`] as for `execute`, ending in [`ToolCommand::run_reporting`]:
///
/// ```no_run
/// # use std::{collections::BTreeMap, path::Path};
/// # fn migrated(cx: &projections_extractor_sdk::Context, cwd: &Path, argv: Vec<String>, stdin: Option<&str>,
/// #     overrides: BTreeMap<String, String>, requires_trust: bool, purpose: Option<&str>) -> anyhow::Result<String> {
/// let (program, args) = argv.split_first().expect("a program");
/// let mut command = cx.tool(program).args(args).dir(cwd).envs(overrides).purpose(purpose.unwrap_or_default());
/// if let Some(stdin) = stdin {
///     command = command.stdin(stdin);
/// }
/// if !requires_trust {
///     command = command.skip_trust_check();
/// }
/// let stdout = command.run_reporting()?.stdout;
/// # Ok(stdout)
/// # }
/// ```
#[deprecated(
    since = "0.11.0",
    note = "use `cx.tool(program).args(args).dir(cwd).envs(overrides).purpose(purpose.unwrap_or_default())` (`Context::tool`; `args` excludes the program), adding `.stdin(s)` when `stdin` is `Some(s)` and `.skip_trust_check()` unless `requires_trust`, then `.run_reporting()?.stdout`"
)]
pub fn execute_reporting(
    cx: &Context,
    cwd: &Path,
    argv: Vec<String>,
    stdin: Option<&str>,
    overrides: BTreeMap<String, String>,
    requires_trust: bool,
    purpose: Option<&str>,
) -> Result<String> {
    Ok(trusted_if(command(cx, cwd, &argv, stdin, purpose).envs(overrides), requires_trust)
        .run_reporting()?
        .stdout)
}

impl Context {
    /// Runs a tool without a shell, with exactly `environment` and without checking trust, and records its stderr as a
    /// diagnostic. Its stdout is bounded by [`Context::max_tool_output`], and a failure's summary leads with `purpose`.
    ///
    /// Deprecated: use [`Context::tool`], with exactly `environment` ([`ToolCommand::env_clear`]) and no trust check:
    ///
    /// ```no_run
    /// # use std::{collections::BTreeMap, path::Path};
    /// # fn migrated(cx: &projections_extractor_sdk::Context, cwd: &Path, argv: &[String], stdin: Option<&str>,
    /// #     environment: &BTreeMap<String, String>, purpose: Option<&str>)
    /// #     -> anyhow::Result<projections_extractor_sdk::Output> {
    /// let (program, args) = argv.split_first().expect("a program");
    /// let mut command = cx
    ///     .tool(program)
    ///     .args(args)
    ///     .dir(cwd)
    ///     .env_clear()
    ///     .envs(environment.clone())
    ///     .skip_trust_check()
    ///     .purpose(purpose.unwrap_or_default());
    /// if let Some(stdin) = stdin {
    ///     command = command.stdin(stdin);
    /// }
    /// let output = command.run_reporting()?;
    /// # Ok(output)
    /// # }
    /// ```
    #[deprecated(
        since = "0.11.0",
        note = "use `cx.tool(program).args(args).dir(cwd).env_clear().envs(environment.clone()).skip_trust_check().purpose(purpose.unwrap_or_default())` (`Context::tool`; `args` excludes the program), adding `.stdin(s)` when `stdin` is `Some(s)`, then `.run_reporting()`"
    )]
    pub fn run(
        &self,
        cwd: &Path,
        argv: &[String],
        stdin: Option<&str>,
        environment: &BTreeMap<String, String>,
        purpose: Option<&str>,
    ) -> Result<Output> {
        command(self, cwd, argv, stdin, purpose)
            .env_clear()
            .envs(environment.clone())
            .skip_trust_check()
            .run_reporting()
    }
}

#[cfg(test)]
mod tests;
