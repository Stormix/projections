//! Importing a revision's assets, and restoring each revision when they aren't part of it.

use projections_extractor_dotnet_support::FIRST_RUN;
use projections_extractor_nuget_dependencies::{collect, requires_trust};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Failure, Output, Summaries, canonical, testing};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

const ASSETS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/nuget/project.assets.json");

struct Fixture(PathBuf);

impl Fixture {
    fn new(name: &str) -> Self {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../target/nuget-dependencies-tests")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // As the context canonicalizes it: without the `\\?\` prefix Windows adds.
        Self(canonical(&root).unwrap())
    }
    fn put(&self, relative: &str, content: &str) {
        let file = self.0.join(relative);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn definition(inputs: Value) -> Value {
    json!({"id":"nuget","extractor":"nuget-dependencies","renderer":"dependencies","inputs":inputs})
}

fn labels(extraction: &Value) -> Vec<&str> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| entity["label"].as_str().unwrap())
        .collect()
}

#[test]
fn explicit_assets_git_ignores_are_named_not_treated_as_missing() {
    let fixture = Fixture::new("ignored");
    let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(&fixture.0).status().unwrap().success());
    git(&["init", "--quiet", "--template="]);
    fixture.put(".gitignore", "obj/\n");
    fixture.put("App.csproj", "<Project />");
    fixture.put("obj/project.assets.json", &fs::read_to_string(ASSETS).unwrap());
    let mut request = testing::request(&fixture.0, definition(json!({"assetsPaths":["obj/project.assets.json"]})), false);
    request["repository"]["mode"] = json!("in-place");
    let cx = Context::new("nuget-dependencies", request).unwrap();
    let failed = Failed::summarized(&collect(&cx).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "An assets file in inputs.assetsPaths is ignored by Git, so it isn't part of the revision: commit it, or omit inputs.assetsPaths to restore each revision with the repository's dotnet (requires --trust)"
    );
    assert_eq!(
        failed.first,
        Some(Diagnostic::new("Ignored by Git").at("obj/project.assets.json", None))
    );
}

/// A trusted context whose `dotnet restore` writes the fixture's assets where it is told to.
fn restoring(root: &Path, inputs: Value, runs: Arc<Mutex<Vec<Vec<String>>>>) -> Context {
    testing::trusted(root, definition(inputs)).with_tools(move |call| {
        runs.lock().unwrap().push(call.argv.to_vec());
        for (name, value) in FIRST_RUN {
            assert_eq!(
                call.environment.get(name).map(String::as_str),
                Some(value),
                "{name} for {:?}",
                call.argv
            );
        }
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                fs::create_dir_all(output)?;
                fs::copy(ASSETS, Path::new(output).join("project.assets.json"))?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    })
}

#[test]
fn without_assets_paths_each_project_is_restored_into_a_private_folder() {
    let fixture = Fixture::new("restore");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put("README.md", "");
    assert!(requires_trust(&json!({})));
    assert!(!requires_trust(&json!({"assetsPaths":[]})));
    let runs = Arc::default();
    let extraction = collect(&restoring(&fixture.0, json!({}), Arc::clone(&runs))).unwrap();
    assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
    assert!(
        extraction["metadata"]["limitations"][0]
            .as_str()
            .unwrap()
            .starts_with("Each revision is restored")
    );
    let runs = runs.lock().unwrap();
    let restore = runs.iter().find(|argv| argv[1] == "restore").expect("dotnet restore ran");
    assert_eq!(restore[2], fixture.0.join("src").join("App").join("App.csproj").to_string_lossy());
    assert!(restore.contains(&"-p:RestoreRecursive=false".to_owned()), "{restore:?}");
    // An audit warning, an error under TreatWarningsAsErrors, would fail an older revision.
    assert!(restore.contains(&"-p:NuGetAudit=false".to_owned()), "{restore:?}");
    // The restore writes its assets outside the checkout, so a stopped run leaves nothing there.
    let assets = restore
        .iter()
        .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
        .unwrap();
    assert!(!Path::new(assets).starts_with(&fixture.0), "{assets}");
    // Nothing is written beside the project.
    assert!(!fixture.0.join("src/App/obj").exists());
    assert!(
        fs::read_dir(&fixture.0)
            .unwrap()
            .all(|entry| { !entry.unwrap().file_name().to_string_lossy().starts_with(".projections-") })
    );
}

