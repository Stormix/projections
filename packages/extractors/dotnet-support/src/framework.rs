use crate::{Dotnet, NO_AUDIT, failure};
use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, parse_json};
use std::path::Path;

/// Selects a single entry in the evaluated plural property, before the build runs.
pub(crate) fn single(
    cx: &Context,
    root: &Path,
    dotnet: &Dotnet,
    project: &Path,
    project_name: &str,
    configuration: &str,
    artifacts: &Path,
) -> Result<Option<String>> {
    let properties = dotnet
        .run_unabridged(
            cx,
            root,
            vec![
                "msbuild".into(),
                project.to_string_lossy().into_owned(),
                "-nologo".into(),
                "-nodeReuse:false".into(),
                format!("-p:Configuration={configuration}"),
                format!("-p:ArtifactsPath={}", artifacts.display()),
                "-p:CopyLocalLockFileAssemblies=true".into(),
                "-p:UseSharedCompilation=false".into(),
                NO_AUDIT.into(),
                "-getProperty:TargetFramework,TargetFrameworks".into(),
            ],
            None,
        )
        .map_err(|error| failure::build(cx, project_name, error))?;
    let start = if properties.starts_with('{') {
        0
    } else {
        properties
            .find("\n{")
            .map(|index| index + 1)
            .context("MSBuild did not report target framework properties")?
    };
    let properties = parse_json(&properties[start..])?;
    let single = properties["Properties"]["TargetFramework"]
        .as_str()
        .context("MSBuild did not report TargetFramework")?;
    let plural = properties["Properties"]["TargetFrameworks"]
        .as_str()
        .context("MSBuild did not report TargetFrameworks")?;
    let frameworks: Vec<_> = plural.split(';').map(str::trim).filter(|name| !name.is_empty()).collect();
    Ok(if single.is_empty() && frameworks.len() == 1 {
        Some(frameworks[0].to_owned())
    } else {
        None
    })
}
