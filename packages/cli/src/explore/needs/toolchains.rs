//! The toolchain need detector: what a proposal's toolchain needs installed before it can extract, as
//! `projections doctor` finds it for an adopted definition: a `dotnet` with an SDK the project's `global.json` accepts
//! (and its target framework's runtime, when its build runs the application), the rustup toolchain its
//! `rust-toolchain.toml` pins, a Python as new as the project's `requires-python` for one that parses with Python, a
//! `go` as new as the Go module's `go.mod` requires for one that runs Go, a `java` 17 or newer outside the checkout for
//! `jpa-schema`, and each program its extractor runs
//! (`terraform`, `helm`). Each is an `install` need, beside those the TypeScript
//! proposals find.

use crate::doctor::{dotnet, go, java, python, toolchains};
use serde_json::Value;
use std::path::Path;

/// The toolchain detector: an `install` need for each toolchain the candidate's definition needs and this machine
/// lacks.
pub(super) fn detect(root: &Path, files: &[String], candidate: &Value) -> Vec<super::Need> {
    let project = crate::project::directory(root);
    let variable = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    of(root, &project, files, &candidate["definition"], variable)
        .into_iter()
        .map(|message| super::Need::new(super::Kind::Install, message))
        .collect()
}

/// What the `definition` of the project at `project`, in the checkout at `root`, needs installed; `variable` reads
/// this process's environment.
fn of(root: &Path, project: &Path, files: &[String], definition: &Value, variable: impl Fn(&str) -> Option<String> + Copy) -> Vec<String> {
    let mut found: Vec<String> = dotnet::need(root, project, definition).into_iter().collect();
    found.extend(dotnet::runtime_need(root, project, definition));
    found.extend(python::need(root, project, definition));
    found.extend(go::need(root, project, definition));
    found.extend(java::need(root, project, files, definition));
    found.extend(crate::doctor::programs::missing(root, project, definition, variable));
    // rustup reads the pin from where Cargo runs: the manifest's directory, or above it.
    let manifest = definition["inputs"]["manifestPath"]
        .as_str()
        .and_then(|manifest| project.join(manifest).parent().map(Path::to_owned))
        .unwrap_or_else(|| project.to_owned());
    let pinned = toolchains::pinned_toolchain(&manifest);
    found.extend(
        toolchains::rustup_toolchain(definition, pinned, toolchains::granted(definition, variable))
            .and_then(|item| item["message"].as_str().map(str::to_owned)),
    );
    found
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn proposals_need_the_toolchain_their_project_pins() {
        let project = tempfile::tempdir().unwrap();
        let rustup = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(rustup.path().join("toolchains/1.90.0-x86_64-unknown-linux-gnu")).unwrap();
        std::fs::write(project.path().join("rust-toolchain.toml"), "[toolchain]\nchannel = \"1.91.0\"\n").unwrap();
        let home = rustup.path().to_string_lossy().into_owned();
        let variable = |name: &str| (name == "RUSTUP_HOME").then(|| home.clone());
        let deps = json!({"id": "cargo-dependencies", "extractor": "cargo-dependencies", "execution": {"environment": ["RUSTUP_HOME"]}});
        let found = super::of(project.path(), project.path(), &[], &deps, variable);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].contains("rustup toolchain install 1.91.0"), "{found:?}");
        std::fs::write(project.path().join("rust-toolchain.toml"), "[toolchain]\nchannel = \"1.90.0\"\n").unwrap();
        assert!(super::of(project.path(), project.path(), &[], &deps, variable).is_empty());

        // A .NET proposal whose dotnet isn't there needs it.
        let missing = rustup.path().join("missing").join("dotnet").display().to_string();
        let api = json!({"extractor": "dotnet-public-api", "inputs": {"project": "App.csproj", "dotnet": missing}});
        let found = super::of(project.path(), project.path(), &[], &api, variable);
        assert!(found[0].contains(&missing), "{found:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_python_api_proposal_needs_the_python_its_project_requires() {
        use std::os::unix::fs::PermissionsExt;
        let tools = tempfile::tempdir().unwrap();
        let python = tools.path().join("python3.12");
        std::fs::write(&python, "#!/bin/sh\necho 'Python 3.12.3'\n").unwrap();
        std::fs::set_permissions(&python, std::fs::Permissions::from_mode(0o755)).unwrap();
        let project = tempfile::tempdir().unwrap();
        std::fs::write(
            project.path().join("pyproject.toml"),
            "[project]\nname = \"app\"\nrequires-python = \">=3.14\"\n",
        )
        .unwrap();
        let api = json!({"extractor": "python-public-api", "inputs": {"python": python.display().to_string()}});
        let found = super::of(project.path(), project.path(), &[], &api, |_| None);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].contains("pyproject.toml requires Python >=3.14"), "{found:?}");
        assert!(found[0].contains("set inputs.python"), "{found:?}");
    }

    #[cfg(unix)]
    #[test]
    fn proposals_need_the_runtime_their_build_runs_the_application_on() {
        use std::os::unix::fs::PermissionsExt;
        let tools = tempfile::tempdir().unwrap();
        let dotnet = tools.path().join("dotnet");
        std::fs::write(
            &dotnet,
            "#!/bin/sh\ncase \"$1\" in\n--list-sdks) echo '11.0.100 [/opt/dotnet/sdk]';;\n--list-runtimes) echo 'Microsoft.NETCore.App 11.0.0 [/opt/dotnet/shared]';;\nesac\n",
        )
        .unwrap();
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        let project = tempfile::tempdir().unwrap();
        std::fs::write(
            project.path().join("Api.csproj"),
            "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include=\"Microsoft.Extensions.ApiDescription.Server\" /></ItemGroup></Project>",
        )
        .unwrap();
        let api = json!({"extractor": "dotnet-public-api", "inputs": {"project": "Api.csproj", "dotnet": dotnet.display().to_string()}});
        let found = super::of(project.path(), project.path(), &[], &api, |_| None);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].contains("install the .NET 10.0 runtime or SDK"), "{found:?}");
    }
}
