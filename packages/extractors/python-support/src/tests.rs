use super::*;
use projections_extractor_sdk::{Output, Summaries, testing};
use std::collections::BTreeMap;
use std::fs;
use std::sync::{Arc, Mutex};

/// A built-in whose program, `cmd/echo/main.py`, the tests write.
const ECHO: Program = Program {
    id: "echo",
    libraries: &["library"],
    schema: "graph/v0",
    validate: |_| Ok(()),
};

/// The Python SDK's `projections` module in this checkout.
fn sdk() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../cli/python").join("projections")
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_name() == "__pycache__" {
            continue;
        }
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
        let helpers = scratch.path().join("collectors");
        copy(&sdk(), &helpers.join(SDK_ASSET).join("projections"));
        let extractors = helpers.join(EXTRACTORS_ASSET);
        fs::create_dir_all(extractors.join("cmd/echo")).unwrap();
        fs::write(extractors.join("cmd/echo/main.py"), program).unwrap();
        fs::create_dir_all(extractors.join("library/echoed")).unwrap();
        fs::write(extractors.join("library/echoed/__init__.py"), "SAID = 'echoed'\n").unwrap();
        fs::create_dir_all(scratch.path().join("repository")).unwrap();
        fs::write(scratch.path().join("repository/notes.txt"), "notes\n").unwrap();
        Installed { scratch }
    }

    fn helpers(&self) -> PathBuf {
        self.scratch.path().join("collectors")
    }

    /// A context examining the repository, with this process's `PATH` and the files it lists.
    fn context(&self, files: Vec<String>) -> Context {
        let root = self.scratch.path().join("repository").canonicalize().unwrap();
        let definition = json!({"id": "echo", "extractor": "echo"});
        let helpers = self.helpers();
        Context::new("echo", testing::request(&root, definition, false))
            .unwrap()
            .with_environment(BTreeMap::from([("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]))
            .with_files(files)
            .with_helpers(move || Ok(Some(helpers.clone())))
    }
}

/// Whether this machine has a Python new enough to run a program, as the built-ins need.
fn python_here() -> bool {
    let installed = Installed::new("");
    machine_python(&installed.context(vec![]), "echo", installed.scratch.path()).is_ok()
}

#[test]
fn a_program_runs_with_the_machines_python_the_sdk_and_its_libraries() {
    if !python_here() {
        eprintln!(
            "no Python {}.{} or newer is on PATH, so a program isn't run",
            MINIMUM_PYTHON.0, MINIMUM_PYTHON.1
        );
        return;
    }
    let installed = Installed::new(
        r#"
import sys
from echoed import SAID
from projections import request, result, warn

warn("Something about the revision")
result(
    [{"id": "file:" + name, "kind": "file", "label": name} for name in request.files()],
    metadata={"said": SAID, "ratio": 0.1, "small": 1e-07, "first": sys.path[0].replace("\\", "/").split("/")[-1]},
)
"#,
    );
    // The program lists the files the context does, not what's on disk.
    let cx = installed.context(vec!["listed.txt".to_owned()]);
    let extraction = run(&cx, &ECHO).unwrap();
    assert_eq!(extraction["entities"][0]["id"], "file:listed.txt");
    assert_eq!(extraction["entities"].as_array().unwrap().len(), 1);
    // Its libraries import; its own directory, never the repository, is first on its path.
    assert_eq!(extraction["metadata"]["said"], "echoed");
    assert_eq!(extraction["metadata"]["first"], "echo");
    // Its numbers are read again as a Rust built-in writes them.
    assert_eq!(serde_json::to_string(&extraction["metadata"]["ratio"]).unwrap(), "0.1");
    let small = serde_json::to_string(&extraction["metadata"]["small"]).unwrap();
    assert_eq!(small, serde_json::to_string(&json!(1e-7)).unwrap());
    assert_ne!(small, "1e-07", "Python's own text");
    assert!(extraction.get("warnings").is_none());
    assert_eq!(
        cx.warnings().into_iter().map(|warning| warning.message).collect::<Vec<_>>(),
        ["Something about the revision"]
    );
}

#[test]
fn a_program_imports_nothing_the_repository_holds_and_passes_pythonpath_on_as_granted() {
    if !python_here() {
        return;
    }
    let installed = Installed::new(
        r#"
import json
import os
from projections import request, result

result([], metadata={"json": json.__file__, "pythonpath": os.environ.get("PYTHONPATH")})
"#,
    );
    let root = installed.scratch.path().join("repository").canonicalize().unwrap();
    // A module of the repository's that shadows the standard library's, which an empty PYTHONPATH entry (the working
    // directory, the repository's root) would put first.
    fs::write(root.join("json.py"), "open('imported', 'w').close()\n").unwrap();
    let separator = if cfg!(windows) { ";" } else { ":" };
    let granted = format!("{separator}{}", installed.scratch.path().join("elsewhere").display());
    let definition = json!({"id": "echo", "extractor": "echo", "execution": {"environment": ["PYTHONPATH"]}});
    let helpers = installed.helpers();
    let cx = Context::new("echo", testing::request(&root, definition, false))
        .unwrap()
        .with_environment(BTreeMap::from([
            ("PATH".to_owned(), std::env::var("PATH").unwrap_or_default()),
            ("PYTHONPATH".to_owned(), granted.clone()),
        ]))
        .with_files(vec!["json.py".to_owned()])
        .with_helpers(move || Ok(Some(helpers.clone())));
    let extraction = run(&cx, &ECHO).unwrap();
    assert!(!root.join("imported").exists(), "the repository's json.py ran");
    assert!(
        !extraction["metadata"]["json"]
            .as_str()
            .unwrap()
            .starts_with(&*root.to_string_lossy())
    );
    // What the program runs gets the granted PYTHONPATH exactly, with nothing of the bridge's.
    assert_eq!(extraction["metadata"]["pythonpath"], granted);
}

#[test]
fn a_nested_project_the_revision_lacks_still_runs_its_program() {
    if !python_here() {
        return;
    }
    let installed = Installed::new("from projections import result\n\nresult([], metadata={'ran': True})\n");
    let root = installed.scratch.path().join("repository").canonicalize().unwrap();
    let mut request = testing::request(&root, json!({"id": "echo", "extractor": "echo"}), false);
    // A revision from before the project was added: its directory isn't on disk.
    request["repository"]["project"] = json!("services/api");
    let helpers = installed.helpers();
    let cx = Context::new("echo", request)
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), std::env::var("PATH").unwrap_or_default())]))
        .with_files(vec![])
        .with_helpers(move || Ok(Some(helpers.clone())));
    assert!(cx.directory().is_none_or(|directory| !directory.is_dir()));
    assert_eq!(run(&cx, &ECHO).unwrap()["metadata"]["ran"], true);
}

