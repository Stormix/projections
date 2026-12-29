//! The runtime of a .NET project's target framework, when its build runs the application it builds (to generate an
//! OpenAPI document): an SDK of a later .NET builds it, but doesn't include that runtime, so the build fails with "You
//! must install or update .NET to run this application".

use super::msbuild::Msbuild;
use super::{BUILTINS, Version, built, executable, host_list};
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};

/// The package whose build step runs the application it builds, on its target framework's runtime, to write its
/// OpenAPI document, unless `OpenApiGenerateDocuments` is false.
const OPENAPI_AT_BUILD: &str = "Microsoft.Extensions.ApiDescription.Server";

/// Projects followed at most from a built project through its project references, transitively.
const MAX_PROJECTS: usize = 64;

/// The .NET built-ins whose extraction a prebuilt C# program draws, and the .NET major version it runs on, or any later
/// one. Interim, while the CLI bundles them (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAMS: [&str; 3] = ["dotnet-di", "dotnet-public-api", "efcore-schema"];
const PROGRAM_RUNTIME: u64 = 10;

/// Whether the checkout at `project` may have what `inputs` name for a program to read: its project, when it names one.
/// An assembly read alone is often a prepare step's output (`execution.buildOutputs`), which a clean checkout doesn't
/// have yet, so it's taken to be there: the runtime check errs toward telling.
fn subject_present(project: &Path, inputs: &Value) -> bool {
    inputs["project"].as_str().is_none_or(|path| project.join(path).exists())
}

/// What `installed` has instead of a .NET runtime the C# programs run on (`PROGRAM_RUNTIME` or later), when it lacks one.
fn program_runtime_missing(installed: &[(String, String)]) -> Option<String> {
    const FRAMEWORK: &str = "Microsoft.NETCore.App";
    let has: Vec<&str> = installed
        .iter()
        .filter(|(name, _)| name == FRAMEWORK)
        .map(|(_, version)| version.as_str())
        .collect();
    if has
        .iter()
        .any(|version| Version::parse(version).is_some_and(|version| version.major >= PROGRAM_RUNTIME))
    {
        return None;
    }
    Some(if has.is_empty() {
        format!("no {FRAMEWORK} runtime")
    } else {
        format!("only {FRAMEWORK} {}", has.join(", "))
    })
}

