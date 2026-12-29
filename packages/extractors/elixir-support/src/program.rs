//! Interim (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`): the bridge from a Rust built-in to its Elixir
//! extractor, deleted when the Elixir extractors publish to hex.pm and move out of the CLI.
//!
//! An Elixir built-in is a program (`packages/extractors/sdk-elixir/cmd/<id>/main.exs`) composing its library's
//! defaults, as a team's own extractor composes them. [`run`] runs it with the machine's Elixir ([`MINIMUM_ELIXIR`] or
//! newer, never one the examined repository holds), which compiles the Elixir SDK and the built-in's libraries in
//! memory first ([`BOOTSTRAP`]), writing nothing, and gets the request on stdin. Its extraction is read again here, so
//! its numbers are what a Rust built-in writes.

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Scratch, exported, fail, numbers, take_warnings};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

mod launcher;
mod repositories;

use repositories::repositories;

/// Where an installed distribution keeps the Elixir built-ins, relative to its helper directory: the Elixir SDK's
/// `lib`, the programs in `cmd` and each library's `lib`, laid out as `packages/extractors/sdk-elixir` is.
pub const EXTRACTORS_ASSET: &str = "helpers/elixir-extractors";

/// The oldest Elixir the SDK and the libraries run on, and the oldest Erlang/OTP
/// (`packages/extractors/sdk-elixir/README.md`).
pub const MINIMUM_ELIXIR: (u64, u64) = (1, 16);
pub const MINIMUM_OTP: u64 = 25;

/// The program that runs Elixir, as it is called on each platform: a script, `elixir.bat` on Windows.
pub const ELIXIR: &str = "elixir";

/// What asks Elixir its version and its Erlang/OTP's (`1.18.4 27`), run as a file in the run's own directory
/// ([`PROBE_FILE`]): an argument with quotes doesn't reach Elixir intact through `elixir.bat` on Windows.
const VERSION_PROBE: &str = "IO.puts(System.version() <> \" \" <> System.otp_release())\n";

/// The file, in the run's own directory, that [`VERSION_PROBE`] is written to.
const PROBE_FILE: &str = "version.exs";

/// The file the program reads the revision's files from (`repository.files.file`), in the run's own directory.
const LISTING: &str = "files.json";

/// The file, in the run's own directory, that [`BOOTSTRAP`] is written to.
const BOOTSTRAP_FILE: &str = "bootstrap.exs";

/// The variables the Erlang VM, `erl` or the `elixir` script read to load or run code before the program, or to run
/// something else in its place: never given to it, so nothing they name, which may be the examined repository's, runs.
const VM_VARIABLES: [&str; 11] = [
    "ERL_LIBS",
    "ERL_AFLAGS",
    "ERL_FLAGS",
    "ERL_ZFLAGS",
    "ERL_ROOTDIR",
    "ELIXIR_ERL_OPTIONS",
    "ERL_COMPILER_OPTIONS",
    "RUN_ERL_PIPE",
    "RUN_ERL_LOG",
    "ELIXIR_CLI_DRY_RUN",
    "ext_libs",
];

/// The programs the `elixir` script and `erl` run by name (`elixir.bat` on Windows), and `git`, which the SDK runs to
/// read a commit from Git objects: the only ones on the program's `PATH`, each found outside the examined repository
/// ([`launcher::search_path`]).
const SEARCHED: &[&str] = if cfg!(windows) {
    &["erl", "reg", "findstr", "git"]
} else {
    &["erl", "dirname", "basename", "readlink", "git"]
};

/// What runs a program: its arguments are the program and the directories of Elixir it needs (the SDK's `lib` and each
/// library's), whose `.ex` files it compiles in memory, writing nothing and logging none of the compiler's warnings, so a
/// newer Elixir's new warning never reaches the run's log. Then it runs the program. Elixir it can't compile, which a
/// newer Elixir might refuse, is in the log, and it exits with status 3.
pub const BOOTSTRAP: &str = r##"[main | directories] = System.argv()

walk = fn walk, directory ->
  directory
  |> File.ls!()
  |> Enum.sort()
  |> Enum.flat_map(fn name ->
    path = Path.join(directory, name)

    case File.lstat!(path).type do
      :directory -> walk.(walk, path)
      :regular -> if String.ends_with?(name, ".ex"), do: [path], else: []
      _ -> []
    end
  end)
