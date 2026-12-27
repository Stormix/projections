//! The network need detector: a proposal whose extraction downloads something no cache on this machine is sure to
//! hold needs the network, and fails offline. Each source of such downloads is one rule in [`RULES`]:
//!
//! - [`declared`]: what the extractor declares its tools reach, given its inputs: a registry, a live service or the
//!   application's services ([`crate::network::declared`]).
//! - [`libman`]: building a .NET project that restores its client-side libraries with LibMan from a CDN, which the
//!   .NET extractors' declaration (NuGet feeds) doesn't name.

use serde_json::Value;
use std::path::Path;

/// A rule: why the candidate with `definition`, in the project at `project` of the checkout at `root`, needs the
/// network, if it does.
type Rule = fn(&Path, &Path, &Value) -> Option<String>;

/// The rules [`detect`] applies, as the module documentation lists them.
const RULES: &[Rule] = &[declared, libman];

/// The declared rule: what the extractor declares its tools reach with the candidate's inputs, and what `--offline`
/// does about it. A need met only with `--remote` isn't one: by default the extraction reaches nothing, and the
/// extractor's own discovery says when a candidate needs `--remote` (a chart lacking dependencies).
fn declared(_root: &Path, _project: &Path, definition: &Value) -> Option<String> {
    let remote_only = crate::extractors::network(definition).is_some_and(|need| need.remote_only);
    if remote_only && definition["execution"]["network"] != true {
        return None;
    }
    crate::network::declared::summary(definition)
}

/// The network detector: a `network` need for each of [`RULES`] the candidate meets.
pub(super) fn detect(root: &Path, _files: &[String], candidate: &Value) -> Vec<super::Need> {
    let project = crate::project::directory(root);
    RULES
        .iter()
        .filter_map(|rule| rule(root, &project, &candidate["definition"]))
        .map(|message| super::Need::new(super::Kind::Network, message))
        .collect()
}

/// The built-in extractors that build the .NET project their `inputs.project` names, with `dotnet build`, when they
/// run with `--trust`.
const DOTNET_BUILDS: [&str; 3] = ["dotnet-public-api", "dotnet-di", "efcore-schema"];

/// The NuGet package that makes a .NET build restore the project's `libman.json`.
const LIBMAN_BUILD_PACKAGE: &str = "Microsoft.Web.LibraryManager.Build";

/// LibMan's provider that copies files from the file system; its others (`cdnjs`, `unpkg`, `jsdelivr`) download.
const LIBMAN_LOCAL_PROVIDER: &str = "filesystem";

/// The LibMan rule: a definition that builds a .NET project ([`DOTNET_BUILDS`]) needs the network when that project,
/// or one its build builds through a project reference, references [`LIBMAN_BUILD_PACKAGE`] (itself, or in a
/// `Directory.Build.props` or `.targets` it imports) and has a `libman.json` beside it that takes a library from a CDN
/// provider: the build restores those libraries, and offline LibMan has only those its cache holds.
fn libman(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let extractor = definition["extractor"].as_str()?;
    if !DOTNET_BUILDS.contains(&extractor) || !crate::extractors::requires_trust(definition) {
        return None;
    }
    let file = definition["inputs"]["project"].as_str()?;
    let base = project.canonicalize().ok()?;
    let shown = |path: &Path| path.strip_prefix(&base).unwrap_or(path).to_string_lossy().replace('\\', "/");
    // Read as doctor reads them: without comments, in either quote, and with the Directory.Build files each imports.
    let built = crate::doctor::dotnet::msbuild::Msbuild::built(root, &project.join(file));
    built.iter().enumerate().find_map(|(index, (path, msbuild))| {
        if !msbuild.references(LIBMAN_BUILD_PACKAGE) {
            return None;
        }
        let manifest = path.parent()?.join("libman.json");
        // Visual Studio may save it with a byte order mark.
        let text = std::fs::read_to_string(&manifest).ok()?;
        let providers = downloading_providers(&crate::explore::jsonc(text.strip_prefix('\u{feff}').unwrap_or(&text))?);
        if providers.is_empty() {
            return None;
        }
        let builds = match index {
            0 => format!("building {file}"),
            _ => format!("building {file} also builds {}, which", shown(path)),
        };
        Some(format!(
            "{builds} restores the client-side libraries in {} with LibMan, downloading them from {}; offline, only those already in LibMan's cache restore",
            shown(&manifest),
            providers.join(" and "),
        ))
    })
}