/// What the .NET built-in `definition` of the project at `project`, in the checkout at `root`, needs installed to
/// build a project whose build runs the application it builds (generating an OpenAPI document), or one that
/// references such a project, which its build builds too (an Aspire AppHost referencing its web project): the target
/// framework's runtime, which an SDK of a later .NET doesn't provide. `None` when every runtime is there, when the
/// build runs nothing (or may not: a property it depends on is set to turn it off anywhere), when the definition only
/// restores or reads a snapshot or assembly, or when telling would mean running the checkout's own `dotnet` (or there
/// is none, which [`super::need`] reports).
pub(crate) fn runtime_need(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let id = definition["extractor"].as_str()?;
    if !BUILTINS.contains(&id) || id == "nuget-dependencies" || !crate::extractors::requires_trust(definition) {
        return None;
    }
    let inputs = &definition["inputs"];
    let dotnet = executable(root, inputs)?.ok()?;
    let mut installed: Option<Option<Vec<(String, String)>>> = None;
    // A definition whose project the checkout lacks is empty without running the program, as the bridge returns it.
    if PROGRAMS.contains(&id) && subject_present(project, inputs) {
        let listed = installed.get_or_insert_with(|| runtimes(&dotnet)).as_deref();
        if let Some(missing) = listed.and_then(program_runtime_missing) {
            return Some(format!(
                "{id} runs on the .NET {PROGRAM_RUNTIME} runtime, but {} has {missing}: install the .NET {PROGRAM_RUNTIME} runtime alongside your app's SDK (https://dotnet.microsoft.com/download/dotnet/{PROGRAM_RUNTIME}.0)",
                dotnet.display()
            ));
        }
    }
    let checkout = root.canonicalize().ok()?;
    let base = project.canonicalize().ok()?;
    built(id, inputs)?.into_iter().find_map(|file| {
        let start = project.join(&file).canonicalize().ok()?;
        // The project built, then each project it references, nearest first: its build builds them too, for the target
        // frameworks of the referencing project's build they are nearest to.
        let mut queue = VecDeque::from([(start.clone(), None::<String>, None::<Vec<(u64, u64)>>)]);
        // Each project reached, with the frameworks it has been read for: another path that builds it for another
        // framework reads it again for that one.
        let mut seen: Vec<(PathBuf, Vec<(u64, u64)>)> = vec![(start, Vec::new())];
        while let Some((path, via, referencing)) = queue.pop_front() {
            let Some(msbuild) = Msbuild::read(root, &path) else { continue };
            let frameworks = msbuild.target_frameworks();
            let built: Vec<(String, u64, u64)> = match &referencing {
                // `inputs.framework` builds only that one of the built project's several.
                None => frameworks
                    .into_iter()
                    .filter(|(written, ..)| inputs["framework"].as_str().is_none_or(|selected| selected.eq_ignore_ascii_case(written)))
                    .collect(),
                Some(versions) => nearest(frameworks, versions),
            };
            let versions: Vec<(u64, u64)> = built.iter().map(|(_, major, minor)| (*major, *minor)).collect();
            let directory = path.parent()?.to_owned();
            for reference in msbuild.project_references() {
                let Ok(canonical) = directory.join(&reference).canonicalize() else { continue };
                if !canonical.starts_with(&checkout) {
                    continue;
                }
                let distinct = seen.len();
                let new: Vec<(u64, u64)> = match seen.iter_mut().find(|(project, _)| *project == canonical) {
                    Some((_, read)) => {
                        let new: Vec<(u64, u64)> = versions.iter().filter(|version| !read.contains(version)).copied().collect();
                        // Read for every framework once already (or for unknown ones): nothing more to read.
                        if new.is_empty() || read.is_empty() {
                            continue;
                        }
                        read.extend(&new);
                        new
                    }
                    None if distinct < MAX_PROJECTS => {
                        seen.push((canonical.clone(), versions.clone()));
                        versions.clone()
                    }
                    None => continue,
                };
                let shown = canonical.strip_prefix(&base).unwrap_or(&canonical).to_string_lossy().replace('\\', "/");
                queue.push_back((canonical, Some(shown), Some(new)));
            }
            let off = msbuild.assignments("OpenApiGenerateDocuments").iter().any(|value| value.eq_ignore_ascii_case("false"));
            if off || !msbuild.references(OPENAPI_AT_BUILD) {
                continue;
            }
            let installed = installed.get_or_insert_with(|| runtimes(&dotnet)).as_deref()?;
            if let Some(missing) = missing(&msbuild, installed, built) {
                let subject = match &via {
                    None => format!("{file} targets {}", missing.written),
                    Some(referenced) => format!(
                        "{file} references {referenced}, which its build builds; {referenced} targets {}",
                        missing.written
                    ),
                };
                let Missing { framework, major, minor, has, .. } = missing;
                // The ASP.NET Core runtime download includes Microsoft.AspNetCore.App; the .NET runtime's doesn't.
                let runtime = if framework == "Microsoft.AspNetCore.App" {
                    "ASP.NET Core runtime"
                } else {
                    "runtime"
                };
                let fails = "so .NET extraction fails with \"You must install or update .NET to run this application\"";
                return Some(format!(
                    "{subject}, and its build runs the application ({OPENAPI_AT_BUILD}, to generate its OpenAPI document) on the {framework} {major}.{minor} runtime, but {} has {has}, {fails}: install the .NET {major}.{minor} {runtime} or SDK (https://dotnet.microsoft.com/download/dotnet/{major}.{minor})",
                    dotnet.display()
                ));
            }
        }
        None
    })
}

/// The target frameworks of a referenced project that a build for each of the referencing project's `versions` builds:
/// the latest not later than it, as a project reference picks the nearest compatible framework. All of them when the
/// referencing project's aren't known, or none is compatible.
fn nearest(frameworks: Vec<(String, u64, u64)>, versions: &[(u64, u64)]) -> Vec<(String, u64, u64)> {
    let mut built: Vec<(String, u64, u64)> = Vec::new();
    for version in versions {
        let found = frameworks
            .iter()
            .filter(|(_, major, minor)| (*major, *minor) <= *version)
            .max_by_key(|(_, major, minor)| (*major, *minor));
        if let Some(found) = found
            && !built.contains(found)
        {
            built.push(found.clone());
        }
    }
    if built.is_empty() { frameworks } else { built }
}

