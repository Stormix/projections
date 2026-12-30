use super::*;

#[test]
fn a_development_build_runs_inside_the_checkout_it_was_built_from() {
    let root = tempfile::tempdir().unwrap();
    // As checkout_for reports it: canonical, without Windows' \\?\ prefix.
    let root = projections_extractor_sdk::canonical(root.path()).unwrap();
    let cli = root.join("packages").join("cli");
    fs::create_dir_all(cli.join("dist")).unwrap();
    fs::create_dir_all(root.join("packages").join("sdk")).unwrap();
    let manifest = root.join("packages").join("sdk").join("package.json");
    fs::write(&manifest, r#"{"name":"@githubnext/projections-sdk"}"#).unwrap();
    let built = cli.join("dist").join("projections");
    assert_eq!(checkout_for(&built, &cli), Some(root.clone()));
    let cargo = root.join("target").join("release").join("projections");
    assert_eq!(checkout_for(&cargo, &cli), Some(root.clone()));
    // A copy elsewhere (a release install, an extension's bundled CLI) is not.
    let elsewhere = tempfile::tempdir().unwrap();
    assert_eq!(checkout_for(&elsewhere.path().join("projections"), &cli), None);
    // Nor is a checkout that no longer holds the package.
    fs::write(&manifest, r#"{"name":"something-else"}"#).unwrap();
    assert_eq!(checkout_for(&built, &cli), None);
}

#[cfg(unix)]
#[test]
fn file_specifiers_are_relative_beside_the_checkout_and_absolute_otherwise() {
    let tarball = Path::new("/work/projections/dist/dogfood/githubnext-projections-sdk.tgz");
    assert_eq!(
        file_specifier(Path::new("/work/site/.github/projections/flags/renderer"), tarball),
        "file:../../../../../projections/dist/dogfood/githubnext-projections-sdk.tgz"
    );
    assert_eq!(
        file_specifier(Path::new("/tmp/site/renderer"), tarball),
        "file:/work/projections/dist/dogfood/githubnext-projections-sdk.tgz"
    );
}

#[cfg(windows)]
#[test]
fn file_specifiers_hold_drive_paths_whichever_way_windows_spelled_them() {
    // A canonical path is verbatim (\\?\C:\...); the renderer package's directory usually isn't.
    let tarball = Path::new(r"\\?\C:\work\projections\dist\dogfood\githubnext-projections-sdk.tgz");
    assert_eq!(
        file_specifier(Path::new(r"C:\work\site\renderer"), tarball),
        "file:../../projections/dist/dogfood/githubnext-projections-sdk.tgz"
    );
    assert_eq!(
        file_specifier(Path::new(r"D:\site\renderer"), tarball),
        "file:C:/work/projections/dist/dogfood/githubnext-projections-sdk.tgz"
    );
}

#[test]
fn a_development_build_scaffolds_a_renderer_on_the_checkout_tarball() {
    let scaffold = |repository: &Path, checkout: &Path, id: &str| {
        init(Options {
            root: repository.to_path_buf(),
            id: Some(id.into()),
            title: None,
            extractor: Some(Extractor::Builtin("workspace-dependencies".into())),
            renderer: Some(Renderer::Custom),
            comparator: false,
            definition_directory: ".github/projections".into(),
            checkout: Some(checkout.to_path_buf()),
            skills: Default::default(),
        })
        .unwrap()
    };
    let manifest = |repository: &Path, id: &str| -> Value {
        serde_json::from_str(&fs::read_to_string(repository.join(format!(".github/projections/{id}/renderer/package.json"))).unwrap())
            .unwrap()
    };
    let repository = tempfile::tempdir().unwrap();
    let repository = repository.path();
    let checkout = tempfile::tempdir().unwrap();
    // Not packed yet: nothing to copy, so it refers to the checkout.
    let report = scaffold(repository, checkout.path(), "flags");
    let PackageSource::Checkout {
        tarball,
        specifier,
        vendored,
    } = &report.renderer_package
    else {
        panic!("{:?}", report.renderer_package)
    };
    assert_eq!(tarball, &checkout.path().join(CHECKOUT_TARBALL));
    assert!(!vendored);
    assert_eq!(manifest(repository, "flags")["dependencies"][RENDERER_PACKAGE], json!(specifier));
    assert!(specifier.starts_with("file:"), "{specifier}");
    assert!(specifier.ends_with(CHECKOUT_TARBALL), "{specifier}");
    assert!(manifest(repository, "flags").get("overrides").is_none());

    // Packed, outside the repository: the renderer package holds a copy, by a path relative to it, so it installs
    // from any clone.
    let packed = checkout.path().join(CHECKOUT_TARBALL);
    fs::create_dir_all(packed.parent().unwrap()).unwrap();
    fs::write(&packed, b"\x1f\x8b packed").unwrap();
    let report = scaffold(repository, checkout.path(), "copied");
    let PackageSource::Checkout { specifier, vendored, .. } = &report.renderer_package else {
        panic!("{:?}", report.renderer_package)
    };
    assert!(vendored);
    assert_eq!(specifier, "file:vendor/githubnext-projections-sdk.tgz");
    assert_eq!(manifest(repository, "copied")["dependencies"][RENDERER_PACKAGE], json!(specifier));
    let copy = ".github/projections/copied/renderer/vendor/githubnext-projections-sdk.tgz";
    assert_eq!(fs::read(repository.join(copy)).unwrap(), b"\x1f\x8b packed");
    assert!(report.created.iter().any(|path| path == copy), "{:?}", report.created);
    let package = repository.join(".github/projections/copied/renderer");
    assert_eq!(machine_specific_dependency(&package, repository, "copied/renderer"), None);

    // A checkout the repository holds is referred to where it is.
    let inner = repository.join("tools/projections");
    fs::create_dir_all(inner.join("dist/dogfood")).unwrap();
    fs::write(inner.join(CHECKOUT_TARBALL), b"packed").unwrap();
    let report = scaffold(repository, &inner, "inner");
    let PackageSource::Checkout { specifier, vendored, .. } = &report.renderer_package else {
        panic!("{:?}", report.renderer_package)
    };
    assert!(!vendored);
    assert_eq!(
        specifier,
        "file:../../../../tools/projections/dist/dogfood/githubnext-projections-sdk.tgz"
    );
    assert!(!repository.join(".github/projections/inner/renderer/vendor").exists());
}

#[test]
fn a_file_dependency_outside_the_repository_is_machine_specific() {
    let repository = tempfile::tempdir().unwrap();
    let root = repository.path();
    let package = root.join(".github/projections/flags/renderer");
    fs::create_dir_all(&package).unwrap();
    let depend = |field: &str, specifier: &str| {
        fs::write(
            package.join("package.json"),
            json!({field: {RENDERER_PACKAGE: specifier}}).to_string(),
        )
        .unwrap();
        machine_specific_dependency(&package, root, "flags/renderer")
    };
    let absolute = depend("dependencies", "file:/opt/projections/dist/dogfood/githubnext-projections-sdk.tgz").unwrap();
    assert!(
        absolute.starts_with("flags/renderer depends on @githubnext/projections-sdk at file:/opt/projections/dist/dogfood/githubnext-projections-sdk.tgz, an absolute path on this machine"),
        "{absolute}"
    );
    assert!(
        absolute.contains("npm install ./vendor/githubnext-projections-sdk.tgz"),
        "{absolute}"
    );
    assert!(depend("overrides", "file:C:/cache/githubnext-projections-sdk-0.3.3.tgz").is_some());
    let outside = depend(
        "devDependencies",
        "file:../../../../../projections/dist/dogfood/githubnext-projections-sdk.tgz",
    )
    .unwrap();
    assert!(outside.contains("a path outside the repository"), "{outside}");
    // Inside the repository, or not a file: path, it installs anywhere.
    assert_eq!(depend("dependencies", "file:vendor/githubnext-projections-sdk-0.3.3.tgz"), None);
    assert_eq!(
        depend("dependencies", "file:../../../../vendor/packs/githubnext-projections-sdk-0.3.3.tgz"),
        None
    );
    assert_eq!(depend("dependencies", &release_tarball("0.3.3")), None);
    // A portable dependency doesn't hide an override that isn't, and the fix drops the override npm would refuse.
    fs::write(
        package.join("package.json"),
        json!({
            "dependencies": {RENDERER_PACKAGE: "file:vendor/githubnext-projections-sdk-0.3.3.tgz"},
            "overrides": {RENDERER_PACKAGE: "file:/opt/packs/githubnext-projections-sdk-0.3.3.tgz"},
        })
        .to_string(),
    )
    .unwrap();
    let message = machine_specific_dependency(&package, root, "flags/renderer").unwrap();
    assert!(
        message.contains("at file:/opt/packs/githubnext-projections-sdk-0.3.3.tgz, an absolute path"),
        "{message}"
    );
    assert!(
        message.contains(
            "npm pkg delete \"overrides.@githubnext/projections-sdk\" && npm install ./vendor/githubnext-projections-sdk-0.3.3.tgz"
        ),
        "{message}"
    );
}

#[cfg(unix)]
#[test]
fn a_symlinked_tarball_is_vendored_under_the_name_it_was_found_by() {
    let repository = tempfile::tempdir().unwrap();
    let root = projections_extractor_sdk::canonical(repository.path()).unwrap();
    let cache = tempfile::tempdir().unwrap();
    let object = cache.path().join("sdk-cache-object.tgz");
    fs::write(&object, b"packed").unwrap();
    let link = cache.path().join("githubnext-projections-sdk-0.3.3.tgz");
    std::os::unix::fs::symlink(&object, &link).unwrap();
    let (specifier, copy) = local_tarball(&root, &root.join("renderer"), &link);
    assert_eq!(specifier, "file:vendor/githubnext-projections-sdk-0.3.3.tgz");
    assert_eq!(copy.unwrap().file_name().unwrap(), "githubnext-projections-sdk-0.3.3.tgz");
}

#[test]
fn a_release_build_scaffolds_a_renderer_on_its_release_tarball() {
    let repository = tempfile::tempdir().unwrap();
    let report = init(Options {
        root: repository.path().to_path_buf(),
        id: Some("flags".into()),
        title: None,
        extractor: Some(Extractor::Builtin("workspace-dependencies".into())),
        renderer: Some(Renderer::Custom),
        comparator: false,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: Default::default(),
    })
    .unwrap();
    assert_eq!(report.renderer_package, PackageSource::Release);
    let manifest: Value =
        serde_json::from_str(&fs::read_to_string(repository.path().join(".github/projections/flags/renderer/package.json")).unwrap())
            .unwrap();
    let url = format!("https://github.com/githubnext/projections/releases/download/v{VERSION}/githubnext-projections-sdk-{VERSION}.tgz");
    assert_eq!(manifest["dependencies"][RENDERER_PACKAGE], json!(url));
    assert_eq!(release_tarball(VERSION), url);
    assert!(manifest.get("overrides").is_none());
    let package = repository.path().join(".github/projections/flags/renderer");
    assert_eq!(renderer_package_version(&package).as_deref(), Some(VERSION));
    assert_eq!(version_mismatch(&package, "renderer"), None);
}

#[test]
fn a_renderer_package_version_comes_from_its_install_else_its_dependency() {
    let package = tempfile::tempdir().unwrap();
    let package = package.path();
    let depend = |specifier: &str| {
        fs::write(
            package.join("package.json"),
            json!({"dependencies": {RENDERER_PACKAGE: specifier}}).to_string(),
        )
        .unwrap();
        renderer_package_version(package)
    };
    assert_eq!(depend(&release_tarball("9.1.0")).as_deref(), Some("9.1.0"));
    assert_eq!(
        depend("file:../packs/githubnext-projections-sdk-0.3.0-beta.1.tgz").as_deref(),
        Some("0.3.0-beta.1")
    );
    assert_eq!(depend("^0.4.2").as_deref(), Some("0.4.2"));
    // A development build's tarball has no version in its name.
    assert_eq!(depend(&format!("file:../../{CHECKOUT_TARBALL}")), None);
    assert_eq!(depend("github:githubnext/projections"), None);
    // What is installed wins over what the dependency names.
    let installed = package.join("node_modules").join(RENDERER_PACKAGE);
    fs::create_dir_all(&installed).unwrap();
    fs::write(installed.join("package.json"), json!({"version": "9.1.0-dev.abc1234"}).to_string()).unwrap();
    assert_eq!(depend("^0.4.2").as_deref(), Some("9.1.0-dev.abc1234"));
    let message = version_mismatch(package, "flags/renderer").unwrap();
    assert!(
        message.contains(&format!(
            "flags/renderer uses {RENDERER_PACKAGE} 9.1.0-dev.abc1234, but this projections is {}",
            crate::VERSION
        )),
        "{message}"
    );
    assert!(
        message.contains(&format!("npm install {}", this_matching_sdk().install("flags/renderer").specifier)),
        "{message}"
    );
    // A development pack of this CLI's version matches it.
    fs::write(
        installed.join("package.json"),
        json!({"version": format!("{VERSION}-dev.abc1234")}).to_string(),
    )
    .unwrap();
    assert_eq!(version_mismatch(package, "flags/renderer"), None);
    // So does a development pack of the next release, as `npm run tools -- install` packs it, whether this build is a
    // development build or the release's own.
    let leads_to = crate::NEXT_RELEASE;
    fs::write(
        installed.join("package.json"),
        json!({"version": format!("{leads_to}-dev.abc1234")}).to_string(),
    )
    .unwrap();
    assert_eq!(version_mismatch(package, "flags/renderer"), None);
}

#[test]
fn a_renderer_package_on_the_former_name_is_told_the_rename_and_its_fix() {
    let package = tempfile::tempdir().unwrap();
    let package = package.path();
    for field in ["dependencies", "devDependencies"] {
        fs::write(
            package.join("package.json"),
            json!({field: {"@githubnext/projections": release_tarball("0.3.3")}}).to_string(),
        )
        .unwrap();
        let message = version_mismatch(package, "flags/renderer").unwrap();
        assert!(
            message.starts_with("flags/renderer depends on @githubnext/projections, which was renamed @githubnext/projections-sdk"),
            "{message}"
        );
        assert!(
            message.contains(&format!(
                "npm pkg delete \"{field}.@githubnext/projections\" && npm install {}",
                this_matching_sdk().install("flags/renderer").specifier
            )),
            "{message}"
        );
    }
    // Each entry goes: one in dependencies and an override, as a renderer scaffolded from a local pack has.
    let former = "file:../packs/githubnext-projections-0.3.3.tgz";
    fs::write(
        package.join("package.json"),
        json!({"dependencies": {"@githubnext/projections": former}, "overrides": {"@githubnext/projections": former}}).to_string(),
    )
    .unwrap();
    let message = version_mismatch(package, "flags/renderer").unwrap();
    assert!(
        message.contains("npm pkg delete \"dependencies.@githubnext/projections\" \"overrides.@githubnext/projections\" && npm install"),
        "{message}"
    );
}

#[test]
fn a_development_build_outside_its_checkout_has_no_sdk_to_give_a_renderer() {
    let checkout = Path::new("/work/projections");
    let message = unreleased_sdk("0.3.4-dev.57230f1", None, false).unwrap();
    assert!(
        message.starts_with("This projections executable is a development build (0.3.4-dev.57230f1) running outside the source checkout"),
        "{message}"
    );
    // What to do: pack the SDK into a directory, and point the variable at it.
    assert!(
        message.contains("npm run build --workspace packages/sdk && npm pack --workspace packages/sdk --pack-destination DIR"),
        "{message}"
    );
    assert!(
        message.contains("set PROJECTIONS_RENDERER_PACKAGES=DIR, the directory holding the tarball"),
        "{message}"
    );
    // Its checkout, a pack directory or a release each give it one.
    assert_eq!(unreleased_sdk("0.3.4-dev.57230f1", Some(checkout), false), None);
    assert_eq!(unreleased_sdk("0.3.4-dev.57230f1", None, true), None);
    assert_eq!(unreleased_sdk("0.3.3", None, false), None);

    // A renderer that depends on a development version's release tarball is told no release has it.
    let package = tempfile::tempdir().unwrap();
    let url = release_tarball("0.3.4-dev.57230f1");
    fs::write(
        package.path().join("package.json"),
        json!({"dependencies": {RENDERER_PACKAGE: url}}).to_string(),
    )
    .unwrap();
    let message = version_mismatch(package.path(), "flags/renderer").unwrap();
    assert!(
        message.starts_with(&format!("flags/renderer depends on {url}, which no release has")),
        "{message}"
    );
    // In either field, whatever the other holds.
    let release = release_tarball("0.3.3");
    fs::write(
        package.path().join("package.json"),
        json!({"dependencies": {RENDERER_PACKAGE: release}, "devDependencies": {RENDERER_PACKAGE: url}}).to_string(),
    )
    .unwrap();
    assert!(
        version_mismatch(package.path(), "flags/renderer")
            .unwrap()
            .contains("which no release has")
    );

    // A development build points at a pack, not at a release no development version has.
    assert_eq!(matching_sdk("0.3.4-dev.57230f1", None, None, None), MatchingSdk::Unknown);
    assert!(
        MatchingSdk::Unknown
            .install("flags/renderer")
            .specifier
            .contains("npm pack --workspace packages/sdk")
    );
    assert_eq!(
        matching_sdk("0.3.3", None, None, None),
        MatchingSdk::Release(release_tarball(VERSION))
    );
}

/// A pack directory's tarball for a development build is the one packed with the build's own version when there is
/// one, so each build's SDK has a name of its own and a lockfile written against an earlier build's can't fail its
/// integrity check; else the one `npm pack` names for the package's version. As init finds it, so do doctor and check.
#[test]
fn a_development_build_prefers_the_tarball_packed_with_its_own_version() {
    let development = "0.4.1-dev.95b0822";
    let packs = tempfile::tempdir().unwrap();
    let released = packs.path().join(format!("githubnext-projections-sdk-{VERSION}.tgz"));
    let own = packs.path().join(format!("githubnext-projections-sdk-{development}.tgz"));
    fs::write(&released, b"packed").unwrap();
    assert_eq!(package::directory_tarball(packs.path(), development), released);
    fs::write(&own, b"packed").unwrap();
    assert_eq!(package::directory_tarball(packs.path(), development), own);
    assert_eq!(package::directory_tarball(packs.path(), VERSION), released);
    let executable = tempfile::tempdir().unwrap();
    let shipped = executable.path().join(SHIPPED_PACKAGES);
    fs::create_dir(&shipped).unwrap();
    fs::rename(&own, shipped.join(format!("githubnext-projections-sdk-{development}.tgz"))).unwrap();
    assert_eq!(
        matching_sdk(development, None, Some(executable.path()), None),
        MatchingSdk::Local {
            tarball: shipped.join(format!("githubnext-projections-sdk-{development}.tgz")),
            found: LocalSdk::Shipped,
        }
    );
}

#[test]
fn a_renderer_on_another_sdk_is_told_the_matching_tarball_this_machine_has() {
    let file = format!("githubnext-projections-sdk-{VERSION}.tgz");
    let development = "0.4.1-dev.95b0822";
    // The directory PROJECTIONS_RENDERER_PACKAGES names wins, as it does for init, whatever the build.
    let packs = tempfile::tempdir().unwrap();
    let packed = packs.path().join(&file);
    let variable = MatchingSdk::Local {
        tarball: packed.clone(),
        found: LocalSdk::Variable,
    };
    let executable = tempfile::tempdir().unwrap();
    let checkout = Path::new("/work/projections");
    assert_eq!(
        matching_sdk(development, Some(packs.path()), Some(executable.path()), Some(checkout)),
        variable
    );
    assert_eq!(matching_sdk("0.3.3", Some(packs.path()), None, None), variable);
    // Packed there, it is copied into the renderer and installed from its copy, so any clone installs it.
    fs::write(&packed, b"packed").unwrap();
    let install = variable.install("flags/renderer");
    assert_eq!(
        install.first,
        Some(format!(
            "copy {} (the SDK tarball in PROJECTIONS_RENDERER_PACKAGES) into flags/renderer/vendor/",
            packed.display()
        ))
    );
    assert_eq!(install.specifier, format!("./vendor/{file}"));
    // Not packed yet, it says to pack it there first.
    fs::remove_file(&packed).unwrap();
    let first = variable.install("flags/renderer").first.unwrap();
    assert!(
        first.starts_with(&format!(
            "pack it into {} first with npm pack --workspace packages/sdk",
            packs.path().display()
        )),
        "{first}"
    );

    // Then a tarball shipped in the packages directory beside the executable, as the cli-main build ships it.
    let shipped = executable.path().join(SHIPPED_PACKAGES);
    fs::create_dir_all(&shipped).unwrap();
    assert_eq!(matching_sdk(development, None, Some(executable.path()), None), MatchingSdk::Unknown);
    fs::write(shipped.join(&file), b"packed").unwrap();
    let found = matching_sdk(development, None, Some(executable.path()), Some(checkout));
    assert_eq!(
        found,
        MatchingSdk::Local {
            tarball: shipped.join(&file),
            found: LocalSdk::Shipped
        }
    );
    assert!(
        found
            .install("flags/renderer")
            .first
            .unwrap()
            .contains("(the SDK tarball shipped beside this projections) into flags/renderer/vendor/")
    );

    // Then a release's tarball, or a development build's checkout pack.
    assert_eq!(
        matching_sdk("0.3.3", None, None, Some(checkout)),
        MatchingSdk::Release(release_tarball(VERSION))
    );
    assert_eq!(
        matching_sdk(development, None, None, Some(checkout)),
        MatchingSdk::Local {
            tarball: checkout.join(CHECKOUT_TARBALL),
            found: LocalSdk::Checkout
        }
    );
}

#[test]
fn definitions_are_pretty_and_keep_an_existing_files_layout() {
    let repository = tempfile::tempdir().unwrap();
    let options = |renderer: Option<Renderer>, extractor: Option<Extractor>| Options {
        root: repository.path().to_path_buf(),
        id: Some("deps".into()),
        title: None,
        extractor,
        renderer,
        comparator: false,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: Default::default(),
    };
    let path = repository.path().join(".github/projections/deps/projection.json");
    init(options(
        Some(Renderer::Builtin("graph".into())),
        Some(Extractor::Builtin("workspace-dependencies".into())),
    ))
    .unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{\n  \"id\": \"deps\",\n  \"title\": \"Deps\",\n  \"extractor\": \"workspace-dependencies\",\n  \"renderer\": \"graph\",\n  \"presentation\": {\n    \"versionAttributes\": [\n      \"version\",\n      \"resolved\"\n    ]\n  }\n}\n"
    );
    // Changing a part of a definition indented by four spaces keeps its indentation and order, and its presentation
    // settings, but the new extractor's version attributes replace the old one's.
    fs::write(
            &path,
            "{\n    \"renderer\": \"graph\",\n    \"extractor\": {\"command\": [\"node\", \"x.mjs\"]},\n    \"title\": \"Deps\",\n    \"id\": \"deps\",\n    \"presentation\": {\"mode\": \"diff\", \"versionAttributes\": [\"tag\"]}\n}\n",
        )
        .unwrap();
    init(options(None, Some(Extractor::Builtin("workspace-dependencies".into())))).unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{\n    \"renderer\": \"graph\",\n    \"extractor\": \"workspace-dependencies\",\n    \"title\": \"Deps\",\n    \"id\": \"deps\",\n    \"presentation\": {\n        \"mode\": \"diff\",\n        \"versionAttributes\": [\n            \"version\",\n            \"resolved\"\n        ]\n    }\n}\n"
    );
}

#[test]
fn a_command_or_starter_extractor_drops_the_old_extractors_version_attributes() {
    let repository = tempfile::tempdir().unwrap();
    let options = |extractor: Extractor| Options {
        root: repository.path().to_path_buf(),
        id: Some("deps".into()),
        title: None,
        extractor: Some(extractor),
        renderer: None,
        comparator: false,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: Default::default(),
    };
    let path = repository.path().join(".github/projections/deps/projection.json");
    let definition = || serde_json::from_str::<Value>(&fs::read_to_string(&path).unwrap()).unwrap();
    let declared = r#"{"id": "deps", "title": "Deps", "extractor": "workspace-dependencies", "renderer": "graph""#;
    fs::create_dir_all(path.parent().unwrap()).unwrap();

    // Other presentation settings stay.
    fs::write(
        &path,
        format!(r#"{declared}, "presentation": {{"mode": "diff", "versionAttributes": ["version", "resolved"]}}}}"#),
    )
    .unwrap();
    init(options(Extractor::Command(json!(["node", "x.mjs"])))).unwrap();
    assert_eq!(definition()["extractor"], json!({"command": ["node", "x.mjs"]}));
    assert_eq!(definition()["presentation"], json!({"mode": "diff"}));

    // A presentation that held only version attributes goes.
    fs::write(
        &path,
        format!(r#"{declared}, "presentation": {{"versionAttributes": ["version"]}}}}"#),
    )
    .unwrap();
    init(options(Extractor::Starter(Some(Language::Node)))).unwrap();
    assert!(definition()["extractor"]["command"].is_array());
    assert!(definition().get("presentation").is_none(), "{}", definition());
}

#[test]
fn a_command_extractor_declares_its_own_code_as_sources() {
    let repository = tempfile::tempdir().unwrap();
    let init_command = |id: &str, command: Value| {
        init(Options {
            root: repository.path().to_path_buf(),
            id: Some(id.into()),
            title: None,
            extractor: Some(Extractor::Command(command)),
            renderer: None,
            comparator: false,
            definition_directory: ".github/projections".into(),
            checkout: None,
            skills: crate::skill::install::Options {
                skip: true,
                ..Default::default()
            },
        })
        .unwrap()
        .definition
        .unwrap()["extractor"]
            .clone()
    };
    let status = std::process::Command::new("git")
        .args(["init", "--quiet", "--template="])
        .current_dir(repository.path())
        .status()
        .unwrap();
    assert!(status.success());
    for file in [
        "extract.mjs",
        "extract",
        "tools/flags.rb",
        "tools/flags.sh",
        "config/flags.yml",
        "node_modules/.bin/tsx",
        "tools/x.ts",
    ] {
        fs::create_dir_all(repository.path().join(file).parent().unwrap()).unwrap();
        fs::write(repository.path().join(file), "").unwrap();
    }
    fs::write(repository.path().join(".gitignore"), "node_modules\n").unwrap();

    // In the projection's own directory, written yet or not: the program, what else it names there and the directory.
    assert_eq!(
        init_command(
            "flags",
            json!(["ruby", ".github/projections/flags/extract.rb", "./.github/projections/flags/lib/"])
        )["sources"],
        json!([".github/projections/flags/extract.rb", ".github/projections/flags/lib"])
    );
    assert_eq!(
        init_command("gen", json!(["go", "run", "./.github/projections/gen/"]))["sources"],
        json!([".github/projections/gen"])
    );
    // A directory inside another declared one is left out: the other holds its files.
    assert_eq!(
        init_command(
            "nested",
            json!([
                "ruby",
                ".github/projections/nested/extract.rb",
                ".github/projections/nested/lib/schema",
                ".github/projections/nested/lib"
            ])
        )["sources"],
        json!([".github/projections/nested/extract.rb", ".github/projections/nested/lib"])
    );
    // Elsewhere, the program only, found past an installed launcher the revision lacks: what it reads is the examined
    // revision's.
    for (id, command, program) in [
        (
            "tools",
            json!(["ruby", "./tools/flags.rb", "config/flags.yml", "--strict"]),
            "tools/flags.rb",
        ),
        ("root", json!(["node", "extract.mjs", "config/flags.yml"]), "extract.mjs"),
        ("bare", json!(["python3", "extract", "config/flags.yml"]), "extract"),
        ("launcher", json!(["./node_modules/.bin/tsx", "tools/x.ts"]), "tools/x.ts"),
    ] {
        assert_eq!(init_command(id, command)["sources"], json!([program]), "{id}");
    }
    // A program that isn't there or isn't a plain path, or one a flag hides, declares nothing, and no later argument
    // stands in for it; nor do shell code and a module name.
    for (id, command) in [
        ("missing", json!(["ruby", "tools/missing.rb", "config/flags.yml"])),
        ("missing-script", json!(["./tools/missing.sh", "config/flags.yml"])),
        ("climbing", json!(["ruby", "tools/../tools/flags.rb", "config/flags.yml"])),
        ("climbing-script", json!(["./tools/../tools/flags.sh", "config/flags.yml"])),
        ("module", json!(["python3", "-m", "tools.extract", "config/flags.yml"])),
        ("bare-module", json!(["python3", "-m", "extract", "config/flags.yml"])),
        ("shell", json!(["sh", "-c", "ruby tools/flags.rb > /dev/null"])),
        (
            "own-shell",
            json!(["sh", "-c", ".github/projections/own-shell/extract.sh --strict"]),
        ),
        ("own-pipe", json!(["sh", "-c", ".github/projections/own-pipe/extract.sh|cat"])),
    ] {
        assert_eq!(init_command(id, command.clone()), json!({"command": command}), "{id}");
    }
}

#[test]
fn a_new_custom_extractors_definition_pins_the_newest_token_estimator() {
    let repository = tempfile::tempdir().unwrap();
    let init_with = |id: &str, extractor: Extractor| {
        init(Options {
            root: repository.path().to_path_buf(),
            id: Some(id.into()),
            title: None,
            extractor: Some(extractor),
            renderer: Some(Renderer::Builtin("graph".into())),
            comparator: false,
            definition_directory: ".github/projections".into(),
            checkout: None,
            skills: crate::skill::install::Options {
                skip: true,
                ..Default::default()
            },
        })
        .unwrap();
        let path = repository.path().join(format!(".github/projections/{id}/projection.json"));
        serde_json::from_str::<Value>(&fs::read_to_string(path).unwrap()).unwrap()
    };
    let custom = init_with("prompts", Extractor::Starter(Some(Language::Node)));
    assert_eq!(custom["tokens"], json!({"estimator": projections_tokens::latest()}));
    let builtin = init_with("deps", Extractor::Builtin("workspace-dependencies".into()));
    assert!(builtin.get("tokens").is_none(), "{builtin}");
}

#[test]
fn a_built_in_comparator_follows_the_extractor_and_a_repository_comparator_stays() {
    let repository = tempfile::tempdir().unwrap();
    let options = |extractor: Extractor| Options {
        root: repository.path().to_path_buf(),
        id: Some("api".into()),
        title: None,
        extractor: Some(extractor),
        renderer: None,
        comparator: false,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: Default::default(),
    };
    let path = repository.path().join(".github/projections/api.json");
    let definition = || serde_json::from_str::<Value>(&fs::read_to_string(&path).unwrap()).unwrap();
    let write = |comparator: &str| {
        fs::write(
            &path,
            format!(r#"{{"id": "api", "extractor": "go-public-api", "renderer": "api", "comparator": {comparator}}}"#),
        )
        .unwrap();
    };
    fs::create_dir_all(path.parent().unwrap()).unwrap();

    // A command or starter extractor writes no api/v0 facts for it to read.
    for extractor in [
        Extractor::Command(json!(["node", "x.mjs"])),
        Extractor::Starter(Some(Language::Node)),
    ] {
        write(r#""api-compatibility""#);
        init(options(extractor)).unwrap();
        assert!(definition().get("comparator").is_none(), "{}", definition());
    }
    // Another public-API extractor names it again; one without it leaves the default comparator.
    write(r#"{"builtin": "api-compatibility", "options": {"ecosystem": "go"}}"#);
    init(options(Extractor::Builtin("rust-public-api".into()))).unwrap();
    assert_eq!(definition()["comparator"], "api-compatibility");
    write(r#""api-compatibility""#);
    init(options(Extractor::Builtin("workspace-dependencies".into()))).unwrap();
    assert!(definition().get("comparator").is_none(), "{}", definition());
    // A comparator file is the repository's own.
    write(r#""tools/api.comparator.yaml""#);
    init(options(Extractor::Builtin("rust-public-api".into()))).unwrap();
    assert_eq!(definition()["comparator"], "tools/api.comparator.yaml");
}

#[test]
fn titles_and_renderer_names_derive_from_ids() {
    assert_eq!(title_for("service-map"), "Service map");
    assert_eq!(title_for("contracts-api"), "Contracts API");
    assert_eq!(title_for("public_apis.v2"), "Public APIs v2");
    assert_eq!(title_for("ci-jobs"), "CI jobs");
    assert_eq!(renderer_name("Service_Map.v2"), "service-map-v2");
}

#[test]
fn templates_fill_every_placeholder() {
    let values = [("id", "x"), ("name", "x"), ("title", "X"), ("version", "0.0.0")];
    let placeholder = regex::Regex::new(r"\{\{[a-z_]+\}\}").unwrap();
    for template in [
        EXTRACT_NODE,
        EXTRACT_PYTHON,
        EXTRACT_JAVA,
        EXTRACT_GO,
        SWIFT_PACKAGE,
        EXTRACT_SWIFT,
        COMPARATOR,
    ]
    .into_iter()
    .chain(RENDERER.iter().map(|(_, template)| *template))
    {
        let filled = fill(template, &values);
        assert!(!placeholder.is_match(&filled), "{filled}");
    }
}

#[test]
fn the_guide_omits_front_matter() {
    assert!(authoring_guide().starts_with("# Building a custom projection"));
}

#[test]
fn a_built_in_extractor_takes_inputs_and_its_prompt_names_no_scaffold() {
    let root = tempfile::tempdir().unwrap();
    let inputs = serde_json::Map::from_iter([("workflowPath".to_owned(), json!(".github/workflows/release.yml"))]);
    let report = init(Options {
        root: root.path().into(),
        id: Some("release-jobs".into()),
        title: None,
        extractor: Some(Extractor::BuiltinWith("github-actions-jobs".into(), inputs)),
        renderer: None,
        comparator: false,
        definition_directory: ".projections".into(),
        checkout: None,
        skills: Default::default(),
    })
    .unwrap();
    let definition = report.definition.unwrap();
    assert_eq!(definition["inputs"]["workflowPath"], ".github/workflows/release.yml");
    assert_eq!(report.created, [".projections/release-jobs/projection.json"]);
    let prompt = project_prompt(Some("release-jobs"), None, ".projections/release-jobs/projection.json");
    assert!(!prompt.contains("scaffold"), "{prompt}");
    assert!(prompt.contains(".projections/release-jobs/projection.json"), "{prompt}");
}

#[test]
fn starter_code_passes_strict_linters() {
    // Biome's and typescript-eslint's recommended rules flag non-null assertions (`x!.y`), and starter code lands in
    // repositories that run them on everything.
    let asserted = regex::Regex::new(r"[\w)\]]!(?:[.\[)\s;,]|$)").unwrap();
    for (name, template) in RENDERER.iter().filter(|(name, _)| name.ends_with(".ts") || name.ends_with(".tsx")) {
        for (number, line) in template.lines().enumerate() {
            let code = line.split("//").next().unwrap_or_default();
            assert!(!asserted.is_match(code), "{name}:{}: a non-null assertion: {line}", number + 1);
            // A suppression directive is a comment, so the whole line is checked for it.
            assert!(
                !code.contains("as any") && !line.contains("@ts-ignore"),
                "{name}:{}: {line}",
                number + 1
            );
        }
    }
}

#[test]
fn init_lays_a_projection_out_in_its_own_folder() {
    let repository = tempfile::tempdir().unwrap();
    let options = |comparator: bool, extractor: Option<Extractor>| Options {
        root: repository.path().to_path_buf(),
        id: Some("map".into()),
        title: None,
        extractor,
        renderer: None,
        comparator,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: crate::skill::install::Options {
            skip: true,
            ..Default::default()
        },
    };
    let report = init(options(false, Some(Extractor::Starter(Some(Language::Node))))).unwrap();
    assert_eq!(
        report.created,
        [".github/projections/map/projection.json", ".github/projections/map/extract.mjs"]
    );
    assert!(!repository.path().join(".github/projections/map.json").exists());
    // A comparator added later goes in the same folder, under its fixed name.
    let report = init(options(true, None)).unwrap();
    assert_eq!(report.updated, [".github/projections/map/projection.json"]);
    assert_eq!(
        report.created,
        [
            ".github/projections/map/comparator.yaml",
            ".github/projections/map/comparator.test.yaml"
        ]
    );
    assert_eq!(report.definition.unwrap()["comparator"], ".github/projections/map/comparator.yaml");
}

#[test]
fn init_adds_parts_to_a_flat_definition_where_it_is_and_refuses_one_in_both_layouts() {
    let repository = tempfile::tempdir().unwrap();
    let flat = repository.path().join(".github/projections/deps.json");
    fs::create_dir_all(flat.parent().unwrap()).unwrap();
    fs::write(
        &flat,
        r#"{"id": "deps", "title": "Deps", "extractor": "workspace-dependencies", "renderer": "graph"}"#,
    )
    .unwrap();
    let options = || Options {
        root: repository.path().to_path_buf(),
        id: Some("deps".into()),
        title: None,
        extractor: None,
        renderer: None,
        comparator: true,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: crate::skill::install::Options {
            skip: true,
            ..Default::default()
        },
    };
    let report = init(options()).unwrap();
    assert_eq!(report.updated, [".github/projections/deps.json"]);
    assert!(!repository.path().join(".github/projections/deps/projection.json").exists());

    fs::write(
        repository.path().join(".github/projections/deps/projection.json"),
        r#"{"id": "deps", "extractor": "workspace-dependencies", "renderer": "graph"}"#,
    )
    .unwrap();
    let error = init(options()).err().unwrap().to_string();
    assert!(error.contains("Projection deps is defined more than once"), "{error}");

    // Nor in the other definition directory, and the environment file is never a definition.
    let other = tempfile::tempdir().unwrap();
    for (path, text) in [
        (
            ".github/projections/deps.json",
            r#"{"id": "deps", "extractor": "workspace-dependencies", "renderer": "graph"}"#,
        ),
        (
            ".projections/deps/projection.json",
            r#"{"id": "deps", "extractor": "workspace-dependencies", "renderer": "graph"}"#,
        ),
        (
            ".github/projections/environment.json",
            r#"{"format": "projections.environment", "version": 0}"#,
        ),
    ] {
        fs::create_dir_all(other.path().join(path).parent().unwrap()).unwrap();
        fs::write(other.path().join(path), text).unwrap();
    }
    assert!(definition_file(other.path(), ".github/projections", "deps").is_err());
    assert_eq!(
        definition_file(other.path(), ".github/projections", "environment").unwrap(),
        ".github/projections/environment/projection.json"
    );
}

#[test]
fn a_file_init_writes_is_creatable_only_through_real_directories() {
    let repository = tempfile::tempdir().unwrap();
    let root = repository.path();
    fs::create_dir_all(root.join("a/b")).unwrap();
    fs::write(root.join("a/file"), "").unwrap();
    assert!(creatable(root, "a/b/new/x.json").is_ok(), "missing folders are made");
    let error = creatable(root, "a/file/x.json").unwrap_err().to_string();
    assert!(error.contains("nothing was written"), "{error}");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("b", root.join("a/linked")).unwrap();
        assert!(creatable(root, "a/linked/x.json").is_err());
    }
}

#[test]
fn init_writes_nothing_when_it_rejects_the_skill() {
    let options = |root: &Path, directory: Option<&str>| Options {
        root: root.to_path_buf(),
        id: Some("demo".into()),
        title: None,
        extractor: Some(Extractor::Command(json!(["perl", "x.pl"]))),
        renderer: None,
        comparator: false,
        definition_directory: ".github/projections".into(),
        checkout: None,
        skills: crate::skill::install::Options {
            directory: directory.map(str::to_owned),
            ..Default::default()
        },
    };
    let unchanged = |root: &Path| {
        fs::read_dir(root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>()
    };
    // An invalid --skills-dir.
    for directory in ["/tmp/elsewhere", "../elsewhere", "."] {
        let repository = tempfile::tempdir().unwrap();
        let error = init(options(repository.path(), Some(directory))).err().unwrap().to_string();
        assert!(error.contains("--skills-dir must be a directory inside the repository"), "{error}");
        assert!(unchanged(repository.path()).is_empty(), "{directory}");
    }
    // A file where the skill's directory, or Claude Code's (with --claude: Windows reads a path through a file as
    // missing, so without it no copy is wanted there), would go.
    let copy = Some(crate::skill::install::Claude::Copy);
    for (file, directory, claude) in [
        (".agents", None, None),
        (".github/skills", Some(".github/skills"), None),
        (".claude", None, copy),
    ] {
        let repository = tempfile::tempdir().unwrap();
        let path = repository.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "").unwrap();
        let before = unchanged(repository.path());
        let mut options = options(repository.path(), directory);
        options.skills.claude = claude;
        assert!(init(options).is_err(), "{file}");
        assert_eq!(unchanged(repository.path()), before, "{file}");
        assert!(!repository.path().join(".github/projections").exists(), "{file}");
    }
    // A directory where Claude Code's copy of the skill goes.
    let repository = tempfile::tempdir().unwrap();
    fs::create_dir_all(repository.path().join(".claude/skills/projections/SKILL.md")).unwrap();
    assert!(init(options(repository.path(), Some(".agents/skills"))).is_err());
    assert!(!repository.path().join(".github").exists());
    assert!(!repository.path().join(".agents").exists());
    // A symlink to nothing where the skill goes.
    #[cfg(unix)]
    {
        let repository = tempfile::tempdir().unwrap();
        let skill = repository.path().join(".agents/skills/projections");
        fs::create_dir_all(&skill).unwrap();
        std::os::unix::fs::symlink("missing", skill.join("SKILL.md")).unwrap();
        let error = init(options(repository.path(), None)).err().unwrap().to_string();
        assert!(error.contains("is a symlink to nothing"), "{error}");
        assert!(!repository.path().join(".github").exists());
        // Claude Code's directory a symlink that leads elsewhere, with --claude.
        let repository = tempfile::tempdir().unwrap();
        fs::create_dir(repository.path().join(".claude")).unwrap();
        std::os::unix::fs::symlink("../elsewhere", repository.path().join(".claude/skills")).unwrap();
        let mut claude = options(repository.path(), Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        assert!(init(claude).is_err());
        assert!(!repository.path().join(".github").exists());
        assert!(!repository.path().join(".agents").exists());
        // One that leads nowhere: a `..` out of a directory that doesn't exist.
        let repository = tempfile::tempdir().unwrap();
        fs::create_dir(repository.path().join(".claude")).unwrap();
        std::os::unix::fs::symlink("../missing/..", repository.path().join(".claude/skills")).unwrap();
        let mut claude = options(repository.path(), Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        let error = init(claude).err().unwrap().to_string();
        assert!(error.contains("must be a directory, not a symlink"), "{error}");
        assert!(!repository.path().join(".github").exists());
        assert!(!repository.path().join(".agents").exists());
        // But a `..` out of a directory install makes leads to the skills directory.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.agents/skills/projections/..", root.join(".claude/skills")).unwrap();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        init(claude).unwrap();
        assert!(root.join(".agents/skills/projections/SKILL.md").is_file());
        assert!(root.join(".claude/skills/projections/SKILL.md").is_file());
        // Nor through a link beside it.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        std::os::unix::fs::symlink(".", root.join(".agents/skills/alias")).unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.agents/skills/projections/../alias", root.join(".claude/skills")).unwrap();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        init(claude).unwrap();
        assert!(root.join(".claude/skills/projections/SKILL.md").is_file());
        // Nor one that leads there through more links than the system follows: install couldn't read it either.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        let mut target = "../.agents/skills".to_owned();
        for link in 0..41 {
            std::os::unix::fs::symlink(&target, root.join(format!(".claude/link{link}"))).unwrap();
            target = format!("link{link}");
        }
        std::os::unix::fs::symlink(&target, root.join(".claude/skills")).unwrap();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        assert!(init(claude).is_err());
        assert!(!root.join(".github").exists());
        assert!(!root.join(".agents/skills/projections").exists());
        // Nor through two chains of links that together are more than the system follows, once the skill is made.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        let skills = root.join(".agents/skills");
        fs::create_dir_all(&skills).unwrap();
        for chain in ["a", "b"] {
            std::os::unix::fs::symlink(".", skills.join(format!("{chain}0"))).unwrap();
            for link in 1..20 {
                std::os::unix::fs::symlink(format!("{chain}{}", link - 1), skills.join(format!("{chain}{link}"))).unwrap();
            }
        }
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.agents/skills/a19/projections/../b19", root.join(".claude/skills")).unwrap();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        assert!(init(claude).is_err());
        assert!(!root.join(".github").exists());
        assert!(!skills.join("projections").exists());
        // But one that leads to a copy install moves away from is no obstacle.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".github/skills/projections")).unwrap();
        fs::write(root.join(".github/skills/projections/SKILL.md"), crate::skill::skill()).unwrap();
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.github/skills", root.join(".claude/skills")).unwrap();
        init(options(root, Some(".agents/skills"))).unwrap();
        assert!(root.join(".agents/skills/projections/SKILL.md").is_file());
        assert!(!root.join(".github/skills/projections").exists());
        // But a link in it to such a copy stays, leading nowhere once the copy is moved, in a `.claude/skills` that is
        // itself a link: install would reject that after writing.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".github/skills/projections")).unwrap();
        fs::write(root.join(".github/skills/projections/SKILL.md"), crate::skill::skill()).unwrap();
        fs::create_dir_all(root.join("elsewhere")).unwrap();
        std::os::unix::fs::symlink("../.github/skills/projections", root.join("elsewhere/projections")).unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../elsewhere", root.join(".claude/skills")).unwrap();
        assert!(init(options(root, Some(".agents/skills"))).is_err());
        assert!(!root.join(".github/projections").exists());
        assert!(!root.join(".agents").exists());
        // And a copy Claude Code's mirror links its file to stays, so that link still leads somewhere.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".github/skills/projections")).unwrap();
        fs::write(root.join(".github/skills/projections/SKILL.md"), crate::skill::skill()).unwrap();
        fs::create_dir_all(root.join(".claude/skills/projections")).unwrap();
        std::os::unix::fs::symlink(
            root.join(".github/skills/projections/SKILL.md"),
            root.join(".claude/skills/projections/SKILL.md"),
        )
        .unwrap();
        init(options(root, Some(".agents/skills"))).unwrap();
        assert!(root.join(".agents/skills/projections/SKILL.md").is_file());
        assert!(root.join(".claude/skills/projections/SKILL.md").is_file());
        // On a filesystem that tells case apart, a symlink named like the repository's directory in other case is
        // another entry, not that directory: `.claude/skills` leading to `.AGENTS/skills` still leads nowhere.
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("repo");
        fs::create_dir(&root).unwrap();
        let ignores_case = parent.path().join("REPO").exists();
        if !ignores_case {
            std::os::unix::fs::symlink("repo", parent.path().join("REPO")).unwrap();
            fs::create_dir(root.join(".claude")).unwrap();
            std::os::unix::fs::symlink("../.AGENTS/skills", root.join(".claude/skills")).unwrap();
            let mut claude = options(&root, Some(".agents/skills"));
            claude.skills.claude = Some(crate::skill::install::Claude::Copy);
            assert!(init(claude).is_err());
            assert!(!root.join(".github").exists());
            assert!(!root.join(".agents").exists());
        }
        // A link of its file to the skill's, which install writes first, leads there by then.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".claude/skills/projections")).unwrap();
        std::os::unix::fs::symlink(
            root.join(".agents/skills/projections/SKILL.md"),
            root.join(".claude/skills/projections/SKILL.md"),
        )
        .unwrap();
        init(options(root, Some(".agents/skills"))).unwrap();
        assert!(root.join(".claude/skills/projections/SKILL.md").is_file());
        // But not when install leaves the skill unwritten: its directory a link to nothing.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        std::os::unix::fs::symlink(root.join("missing"), root.join(".agents/skills/projections")).unwrap();
        fs::create_dir_all(root.join(".claude/skills/projections")).unwrap();
        std::os::unix::fs::symlink(
            root.join(".agents/skills/projections/SKILL.md"),
            root.join(".claude/skills/projections/SKILL.md"),
        )
        .unwrap();
        assert!(init(options(root, Some(".agents/skills"))).is_err());
        assert!(!root.join(".github").exists());
        // With --claude link, a mirror of nothing but a link to a moved copy becomes a link to the skill, so that copy
        // is removed as the duplicate it then is.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".github/skills/projections")).unwrap();
        fs::write(root.join(".github/skills/projections/SKILL.md"), crate::skill::skill()).unwrap();
        fs::create_dir_all(root.join(".claude/skills/projections")).unwrap();
        std::os::unix::fs::symlink(
            root.join(".github/skills/projections/SKILL.md"),
            root.join(".claude/skills/projections/SKILL.md"),
        )
        .unwrap();
        let mut linking = options(root, Some(".agents/skills"));
        linking.skills.claude = Some(crate::skill::install::Claude::Link);
        init(linking).unwrap();
        assert!(!root.join(".github/skills/projections").exists());
        assert!(fs::symlink_metadata(root.join(".claude/skills/projections")).unwrap().is_symlink());
        assert!(root.join(".claude/skills/projections/SKILL.md").is_file());
        // Nor is one the new skill goes inside, which then stays.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir_all(root.join(".github/skills/projections")).unwrap();
        fs::write(root.join(".github/skills/projections/SKILL.md"), crate::skill::skill()).unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.github/skills", root.join(".claude/skills")).unwrap();
        assert!(init(options(root, Some(".github/skills/projections"))).is_err());
        assert!(!root.join(".github/projections").exists());
        assert!(!root.join(".github/skills/projections/projections").exists());
        // Nor one that leads through a file, even by a `..` out of it: nothing is below a file.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::write(root.join("blocker"), "").unwrap();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../blocker/../.agents/skills", root.join(".claude/skills")).unwrap();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        assert!(init(claude).is_err());
        assert!(!root.join(".github").exists());
        assert!(!root.join(".agents").exists());
        // One that leads to the skills directory only in letter case is that directory only where the filesystem
        // ignores case: elsewhere it leads nowhere, so init rejects it before writing anything.
        let repository = tempfile::tempdir().unwrap();
        let root = repository.path();
        fs::create_dir(root.join(".claude")).unwrap();
        std::os::unix::fs::symlink("../.AGENTS/skills", root.join(".claude/skills")).unwrap();
        let ignores_case = root.join(".CLAUDE").exists();
        let mut claude = options(root, Some(".agents/skills"));
        claude.skills.claude = Some(crate::skill::install::Claude::Copy);
        match init(claude) {
            Ok(_) => assert!(ignores_case, "a dangling .claude/skills was accepted"),
            Err(error) => {
                assert!(!ignores_case, "{error}");
                assert!(!root.join(".github").exists());
                assert!(!root.join(".agents").exists());
            }
        }
        // Claude Code's directory a symlink loop.
        let repository = tempfile::tempdir().unwrap();
        fs::create_dir(repository.path().join(".claude")).unwrap();
        std::os::unix::fs::symlink("skills", repository.path().join(".claude/skills")).unwrap();
        let error = init(options(repository.path(), None)).err().unwrap().to_string();
        assert!(error.contains("symlink loop"), "{error}");
        assert!(!repository.path().join(".github").exists());
        assert!(!repository.path().join(".agents").exists());
    }
    // The skill inside Claude Code's copy of it.
    let repository = tempfile::tempdir().unwrap();
    let mut inside = options(repository.path(), Some(".claude/skills/projections/SKILL.md"));
    inside.skills.claude = Some(crate::skill::install::Claude::Copy);
    let error = init(inside).err().unwrap().to_string();
    assert!(error.contains("Claude Code's copy"), "{error}");
    assert!(unchanged(repository.path()).is_empty());
    // But a skills directory beside its file, inside its directory, is no conflict.
    let repository = tempfile::tempdir().unwrap();
    let mut beside = options(repository.path(), Some(".claude/skills/projections/custom"));
    beside.skills.claude = Some(crate::skill::install::Claude::Copy);
    init(beside).unwrap();
    assert!(
        repository
            .path()
            .join(".claude/skills/projections/custom/projections/SKILL.md")
            .is_file()
    );
    assert!(repository.path().join(".claude/skills/projections/SKILL.md").is_file());
    // Or inside one only in letter case, which Windows and macOS take for the same path.
    let repository = tempfile::tempdir().unwrap();
    let error = init(options(repository.path(), Some(".GITHUB/projections/demo/projection.json")))
        .err()
        .unwrap()
        .to_string();
    assert!(error.contains("nothing was written"), "{error}");
    assert!(unchanged(repository.path()).is_empty());
    // The skill inside Claude Code's copy of it only in letter case, the same folder on Windows and macOS.
    let repository = tempfile::tempdir().unwrap();
    let mut inside = options(repository.path(), Some(".CLAUDE/skills/projections/SKILL.md"));
    inside.skills.claude = Some(crate::skill::install::Claude::Copy);
    assert!(init(inside).is_err());
    assert!(unchanged(repository.path()).is_empty());
    // A skills directory `.CLAUDE/skills` with a file at `.claude`: Claude Code's copy can't be made where the
    // filesystem tells them apart, nor the skill where it doesn't.
    let repository = tempfile::tempdir().unwrap();
    fs::write(repository.path().join(".claude"), "").unwrap();
    let mut claude = options(repository.path(), Some(".CLAUDE/skills"));
    claude.skills.claude = Some(crate::skill::install::Claude::Copy);
    assert!(init(claude).is_err());
    assert!(!repository.path().join(".github").exists());
    // A skills directory inside a file init writes.
    let repository = tempfile::tempdir().unwrap();
    let error = init(options(repository.path(), Some(".github/projections/demo/projection.json")))
        .err()
        .unwrap()
        .to_string();
    assert!(error.contains("nothing was written"), "{error}");
    assert!(unchanged(repository.path()).is_empty());
}
