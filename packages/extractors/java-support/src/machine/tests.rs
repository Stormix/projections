use super::*;
use projections_extractor_sdk::{Output, Summaries, testing};
use std::fs;
use std::sync::{Arc, Mutex};

/// A program to run, as a Java built-in names its own.
const TEST_PROGRAM: Program = Program {
    id: "jpa-schema",
    jar: "projections-jpa-schema.jar",
    schema: "database/v0",
};

/// A new directory for one test, canonical, in the system's temporary directory: outside this checkout, whose own
/// working trees the bridge treats as the repository's.
fn scratch() -> PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let directory = std::env::temp_dir().join("projections-java-support-tests").join(format!(
        "{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
    ));
    fs::create_dir_all(&directory).unwrap();
    projections_extractor_sdk::canonical(&directory).unwrap()
}

/// A script at `file` that may run.
fn executable(file: &Path) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, "#!/bin/sh\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

/// An untrusted run over `root` whose installed helpers (`helpers`) hold the program's jar, with `environment`.
fn context(root: &Path, helpers: &Path, environment: BTreeMap<String, String>) -> Context {
    let definition = json!({"id": "schema", "extractor": TEST_PROGRAM.id});
    let installed = helpers.to_path_buf();
    testing::context(root, definition)
        .with_files(projections_extractor_sdk::repository_files(root).unwrap())
        .with_environment(environment)
        .with_helpers(move || Ok(Some(installed.clone())))
}

/// A helper directory holding the program's jar.
fn helpers() -> PathBuf {
    let helpers = scratch();
    fs::create_dir_all(helpers.join(crate::INSTALLED_PROGRAMS)).unwrap();
    fs::write(helpers.join(crate::INSTALLED_PROGRAMS).join(TEST_PROGRAM.jar), b"jar").unwrap();
    helpers
}

/// A tool the bridge ran: its argv, its directory, its environment and the request it read.
type Call = (Vec<String>, PathBuf, BTreeMap<String, String>, Value);

/// The program runs untrusted with the machine's Java, the first on PATH outside the repository, in a directory of its
/// own, with none of the user's Java options and a PATH without the repository's directories, so the `git` the Java SDK
/// reads Git objects with isn't the repository's either: it gets the request on stdin, with the revision's files listed,
/// and its extraction is the built-in's.
#[cfg(unix)]
#[test]
fn the_program_runs_untrusted_with_the_machines_java() {
    let root = scratch();
    fs::write(root.join("Order.java"), "class Order {}\n").unwrap();
    let tools = scratch();
    executable(&tools.join("java"));
    executable(&root.join("bin/java"));
    // A directory outside the repository whose `git` links into it is the repository's too.
    executable(&root.join("bin/git"));
    let links = scratch();
    std::os::unix::fs::symlink(root.join("bin/git"), links.join("git")).unwrap();
    let path = std::env::join_paths([root.join("bin"), PathBuf::from("relative"), links.clone(), tools.clone()]).unwrap();
    let environment = BTreeMap::from([
        ("PATH".to_owned(), path.to_string_lossy().into_owned()),
        ("JAVA_TOOL_OPTIONS".to_owned(), "-javaagent:agent.jar".to_owned()),
        ("CLASSPATH".to_owned(), "/elsewhere".to_owned()),
        ("HOME".to_owned(), "/home/dev".to_owned()),
    ]);
    let extraction = json!({"protocolVersion": 0, "schema": "database/v0", "entities": [], "relationships": [],
        "metadata": {"framework": "jpa"}});
    let returned = extraction.to_string();
    let calls: Arc<Mutex<Vec<Call>>> = Arc::default();
    let recorded = calls.clone();
    let helpers = helpers();
    let cx = context(&root, &helpers, environment).with_tools(move |call| {
        let request = serde_json::from_str(call.stdin.unwrap()).unwrap();
        recorded
            .lock()
            .unwrap()
            .push((call.argv.to_vec(), call.cwd.to_path_buf(), call.environment.clone(), request));
        Ok(Output {
            stdout: returned.clone(),
            stderr: String::new(),
        })
    });
    assert!(!cx.trusted());
    assert_eq!(run_machine_program(&cx, &TEST_PROGRAM).unwrap()["metadata"], extraction["metadata"]);
    let calls = calls.lock().unwrap();
    let (argv, cwd, environment, request) = &calls[0];
    let jar = helpers.join(crate::INSTALLED_PROGRAMS).join(TEST_PROGRAM.jar);
    assert_eq!(argv[0], tools.join("java").to_string_lossy());
    assert!(argv[1].starts_with("-Djava.io.tmpdir="), "{argv:?}");
    assert_eq!(argv[2..], ["-jar".to_owned(), jar.to_string_lossy().into_owned()]);
    assert!(!cwd.starts_with(&root), "{}", cwd.display());
    assert_eq!(environment["PATH"], tools.to_string_lossy());
    for name in ["JAVA_TOOL_OPTIONS", "CLASSPATH", "HOME"] {
        assert!(!environment.contains_key(name), "{name}");
    }
    assert!(request.get("result").is_none());
    assert!(request["repository"]["files"]["file"].as_str().unwrap().ends_with(LISTING));
    drop(calls);
    for directory in [root, tools, helpers, links] {
        fs::remove_dir_all(directory).unwrap();
    }
}