/// A shared framework a project's target framework runs on that isn't installed.
struct Missing {
    /// The target framework, as written (`net10.0`).
    written: String,
    framework: &'static str,
    major: u64,
    minor: u64,
    /// What is installed of it instead.
    has: String,
}

/// The first shared framework one of the `built` target frameworks of the project runs on that isn't among
/// `installed`, as `dotnet --list-runtimes` lists them.
fn missing(msbuild: &Msbuild, installed: &[(String, String)], built: Vec<(String, u64, u64)>) -> Option<Missing> {
    let mut frameworks = vec!["Microsoft.NETCore.App"];
    if msbuild.web() {
        frameworks.push("Microsoft.AspNetCore.App");
    }
    let major_roll = msbuild
        .assignments("RollForward")
        .iter()
        .any(|policy| policy.eq_ignore_ascii_case("Major") || policy.eq_ignore_ascii_case("LatestMajor"));
    built.into_iter().find_map(|(written, major, minor)| {
        let accepts = |version: &Version| (version.major == major && version.minor >= minor) || (major_roll && version.major > major);
        let framework = *frameworks.iter().find(|framework| {
            !installed
                .iter()
                .any(|(name, version)| name == *framework && Version::parse(version).is_some_and(|version| accepts(&version)))
        })?;
        let has: Vec<&str> = installed
            .iter()
            .filter(|(name, _)| name == framework)
            .map(|(_, version)| version.as_str())
            .collect();
        let has = if has.is_empty() {
            format!("no {framework} runtime")
        } else {
            format!("only {framework} {}", has.join(", "))
        };
        Some(Missing {
            written,
            framework,
            major,
            minor,
            has,
        })
    })
}