end

files = Enum.flat_map(directories, &walk.(walk, &1))

# The compiler writes its warnings to the standard error device, whatever process compiles: a sink stands in for it.
standard_error = Process.whereis(:standard_error)
{:ok, sink} = StringIO.open("")
Process.unregister(:standard_error)
Process.register(sink, :standard_error)

compiled =
  try do
    Kernel.ParallelCompiler.compile(files, return_diagnostics: true)
  after
    Process.unregister(:standard_error)
    Process.register(standard_error, :standard_error)
  end

case compiled do
  {:ok, _modules, _warnings} ->
    System.argv([])
    Code.eval_file(main)

  {:error, errors, _warnings} ->
    for %{file: file, position: position, message: message} <- errors,
        do: IO.puts(:stderr, "#{file}:#{inspect(position)}: #{message}")

    System.halt(3)
end
"##;

/// An Elixir built-in: what [`run`] runs, and what its extraction must be.
pub struct Program {
    /// The built-in's ID, which names its program, `cmd/<id>/main.exs`.
    pub id: &'static str,
    /// The directories, in `packages/extractors/sdk-elixir`, of the libraries its program uses (`elixir`, `ecto`).
    pub libraries: &'static [&'static str],
    /// The schema of its extraction.
    pub schema: &'static str,
    /// Checks the extraction beyond its envelope.
    pub validate: fn(&Value) -> Result<()>,
}