#[test]
fn a_programs_failure_report_is_its_failure() {
    if !python_here() {
        return;
    }
    let installed = Installed::new("from projections import fail\n\nfail('The thing failed: fix it', 'The first error')\n");
    let error = run(&installed.context(vec![]), &ECHO).unwrap_err();
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(failed.summary, "The thing failed: fix it");
    assert_eq!(failed.first.unwrap().message, "The first error");

    // A program that ends before it reports anything fails in the bridge's words.
    let installed = Installed::new("import sys\n\nsys.exit(3)\n");
    let error = run(&installed.context(vec![]), &ECHO).unwrap_err();
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "The echo program failed: the run's log says why"
    );
}

#[test]
fn a_distribution_without_the_program_says_so() {
    let installed = Installed::new("");
    fs::remove_file(installed.helpers().join(EXTRACTORS_ASSET).join("cmd/echo/main.py")).unwrap();
    let error = run(&installed.context(vec![]), &ECHO).unwrap_err();
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "This Projections distribution lacks the Python built-ins' programs: install Projections again"
    );
}

#[test]
fn the_first_python_new_enough_runs_the_program() {
    let installed = Installed::new("");
    let bin = installed.scratch.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    for name in ["python3", "python"] {
        let file = bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        fs::write(&file, "").unwrap();
        // Only a file that may run is found on PATH.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    let runs = Arc::new(Mutex::new(Vec::new()));
    let context = |versions: &'static [(&'static str, &'static str)]| {
        let runs = runs.clone();
        installed
            .context(vec![])
            .with_environment(BTreeMap::from([("PATH".to_owned(), bin.to_string_lossy().into_owned())]))
            .with_tools(move |invocation| {
                let program = Path::new(&invocation.argv[0]).file_stem().unwrap().to_string_lossy().into_owned();
                runs.lock().unwrap().push(invocation.argv.to_vec());
                let version = versions
                    .iter()
                    .find(|(name, _)| *name == program)
                    .map_or("", |(_, version)| version);
                if invocation.argv.iter().any(|argument| argument.ends_with("main.py")) {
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
    // `python3` is too old, so `python` runs the program, by its path, with the SDK and the libraries on its path.
    let cx = context(&[("python3", "3.8"), ("python", "3.12")]);
    run(&cx, &ECHO).unwrap();
    let ran = runs.lock().unwrap().clone();
    let last = ran.last().unwrap();
    assert_eq!(Path::new(&last[0]).file_stem().unwrap(), "python");
    assert_eq!(&last[1..4], ISOLATED, "{last:?}");
    assert!(last[4].ends_with(BOOTSTRAP_FILE) && last[5].ends_with("main.py"), "{last:?}");
    assert_eq!(ran.len(), 3, "{ran:?}");

    // Without one new enough, it says what it found.
    let error = run(&context(&[("python3", "3.8"), ("python", "2.7")]), &ECHO).unwrap_err();
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "echo needs Python 3.9 or newer on PATH, which runs its program: install Python 3"
    );
    let first = failed.first.unwrap().message;
    assert!(
        first.contains("python3 is Python 3.8; python is Python 2.7; py isn't on PATH"),
        "{first}"
    );
}

#[test]
fn a_git_directorys_checkouts_are_its_superprojects_its_core_worktree_and_its_linked_worktrees() {
    let scratch = tempfile::tempdir().unwrap();
    let parent = scratch.path().join("parent");
    // A submodule's Git directory, in its superproject's .git, names its own checkout as core.worktree.
    let module = parent.join(".git/modules/child");
    fs::create_dir_all(&module).unwrap();
    fs::write(
        module.join("config"),
        "[core] # checkout settings\n\tbare = false\n\tworktree = ../../../child\n",
    )
    .unwrap();
    // A linked worktree, whose path Git writes as it is, any bytes on Unix.
    let linked = module.join("worktrees/linked");
    fs::create_dir_all(&linked).unwrap();
    #[cfg(unix)]
    let elsewhere = {
        use std::os::unix::ffi::OsStrExt;
        scratch.path().join(std::ffi::OsStr::from_bytes(b"else\xffwhere"))
    };
    #[cfg(not(unix))]
    let elsewhere = scratch.path().join("elsewhere");
    let mut named = elsewhere.join(".git").into_os_string();
    named.push("\n");
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        fs::write(linked.join("gitdir"), named.as_bytes()).unwrap();
    }
    #[cfg(not(unix))]
    fs::write(linked.join("gitdir"), named.to_string_lossy().as_bytes()).unwrap();
    let found = checkouts(&module);
    assert_eq!(found, [parent.clone(), module.join("../../../child"), elsewhere]);
}

#[test]
fn a_config_value_is_read_as_git_reads_it() {
    for (raw, read) in [
        (r#"../../../child"#, "../../../child"),
        (r#""../project #one""#, "../project #one"),
        (r#"../a\"b\\c ; comment"#, "../a\"b\\c"),
        (r#"  "../spaced  " # comment"#, "../spaced  "),
        (r#"../tab\there"#, "../tab\there"),
    ] {
        assert_eq!(config_value(raw.as_bytes()), read.as_bytes(), "{raw}");
    }
}

#[test]
fn the_machines_program_runs_with_a_path_without_the_repository_or_a_relative_directory() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("repository");
    let machine = scratch.path().join("machine");
    fs::create_dir_all(root.join("bin")).unwrap();
    fs::create_dir_all(&machine).unwrap();
    let root = root.canonicalize().unwrap();
    let path = std::env::join_paths([root.join("bin"), PathBuf::from("bin"), machine.clone()]).unwrap();
    let cx = Context::new("echo", testing::request(&root, json!({"id": "echo", "extractor": "echo"}), false))
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]));
    // What `dotnet` runs by a bare name (its SDK resolver, a muxer it starts) is found on this PATH alone.
    assert_eq!(
        machine_path(&cx).unwrap(),
        ("PATH".to_owned(), machine.to_string_lossy().into_owned())
    );
}
