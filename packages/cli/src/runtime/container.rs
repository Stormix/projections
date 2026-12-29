//! Extractors in a container: a disposable container per run, created from a
//! local image with no network, a read-only root and the revision mounted
//! read-only, attached for the request, then removed.

use std::{collections::BTreeMap, path::Path};

use anyhow::{Context, Result, anyhow, ensure};
use serde_json::{Value, json};

use super::{ProcessFailure, ProcessOutput, Runner};

pub(super) struct ContainerRun<'a> {
    pub(super) argv: &'a [String],
    pub(super) root: &'a Path,
    pub(super) program: &'a Path,
    /// The definition's project, relative to both revisions' roots: the working directory.
    pub(super) project: &'a str,
    pub(super) request: &'a Value,
    pub(super) timeout: u64,
    pub(super) environment: &'a BTreeMap<String, String>,
    pub(super) selected: &'a [String],
    /// The `projections` Python module's directory, mounted read-only at
    /// [`crate::python::CONTAINER_DIRECTORY`].
    pub(super) python: Option<&'a Path>,
    /// The Node extractor module's directory, mounted read-only at
    /// [`crate::node::CONTAINER_DIRECTORY`] and preloaded into a bare `node`.
    pub(super) node: Option<&'a Path>,
    /// The Java extractor SDK's jar, mounted read-only at [`crate::java::CONTAINER_JAR`] and put on a bare `java`'s
    /// class path.
    pub(super) java: Option<&'a Path>,
    /// What the extractor may write: stdout to the definition's limit, and
    /// stderr to its log.
    pub(super) bounds: super::process::Bounds<'a>,
}

impl Runner {
    pub(super) fn run_container(&self, engine: &str, image: &str, run: ContainerRun<'_>) -> Result<ProcessOutput> {
        let ContainerRun { root, request, .. } = run;
        ensure!(request["capabilities"]["network"] != true, "Container enforces network=none");
        let paths = paths(&run)?;
        let name = format!("projections-{}", uuid::Uuid::new_v4());
        let acquisition = Runner::new(root.to_owned(), false);
        let host_environment = self.environment(&[])?;
        let path = host_environment
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
            .map(|(_, path)| std::ffi::OsStr::new(path));
        let engine = &engine_program(engine, path, &[&self.repo, root], cfg!(windows))?;
        // A bare `java` given the SDK keeps the class path the image sets, which a class path option would replace.
        let image_environment = run
            .java
            .map(|_| image_environment(&acquisition, engine, image, root, &host_environment))
            .unwrap_or_default();
        let create = create_argv(engine, image, &name, &run, paths, &image_environment)?;
        let created = acquisition.run_argv(&create, root, None, 30_000, &host_environment);
        if created.as_ref().err().is_some_and(|error| {
            error
                .downcast_ref::<super::StartFailure>()
                .is_some_and(|failure| failure.error.kind() == std::io::ErrorKind::NotFound)
        }) {
            return created;
        }
        let outcome = created.and_then(|created| self.attach(engine, &name, &run, &created, &host_environment));
        remove(&acquisition, engine, name, root, &host_environment, &outcome)?;
        if let Some(result) = run.bounds.result {
            result.clear_mapped(&acquisition, engine, root, &host_environment);
        }
        outcome
    }

    /// Starts the created container attached, writing it the request as the
    /// container sees its paths.
    fn attach(
        &self,
        engine: &str,
        name: &str,
        run: &ContainerRun<'_>,
        created: &ProcessOutput,
        host_environment: &BTreeMap<String, String>,
    ) -> Result<ProcessOutput> {
        ensure!(
            regex::Regex::new(r"^[a-f0-9]{12,64}$")?.is_match(created.stdout.trim()),
            "Invalid container identity"
        );
        self.check_cancelled()?;
        let mut request = run.request.clone();
        request["repository"]["root"] = json!("/repository");
        if request["generations"]["file"].is_string() {
            request["generations"]["file"] = json!("/generations.jsonl");
        }
        if request["repository"]["files"]["file"].is_string() {
            request["repository"]["files"]["file"] = json!("/files.json");
        }
        if request["repository"]["linkFree"]["root"].is_string() {
            request["repository"]["linkFree"]["root"] = json!("/link-free");
        }
        if let Some(result) = run.bounds.result {
            request["result"] = result.in_container();
        }
        // The working checkout is not mounted into the container.
        request["repository"]
            .as_object_mut()
            .expect("request repository")
            .remove("checkout");
        // The engine is the runner's own program, found as without trust whatever the run's trust, so a repository
        // can't put its own `docker` on PATH and run on the host instead of in the container.
        let bounds = super::process::Bounds { own: true, ..run.bounds };
        self.run_bounded(
            &[
                engine.into(),
                "start".into(),
                "--attach".into(),
                "--interactive".into(),
                name.to_owned(),
            ],
            run.root,
            Some(&serde_json::to_string(&request)?),
            run.timeout,
            host_environment,
            &bounds,
        )
    }
}

