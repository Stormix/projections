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
fn a_built_in_whose_program_only_reads_files_needs_the_dotnet_10_runtime_on_path() {
    let (tools, checkout) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let eight = fake_dotnet(tools.path(), "8.0.400", &["Microsoft.NETCore.App 8.0.12"]);
    let missing = super::reading_runtime_missing(&eight, checkout.path()).unwrap();
    assert!(
        missing.starts_with("aspire-app-model runs on the .NET 10 runtime, but "),
        "{missing}"
    );
    assert!(missing.contains("has only Microsoft.NETCore.App 8.0.12"), "{missing}");
    let ten = tempfile::tempdir().unwrap();
    let ten = fake_dotnet(ten.path(), "8.0.400", &["Microsoft.NETCore.App 10.0.1"]);
    assert_eq!(super::reading_runtime_missing(&ten, checkout.path()), None);
}

#[cfg(unix)]
#[test]
fn a_reading_programs_dotnet_is_the_first_on_path_outside_the_checkout() {
    let checkout = tempfile::tempdir().unwrap();
    let root = checkout.path();
    let local = root.join("tools");
    std::fs::create_dir_all(&local).unwrap();
    fake_dotnet(&local, "8.0.400", &["Microsoft.NETCore.App 10.0.1"]);
    let eight = tempfile::tempdir().unwrap();
    fake_dotnet(eight.path(), "8.0.400", &["Microsoft.NETCore.App 8.0.12"]);
    let ten = tempfile::tempdir().unwrap();
    fake_dotnet(ten.path(), "8.0.400", &["Microsoft.NETCore.App 10.0.1"]);
    let need = |directories: &[&std::path::Path]| {
        let path = std::env::join_paths(directories).unwrap();
        super::reading_need_on(root, root, path.to_str())
    };
    // The checkout's own, first on PATH, never runs: one outside it does, and is the one asked.
    let missing = need(&[&local]).unwrap();
    assert!(missing.contains("only inside the repository"), "{missing}");
    assert!(
        need(&[&local, eight.path()])
            .unwrap()
            .contains("has only Microsoft.NETCore.App 8.0.12")
    );
    assert_eq!(need(&[&local, ten.path()]), None);
    assert!(need(&[]).unwrap().contains("dotnet isn't on PATH"));
    assert!(super::checks_its_own_dotnet("aspire-app-model"));
    assert!(!super::checks_its_own_dotnet("dotnet-di"));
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
        format!(
            "<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup>{openapi}</ItemGroup></Project>"
        ),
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