/// The shared frameworks `dotnet --list-runtimes` reports, as (name, version), or `None` when it can't tell.
fn runtimes(dotnet: &Path) -> Option<Vec<(String, String)>> {
    let output = host_list(dotnet, "--list-runtimes")?;
    Some(
        output
            .lines()
            .filter_map(|line| {
                let mut words = line.split_whitespace();
                let (name, version) = (words.next()?, words.next()?);
                Version::parse(version).map(|_| (name.to_owned(), version.to_owned()))
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    /// A `dotnet` that lists `sdks` and `runtimes`, as `dotnet --list-sdks` and `--list-runtimes` print them.
    #[cfg(unix)]
    fn fake_dotnet(directory: &std::path::Path, sdks: &str, runtimes: &[&str]) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let dotnet = directory.join("dotnet");
        let runtimes: String = runtimes
            .iter()
            .map(|runtime| format!("echo '{runtime} [/opt/dotnet/shared]'\n"))
            .collect();
        std::fs::write(
            &dotnet,
            format!("#!/bin/sh\ncase \"$1\" in\n--list-sdks) echo '{sdks} [/opt/dotnet/sdk]';;\n--list-runtimes)\n{runtimes};;\nesac\n"),
        )
        .unwrap();
        std::fs::set_permissions(&dotnet, std::fs::Permissions::from_mode(0o755)).unwrap();
        dotnet
    }

    #[cfg(unix)]
    #[test]
    fn a_built_in_drawn_by_a_csharp_program_needs_the_dotnet_10_runtime() {
        let tools = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let checkout = root.path();
        std::fs::write(checkout.join("App.csproj"), "<Project Sdk=\"Microsoft.NET.Sdk\" />").unwrap();
        let need = |extractor: &str, runtimes: &[&str], name: &str| {
            let directory = tools.path().join(name);
            std::fs::create_dir_all(&directory).unwrap();
            let dotnet = fake_dotnet(&directory, "8.0.400", runtimes);
            let inputs = json!({"project": "App.csproj", "dotnet": dotnet.display().to_string()});
            super::runtime_need(checkout, checkout, &json!({"extractor": extractor, "inputs": inputs}))
        };
        let missing = need(
            "efcore-schema",
            &["Microsoft.NETCore.App 8.0.12", "Microsoft.NETCore.App 9.0.3"],
            "eight",
        )
        .unwrap();
        assert!(missing.starts_with("efcore-schema runs on the .NET 10 runtime, but "), "{missing}");
        assert!(missing.contains("has only Microsoft.NETCore.App 8.0.12, 9.0.3"), "{missing}");
        assert!(
            missing.contains("install the .NET 10 runtime alongside your app's SDK"),
            "{missing}"
        );
        assert_eq!(
            need(
                "efcore-schema",
                &["Microsoft.NETCore.App 8.0.12", "Microsoft.NETCore.App 10.0.1"],
                "ten"
            ),
            None
        );
        assert_eq!(need("efcore-schema", &["Microsoft.NETCore.App 11.0.0"], "eleven"), None);
        assert!(
            need("dotnet-di", &["Microsoft.NETCore.App 8.0.12"], "di")
                .unwrap()
                .starts_with("dotnet-di runs on the .NET 10 runtime, but ")
        );
        // A snapshot and a missing project run no program.
        let skipped = |inputs: serde_json::Value| {
            let directory = tools.path().join("skipped");
            std::fs::create_dir_all(&directory).unwrap();
            let dotnet = fake_dotnet(&directory, "8.0.400", &["Microsoft.NETCore.App 8.0.12"]);
            let mut inputs = inputs;
            inputs["dotnet"] = json!(dotnet.display().to_string());
            super::runtime_need(checkout, checkout, &json!({"extractor": "dotnet-di", "inputs": inputs}))
        };
        assert_eq!(skipped(json!({"snapshot": "exports/di.json"})), None);
        assert_eq!(skipped(json!({"project": "Missing/Missing.csproj"})), None);
        // An assembly read alone may be a prepare step's output, not yet built: its runtime is checked all the same.
        assert!(skipped(json!({"assembly": "bin/Missing.dll"})).is_some());
        assert!(
            need("dotnet-public-api", &["Microsoft.NETCore.App 8.0.12"], "api")
                .unwrap()
                .starts_with("dotnet-public-api runs on the .NET 10 runtime, but ")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_build_that_runs_the_application_needs_its_target_frameworks_runtime() {
        let tools = tempfile::tempdir().unwrap();
        let later = tools.path().join("later");
        let both = tools.path().join("both");
        std::fs::create_dir_all(&later).unwrap();
        std::fs::create_dir_all(&both).unwrap();
        let later = fake_dotnet(
            &later,
            "11.0.100",
            &["Microsoft.AspNetCore.App 11.0.0", "Microsoft.NETCore.App 11.0.0"],
        );
        let both = fake_dotnet(
            &both,
            "11.0.100",
            &[
                "Microsoft.AspNetCore.App 10.0.3",
                "Microsoft.NETCore.App 10.0.3",
                "Microsoft.NETCore.App 11.0.0",
            ],
        );
        let root = tempfile::tempdir().unwrap();
        let checkout = root.path();
        std::fs::create_dir_all(checkout.join("src/Web")).unwrap();
        std::fs::write(
            checkout.join("Directory.Build.props"),
            "<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>",
        )
        .unwrap();
        let web = |references: &str| {
            std::fs::write(
                checkout.join("src/Web/Web.csproj"),
                format!("<Project Sdk=\"Microsoft.NET.Sdk.Web\"><ItemGroup>{references}</ItemGroup></Project>"),
            )
            .unwrap();
        };
        let need = |extractor: &str, dotnet: &std::path::Path| {
            let inputs = match extractor {
                "nuget-dependencies" => json!({"projects": ["src/Web/Web.csproj"], "dotnet": dotnet.display().to_string()}),
                _ => json!({"project": "src/Web/Web.csproj", "dotnet": dotnet.display().to_string()}),
            };
            super::runtime_need(checkout, checkout, &json!({"extractor": extractor, "inputs": inputs}))
        };
        let openapi = "<PackageReference Include=\"Microsoft.Extensions.ApiDescription.Server\" />";
        web(openapi);
        for extractor in ["dotnet-di", "dotnet-public-api", "efcore-schema"] {
            let missing = need(extractor, &later).unwrap_or_else(|| panic!("{extractor}"));
            assert!(
                missing.starts_with(
                    "src/Web/Web.csproj targets net10.0, and its build runs the application (Microsoft.Extensions.ApiDescription.Server"
                ),
                "{missing}"
            );
            assert!(missing.contains("Microsoft.NETCore.App 10.0 runtime, but"), "{missing}");
            assert!(missing.contains("has only Microsoft.NETCore.App 11.0.0"), "{missing}");
            assert!(missing.contains("install the .NET 10.0 runtime or SDK"), "{missing}");
        }
        // A project that references it builds it too, as an Aspire AppHost builds its web project, however the
        // reference's path is written.
        std::fs::create_dir_all(checkout.join("src/AppHost")).unwrap();
        std::fs::write(
            checkout.join("src/AppHost/AppHost.csproj"),
            "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><ItemGroup><ProjectReference Include=\"..\\Web\\Web.csproj\" /></ItemGroup></Project>",
        )
        .unwrap();
        let apphost = |dotnet: &std::path::Path| {
            let inputs = json!({"project": "src/AppHost/AppHost.csproj", "dotnet": dotnet.display().to_string()});
            super::runtime_need(checkout, checkout, &json!({"extractor": "dotnet-public-api", "inputs": inputs}))
        };
        let missing = apphost(&later).unwrap();
        assert!(
            missing.starts_with(
                "src/AppHost/AppHost.csproj references src/Web/Web.csproj, which its build builds; src/Web/Web.csproj targets net10.0, and its build runs the application"
            ),
            "{missing}"
        );
        assert!(missing.contains("install the .NET 10.0 runtime or SDK"), "{missing}");
        assert_eq!(apphost(&both), None);
        // The referenced project reads the Directory.Build.props above it, not the referencing project's.
        std::fs::write(
            checkout.join("src/AppHost/Directory.Build.props"),
            "<Project><PropertyGroup><OpenApiGenerateDocuments>false</OpenApiGenerateDocuments></PropertyGroup></Project>",
        )
        .unwrap();
        assert!(apphost(&later).is_some());
        std::fs::remove_file(checkout.join("src/AppHost/Directory.Build.props")).unwrap();
        // A reference builds only the referenced framework nearest to the referencing project's.
        std::fs::write(checkout.join("Directory.Build.props"), "<Project />").unwrap();
        std::fs::write(
            checkout.join("src/Web/Web.csproj"),
            format!("<Project Sdk=\"Microsoft.NET.Sdk.Web\"><PropertyGroup><TargetFrameworks>net8.0;net11.0</TargetFrameworks></PropertyGroup><ItemGroup>{openapi}</ItemGroup></Project>"),
        )
        .unwrap();
        std::fs::write(
            checkout.join("src/AppHost/AppHost.csproj"),
            "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><PropertyGroup><TargetFramework>net11.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include=\"../Web/Web.csproj\" /></ItemGroup></Project>",
        )
        .unwrap();
        assert_eq!(apphost(&later), None);
        // A reference a condition applies to may not be built.
        std::fs::write(
            checkout.join("src/AppHost/AppHost.csproj"),
            "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><ItemGroup Condition=\"'$(Legacy)' == 'true'\"><ProjectReference Include=\"../Web/Web.csproj\" /></ItemGroup><ItemGroup><ProjectReference Include=\"../Web/Web.csproj\" Condition=\"false\" /></ItemGroup></Project>",
        )
        .unwrap();
        assert_eq!(apphost(&later), None);
        // A project two paths build for different frameworks is read for each. Its 11.0 runtime runs the built-in's
        // program, but no net10.0 build.
        let eight = tools.path().join("eight");
        std::fs::create_dir_all(&eight).unwrap();
        let eight = fake_dotnet(
            &eight,
            "11.0.100",
            &[
                "Microsoft.AspNetCore.App 8.0.10",
                "Microsoft.NETCore.App 8.0.10",
                "Microsoft.NETCore.App 11.0.0",
            ],
        );
        std::fs::create_dir_all(checkout.join("src/Old")).unwrap();
        std::fs::create_dir_all(checkout.join("src/New")).unwrap();
        let library = |framework: &str| {
            format!(
                "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>{framework}</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include=\"../Web/Web.csproj\" /></ItemGroup></Project>"
            )
        };
        std::fs::write(checkout.join("src/Old/Old.csproj"), library("net8.0")).unwrap();
        std::fs::write(checkout.join("src/New/New.csproj"), library("net10.0")).unwrap();
        std::fs::write(
            checkout.join("src/Web/Web.csproj"),
            format!("<Project Sdk=\"Microsoft.NET.Sdk.Web\"><PropertyGroup><TargetFrameworks>net8.0;net10.0</TargetFrameworks></PropertyGroup><ItemGroup>{openapi}</ItemGroup></Project>"),
        )
        .unwrap();
        std::fs::write(
            checkout.join("src/AppHost/AppHost.csproj"),
            "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include=\"../Old/Old.csproj\" /><ProjectReference Include=\"../New/New.csproj\" /></ItemGroup></Project>",
        )
        .unwrap();
        let missing = apphost(&eight).unwrap();
        assert!(missing.contains("src/Web/Web.csproj targets net10.0"), "{missing}");
        std::fs::write(
            checkout.join("Directory.Build.props"),
            "<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>",
        )
        .unwrap();
        web(openapi);
        // A restore runs nothing, and an installed 10.0 runtime is enough.
        assert_eq!(need("nuget-dependencies", &later), None);
        assert_eq!(need("dotnet-di", &both), None);
        // An ASP.NET Core application needs that shared framework too.
        let aspnet = fake_dotnet(tools.path(), "11.0.100", &["Microsoft.NETCore.App 10.0.3"]);
        let missing = need("dotnet-di", &aspnet).unwrap();
        assert!(missing.contains("no Microsoft.AspNetCore.App runtime"), "{missing}");
        assert!(missing.contains("install the .NET 10.0 ASP.NET Core runtime or SDK"), "{missing}");
        // A build that runs nothing, or that doesn't generate the document, doesn't need it.
        web("<PackageReference Include=\"Swashbuckle.AspNetCore\" />");
        assert_eq!(need("dotnet-di", &later), None);
        web(&format!(
            "{openapi}</ItemGroup><PropertyGroup><OpenApiGenerateDocuments>false</OpenApiGenerateDocuments></PropertyGroup><ItemGroup>"
        ));
        assert_eq!(need("dotnet-di", &later), None);
        // A target file that turns generation off, however the project sets it.
        web(&format!(
            "{openapi}</ItemGroup><PropertyGroup><OpenApiGenerateDocuments>true</OpenApiGenerateDocuments></PropertyGroup><ItemGroup>"
        ));
        std::fs::write(
            checkout.join("Directory.Build.targets"),
            "<Project><PropertyGroup><OpenApiGenerateDocuments>false</OpenApiGenerateDocuments></PropertyGroup></Project>",
        )
        .unwrap();
        assert_eq!(need("dotnet-di", &later), None);
        std::fs::remove_file(checkout.join("Directory.Build.targets")).unwrap();
        // References however they are quoted and spaced, but not those commented out.
        web("<PackageReference Include = 'Microsoft.Extensions.ApiDescription.Server' Version='10.0.0' />");
        assert!(need("dotnet-di", &later).is_some());
        web(&format!("<!-- {openapi} -->"));
        assert_eq!(need("dotnet-di", &later), None);
        // Only the selected framework of several is built.
        web(&format!(
            "{openapi}</ItemGroup><PropertyGroup><TargetFrameworks>net10.0;net11.0</TargetFrameworks></PropertyGroup><ItemGroup>"
        ));
        std::fs::write(checkout.join("Directory.Build.props"), "<Project />").unwrap();
        let only = |framework: &str| {
            let inputs = json!({"project": "src/Web/Web.csproj", "framework": framework, "dotnet": later.display().to_string()});
            super::runtime_need(checkout, checkout, &json!({"extractor": "dotnet-di", "inputs": inputs}))
        };
        assert_eq!(only("net11.0"), None);
        assert!(only("net10.0").is_some());
        // MSBuild imports the nearest Directory.Build.props, and one above it only when that imports it.
        web("");
        std::fs::write(
            checkout.join("Directory.Build.props"),
            format!("<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup>{openapi}</ItemGroup></Project>"),
        )
        .unwrap();
        assert!(need("dotnet-di", &later).is_some());
        std::fs::write(checkout.join("src/Directory.Build.props"), "<Project />").unwrap();
        assert_eq!(need("dotnet-di", &later), None);
        std::fs::write(
            checkout.join("src/Directory.Build.props"),
            "<Project>\n  <Import Project=\"$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))\" />\n</Project>",
        )
        .unwrap();
        assert!(need("dotnet-di", &later).is_some());
        std::fs::remove_file(checkout.join("src/Directory.Build.props")).unwrap();
        // An application that rolls forward to a later major version runs on .NET 11.
        web(&format!(
            "{openapi}</ItemGroup><PropertyGroup><RollForward>LatestMajor</RollForward></PropertyGroup><ItemGroup>"
        ));
        assert_eq!(need("dotnet-di", &later), None);
    }
}