/// The revision's and the definition revision's paths, which bind mounts name.
fn paths<'a>(run: &ContainerRun<'a>) -> Result<(&'a str, &'a str)> {
    let root_text = run.root.to_str().context("NonUTF8 revision path")?;
    let program_text = run.program.to_str().context("NonUTF8 definition revision path")?;
    ensure!(
        !root_text.contains(',') && !program_text.contains(','),
        "Container revision paths must not contain a comma"
    );
    Ok((root_text, program_text))
}

/// The `create` command line: the sandbox, the mounts, the environment, the
/// image and the extractor's argv.
fn create_argv(
    engine: &str,
    image: &str,
    name: &str,
    run: &ContainerRun<'_>,
    (root_text, program_text): (&str, &str),
    image_environment: &[String],
) -> Result<Vec<String>> {
    let ContainerRun {
        argv,
        root,
        program,
        project,
        request,
        environment,
        selected,
        python,
        node,
        java,
        ..
    } = *run;
    #[cfg(unix)]
    let user = format!("{}:{}", unsafe { libc::getuid() }, unsafe { libc::getgid() });
    #[cfg(not(unix))]
    let user = "65534:65534".to_owned();
    let mut create = vec![
        engine.to_owned(),
        "create".into(),
        "--interactive".into(),
        "--name".into(),
        name.to_owned(),
        "--pull".into(),
        "never".into(),
        "--network".into(),
        "none".into(),
        "--read-only".into(),
        "--cap-drop".into(),
        "ALL".into(),
        "--security-opt".into(),
        "no-new-privileges".into(),
        "--pids-limit".into(),
        "128".into(),
        "--memory".into(),
        "512m".into(),
        "--cpus".into(),
        "1".into(),
        "--user".into(),
        user,
        "--mount".into(),
        format!("type=bind,src={root_text},dst=/repository,readonly"),
        "--tmpfs".into(),
        "/tmp:rw,noexec,nosuid,size=64m,mode=1777".into(),
    ];
    // The directory the extractor publishes its result to, the only one it may write outside /tmp. The kernel bounds
    // each file it writes there; the runner's watch, what they hold together ([`super::result_file::Watch`]).
    if let Some(result) = run.bounds.result {
        let source = super::result_file::mount_source(result.directory())?;
        create.extend([
            "--mount".into(),
            format!("type=bind,src={source},dst={}", super::result_file::CONTAINER_DIRECTORY),
            "--ulimit".into(),
            format!("fsize={}", result.container_file_bytes()),
        ]);
    }
    // The generation store's snapshot, read-only at a fixed path.
    if let Some(snapshot) = request["generations"]["file"].as_str() {
        ensure!(!snapshot.contains(','), "The generation snapshot path must not contain a comma");
        create.extend([
            "--mount".into(),
            format!("type=bind,src={snapshot},dst=/generations.jsonl,readonly"),
        ]);
    }
    // The revision's own files, listed before anything ran, read-only at a fixed path.
    if let Some(files) = request["repository"]["files"]["file"].as_str() {
        ensure!(!files.contains(','), "The revision's file list path must not contain a comma");
        create.extend(["--mount".into(), format!("type=bind,src={files},dst=/files.json,readonly")]);
    }
    // The copy of its files with no links in it, when the definition declares one, read-only at a fixed path.
    if let Some(link_free) = request["repository"]["linkFree"]["root"].as_str() {
        ensure!(!link_free.contains(','), "The link-free copy's path must not contain a comma");
        create.extend(["--mount".into(), format!("type=bind,src={link_free},dst=/link-free,readonly")]);
    }
    // The definition's revision supplies the extractor program when it
    // differs from the examined revision.
    let within = |mount: &str| {
        if project.is_empty() {
            mount.to_owned()
        } else {
            format!("{mount}/{project}")
        }
    };
    if program == root {
        create.extend(["--workdir".into(), within("/repository")]);
    } else {
        create.extend([
            "--mount".into(),
            format!("type=bind,src={program_text},dst=/definition,readonly"),
            "--workdir".into(),
            within("/definition"),
        ]);
    }
    let mut container_environment = container_environment(environment, selected);
    // The `projections` Python module, read-only, first on the container's PYTHONPATH.
    if let Some(directory) = python.and_then(Path::to_str).filter(|directory| !directory.contains(',')) {
        create.extend([
            "--mount".into(),
            format!("type=bind,src={directory},dst={},readonly", crate::python::CONTAINER_DIRECTORY),
        ]);
        crate::python::prepend(&mut container_environment, crate::python::CONTAINER_DIRECTORY, ':');
    }
    // The Node extractor module, read-only, preloaded into a bare `node`.
    let mut argv = argv.to_vec();
    if let Some(directory) = node.and_then(Path::to_str).filter(|directory| !directory.contains(',')) {
        create.extend([
            "--mount".into(),
            format!("type=bind,src={directory},dst={},readonly", crate::node::CONTAINER_DIRECTORY),
        ]);
        argv = crate::node::preload(&argv, crate::node::CONTAINER_DIRECTORY, '/');
    }
    // The Java extractor SDK's jar, read-only, on a bare `java`'s class path, after the one the container's
    // environment or its image sets, unless launcher options from either name one.
    let variable = |name: &str| {
        container_environment.get(name).map(String::as_str).or_else(|| {
            image_environment
                .iter()
                .find_map(|variable| variable.strip_prefix(name)?.strip_prefix('='))
        })
    };
    if let Some(jar) = java.and_then(Path::to_str).filter(|jar| !jar.contains(','))
        && !crate::java::options_name_class_path(variable(crate::java::OPTIONS_VARIABLE))
    {
        create.extend([
            "--mount".into(),
            format!("type=bind,src={jar},dst={},readonly", crate::java::CONTAINER_JAR),
        ]);
        let inherited = variable(crate::java::VARIABLE);
        argv = crate::java::class_path(&argv, crate::java::CONTAINER_JAR, ':', inherited);
    }
    for (key, value) in container_environment {
        create.extend(["--env".into(), format!("{key}={value}")]);
    }
    create.push(image.into());
    create.extend(argv);
    Ok(create)
}

