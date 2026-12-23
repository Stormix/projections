//! `aspire-app-model` proposals need an Aspire AppHost: its detection patterns
//! match the files an AppHost's entry point is in (`AppHost.cs`, `apphost.cs`,
//! `Program.cs`), so a candidate keeps those that call
//! `DistributedApplication.CreateBuilder`, as the extractor reads them. A web
//! application's `Program.cs` calls `WebApplication.CreateBuilder` instead.
//!
//! The proposal reads only its AppHosts' projects, and wherever else an AppHost may be in another revision ([`scope`]),
//! so a sweep samples the changes that touch them rather than every change of the repository.

use super::policies::Policy;
use serde_json::{Value, json};
use std::path::Path;

const EXTRACTOR: &str = "aspire-app-model";

/// Proposed for the repository's AppHosts, scoped to what they read.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR)
    .detect(|scan, matched| app_hosts(scan.id, scan.root, matched))
    .prepare(|definition, scan, matched, _| {
        scope(definition, scan.id, scan.root, scan.listing.files, matched);
        None
    })];

/// The files of `matched` that declare an AppHost when `extractor` is
/// `aspire-app-model`, else `matched` unchanged.
pub(super) fn app_hosts<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| {
            super::files::read(&project.join(file)).is_some_and(|text| projections_extractor_catalog::declares_aspire_app_host(&text))
        })
        .collect()
}

/// Scopes an `aspire-app-model` definition to what its AppHosts (`matched`, among `files`) read: each AppHost project,
/// the project files of its resource projects and the projects it references for their code
/// (`projections_extractor_catalog::aspire_app_host_scope`). Unscoped when that is the whole repository.
pub(super) fn scope(definition: &mut Value, extractor: &str, root: &Path, files: &[String], matched: &[(&str, &String)]) {
    if extractor != EXTRACTOR {
        return;
    }
    let project = crate::project::directory(root);
    let app_hosts: Vec<&str> = matched.iter().map(|(_, file)| file.as_str()).collect();
    if let Some(paths) =
        projections_extractor_catalog::aspire_app_host_scope(&app_hosts, files, |file| super::files::read(&project.join(file)))
    {
        definition["execution"]["scope"] = json!(paths);
    }
}

#[cfg(test)]
mod tests {
    use super::{app_hosts, scope};
    use serde_json::json;
    use std::fs;

    #[test]
    fn only_files_that_create_a_distributed_application_are_app_hosts() {
        let root = tempfile::tempdir().unwrap();
        let write = |file: &str, text: &str| {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write(
            "src/Shop.AppHost/AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.AddRedis(\"cache\");\nbuilder.Build().Run();\n",
        );
        write(
            "src/Shop.Api/Program.cs",
            "var builder = WebApplication.CreateBuilder(args);\nbuilder.AddRedisClient(\"cache\");\n",
        );
        write(
            "src/Old/Program.cs",
            "// DistributedApplication.CreateBuilder(args) used to be here\n",
        );
        let files = ["src/Old/Program.cs", "src/Shop.Api/Program.cs", "src/Shop.AppHost/AppHost.cs"].map(str::to_owned);
        let matched: Vec<(&str, &String)> = files.iter().map(|file| ("**/*.cs", file)).collect();
        let kept: Vec<&str> = app_hosts("aspire-app-model", root.path(), matched.clone())
            .into_iter()
            .map(|(_, file)| file.as_str())
            .collect();
        assert_eq!(kept, ["src/Shop.AppHost/AppHost.cs"]);
        assert_eq!(app_hosts("code-statistics", root.path(), matched.clone()), matched);
    }

    #[test]
    fn a_proposal_reads_only_its_app_host_projects() {
        let root = tempfile::tempdir().unwrap();
        let mut files = Vec::new();
        let mut write = |file: &str, text: &str| {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
            files.push(file.to_owned());
        };
        write(
            "AppHost/AppHost.csproj",
            r#"<Project Sdk="Aspire.AppHost.Sdk">
  <ItemGroup>
    <ProjectReference Include="..\src\Api\Api.csproj" />
    <ProjectReference Include="../src/Worker" />
    <ProjectReference Include="..\src\Names\Names.csproj" IsAspireProjectResource="false" />
    <ProjectReference Include="..\..\elsewhere\Outside.csproj" />
  </ItemGroup>
</Project>"#,
        );
        write(
            "AppHost/AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.Build().Run();\n",
        );
        write(
            "AppHost/Resources/Cache.cs",
            "// extension(IDistributedApplicationBuilder builder) { … }\n",
        );
        write("src/Api/Api.csproj", "<Project />");
        write("src/Api/Program.cs", "var builder = WebApplication.CreateBuilder(args);\n");
        write("src/Worker/Worker.csproj", "<Project />");
        write("src/Names/Names.csproj", "<Project />");
        write(
            "src/Names/Services.cs",
            "public static class Services { public const string Api = \"api\"; }\n",
        );
        write(
            "tools/apphost.cs",
            "#:project ../src/Api\nvar builder = DistributedApplication.CreateBuilder(args);\n",
        );
        files.sort();
        let app_host = "AppHost/AppHost.cs".to_owned();
        let file_based = "tools/apphost.cs".to_owned();
        let mut definition = json!({"id": "aspire-app-model", "extractor": "aspire-app-model"});
        scope(
            &mut definition,
            "aspire-app-model",
            root.path(),
            &files,
            &[("**/AppHost.cs", &app_host), ("**/apphost.cs", &file_based)],
        );
        // Wherever an AppHost may be (which holds this AppHost project and the file-based one), the shared project it
        // reads constants from, and of its resource projects only the project files. Not the API's code, nor a project
        // outside the repository.
        assert_eq!(
            definition["execution"]["scope"],
            json!([
                "**/*AppHost",
                "**/AppHost.cs",
                "**/apphost.cs",
                "src/Api/Api.csproj",
                "src/Names",
                "src/Worker/Worker.csproj"
            ])
        );

        // An AppHost project at the repository's root reads all of it, and any other extractor is left as it is.
        let mut root_files = vec!["AppHost.cs".to_owned(), "Shop.AppHost.csproj".to_owned()];
        root_files.sort();
        fs::write(root.path().join("Shop.AppHost.csproj"), "<Project />").unwrap();
        let at_root = "AppHost.cs".to_owned();
        let mut whole = json!({"id": "aspire-app-model"});
        scope(
            &mut whole,
            "aspire-app-model",
            root.path(),
            &root_files,
            &[("**/AppHost.cs", &at_root)],
        );
        assert!(whole.get("execution").is_none());
        let mut other = json!({"id": "code-statistics"});
        scope(&mut other, "code-statistics", root.path(), &files, &[("**/AppHost.cs", &app_host)]);
        assert!(other.get("execution").is_none());
    }
}