/// The extraction `program` writes for the revision `cx` examines: its program run with the machine's Elixir, the
/// request on stdin, its warnings reported to `cx` and its failure report read as its failure. It runs in a directory of
/// its own, never the repository's, with the extractor's environment but for the variables that load code into the VM
/// ([`VM_VARIABLES`]). It reads the revision's files from the copy with no links in it the runner gives the built-in
/// (`repository.linkFree`), or from Git objects.
pub fn run(cx: &Context, program: &Program) -> Result<Value> {
    let (main, directories) = located(cx, program)?;
    let scratch = Scratch::temporary("elixir")?;
    let (environment, path) = environment(cx)?;
    let elixir = machine_elixir(cx, program.id, &scratch.0, &environment, path.as_deref())?;
    // The program lists the revision's files as this context does, whoever made the request.
    let listing = scratch.0.join(LISTING);
    std::fs::write(&listing, serde_json::to_vec(cx.repository_files()?)?)?;
    let mut request = cx.request().clone();
    request["repository"]["files"]["file"] = json!(listing.to_string_lossy());
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let bootstrap = scratch.0.join(BOOTSTRAP_FILE);
    std::fs::write(&bootstrap, BOOTSTRAP)?;
    let output = cx
        .tool(elixir.to_string_lossy())
        .arg(bootstrap.to_string_lossy())
        .arg(main.to_string_lossy())
        .args(directories.iter().map(|directory| directory.to_string_lossy().into_owned()))
        .dir(&scratch.0)
        .stdin(serde_json::to_string(&request)?)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(program.id, error))?;
    let mut value: Value =
        serde_json::from_str(&output.stdout).with_context(|| format!("The {} program did not write an extraction", program.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    numbers::read_written(&mut value);
    let value = exported(value, program.schema)?;
    (program.validate)(&value)?;
    Ok(value)
}

/// `program`'s `main.exs` and the directories of Elixir it compiles: the SDK's `lib`, then each library's. An installed
/// distribution keeps them in its helper directory, and a source checkout in `packages/extractors/sdk-elixir`.
fn located(cx: &Context, program: &Program) -> Result<(PathBuf, Vec<PathBuf>)> {
    let extractors = cx.helper(
        EXTRACTORS_ASSET,
        Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("sdk-elixir"),
    )?;
    let main = extractors.join("cmd").join(program.id).join("main.exs");
    let mut directories = vec![extractors.join("lib")];
    directories.extend(program.libraries.iter().map(|library| extractors.join(library).join("lib")));
    let missing = std::iter::once(main.clone())
        .chain(directories.iter().cloned())
        .find(|needed| !needed.exists());
    let Some(missing) = missing else {
        return Ok((main, directories));
    };
    Err(fail(
        "This Projections distribution lacks the Elixir built-ins' programs: install Projections again",
        Some(Diagnostic::new(format!(
            "`{}` runs its Elixir program with the Elixir SDK, which this distribution lacks ({} is missing)",
            program.id,
            missing.display()
        ))),
    ))
}

/// The environment the program runs with, and the `PATH` it was given: the extractor's, with the variables the
/// definition grants, but for those that load or run code in the VM's place ([`VM_VARIABLES`]), and with a `PATH` of
/// only the directories of the programs Elixir runs by name ([`SEARCHED`]).
fn environment(cx: &Context) -> Result<(BTreeMap<String, String>, Option<String>)> {
    let mut environment = cx.environment(&cx.granted()?);
    environment.retain(|name, _| !VM_VARIABLES.iter().any(|variable| name.eq_ignore_ascii_case(variable)));
    // Windows spells it `Path`, as it was received: one `PATH`, which the lookups here read.
    let name = environment.keys().find(|name| name.eq_ignore_ascii_case("PATH")).cloned();
    let path = name.and_then(|name| environment.remove(&name));
    let searched = launcher::search_path(SEARCHED, path.as_deref(), &repositories(cx)).map_err(|error| {
        fail(
            "A program the machine's Elixir runs by name isn't safe to run from PATH: remove what the error names from PATH",
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    })?;
    environment.insert("PATH".into(), searched);
    // Windows tries a program's extensions in the order its child finds them by, the one the lookups here use.
    if cfg!(windows) {
        environment.retain(|name, _| !name.eq_ignore_ascii_case("PATHEXT"));
        environment.insert("PATHEXT".into(), launcher::WINDOWS_EXTENSIONS.join(";"));
    }
    Ok((environment, path))
}

/// The machine's Elixir, at least [`MINIMUM_ELIXIR`] on Erlang/OTP [`MINIMUM_OTP`]: `elixir` on `PATH`, outside the
/// examined repository, that says it is.
fn machine_elixir(cx: &Context, id: &str, directory: &Path, environment: &BTreeMap<String, String>, path: Option<&str>) -> Result<PathBuf> {
    let (major, minor) = MINIMUM_ELIXIR;
    let needed = format!(
        "{id} needs Elixir {major}.{minor} or newer on Erlang/OTP {MINIMUM_OTP} or newer on PATH, which runs its program: install Elixir"
    );
    let missing = |why: String| {
        fail(
            needed.clone(),
            Some(Diagnostic::new(format!(
                "`{id}` runs its program with the machine's Elixir {major}.{minor} or newer, on Erlang/OTP {MINIMUM_OTP} or newer, but {why}; install Elixir (https://elixir-lang.org/install.html) on PATH, outside the repository"
            ))),
        )
    };
    let file = launcher::resolve(ELIXIR, path, &repositories(cx)).map_err(|error| missing(format!("{error:#}")))?;
    let probe = directory.join(PROBE_FILE);
    std::fs::write(&probe, VERSION_PROBE)?;
    let probed = cx
        .tool(file.to_string_lossy())
        .arg(probe.to_string_lossy())
        .dir(directory)
        .env_clear()
        .envs(environment.clone())
        .skip_trust_check()
        .run_reporting();
    match probed.map(|output| version(&output.stdout)) {
        Ok(Some((found, otp))) if found >= MINIMUM_ELIXIR && otp >= MINIMUM_OTP => Ok(file),
        Ok(Some(((found_major, found_minor), otp))) => Err(missing(format!(
            "{ELIXIR} is Elixir {found_major}.{found_minor} on Erlang/OTP {otp}"
        ))),
        Ok(None) => Err(missing(format!("{ELIXIR} didn't say its version"))),
        Err(error) => Err(missing(format!("{ELIXIR} didn't run ({error:#})"))),
    }
}

/// Elixir's major and minor version and Erlang/OTP's major from what [`VERSION_PROBE`] prints (`1.18.4 27`).
fn version(output: &str) -> Option<((u64, u64), u64)> {
    let (elixir, otp) = output.trim().split_once(' ')?;
    let mut parts = elixir.split(['.', '-']);
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    Some(((major, minor), otp.trim().parse().ok()?))
}

/// Why `id`'s program failed: the failure it reported, else that it failed, its error the first one, whose whole text
/// is in the run's log.
fn program_failure(id: &str, error: anyhow::Error) -> anyhow::Error {
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    fail(
        format!("The {id} program failed: the run's log says why"),
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

#[cfg(test)]
mod tests;