/// The variables `image` sets (its `ENV`, `NAME=value`), as `engine` reports them; none when they can't be read.
fn image_environment(acquisition: &Runner, engine: &str, image: &str, root: &Path, environment: &BTreeMap<String, String>) -> Vec<String> {
    let inspect = [engine, "image", "inspect", "--format", "{{json .Config.Env}}", image].map(str::to_owned);
    acquisition
        .run_argv(&inspect, root, None, 30_000, environment)
        .ok()
        .and_then(|output| serde_json::from_str::<Option<Vec<String>>>(output.stdout.trim()).ok().flatten())
        .unwrap_or_default()
}

/// The environment the container's process gets from the extractor's `environment`: its own home and temporary
/// directory, and none of the host's `PATH` or Windows' machine variables, which would make a Linux container's tools
/// look for Windows programs, unless the definition grants them (`selected`).
fn container_environment(environment: &BTreeMap<String, String>, selected: &[String]) -> BTreeMap<String, String> {
    let mut container = environment.clone();
    container.insert("HOME".into(), "/tmp".into());
    container.insert("TMPDIR".into(), "/tmp".into());
    for key in ["PATH", "SystemRoot"].into_iter().chain(super::WINDOWS_MACHINE) {
        if !selected.iter().any(|name| name == key) {
            container.remove(key);
        }
    }
    container
}

/// The file `engine` runs as for every step of a container run (`create`, `image inspect`, `start`, `rm`): the runner's
/// own program, found once on `path` as without trust whatever the run's trust, never in `excluded` (the checkout and
/// the revision's workspace) or a relative directory, and on `windows` only as its `.exe`, by its absolute path.
fn engine_program(engine: &str, path: Option<&std::ffi::OsStr>, excluded: &[&Path], windows: bool) -> Result<String> {
    let name = if windows && super::is_bare(engine) {
        format!("{engine}.exe")
    } else {
        engine.to_owned()
    };
    super::located(&name, path, super::Finding::Untrusted(excluded)).map_err(|error| {
        super::StartFailure {
            program: engine.to_owned(),
            error,
        }
        .into()
    })
}