#[test]
fn restoring_needs_trust_and_a_revision_without_projects_has_no_packages() {
    let fixture = Fixture::new("untrusted");
    fixture.put("App.csproj", "<Project />");
    let error = collect(&testing::context(&fixture.0, definition(json!({}))))
        .unwrap_err()
        .to_string();
    assert!(error.contains("trust"), "{error}");
    let empty = Fixture::new("empty");
    empty.put("README.md", "");
    let runs = Arc::default();
    let extraction = collect(&restoring(&empty.0, json!({}), Arc::clone(&runs))).unwrap();
    assert_eq!(extraction["entities"], json!([]));
    assert!(runs.lock().unwrap().is_empty(), "nothing runs without a project");
}

#[test]
fn a_project_that_needs_a_missing_workload_is_skipped_with_a_limitation() {
    let fixture = Fixture::new("workload");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put("src/Mobile/Mobile.csproj", "<Project />");
    let context = |root: &Path| {
        testing::trusted(root, definition(json!({}))).with_tools(|call| {
            let stdout = match call.argv[1].as_str() {
                "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
                "restore" if call.argv[2].ends_with("Mobile.csproj") => {
                    // As `dotnet restore` reports it, with the checkout's paths around it.
                    anyhow::bail!(
                        "dotnet exited with exit code 1: {0} : error NETSDK1147: To build this project, the following workloads must be installed: maui-android [{0}]",
                        call.argv[2]
                    )
                }
                "restore" => {
                    let output = call
                        .argv
                        .iter()
                        .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                        .unwrap();
                    fs::create_dir_all(output)?;
                    fs::copy(ASSETS, Path::new(output).join("project.assets.json"))?;
                    String::new()
                }
                other => panic!("Unexpected dotnet {other}"),
            };
            Ok(Output {
                stdout,
                stderr: String::new(),
            })
        })
    };
    let extraction = collect(&context(&fixture.0)).unwrap();
    assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
    assert_eq!(
        extraction["metadata"]["limitations"][1],
        "Skipped src/Mobile/Mobile.csproj (NETSDK1147: To build this project, the following workloads must be installed: maui-android): it needs a .NET workload this installation lacks."
    );
    // With nothing left to restore, the extraction fails rather than showing an empty graph.
    let mobile = Fixture::new("workload-only");
    mobile.put("src/Mobile/Mobile.csproj", "<Project />");
    let error = format!("{:#}", collect(&context(&mobile.0)).unwrap_err());
    assert!(error.contains("No project could be restored"), "{error}");
    assert!(error.contains("maui-android"), "{error}");
}

/// As `dotnet restore` reports a Windows-only project off Windows, with the SDK's and the checkout's paths around it.
const NETSDK1100: &str = "/usr/share/dotnet/sdk/8.0.100/Sdks/Microsoft.NET.Sdk/targets/Microsoft.NET.Sdk.FrameworkReferenceResolution.targets(90,5): error NETSDK1100: To build a project targeting Windows on this operating system, set the EnableWindowsTargeting property to true.";

/// A trusted context whose `dotnet restore` refuses `Wpf.csproj` with NETSDK1100, as on Linux and macOS, unless
/// `-p:EnableWindowsTargeting=true` is passed; then it fails with `retried`, if any. Every project it restores is
/// named after its file.
fn windows_targeting(root: &Path, retried: Option<&'static str>, runs: Arc<Mutex<Vec<Vec<String>>>>) -> Context {
    testing::trusted(root, definition(json!({}))).with_tools(move |call| {
        runs.lock().unwrap().push(call.argv.to_vec());
        let windows = call.argv.iter().any(|arg| arg == "-p:EnableWindowsTargeting=true");
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" if call.argv[2].ends_with("Wpf.csproj") && !windows => {
                anyhow::bail!("dotnet exited with exit code 1: {NETSDK1100} [{}]", call.argv[2])
            }
            "restore" if call.argv[2].ends_with("Wpf.csproj") && retried.is_some() => {
                anyhow::bail!("dotnet exited with exit code 1: {} [{}]", retried.unwrap(), call.argv[2])
            }
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                let name = Path::new(&call.argv[2]).file_stem().unwrap().to_string_lossy().into_owned();
                let mut assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS)?)?;
                assets["project"]["restore"]["projectName"] = json!(name);
                fs::create_dir_all(output)?;
                fs::write(Path::new(output).join("project.assets.json"), assets.to_string())?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    })
}

/// A solution with an ordinary project and a Windows-only one.
fn windows_solution(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.put(
        "Fixture.slnx",
        "<Solution>\n  <Project Path=\"src/Lib/Lib.csproj\" />\n  <Project Path=\"src/Wpf/Wpf.csproj\" />\n</Solution>\n",
    );
    fixture.put(
        "src/Lib/Lib.csproj",
        "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>",
    );
    fixture.put(
        "src/Wpf/Wpf.csproj",
        "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0-windows</TargetFramework><UseWPF>true</UseWPF></PropertyGroup></Project>",
    );
    fixture
}