/// An in-place checkout's request names no Git directory, but its `.git` leads to one: a `java` in another working
/// tree of it never runs.
#[test]
fn a_java_in_another_working_tree_of_an_in_place_checkout_never_runs() {
    let base = scratch();
    let store = base.join("store.git");
    fs::create_dir_all(store.join("worktrees/linked")).unwrap();
    fs::write(store.join("worktrees/linked/commondir"), "../..\n").unwrap();
    for (tree, gitdir) in [("checkout", store.clone()), ("linked", store.join("worktrees/linked"))] {
        fs::create_dir_all(base.join(tree)).unwrap();
        fs::write(base.join(tree).join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
    }
    for directory in ["linked/bin", "elsewhere"] {
        executable(&base.join(directory).join("java"));
    }
    let path = std::env::join_paths([base.join("linked/bin"), base.join("elsewhere")]).unwrap();
    let environment = BTreeMap::from([("PATH".to_owned(), path.to_string_lossy().into_owned())]);
    let helpers = helpers();
    let ran: Arc<Mutex<Vec<String>>> = Arc::default();
    let recorded = ran.clone();
    let definition = json!({"id": "schema", "extractor": TEST_PROGRAM.id});
    let installed = helpers.clone();
    let cx = testing::context(&base.join("checkout"), definition)
        .with_files(Vec::new())
        .with_environment(environment)
        .with_helpers(move || Ok(Some(installed.clone())))
        .with_tools(move |call| {
            recorded.lock().unwrap().push(call.argv[0].clone());
            Ok(Output {
                stdout: json!({"protocolVersion": 0, "schema": "database/v0", "entities": [], "relationships": []}).to_string(),
                stderr: String::new(),
            })
        });
    run_machine_program(&cx, &TEST_PROGRAM).unwrap();
    assert_eq!(*ran.lock().unwrap(), [base.join("elsewhere/java").to_string_lossy().into_owned()]);
    for directory in [base, helpers] {
        fs::remove_dir_all(directory).unwrap();
    }
}

/// Without Java on PATH outside the repository, it fails saying to install one, and runs nothing the repository holds.
#[cfg(unix)]
#[test]
fn without_the_machines_java_it_fails_and_never_runs_the_repositorys() {
    let root = scratch();
    executable(&root.join("bin/java"));
    let environment = BTreeMap::from([("PATH".to_owned(), root.join("bin").to_string_lossy().into_owned())]);
    let helpers = helpers();
    let cx = context(&root, &helpers, environment).with_tools(|_| unreachable!("no Java runs"));
    let failed = Failed::summarized(&run_machine_program(&cx, &TEST_PROGRAM).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "jpa-schema needs Java 17 or newer on PATH, which runs its program: install a JDK or JRE 17 or newer"
    );
    assert!(failed.first.unwrap().message.contains("only inside the repository"));
    for directory in [root, helpers] {
        fs::remove_dir_all(directory).unwrap();
    }
}

/// A `java` older than the program's Java 17, or macOS's launcher with no Java installed, is the requirement it is.
#[cfg(unix)]
#[test]
fn an_old_or_absent_java_is_the_requirement() {
    for (stderr, reason) in [
        (
            "Exception in thread \"main\" java.lang.UnsupportedClassVersionError: Main has been compiled by a more recent version",
            "is older than Java 17",
        ),
        (
            "The operation couldn't be completed. Unable to locate a Java Runtime.",
            "could not run",
        ),
    ] {
        let (root, tools, helpers) = (scratch(), scratch(), helpers());
        executable(&tools.join("java"));
        let environment = BTreeMap::from([("PATH".to_owned(), tools.to_string_lossy().into_owned())]);
        let cx = context(&root, &helpers, environment).with_tools(move |_| {
            Err(Failure {
                message: "java exited with status 1".to_owned(),
                stdout: Vec::new(),
                stderr: stderr.as_bytes().to_vec(),
            }
            .into())
        });
        let failed = Failed::summarized(&run_machine_program(&cx, &TEST_PROGRAM).unwrap_err(), Summaries::Sdk);
        assert!(
            failed.summary.starts_with("jpa-schema needs Java 17 or newer on PATH"),
            "{}",
            failed.summary
        );
        assert!(failed.first.unwrap().message.contains(reason), "{reason}");
        for directory in [root, tools, helpers] {
            fs::remove_dir_all(directory).unwrap();
        }
    }
}

/// A `java` in a working tree of the repository's Git directory, or linking into one, is the repository's.
#[cfg(unix)]
#[test]
fn a_java_in_a_working_tree_or_linking_into_one_is_the_repositorys() {
    let base = scratch();
    let store = base.join("store.git");
    fs::create_dir_all(store.join("worktrees/linked")).unwrap();
    fs::write(store.join("worktrees/linked/commondir"), "../..\n").unwrap();
    for (tree, gitdir) in [("checkout", store.clone()), ("linked", store.join("worktrees/linked"))] {
        fs::create_dir_all(base.join(tree)).unwrap();
        fs::write(base.join(tree).join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
    }
    for directory in ["checkout/bin", "linked/bin", "elsewhere"] {
        executable(&base.join(directory).join("java"));
    }
    let repository = Repository {
        directories: vec![],
        common: Some(store.canonicalize().unwrap()),
    };
    assert!(inside(&base.join("linked/bin"), &repository));
    let path = std::env::join_paths([base.join("checkout/bin"), base.join("linked/bin"), base.join("elsewhere")]).unwrap();
    assert_eq!(resolve("java", path.to_str(), &repository).unwrap(), base.join("elsewhere/java"));
    let links = base.join("links");
    fs::create_dir_all(&links).unwrap();
    std::os::unix::fs::symlink(base.join("checkout/bin/java"), links.join("java")).unwrap();
    let linked = std::env::join_paths([links]).unwrap();
    assert!(resolve("java", linked.to_str(), &repository).is_err());
    fs::remove_dir_all(base).unwrap();
}
