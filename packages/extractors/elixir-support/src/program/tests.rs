use super::*;
use projections_extractor_sdk::{Output, Summaries, testing};
use std::fs;
use std::sync::{Arc, Mutex};

/// A built-in whose program, `cmd/echo/main.exs`, the tests write, using the library `library`.
const ECHO: Program = Program {
    id: "echo",
    libraries: &["library"],
    schema: "graph/v0",
    validate: |_| Ok(()),
};

/// The Elixir SDK's `lib` in this checkout.
fn sdk() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-elixir/lib")
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

/// An installed distribution's helper directory, with the SDK and `program` as the echo built-in's program, and a
/// repository with one file beside it.
struct Installed {
    scratch: tempfile::TempDir,
}

impl Installed {
    fn new(program: &str) -> Self {
        let scratch = tempfile::tempdir().unwrap();
        let extractors = scratch.path().join("collectors").join(EXTRACTORS_ASSET);
        copy(&sdk(), &extractors.join("lib"));
        fs::create_dir_all(extractors.join("cmd/echo")).unwrap();
        fs::write(extractors.join("cmd/echo/main.exs"), program).unwrap();
        fs::create_dir_all(extractors.join("library/lib")).unwrap();
        fs::write(
            extractors.join("library/lib/echoed.ex"),
            "defmodule Echoed do\n  def said, do: \"echoed\"\n  def unused(x), do: 1\nend\n",
        )
        .unwrap();
        fs::create_dir_all(scratch.path().join("repository")).unwrap();
        fs::write(scratch.path().join("repository/notes.txt"), "notes\n").unwrap();
        Installed { scratch }
    }

    fn helpers(&self) -> PathBuf {
        self.scratch.path().join("collectors")
    }

    fn root(&self) -> PathBuf {
        self.scratch.path().join("repository").canonicalize().unwrap()
    }

    /// A context examining the repository, read from itself as the runner's copy with no links in it, with this
    /// process's `PATH`, `environment` beside it, granted by the definition, and the files it lists.
    fn context(&self, files: Vec<String>, environment: &[(&str, &str)]) -> Context {
        let root = self.root();
        let granted: Vec<&str> = environment.iter().map(|(name, _)| *name).collect();
        let definition = json!({"id": "echo", "extractor": "echo", "execution": {"environment": granted}});
        let mut request = testing::request(&root, definition, false);
        request["repository"]["linkFree"] = json!({"root": root});
        let helpers = self.helpers();
        let mut variables = BTreeMap::from([("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]);
        variables.extend(environment.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())));
        Context::new("echo", request)
            .unwrap()
            .with_environment(variables)
            .with_files(files)
            .with_helpers(move || Ok(Some(helpers.clone())))
    }
}

/// Whether this machine has an Elixir new enough to run a program, as the built-ins need.
fn elixir_here() -> bool {
    let installed = Installed::new("");
    let cx = installed.context(vec![], &[]);
    let (environment, path) = environment(&cx).unwrap();
    let here = machine_elixir(&cx, "echo", installed.scratch.path(), &environment, path.as_deref()).is_ok();
    if !here {
        eprintln!(
            "no Elixir {}.{} or newer is on PATH, so a program isn't run",
            MINIMUM_ELIXIR.0, MINIMUM_ELIXIR.1
        );
    }
    here
}

#[test]
fn a_program_runs_with_the_machines_elixir_the_sdk_and_its_libraries() {
    if !elixir_here() {
        return;
    }
    let installed = Installed::new(
        r#"Projections.Extractor.run(fn request ->
  Projections.Request.warn(request, "Something about the revision")
  IO.puts(:stderr, "logged")

  %{
    entities: for(name <- Projections.Request.files(request), do: %{id: "file:" <> name, kind: "file", label: name}),
    metadata: %{
      said: Echoed.said(),
      notes: Projections.Request.read_text!(request, "notes.txt"),
      ratio: 0.1,
      directory: File.cwd!() |> Path.basename(),
      erl_libs: System.get_env("ERL_LIBS"),
      erl_rootdir: System.get_env("ERL_ROOTDIR"),
      path: System.get_env("PATH")
    }
  }
end)
"#,
    );
    // The program lists the files the context does, and reads them from the copy.
    let cx = installed.context(
        vec!["notes.txt".to_owned()],
        &[("ERL_LIBS", "/nowhere"), ("ERL_ROOTDIR", "/nowhere")],
    );
    let extraction = run(&cx, &ECHO).unwrap();
    assert_eq!(extraction["entities"][0]["id"], "file:notes.txt");
    assert_eq!(extraction["metadata"]["notes"], "notes\n");
    // Its library compiles, with no warning (an unused variable) in the run's log, and runs in its own directory.
    assert_eq!(extraction["metadata"]["said"], "echoed");
    assert_ne!(extraction["metadata"]["directory"], "repository");
    assert_eq!(serde_json::to_string(&extraction["metadata"]["ratio"]).unwrap(), "0.1");
    // What would load code into the VM before the program isn't given to it.
    assert_eq!(extraction["metadata"]["erl_libs"], Value::Null);
    assert_eq!(extraction["metadata"]["erl_rootdir"], Value::Null);
    // Its PATH holds only the directories of the programs Elixir runs by name, found outside the repository, after the
    // ones of its own Erlang that `erl` puts first.
    let path = std::env::var("PATH").unwrap_or_default();
    let searched = launcher::search_path(SEARCHED, Some(&path), &[installed.root()]).unwrap();
    let given = extraction["metadata"]["path"].as_str().unwrap();
    assert!(given.ends_with(&searched) && given != path, "{given}");
    assert!(extraction.get("warnings").is_none());
    assert_eq!(
        cx.warnings().into_iter().map(|warning| warning.message).collect::<Vec<_>>(),
        ["Something about the revision"]
    );
    let diagnostics = cx.diagnostics();
    assert!(diagnostics.contains("logged\n") && !diagnostics.contains("unused"), "{diagnostics}");
}