#[test]
fn a_windows_only_project_is_restored_on_any_operating_system() {
    let fixture = windows_solution("windows");
    let runs = Arc::default();
    let extraction = collect(&windows_targeting(&fixture.0, None, Arc::clone(&runs))).unwrap();
    let labels = labels(&extraction);
    assert!(labels.contains(&"Lib") && labels.contains(&"Wpf"), "{extraction}");
    // Nothing was skipped: only the limitation every restored extraction has.
    assert_eq!(extraction["metadata"]["limitations"].as_array().unwrap().len(), 1, "{extraction}");
    // Only the project the SDK refused is restored again with EnableWindowsTargeting, which would make every
    // project download the Windows targeting packs.
    let runs = runs.lock().unwrap();
    let restores: Vec<(&str, bool)> = runs
        .iter()
        .filter(|argv| argv[1] == "restore")
        .map(|argv| {
            let project = Path::new(&argv[2]).file_name().unwrap().to_str().unwrap();
            (project, argv.contains(&"-p:EnableWindowsTargeting=true".to_owned()))
        })
        .collect();
    assert_eq!(restores, [("Lib.csproj", false), ("Wpf.csproj", false), ("Wpf.csproj", true)]);
}

#[test]
fn a_windows_only_project_that_still_cannot_be_restored_is_skipped_with_a_limitation() {
    // A project that overrides EnableWindowsTargeting (TreatAsLocalProperty) still refuses this operating system.
    let fixture = windows_solution("windows-refused");
    let extraction = collect(&windows_targeting(&fixture.0, Some(NETSDK1100), Arc::default())).unwrap();
    let labels = labels(&extraction);
    assert!(labels.contains(&"Lib") && !labels.contains(&"Wpf"), "{extraction}");
    assert_eq!(
        extraction["metadata"]["limitations"][1],
        "Skipped src/Wpf/Wpf.csproj (NETSDK1100): it targets Windows, which this operating system can't restore it for even with EnableWindowsTargeting."
    );
    // Restoring it with EnableWindowsTargeting needs the Windows targeting packs, which the feeds may not have.
    let missing =
        "error NU1101: Unable to find package Microsoft.WindowsDesktop.App.Ref. No packages exist with this id in source(s): offline";
    let extraction = collect(&windows_targeting(&fixture.0, Some(missing), Arc::default())).unwrap();
    assert_eq!(
        extraction["metadata"]["limitations"][1],
        "Skipped src/Wpf/Wpf.csproj (NU1101: Unable to find package Microsoft.WindowsDesktop.App.Ref. No packages exist with this id in source(s): offline): it targets Windows, and restoring it on this operating system with EnableWindowsTargeting failed."
    );
    // With nothing left to restore, the extraction fails rather than showing an empty graph.
    let windows = Fixture::new("windows-only");
    windows.put("src/Wpf/Wpf.csproj", "<Project />");
    let error = format!(
        "{:#}",
        collect(&windows_targeting(&windows.0, Some(NETSDK1100), Arc::default())).unwrap_err()
    );
    assert!(error.contains("No project could be restored"), "{error}");
    assert!(error.contains("Skipped src/Wpf/Wpf.csproj (NETSDK1100)"), "{error}");
}

#[test]
fn a_project_whose_feed_refuses_access_is_skipped_with_a_limitation() {
    let fixture = Fixture::new("feed");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put("docs/Sample/Sample.csproj", "<Project />");
    let extraction = collect(&testing::trusted(&fixture.0, definition(json!({}))).with_tools(|call| {
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" if call.argv[2].ends_with("Sample.csproj") => {
                // As `dotnet restore` reports a private feed it has no credentials for, when NuGet ignores the
                // failed source: the packages it would have provided can't be found, and only after many of those, a
                // warning says why.
                let mut said: String = (0..60)
                    .map(|index| format!("{} : error NU1101: Unable to find package Docs.Sample.Package{index}. No packages exist with this id in source(s): nuget.org\n", call.argv[2]))
                    .collect();
                said.push_str(&format!(
                    "{0} : warning NU1801: Unable to load the service index for source https://build:secret@pkgs.example.test/org/_packaging/docs/nuget/v3/index.json. [{0}]\n\
                     {0} : warning NU1801:   Response status code does not indicate success: 401 (Unauthorized). [{0}]\n",
                    call.argv[2]
                ));
                return Err(Failure {
                    message: "dotnet exited with exit code 1".into(),
                    stdout: said.into_bytes(),
                    stderr: Vec::new(),
                }
                .into());
            }
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                fs::create_dir_all(output)?;
                fs::copy(ASSETS, Path::new(output).join("project.assets.json"))?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    }))
    .unwrap();
    assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
    assert_eq!(
        extraction["metadata"]["limitations"][1],
        "Skipped docs/Sample/Sample.csproj (NU1801: Unable to load the service index for source https://pkgs.example.test/org/_packaging/docs/nuget/v3/index.json.): a package feed it restores from couldn't be reached or refused access."
    );
}

