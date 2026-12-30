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
        swift: None,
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
        swift: None,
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

#[test]
fn a_container_builds_a_swift_package_on_the_mounted_sdk_where_it_may_run_what_it_built() {
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("projections-swift");
    let (request, environment) = (serde_json::json!({}), BTreeMap::new());
    let argv = ["swift", "run", "--package-path", "p"].map(str::to_owned);
    let run = super::ContainerRun {
        argv: &argv,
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
        swift: Some(&package),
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
    let created = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &[]).unwrap();
    let mount = format!(
        "type=bind,src={},dst={},readonly",
        package.display(),
        crate::swift::CONTAINER_DIRECTORY
    );
    assert!(created.windows(2).any(|pair| pair == ["--mount", mount.as_str()]), "{created:?}");
    assert!(
        created
            .windows(2)
            .any(|pair| pair == ["--tmpfs", crate::swift::CONTAINER_SCRATCH_MOUNT]),
        "an executable build directory, unlike /tmp: {created:?}"
    );
    let variable = format!("{}={}", crate::swift::VARIABLE, crate::swift::CONTAINER_DIRECTORY);
    assert!(created.windows(2).any(|pair| pair == ["--env", variable.as_str()]), "{created:?}");
    // SwiftPM runs its manifest's program from its temporary directory, so that is executable too.
    let temporary = format!("TMPDIR={}", crate::swift::CONTAINER_TEMPORARY);
    assert!(created.windows(2).any(|pair| pair == ["--env", temporary.as_str()]), "{created:?}");
    // An image that names an SDK of its own keeps it: the bundled package isn't mounted, but SwiftPM still builds
    // where it may run what it built.
    let image = [format!("{}=/opt/projections-swift", crate::swift::VARIABLE)];
    let own = super::create_argv("docker", "image", "name", &run, super::paths(&run).unwrap(), &image).unwrap();
    assert!(!own.windows(2).any(|pair| pair == ["--mount", mount.as_str()]), "{own:?}");
    let named = format!("{}=", crate::swift::VARIABLE);
    assert!(!own.iter().any(|argument| argument.starts_with(&named)), "{own:?}");
    assert!(
        own.windows(2)
            .any(|pair| pair == ["--tmpfs", crate::swift::CONTAINER_SCRATCH_MOUNT]),
        "{own:?}"
    );
    // A package the runner gives that a mount can't name, here one whose path has a comma, fails the run unless the
    // image names an SDK of its own; either way the host path never reaches the container.
    let comma = root.path().join("projections,swift");
    let injected = BTreeMap::from([(crate::swift::VARIABLE.to_owned(), comma.display().to_string())]);
    let unmounted = super::ContainerRun {
        environment: &injected,
        swift: Some(&comma),
        ..run
    };
    // Nor a host path the definition grants for an SDK of its own, when the runner gives none.
    let granted = super::ContainerRun {
        swift: None,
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
        ..unmounted
    };
    let refused = super::create_argv("docker", "i", "n", &unmounted, super::paths(&unmounted).unwrap(), &[]).unwrap_err();
    assert!(refused.to_string().contains(crate::cache::VARIABLE), "{refused}");
    for (run, image) in [(&unmounted, &image[..]), (&granted, &image[..]), (&granted, &[])] {
        let created = super::create_argv("docker", "i", "n", run, super::paths(run).unwrap(), image).unwrap();
        assert!(!created.iter().any(|argument| argument.starts_with(&named)), "{created:?}");
    }
    let tail = [
        "image",
        "swift",
        "run",
        "--scratch-path",
        crate::swift::CONTAINER_SCRATCH,
        "--package-path",
        "p",
    ];
    assert!(created.ends_with(&tail.map(str::to_owned)), "{created:?}");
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
        swift: None,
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