#[test]
fn a_programs_failure_report_is_its_failure() {
    if !elixir_here() {
        return;
    }
    let installed = Installed::new(
        "Projections.Extractor.run(fn _ -> Projections.Extractor.fail(\"The thing failed: fix it\", \"The first error\") end)\n",
    );
    let error = run(&installed.context(vec![], &[]), &ECHO).unwrap_err();
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(failed.summary, "The thing failed: fix it");
    assert_eq!(failed.first.unwrap().message, "The first error");

    // A program that ends before it reports anything fails in the bridge's words.
    let installed = Installed::new("System.halt(3)\n");
    let error = run(&installed.context(vec![], &[]), &ECHO).unwrap_err();
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "The echo program failed: the run's log says why"
    );
}

#[test]
fn a_distribution_without_the_program_says_so() {
    let installed = Installed::new("");
    fs::remove_file(installed.helpers().join(EXTRACTORS_ASSET).join("cmd/echo/main.exs")).unwrap();
    let error = run(&installed.context(vec![], &[]), &ECHO).unwrap_err();
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "This Projections distribution lacks the Elixir built-ins' programs: install Projections again"
    );
}

#[test]
fn an_elixir_too_old_says_what_it_found() {
    let installed = Installed::new("");
    let bin = installed.scratch.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let file = bin.join(if cfg!(windows) { "elixir.bat" } else { "elixir" });
    fs::write(&file, "").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let runs = Arc::new(Mutex::new(Vec::new()));
    let context = |version: &'static str| {
        let runs = runs.clone();
        installed
            .context(vec![], &[])
            .with_environment(BTreeMap::from([("PATH".to_owned(), bin.to_string_lossy().into_owned())]))
            .with_tools(move |invocation| {
                runs.lock().unwrap().push(invocation.argv.to_vec());
                if invocation.argv.iter().any(|argument| argument.ends_with("main.exs")) {
                    return Ok(Output {
                        stdout: r#"{"protocolVersion":0,"schema":"graph/v0","entities":[],"relationships":[]}"#.to_owned(),
                        stderr: String::new(),
                    });
                }
                Ok(Output {
                    stdout: format!("{version}\n"),
                    stderr: String::new(),
                })
            })
    };
    // Elixir 1.16 on OTP 25 runs the program, by its path, the bootstrap first and the SDK's and library's Elixir after.
    run(&context("1.16.3 25"), &ECHO).unwrap();
    let ran = runs.lock().unwrap().clone();
    let last = ran.last().unwrap();
    assert_eq!(Path::new(&last[0]), file);
    assert!(last[1].ends_with(BOOTSTRAP_FILE) && last[2].ends_with("main.exs"), "{last:?}");
    assert!(last[3].ends_with("lib") && last[4].ends_with("lib"), "{last:?}");

    for (version, found) in [
        ("1.15.7 26", "elixir is Elixir 1.15 on Erlang/OTP 26"),
        ("1.16.0-rc.1 24", "elixir is Elixir 1.16 on Erlang/OTP 24"),
        ("", "elixir didn't say its version"),
    ] {
        let error = run(&context(version), &ECHO).unwrap_err();
        let failed = Failed::summarized(&error, Summaries::Sdk);
        assert_eq!(
            failed.summary,
            "echo needs Elixir 1.16 or newer on Erlang/OTP 25 or newer on PATH, which runs its program: install Elixir"
        );
        let first = failed.first.unwrap().message;
        assert!(first.contains(found), "{first}");
    }
}