/// A trusted context examining the project `project` of the revision at `root`, with dependencies borrowed from
/// `checkout`, whose `dotnet restore` restores `App.csproj` and fails `Broken.csproj`, naming a file of `named` by its
/// absolute path as MSBuild and NuGet do.
fn host_paths(root: &Path, checkout: &Path, named: &Path, project: &str) -> Context {
    let mut request = testing::request(root, definition(json!({})), true);
    request["repository"]["project"] = json!(project);
    request["repository"]["checkout"] = json!(checkout);
    let named = named.to_owned();
    Context::new("nuget-dependencies", request)
        .unwrap()
        .with_environment(Default::default())
        .with_tools(move |call| {
            let stdout = match call.argv[1].as_str() {
                "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
                "restore" if call.argv[2].ends_with("Broken.csproj") => {
                    // MSBuild on Windows separates with `\`; either names the same file there.
                    let shared = format!("{}/shared/Common.csproj", named.display());
                    return Err(Failure {
                        message: "dotnet exited with exit code 1".into(),
                        stdout: format!(
                            "{0} : error NU1105: Unable to find project information for '{1}'. The project file may be invalid or missing targets required for restore. [{0}]\n",
                            call.argv[2], shared
                        )
                        .into_bytes(),
                        stderr: Vec::new(),
                    }
                    .into());
                }
                "restore" => {
                    let output = call
                        .argv
                        .iter()
                        .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                        .unwrap();
                    fs::create_dir_all(output)?;
                    fs::copy(ASSETS, Path::new(output).join("project.assets.json"))?;
                    String::new()
                }
                other => panic!("Unexpected dotnet {other}"),
            };
            Ok(Output {
                stdout,
                stderr: String::new(),
            })
        })
}

#[test]
fn a_skipped_projects_reason_names_the_checkouts_files_by_relative_paths() {
    let fixture = Fixture::new("host-paths");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put("src/Broken/Broken.csproj", "<Project />");
    fixture.put("shared/Common.csproj", "<Project />");
    let root = fixture.0.to_string_lossy().into_owned();
    let checkout = Fixture::new("host-paths-checkout");
    for (project, skipped) in [
        (
            "",
            "Skipped src/Broken/Broken.csproj (NU1105: Unable to find project information for 'shared/Common.csproj'. The project file may be invalid or missing targets required for restore.): restoring it failed.",
        ),
        (
            "src",
            "Skipped Broken/Broken.csproj (NU1105: Unable to find project information for '../shared/Common.csproj'. The project file may be invalid or missing targets required for restore.): restoring it failed.",
        ),
    ] {
        // The revision's own files, and the files of the checkout dependencies are borrowed from.
        for named in [&fixture.0, &checkout.0] {
            let extraction = collect(&host_paths(&fixture.0, &checkout.0, named, project)).unwrap();
            assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
            let limitations = &extraction["metadata"]["limitations"];
            assert_eq!(limitations[1], skipped, "{project:?}");
            for host in [&root, &*checkout.0.to_string_lossy()] {
                assert!(!extraction.to_string().contains(host), "{project:?}: {extraction}");
            }
        }
    }
}

/// A trusted context whose `dotnet restore` restores `App.csproj` and fails the others as projects that need
/// properties their build passes do.
fn build_properties(root: &Path) -> Context {
    testing::trusted(root, definition(json!({}))).with_tools(|call| {
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                let project = Path::new(&call.argv[2]).file_name().unwrap().to_str().unwrap();
                let mut assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS)?)?;
                match project {
                    // Its package's version is `$(UNSET)`, which only its build sets.
                    "Versioned.csproj" => {
                        return Err(Failure {
                            message: "dotnet exited with exit code 1".into(),
                            stdout: format!(
                                "{0} : error NU1015: The following PackageReference item(s) do not have a version specified: Example.Client\n",
                                call.argv[2]
                            )
                            .into_bytes(),
                            stderr: Vec::new(),
                        }
                        .into());
                    }
                    // It imports the .NET SDK only when its build sets a property, so there is nothing to restore.
                    "Conditional.csproj" => {
                        return Ok(Output {
                            stdout: String::new(),
                            stderr: String::new(),
                        });
                    }
                    "Logged.csproj" => {
                        assets["logs"] = json!([{"code": "NU1101", "level": "Error", "message": "Unable to find package Example.Missing."}]);
                    }
                    _ => {}
                }
                fs::create_dir_all(output)?;
                fs::write(Path::new(output).join("project.assets.json"), assets.to_string())?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    })
}