/// The providers a `libman.json` downloads its libraries from: each library's `provider`, else the file's
/// `defaultProvider`, unless it is [`LIBMAN_LOCAL_PROVIDER`].
fn downloading_providers(manifest: &Value) -> Vec<String> {
    let default = manifest["defaultProvider"].as_str();
    let mut providers: Vec<String> = Vec::new();
    for library in manifest["libraries"].as_array().into_iter().flatten() {
        let Some(provider) = library["provider"].as_str().or(default) else {
            continue;
        };
        if !provider.eq_ignore_ascii_case(LIBMAN_LOCAL_PROVIDER) && !providers.iter().any(|known| known == provider) {
            providers.push(provider.to_owned());
        }
    }
    providers
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const WEB: &str = "<Project Sdk=\"Microsoft.NET.Sdk.Web\"><ItemGroup><PackageReference Include=\"Microsoft.Web.LibraryManager.Build\" /></ItemGroup></Project>";

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        root
    }

    fn di(project: &str) -> Value {
        json!({"id": "dotnet-di-web", "extractor": "dotnet-di", "inputs": {"project": project}})
    }

    #[test]
    fn building_a_project_that_restores_libraries_from_a_cdn_needs_the_network() {
        let root = project(&[
            ("src/Web/Web.csproj", WEB),
            (
                "src/Web/libman.json",
                "{\n  // Client-side libraries.\n  \"version\": \"1.0\",\n  \"defaultProvider\": \"cdnjs\",\n  \"libraries\": [\n    {\"library\": \"jquery@3.7.1\", \"destination\": \"wwwroot/lib/jquery\"},\n    {\"library\": \"bootstrap@5.3.3\", \"provider\": \"unpkg\", \"destination\": \"wwwroot/lib/bootstrap\"},\n  ]\n}\n",
            ),
        ]);
        let found = libman(root.path(), root.path(), &di("src/Web/Web.csproj")).unwrap();
        assert_eq!(
            found,
            "building src/Web/Web.csproj restores the client-side libraries in src/Web/libman.json with LibMan, downloading them from cdnjs and unpkg; offline, only those already in LibMan's cache restore"
        );
        // Every .NET extractor that builds the project needs it; one that doesn't build, or another project, doesn't.
        for extractor in DOTNET_BUILDS {
            let definition = json!({"extractor": extractor, "inputs": {"project": "src/Web/Web.csproj"}});
            assert!(libman(root.path(), root.path(), &definition).is_some(), "{extractor}");
        }
        // A reference in single quotes, or in the Directory.Build.props the project imports, is one too.
        let quoted = "<Project Sdk='Microsoft.NET.Sdk.Web'><ItemGroup><PackageReference Include='Microsoft.Web.LibraryManager.Build' /></ItemGroup></Project>";
        std::fs::write(root.path().join("src/Web/Web.csproj"), quoted).unwrap();
        assert!(libman(root.path(), root.path(), &di("src/Web/Web.csproj")).is_some());
        std::fs::write(root.path().join("src/Web/Web.csproj"), "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />").unwrap();
        let props = "<Project><ItemGroup><PackageReference Include=\"Microsoft.Web.LibraryManager.Build\" /></ItemGroup></Project>";
        std::fs::write(root.path().join("src/Directory.Build.props"), props).unwrap();
        assert!(libman(root.path(), root.path(), &di("src/Web/Web.csproj")).is_some());
        let restore = json!({"extractor": "nuget-dependencies", "inputs": {"project": "src/Web/Web.csproj"}});
        assert!(libman(root.path(), root.path(), &restore).is_none());
    }

    #[test]
    fn libman_needs_no_network_without_its_build_package_or_a_cdn() {
        let cdn = "{\"defaultProvider\": \"cdnjs\", \"libraries\": [{\"library\": \"jquery@3.7.1\"}]}";
        // Only Visual Studio restores a libman.json the build doesn't, and a commented-out reference isn't one.
        let root = project(&[
            ("Web/Web.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />"),
            ("Web/libman.json", cdn),
        ]);
        assert!(libman(root.path(), root.path(), &di("Web/Web.csproj")).is_none());
        let commented = "<Project Sdk=\"Microsoft.NET.Sdk.Web\"><ItemGroup><!-- <PackageReference Include=\"Microsoft.Web.LibraryManager.Build\" /> --></ItemGroup></Project>";
        let root = project(&[("Web/Web.csproj", commented), ("Web/libman.json", cdn)]);
        assert!(libman(root.path(), root.path(), &di("Web/Web.csproj")).is_none());
        // Libraries copied from the file system download nothing.
        let local =
            "{\"defaultProvider\": \"cdnjs\", \"libraries\": [{\"library\": \"node_modules/jquery/dist/\", \"provider\": \"filesystem\"}]}";
        let root = project(&[("Web/Web.csproj", WEB), ("Web/libman.json", local)]);
        assert!(libman(root.path(), root.path(), &di("Web/Web.csproj")).is_none());
        // No libman.json beside the project, no libraries.
        let root = project(&[("Web/Web.csproj", WEB), ("libman.json", cdn)]);
        assert!(libman(root.path(), root.path(), &di("Web/Web.csproj")).is_none());
    }

    #[test]
    fn a_project_the_build_builds_through_a_reference_counts_too() {
        let cdn = "{\"defaultProvider\": \"cdnjs\", \"libraries\": [{\"library\": \"jquery@3.7.1\"}]}";
        let root = project(&[
            (
                "src/AppHost/AppHost.csproj",
                "<Project Sdk=\"Microsoft.NET.Sdk\"><ItemGroup><ProjectReference Include=\"..\\Web\\Web.csproj\" /></ItemGroup></Project>",
            ),
            ("src/Web/Web.csproj", WEB),
            ("src/Web/libman.json", cdn),
        ]);
        let found = libman(root.path(), root.path(), &di("src/AppHost/AppHost.csproj")).unwrap();
        assert!(
            found.starts_with("building src/AppHost/AppHost.csproj also builds src/Web/Web.csproj, which restores the client-side libraries in src/Web/libman.json"),
            "{found}"
        );
    }

    #[test]
    fn a_nested_project_reads_the_checkouts_directory_build_files() {
        // The Projections project is services/Web, below the checkout whose Directory.Build.props references LibMan.
        let cdn = "{\"defaultProvider\": \"cdnjs\", \"libraries\": [{\"library\": \"jquery@3.7.1\"}]}";
        let props = "<Project><ItemGroup><PackageReference Include=\"Microsoft.Web.LibraryManager.Build\" /></ItemGroup></Project>";
        let root = project(&[
            ("Directory.Build.props", props),
            ("services/Web/Web.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />"),
            ("services/Web/libman.json", cdn),
        ]);
        let nested = root.path().join("services/Web");
        assert!(libman(root.path(), &nested, &di("Web.csproj")).is_some());
        assert!(
            libman(&nested, &nested, &di("Web.csproj")).is_none(),
            "the checkout bounds what it reads"
        );
    }

    #[test]
    fn the_detector_reports_a_network_need() {
        let root = project(&[
            ("Web.csproj", WEB),
            (
                "libman.json",
                // With the byte order mark Visual Studio may save it with.
                "\u{feff}{\"libraries\": [{\"library\": \"jquery@3.7.1\", \"provider\": \"jsdelivr\"}]}",
            ),
        ]);
        let candidate = json!({"definition": di("Web.csproj")});
        let found = detect(root.path(), &[], &candidate);
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|need| need.kind == super::super::Kind::Network));
        // What the extractor declares, then what only its project says.
        assert!(
            found[0].message.starts_with("Its extractor reaches NuGet feeds"),
            "{}",
            found[0].message
        );
        assert!(found[1].message.starts_with(
            "building Web.csproj restores the client-side libraries in libman.json with LibMan, downloading them from jsdelivr"
        ));
    }
}