/// Removes the container; a container that is already gone is fine.
fn remove(
    acquisition: &Runner,
    engine: &str,
    name: String,
    root: &Path,
    host_environment: &BTreeMap<String, String>,
    outcome: &Result<ProcessOutput>,
) -> Result<()> {
    if let Err(cleanup) = acquisition.run_argv(
        &[engine.into(), "rm".into(), "--force".into(), name],
        root,
        None,
        30_000,
        host_environment,
    ) {
        let absent = cleanup.downcast_ref::<ProcessFailure>().is_some_and(|error| {
            regex::Regex::new("(?i)no such (container|object)")
                .expect("constant expression")
                .is_match(&String::from_utf8_lossy(&error.stderr))
        });
        if !absent {
            return Err(anyhow!(
                "Container cleanup failed; inspect local {engine}: {cleanup:#}; extraction outcome: {}",
                outcome
                    .as_ref()
                    .err()
                    .map(|error| format!("{error:#}"))
                    .unwrap_or_else(|| "completed".into())
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::container_environment;
    use std::collections::BTreeMap;

    #[test]
    fn a_container_mounts_its_result_directory_each_file_bounded_by_the_kernel() {
        let parent = tempfile::tempdir().unwrap();
        let result = super::super::result_file::ResultFile::new(parent.path(), 100 * 1024 * 1024).unwrap();
        let root = tempfile::tempdir().unwrap();
        let (request, environment) = (serde_json::json!({}), BTreeMap::new());
        let run = super::ContainerRun {
            argv: &["node".to_owned()],
            root: root.path(),
            program: root.path(),
            project: "",
            request: &request,
            timeout: 1000,
            environment: &environment,
            selected: &[],
            python: None,
            node: None,
            java: None,
            bounds: super::super::process::Bounds {
                stdout: 1,
                drain: 1,
                log: None,
                memory: None,
                running: None,
                result: Some(&result),
                workspace: None,
                own: false,
            },
        };
        let argv = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &[]).unwrap();
        let mount = format!("type=bind,src={},dst=/result", result.directory().display());
        assert!(argv.windows(2).any(|pair| pair == ["--mount", mount.as_str()]), "{argv:?}");
        // Twice the larger bound, here the definition's 100 MiB.
        assert!(argv.windows(2).any(|pair| pair == ["--ulimit", "fsize=209715200"]), "{argv:?}");
    }

    #[test]
    fn a_container_mounts_the_java_sdk_and_puts_it_on_a_bare_javas_class_path() {
        let root = tempfile::tempdir().unwrap();
        let jar = root.path().join("projections-extractor.jar");
        let (request, environment) = (serde_json::json!({}), BTreeMap::new());
        let run = super::ContainerRun {
            argv: &["java".to_owned(), "Extract.java".to_owned()],
            root: root.path(),
            program: root.path(),
            project: "",
            request: &request,
            timeout: 1000,
            environment: &environment,
            selected: &[],
            python: None,
            node: None,
            java: Some(&jar),
            bounds: super::super::process::Bounds {
                stdout: 1,
                drain: 1,
                log: None,
                memory: None,
                running: None,
                result: None,
                workspace: None,
                own: false,
            },
        };
        let argv = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &[]).unwrap();
        let mount = format!("type=bind,src={},dst={},readonly", jar.display(), crate::java::CONTAINER_JAR);
        assert!(argv.windows(2).any(|pair| pair == ["--mount", mount.as_str()]), "{argv:?}");
        assert!(
            argv.ends_with(&["image", "java", "-cp", &format!(".:{}", crate::java::CONTAINER_JAR), "Extract.java"].map(str::to_owned)),
            "{argv:?}"
        );
        // The class path the image sets stays first.
        let image = ["PATH=/usr/bin".to_owned(), "CLASSPATH=/opt/x/*".to_owned()];
        let argv = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &image).unwrap();
        assert!(
            argv.ends_with(
                &[
                    "image",
                    "java",
                    "-cp",
                    &format!("/opt/x/*:{}", crate::java::CONTAINER_JAR),
                    "Extract.java"
                ]
                .map(str::to_owned)
            ),
            "{argv:?}"
        );
        // Launcher options the image sets that name a class path keep it: the command runs as written.
        let image = ["JDK_JAVA_OPTIONS=-cp /opt/libs/*".to_owned()];
        let argv = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &image).unwrap();
        assert!(argv.ends_with(&["image", "java", "Extract.java"].map(str::to_owned)), "{argv:?}");
        assert!(
            !argv.iter().any(|argument| argument.contains(crate::java::CONTAINER_JAR)),
            "{argv:?}"
        );
    }

    #[test]
    fn a_container_gets_none_of_the_hosts_machine_variables_unless_granted() {
        let host = BTreeMap::from(
            [
                ("PATH", r"C:\Windows"),
                ("OS", "Windows_NT"),
                ("ComSpec", r"C:\Windows\cmd.exe"),
                ("LANG", "C.UTF-8"),
            ]
            .map(|(name, value)| (name.to_owned(), value.to_owned())),
        );
        let container = container_environment(&host, &["ComSpec".to_owned()]);
        assert!(!container.contains_key("PATH") && !container.contains_key("OS"), "{container:?}");
        assert_eq!(container["ComSpec"], r"C:\Windows\cmd.exe");
        assert_eq!(container["LANG"], "C.UTF-8");
        assert_eq!(container["HOME"], "/tmp");
    }

    #[cfg(unix)]
    #[test]
    fn under_trust_a_container_engine_the_revision_plants_on_path_is_never_started() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let bin = root.path().join("node_modules").join(".bin");
        std::fs::create_dir_all(&bin).unwrap();
        let ran = root.path().join("ran.txt");
        std::fs::write(bin.join("docker"), format!("#!/bin/sh\necho ran > '{}'\n", ran.display())).unwrap();
        std::fs::set_permissions(bin.join("docker"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let (request, environment) = (serde_json::json!({}), BTreeMap::new());
        let run = super::ContainerRun {
            argv: &["node".to_owned(), "extract.mjs".to_owned()],
            root: root.path(),
            program: root.path(),
            project: "",
            request: &request,
            timeout: 1000,
            environment: &environment,
            selected: &[],
            python: None,
            node: None,
            java: None,
            bounds: super::super::process::Bounds {
                stdout: 1024,
                drain: 1024,
                log: None,
                memory: None,
                running: None,
                result: None,
                workspace: Some(root.path()),
                own: false,
            },
        };
        let created = super::ProcessOutput {
            stdout: "0123456789ab".to_owned(),
            stderr: String::new(),
            printed: None,
        };
        // A trusted run whose host PATH holds only the revision's own `docker`.
        let runner = crate::runtime::Runner::new(root.path().to_owned(), true);
        let host = BTreeMap::from([("PATH".to_owned(), bin.to_string_lossy().into_owned())]);
        let error = runner.attach("docker", "projections-test", &run, &created, &host).unwrap_err();
        assert!(error.chain().any(|cause| cause.is::<crate::runtime::StartFailure>()), "{error:#}");
        assert!(!ran.exists(), "the planted engine ran");
    }

    #[cfg(unix)]
    #[test]
    fn a_container_engine_is_found_once_outside_the_checkout_and_the_revisions_workspace() {
        use std::os::unix::fs::PermissionsExt;
        let scratch = tempfile::tempdir().unwrap();
        let (checkout, workspace, machine) = (
            scratch.path().join("checkout"),
            scratch.path().join("workspace"),
            scratch.path().join("machine"),
        );
        for directory in [checkout.join("bin"), workspace.join("bin"), machine.clone()] {
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join("docker"), "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(directory.join("docker"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let excluded: [&std::path::Path; 2] = [&checkout, &workspace];
        // `create`, `image inspect`, `start` and `rm` all start this one file: never the original checkout's, even
        // when the revision runs in a workspace of its own.
        let path = std::env::join_paths([checkout.join("bin"), workspace.join("bin"), machine.clone()]).unwrap();
        let engine = super::engine_program("docker", Some(&path), &excluded, false).unwrap();
        assert_eq!(engine, machine.join("docker").to_string_lossy());
        let planted = std::env::join_paths([checkout.join("bin"), workspace.join("bin")]).unwrap();
        let error = super::engine_program("docker", Some(&planted), &excluded, false).unwrap_err();
        assert!(error.is::<crate::runtime::StartFailure>(), "{error:#}");
        // On Windows, only its `.exe`.
        for name in ["docker.cmd", "docker.exe"] {
            std::fs::write(machine.join(name), "").unwrap();
            std::fs::set_permissions(machine.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let machine_only = std::env::join_paths([machine.clone()]).unwrap();
        let windows = super::engine_program("docker", Some(&machine_only), &excluded, true).unwrap();
        assert_eq!(windows, machine.join("docker.exe").to_string_lossy());
    }
}