#[test]
fn a_project_that_fails_to_restore_on_its_own_is_skipped_with_a_limitation() {
    let fixture = Fixture::new("properties");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put(
        "src/Versioned/Versioned.csproj",
        "<Project Sdk=\"Microsoft.NET.Sdk\"><ItemGroup><PackageReference Include=\"Example.Client\" Version=\"$(UNSET)\" /></ItemGroup></Project>",
    );
    fixture.put(
        "src/Conditional/Conditional.csproj",
        "<Project><Import Project=\"Sdk.props\" Sdk=\"Microsoft.NET.Sdk\" Condition=\"'$(SDKToUse)' != ''\" /></Project>",
    );
    fixture.put("src/Logged/Logged.csproj", "<Project />");
    let extraction = collect(&build_properties(&fixture.0)).unwrap();
    assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
    assert_eq!(
        extraction["metadata"]["limitations"].as_array().unwrap()[1..],
        [
            "Skipped src/Conditional/Conditional.csproj: restoring it wrote no assets, as for a project that imports the .NET SDK only when its build sets a property.",
            "Skipped src/Logged/Logged.csproj (NU1101: Unable to find package Example.Missing.): restoring it failed.",
            "Skipped src/Versioned/Versioned.csproj (NU1015: The following PackageReference item(s) do not have a version specified: Example.Client): restoring it failed.",
        ]
    );
    // With nothing left to restore, the extraction fails rather than showing an empty graph.
    let none = Fixture::new("properties-only");
    none.put("src/Versioned/Versioned.csproj", "<Project />");
    let error = format!("{:#}", collect(&build_properties(&none.0)).unwrap_err());
    assert!(error.contains("No project could be restored"), "{error}");
    assert!(error.contains("Skipped src/Versioned/Versioned.csproj (NU1015: "), "{error}");
}

/// A trusted context restoring `inputs` whose `dotnet restore` writes the fixture's assets for every project, named
/// as NuGet names it: after its file, or its `AssemblyName` (`Domain` for `Api.csproj`). Only `Web.csproj` references
/// the `../Domain/Domain.csproj` beside it, with a `path` naming a `project.json` as NuGet can; the others' reference
/// is to a project outside the revision.
fn same_names(root: &Path, inputs: Value) -> Context {
    testing::trusted(root, definition(inputs)).with_tools(|call| {
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                let stem = Path::new(&call.argv[2]).file_stem().unwrap().to_string_lossy().into_owned();
                let mut assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS)?)?;
                assets["project"]["restore"]["projectName"] = json!(if stem == "Api" { "Domain" } else { &stem });
                let reference = &mut assets["libraries"]["Domain/1.0.0"];
                if stem == "Web" {
                    reference["path"] = json!("../Domain/project.json");
                } else {
                    reference["path"] = json!("../../../Elsewhere/Domain.csproj");
                    reference["msbuildProject"] = json!("../../../Elsewhere/Domain.csproj");
                }
                fs::create_dir_all(output)?;
                fs::write(Path::new(output).join("project.assets.json"), assets.to_string())?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    })
}

