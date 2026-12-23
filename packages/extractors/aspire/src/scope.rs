//! What a projection of an AppHost reads, for the `execution.scope` explore proposes: its project, and of the
//! projects it references, what the extractor reads of them, and wherever else an AppHost may be in another revision
//! ([`APP_HOST_GLOBS`]).

use crate::{model, project_files, references};
use projections_extractor_sdk::{glob, parent};

/// Paths an `execution.scope` lists at most.
const MAX_SCOPE: usize = 100;

/// Where Aspire puts an AppHost, as globs a scope resolves in each revision it reads: a project AppHost's directory as
/// Aspire's templates name it (`Shop.AppHost`, or `AppHost`), an AppHost project's entry file wherever its directory
/// is, and a file-based AppHost. The working tree's AppHost paths alone would miss one that another revision holds
/// elsewhere (a project AppHost later converted to a file-based `apphost.cs`, say), so a comparison would draw it as
/// added with nothing removed.
pub const APP_HOST_GLOBS: [&str; 3] = ["**/*AppHost", "**/AppHost.cs", "**/apphost.cs"];

/// What a projection of the AppHosts `app_hosts` (files among `files`, the repository's, that declare one) reads, for
/// its `execution.scope`: [`APP_HOST_GLOBS`], so an AppHost at another path in another revision is read too, each
/// AppHost project's directory (a file-based AppHost's own file) unless a glob holds it, the project files of the
/// projects it adds as resources (`data.project`), and the directories of those it references for their code
/// (`IsAspireProjectResource="false"`), whose constants it may name. `read` reads a file. `None` when that is the
/// whole repository: an AppHost project at its root, or more than an `execution.scope` lists.
/// A resource project's own constants aren't in it, nor is a project an AppHost names only by its directory; of an
/// AppHost only another revision holds, only what the globs match is read.
pub fn scope(app_hosts: &[&str], files: &[String], read: impl Fn(&str) -> Option<String>) -> Option<Vec<String>> {
    let projects = project_files(files);
    let listed = |path: &str| files.iter().any(|file| file == path);
    // A project a reference or `#:project` directive names: its project file, or a directory's one project file.
    let project = |path: &str| -> Option<String> {
        if path.ends_with("proj") {
            return listed(path).then(|| path.to_owned());
        }
        match projects.get(path.trim_end_matches('/'))?.as_slice() {
            [one] => Some(one.clone()),
            _ => None,
        }
    };
    let mut paths = Vec::new();
    for file in app_hosts {
        let directory = parent(file);
        match projects.get(directory).and_then(|found| found.first()) {
            Some(project_file) => {
                if directory == "." {
                    return None;
                }
                paths.push(directory.to_owned());
                for (reference, resource) in references(&read(project_file)?) {
                    let path = model::join(directory, &reference);
                    // Outside the repository: nothing of it can be read.
                    if path.starts_with("..") || path.starts_with(['/', '\\']) {
                        continue;
                    }
                    if resource {
                        paths.extend(project(&path));
                    } else {
                        let library = if path.ends_with("proj") { parent(&path).to_owned() } else { path };
                        if library == "." {
                            return None;
                        }
                        paths.push(library);
                    }
                }
            }
            None => {
                paths.push((*file).to_owned());
                let source = read(file)?;
                for line in source.lines() {
                    if let Some(reference) = line.trim().strip_prefix("#:project") {
                        paths.extend(project(&model::join(directory, reference.trim())));
                    }
                }
            }
        }
    }
    paths.sort();
    paths.dedup();
    // A path inside another listed directory is already read.
    let directories = paths.clone();
    paths.retain(|path| {
        !directories
            .iter()
            .any(|other| other != path && path.starts_with(&format!("{other}/")))
    });
    if paths.is_empty() {
        return None;
    }
    // A path a glob holds, or one in a directory it holds, is read through the glob.
    let globs: Vec<_> = APP_HOST_GLOBS.iter().map(|pattern| glob(pattern).expect("a valid glob")).collect();
    let held = |path: &str| {
        globs
            .iter()
            .any(|glob| glob.is_match(path) || path.match_indices('/').any(|(at, _)| glob.is_match(&path[..at])))
    };
    paths.retain(|path| !held(path));
    let mut scope: Vec<String> = APP_HOST_GLOBS.iter().map(|pattern| (*pattern).to_owned()).collect();
    scope.extend(paths);
    scope.sort();
    (scope.len() <= MAX_SCOPE).then_some(scope)
}