#[test]
fn projects_that_share_a_name_are_told_apart_by_their_paths() {
    let fixture = Fixture::new("same-names");
    for project in [
        "src/Api/Api.csproj",
        "src/Domain/Domain.csproj",
        "src/Web/Web.csproj",
        "test/Domain/Domain.csproj",
    ] {
        fixture.put(project, "<Project />");
    }
    let extraction = collect(&same_names(&fixture.0, json!({}))).unwrap();
    let entities = extraction["entities"].as_array().unwrap();
    let projects: Vec<(&str, &str)> = entities
        .iter()
        .filter(|entity| entity["kind"] == "project")
        .map(|entity| (entity["id"].as_str().unwrap(), entity["label"].as_str().unwrap()))
        .collect();
    let id = |path: &str| projections_extractor_sdk::key(&["nuget-project", path]);
    assert_eq!(
        projects,
        [
            (id("src/Api/Api.csproj").as_str(), "Domain (src/Api)"),
            (id("src/Domain/Domain.csproj").as_str(), "Domain (src/Domain)"),
            (id("src/Web/Web.csproj").as_str(), "Web"),
            (id("test/Domain/Domain.csproj").as_str(), "Domain (test/Domain)"),
        ],
        "{extraction}"
    );
    // Each project's targets and packages are its own.
    let clients = entities.iter().filter(|entity| entity["label"] == "Example.Client").count();
    assert_eq!(clients, 4 * 3, "{extraction}");
    // A project reference is to the project at its path, not every project with its name.
    let references: Vec<&str> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|edge| edge["kind"] == "references-project")
        .map(|edge| edge["to"].as_str().unwrap())
        .collect();
    assert!(!references.is_empty(), "{extraction}");
    assert!(references.iter().all(|to| *to == id("src/Domain/Domain.csproj")), "{references:?}");
    // Projects listed however they are spelled have the same identities.
    let projects = ["./src/Domain/Domain.csproj", "src/Web//Web.csproj", "src/Web/Web.csproj"];
    let listed = collect(&same_names(&fixture.0, json!({"projects": projects}))).unwrap();
    let ids = |extraction: &Value| -> Vec<String> {
        let mut ids: Vec<String> = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entity| entity["kind"] == "project")
            .map(|entity| entity["id"].as_str().unwrap().to_owned())
            .collect();
        ids.sort();
        ids
    };
    assert_eq!(ids(&listed), [id("src/Domain/Domain.csproj"), id("src/Web/Web.csproj")], "{listed}");
    assert!(
        listed["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["kind"] == "references-project" && edge["to"] == id("src/Domain/Domain.csproj")),
        "{listed}"
    );
}

#[test]
fn imported_assets_of_projects_that_share_a_name_are_told_apart_by_their_paths() {
    let fixture = Fixture::new("same-names-imported");
    let assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS).unwrap()).unwrap();
    // Restored on other machines, one of them Windows.
    for (directory, recorded) in [
        ("src/Domain", "/srv/ci/checkout/src/Domain/Domain.csproj"),
        ("test/Domain", "C:\\agent\\_work\\1\\s\\test\\Domain\\Domain.csproj"),
    ] {
        let mut assets = assets.clone();
        assets["project"]["restore"]["projectName"] = json!("Domain");
        assets["project"]["restore"]["projectPath"] = json!(recorded);
        fixture.put(&format!("{directory}/Domain.csproj"), "<Project />");
        fixture.put(&format!("{directory}/obj/project.assets.json"), &assets.to_string());
    }
    let inputs = json!({"assetsPaths": ["src/Domain/obj/project.assets.json", "test/Domain/obj/project.assets.json"]});
    let extraction = collect(&testing::context(&fixture.0, definition(inputs))).unwrap();
    let id = |path: &str| projections_extractor_sdk::key(&["nuget-project", path]);
    let projects: Vec<(&str, &str)> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "project")
        .map(|entity| (entity["id"].as_str().unwrap(), entity["label"].as_str().unwrap()))
        .collect();
    assert_eq!(
        projects,
        [
            (id("src/Domain/Domain.csproj").as_str(), "Domain (src/Domain)"),
            (id("test/Domain/Domain.csproj").as_str(), "Domain (test/Domain)"),
        ],
        "{extraction}"
    );
    // Two assets files of one project are each identified by where they are, whichever is listed first.
    let mut copy = assets.clone();
    copy["project"]["restore"]["projectPath"] = json!("/srv/ci/checkout/src/Domain/Domain.csproj");
    fixture.put("artifacts/Domain/project.assets.json", &copy.to_string());
    let both = ["src/Domain/obj/project.assets.json", "artifacts/Domain/project.assets.json"];
    for listed in [both, [both[1], both[0]]] {
        let extraction = collect(&testing::context(&fixture.0, definition(json!({"assetsPaths": listed})))).unwrap();
        let mut ids: Vec<&str> = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|entity| entity["kind"] == "project")
            .map(|entity| entity["id"].as_str().unwrap())
            .collect();
        ids.sort_unstable();
        let mut expected = [
            projections_extractor_sdk::key(&["nuget-project", both[0]]),
            projections_extractor_sdk::key(&["nuget-project", both[1]]),
        ];
        expected.sort();
        assert_eq!(ids, expected, "{extraction}");
    }
}

#[test]
fn a_target_framework_depends_directly_on_the_projects_it_references() {
    let fixture = Fixture::new("project-references");
    fixture.put("Web/Web.csproj", "<Project />");
    let mut assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS).unwrap()).unwrap();
    // Domain, which net8.0 references, references Shared in turn: Shared is no direct dependency.
    assets["libraries"]["Shared/1.0.0"] =
        json!({"type": "project", "path": "../Shared/Shared.csproj", "msbuildProject": "../Shared/Shared.csproj"});
    for target in ["net8.0", "net8.0/linux-x64"] {
        assets["targets"][target]["Domain/1.0.0"]["dependencies"]["Shared"] = json!("1.0.0");
        assets["targets"][target]["Shared/1.0.0"] = json!({"type": "project"});
    }
    fixture.put("Web/obj/project.assets.json", &assets.to_string());
    let inputs = json!({"assetsPaths": ["Web/obj/project.assets.json"]});
    let extraction = collect(&testing::context(&fixture.0, definition(inputs))).unwrap();
    let key = projections_extractor_sdk::key;
    let mut direct: Vec<(String, String)> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|edge| edge["kind"] == "direct-dependency" && edge["to"].as_str().unwrap().contains("nuget-library:Web%2FWeb.csproj"))
        .map(|edge| (edge["from"].as_str().unwrap().to_owned(), edge["to"].as_str().unwrap().to_owned()))
        .filter(|(_, to)| !to.ends_with("example.client"))
        .collect();
    direct.sort();
    let edge = |target: &str| {
        (
            key(&["nuget-target", "Web/Web.csproj", target]),
            key(&["nuget-library", "Web/Web.csproj", target, "domain"]),
        )
    };
    assert_eq!(direct, [edge("net8.0"), edge("net8.0/linux-x64")], "{extraction}");
}

#[test]
fn assets_files_of_one_project_resolve_its_references_from_where_it_is() {
    let fixture = Fixture::new("duplicate-references");
    let assets: Value = serde_json::from_str(&fs::read_to_string(ASSETS).unwrap()).unwrap();
    let mut listed = vec![];
    for (directory, name, assets_path) in [
        ("src/Domain", "Domain", "src/Domain/obj/project.assets.json"),
        ("test/Domain", "Domain", "test/Domain/obj/project.assets.json"),
        ("src/Web", "Web", "src/Web/obj/project.assets.json"),
        ("src/Web", "Web", "artifacts/Web/project.assets.json"),
    ] {
        let mut assets = assets.clone();
        assets["project"]["restore"]["projectName"] = json!(name);
        assets["project"]["restore"]["projectPath"] = json!(format!("/srv/ci/checkout/{directory}/{name}.csproj"));
        fixture.put(&format!("{directory}/{name}.csproj"), "<Project />");
        fixture.put(assets_path, &assets.to_string());
        listed.push(assets_path);
    }
    let extraction = collect(&testing::context(&fixture.0, definition(json!({"assetsPaths": listed})))).unwrap();
    let key = projections_extractor_sdk::key;
    // Both of Web's assets files reference the Domain beside Web, not the one under test/.
    let mut references: Vec<(String, String)> = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|edge| edge["kind"] == "references-project")
        .map(|edge| (edge["from"].as_str().unwrap().to_owned(), edge["to"].as_str().unwrap().to_owned()))
        .filter(|(from, _)| from.contains("Web"))
        .collect();
    references.sort();
    let domain = key(&["nuget-project", "src/Domain/Domain.csproj"]);
    let from = |identity: &str, target: &str| key(&["nuget-library", identity, target, "domain"]);
    let mut expected = vec![];
    for identity in ["src/Web/obj/project.assets.json", "artifacts/Web/project.assets.json"] {
        for target in ["net8.0", "net8.0/linux-x64"] {
            expected.push((from(identity, target), domain.clone()));
        }
    }
    expected.sort();
    assert_eq!(references, expected, "{extraction}");
}

#[test]
fn a_nested_project_imports_assets_beside_it() {
    let fixture = Fixture::new("nested-import");
    fixture.put("src/App/App.csproj", "<Project />");
    fixture.put("src/Shared/Shared.csproj", "<Project />");
    fixture.put("src/Shared/obj/project.assets.json", &fs::read_to_string(ASSETS).unwrap());
    let mut request = testing::request(
        &fixture.0,
        definition(json!({"assetsPaths": ["../Shared/./obj/project.assets.json"]})),
        false,
    );
    request["repository"]["project"] = json!("src/App");
    let extraction = collect(&Context::new("nuget-dependencies", request).unwrap()).unwrap();
    let id = projections_extractor_sdk::key(&["nuget-project", "../Shared/obj/project.assets.json"]);
    assert!(
        extraction["entities"].as_array().unwrap().iter().any(|entity| entity["id"] == id),
        "{extraction}"
    );
}

/// The fixture's assets with `sources` as the restore's sources and `restore` before its other restore settings, as
/// JSON text: a duplicate key can't be written from a parsed value.
fn assets_with(sources: &str, restore: &str) -> String {
    fs::read_to_string(ASSETS).unwrap().replacen(
        "\"restore\": {",
        &format!("\"restore\": {{ {restore} \"sources\": {{ {sources} }},"),
        1,
    )
}

/// A trusted context whose `dotnet restore` writes `assets` where it is told to.
fn restoring_text(root: &Path, assets: String) -> Context {
    testing::trusted(root, definition(json!({}))).with_tools(move |call| {
        let stdout = match call.argv[1].as_str() {
            "nuget" => format!("global-packages: {}/.nuget/packages/\n", call.environment["DOTNET_CLI_HOME"]),
            "restore" => {
                let output = call
                    .argv
                    .iter()
                    .find_map(|arg| arg.strip_prefix("-p:MSBuildProjectExtensionsPath="))
                    .unwrap();
                fs::create_dir_all(output)?;
                fs::write(Path::new(output).join("project.assets.json"), &assets)?;
                String::new()
            }
            other => panic!("Unexpected dotnet {other}"),
        };
        Ok(Output {
            stdout,
            stderr: String::new(),
        })
    })
}

#[test]
fn a_feed_listed_under_two_names_is_read_once() {
    // As NuGet writes it for a nuget.config that adds https://api.nuget.org/v3/index.json as `nuget` and `nuget.org`.
    let assets = assets_with(
        r#""/usr/share/dotnet/library-packs": {}, "https://api.nuget.org/v3/index.json": {}, "https://api.nuget.org/v3/index.json": {}"#,
        "",
    );
    let fixture = Fixture::new("duplicate-sources");
    fixture.put("App/App.csproj", "<Project />");
    let extraction = collect(&restoring_text(&fixture.0, assets.clone())).unwrap();
    assert!(labels(&extraction).contains(&"Example.Client"), "{extraction}");
    // An imported assets file is read the same way.
    fixture.put("App/obj/project.assets.json", &assets);
    let inputs = json!({"assetsPaths": ["App/obj/project.assets.json"]});
    let imported = collect(&testing::context(&fixture.0, definition(inputs))).unwrap();
    assert!(labels(&imported).contains(&"Example.Client"), "{imported}");
}

/// How restoring `assets` failed: its summary, and its first error's message.
fn unreadable(name: &str, assets: String) -> (String, String) {
    let fixture = Fixture::new(name);
    fixture.put("App/App.csproj", "<Project />");
    let failed = Failed::summarized(&collect(&restoring_text(&fixture.0, assets)).unwrap_err(), Summaries::Sdk);
    let first = failed.first.expect("a first error");
    assert_eq!(first.path.as_deref(), Some("App/App.csproj"), "{first:?}");
    (failed.summary, first.message)
}

const UNREADABLE: &str = "Restoring a project wrote an assets file that can't be read as JSON: restore it with dotnet restore and check its obj/project.assets.json";

#[test]
fn a_source_listed_twice_with_different_values_fails() {
    let (summary, message) = unreadable(
        "different-sources",
        assets_with(
            r#""https://user:secret@example.test/v3/index.json": {}, "https://user:secret@example.test/v3/index.json": {"protocolVersion": 3}"#,
            "",
        ),
    );
    assert_eq!(summary, UNREADABLE);
    assert!(
        message.starts_with("Duplicate JSON object key with a different value at /project/restore/sources/https:~1~1"),
        "{message}"
    );
    assert!(!message.contains("secret"), "{message}");
}

#[test]
fn a_duplicate_key_anywhere_else_fails() {
    let source = r#""https://api.nuget.org/v3/index.json": {}"#;
    // Even with the same value as the fixture's own, and after the sources' duplicate is tolerated.
    let (summary, message) = unreadable(
        "duplicate-elsewhere",
        assets_with(&format!("{source}, {source}"), r#""projectName": "Web","#),
    );
    assert_eq!(summary, UNREADABLE);
    assert!(
        message.starts_with("Duplicate JSON object key at /project/restore/projectName"),
        "{message}"
    );
    // A duplicate in an object inside the sources isn't one of the sources.
    let (_, message) = unreadable(
        "duplicate-in-source",
        assets_with(
            r#""https://api.nuget.org/v3/index.json": {"protocolVersion": 3, "protocolVersion": 3}"#,
            "",
        ),
    );
    assert!(
        message.contains("Duplicate JSON object key at /project/restore/sources/https:~1~1api.nuget.org~1v3~1index.json/protocolVersion"),
        "{message}"
    );
}
