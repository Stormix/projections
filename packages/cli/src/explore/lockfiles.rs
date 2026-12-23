//! Proposals for the extractors that read one project's lockfile: `bundler-dependencies` (`Gemfile.lock`) and
//! `mix-dependencies` (`mix.lock`). A lockfile at the root gets the extractor's one proposal, which reads it. Otherwise
//! each top-most directory holding one is proposed on its own, with the extractor's input naming it: a project's nested
//! lockfiles (an engine's or a dependency's own) are its business. At most
//! [`PROJECTS_PROPOSED_AT_MOST`](super::constants::PROJECTS_PROPOSED_AT_MOST) are, those most likely published first
//! ([`rank`]: outside test, fixture, example, docs and vendored directories, named by a gemspec beside the lockfile or
//! Mix's `app`, shallower), the rest listed as not proposed with where they ranked.
//!
//! `bundler-dependencies` reads a gem's `*.gemspec` when it tracks no lockfile, so each gemspec outside every
//! lockfile's project is proposed too, ranked and capped apart (see [`gemspecs`]).

use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

use super::not_proposed::entry;
use super::policies::{Match, Outcome, Policy, Scan};
use super::{candidate, rank, slug};

/// An extractor that reads one lockfile, the lockfile names it reads, and the input that names a nested one: the
/// lockfile itself (`true`) or its directory (`false`).
const EXTRACTORS: [(&str, &[&str], &str, bool); 2] = [
    ("bundler-dependencies", &["Gemfile.lock", "gems.locked"], "lockfile", true),
    ("mix-dependencies", &["mix.lock"], "root", false),
];

/// Each proposed per nested lockfile, or the template's for the root's.
pub(super) const POLICIES: &[Policy] = &[
    Policy::template(EXTRACTORS[0].0).propose(lockfiles),
    Policy::template(EXTRACTORS[1].0).propose(lockfiles),
];

/// The manifest beside a `mix.lock` that names its application (`app: :name`).
const MIX_MANIFEST: &str = "mix.exs";

/// The largest `mix.exs` read for its application's name: a few kilobytes, read whole.
const MAX_MIX_MANIFEST: u64 = 1024 * 1024;

fn lockfiles<'a>(scan: &Scan<'a>, matched: Vec<Match<'a>>) -> Outcome<'a> {
    Outcome::or_template(candidates(scan.root, scan.descriptor, &matched, scan.authored), matched)
}

/// `{extractor}-{stem's slug}`, numbered from 2 when an ID already `seen` has it.
fn unique(seen: &mut BTreeSet<String>, extractor: &str, stem: &str) -> String {
    [slug(stem)]
        .into_iter()
        .chain((2..).map(|number| format!("{}-{number}", slug(stem))))
        .map(|suffix| format!("{extractor}-{suffix}"))
        .find(|id| seen.insert(id.clone()))
        .unwrap_or_default()
}

/// The proposals from the detected files `matched` (pattern, file) in the repository at `root`, and the projects past
/// the cap marked not proposed; `None` for another extractor, or when the root has the lockfile, which the extractor's
/// own proposal reads.
pub(super) fn candidates(root: &Path, descriptor: &Value, matched: &[(&str, &String)], authored: &[&Value]) -> Option<Vec<Value>> {
    let (extractor, names, input, file_input) = EXTRACTORS.iter().find(|(id, ..)| descriptor["id"] == *id)?;
    if matched.iter().any(|(_, file)| names.contains(&file.as_str())) {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut found: Vec<(&str, &str, &String)> = matched
        .iter()
        .filter_map(|(pattern, file)| {
            let (directory, name) = file.rsplit_once('/')?;
            names.contains(&name).then_some((directory, *pattern, *file))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(b.0).then(a.2.cmp(b.2)));
    found.dedup_by(|later, earlier| later.0 == earlier.0);
    let top: Vec<(&str, &str, &String)> = found
        .iter()
        .filter(|(directory, ..)| {
            !found
                .iter()
                .any(|(other, ..)| other != directory && directory.starts_with(&format!("{other}/")))
        })
        .copied()
        .collect();
    // IDs in path order, before ranking, so a project's ID doesn't depend on which others are proposed.
    let ids: Vec<String> = top.iter().map(|(directory, ..)| unique(&mut seen, extractor, directory)).collect();
    let project = crate::project::directory(root);
    let ranked: Vec<rank::Project> = top
        .iter()
        .map(|(directory, _, file)| rank::Project {
            directory,
            name: named(extractor, &project, matched, directory),
            size: rank::Size::Lockfile(true),
            input: if *file_input { file.as_str() } else { directory },
        })
        .collect();
    let cap = rank::projects("project", input);
    let mut proposals: Vec<Value> = rank::capped(&ranked, &cap)
        .into_iter()
        .map(|(index, past_the_cap)| {
            let ((directory, pattern, file), id) = (top[index], &ids[index]);
            if let Some(reason) = past_the_cap {
                return entry(id, extractor, directory, &reason);
            }
            let value = ranked[index].input;
            let mut definition = descriptor["template"].clone();
            definition["id"] = json!(id);
            definition["title"] = json!(format!("{}: {directory}", descriptor["title"].as_str().unwrap_or(extractor)));
            definition["inputs"] = json!({*input: value});
            let adopted = authored
                .iter()
                .find(|item| {
                    item["id"] == id.as_str()
                        || (item["extractor"] == *extractor && target(extractor, &item["inputs"]).as_deref() == Some(value))
                })
                .and_then(|item| item["id"].as_str());
            let basis = json!({"pattern": pattern, "count": 1, "examples": [file], "file": file, "project": directory});
            candidate(descriptor, id, basis, adopted, definition)
        })
        .collect();
    if *extractor == GEMSPEC_READER {
        let projects: Vec<&str> = found.iter().map(|(directory, ..)| *directory).collect();
        proposals.extend(gemspecs(descriptor, matched, &projects, authored, &mut seen));
    }
    Some(proposals)
}

/// The package the manifest of the project at `directory` names, for `extractor` to rank it by: for
/// `bundler-dependencies`, the gem a `*.gemspec` beside its lockfile among `matched` declares (an application's
/// Gemfile names none); for `mix-dependencies`, the application its `mix.exs` names (an umbrella's names none).
fn named(extractor: &str, project: &Path, matched: &[(&str, &String)], directory: &str) -> Option<String> {
    if extractor == GEMSPEC_READER {
        matched
            .iter()
            .map(|(_, file)| file.as_str())
            .filter(|file| file.ends_with(GEMSPEC) && parent(file) == directory)
            .min()
            .map(gem)
    } else {
        let text = super::files::whole(project, &format!("{directory}/{MIX_MANIFEST}"), MAX_MIX_MANIFEST)?;
        projections_extractor_catalog::candidacy::mix_application(&text)
    }
}

/// The file `name` in `file`'s directory.
fn beside(file: &str, name: &str) -> String {
    match file.rsplit_once('/') {
        Some((directory, _)) => format!("{directory}/{name}"),
        None => name.to_owned(),
    }
}

/// `file`'s directory, `""` at the root.
fn parent(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(directory, _)| directory)
}

/// The gem a `*.gemspec` declares, by Ruby's convention its file name: `ext` for `examples/ext/ext.gemspec`.
fn gem(file: &str) -> String {
    let name = file.rsplit_once('/').map_or(file, |(_, name)| name);
    name.strip_suffix(GEMSPEC).unwrap_or(name).to_owned()
}

/// The extractor that reads a gem's gemspec when it tracks no lockfile.
const GEMSPEC_READER: &str = "bundler-dependencies";

/// A gemspec's extension.
const GEMSPEC: &str = ".gemspec";

/// Proposals for the `*.gemspec` files among `matched` outside every lockfile's project directory (`projects`; the
/// root has no lockfile): what each gem that tracks no lockfile declares. The root's one gemspec is the extractor's
/// own proposal, which reads it unasked; any other is named with `inputs.gemspec`. At most
/// [`PROJECTS_PROPOSED_AT_MOST`](super::constants::PROJECTS_PROPOSED_AT_MOST), in [`rank`]'s order, the rest marked
/// not proposed with where they ranked.
fn gemspecs(
    descriptor: &Value,
    matched: &[(&str, &String)],
    projects: &[&str],
    authored: &[&Value],
    seen: &mut BTreeSet<String>,
) -> Vec<Value> {
    let mut files: Vec<(&str, &String)> = matched
        .iter()
        .filter(|(_, file)| file.ends_with(GEMSPEC))
        .filter(|(_, file)| {
            let directory = parent(file);
            !projects
                .iter()
                .any(|project| directory == *project || directory.starts_with(&format!("{project}/")))
        })
        .copied()
        .collect();
    files.sort_by(|a, b| a.1.cmp(b.1));
    let at_root = files.iter().filter(|(_, file)| parent(file).is_empty()).count();
    let own = |file: &str| at_root == 1 && parent(file).is_empty();
    // IDs in path order, before ranking, as for lockfiles.
    let ids: Vec<String> = files
        .iter()
        .map(|(_, file)| {
            if own(file) {
                GEMSPEC_READER.to_owned()
            } else {
                unique(seen, GEMSPEC_READER, file.strip_suffix(GEMSPEC).unwrap_or(file))
            }
        })
        .collect();
    let ranked: Vec<rank::Project> = files
        .iter()
        .map(|(_, file)| rank::Project {
            directory: parent(file),
            name: Some(gem(file)),
            size: rank::Size::Lockfile(false),
            input: file.as_str(),
        })
        .collect();
    let cap = rank::projects("gemspec", "gemspec");
    rank::capped(&ranked, &cap)
        .into_iter()
        .map(|(index, past_the_cap)| {
            let ((pattern, file), id) = (files[index], &ids[index]);
            if let Some(reason) = past_the_cap {
                return entry(id, GEMSPEC_READER, parent(file), &reason);
            }
            let own = own(file);
            let mut definition = descriptor["template"].clone();
            definition["id"] = json!(id);
            if !own {
                definition["title"] = json!(format!("{}: {file}", descriptor["title"].as_str().unwrap_or(GEMSPEC_READER)));
                definition["inputs"] = json!({"gemspec": file});
            }
            // What it reads, as `target` spells it: the lockfile beside the gemspec, once tracked.
            let value = beside(file, "Gemfile.lock");
            let adopted = authored
                .iter()
                .find(|item| {
                    item["id"] == id.as_str()
                        || (item["extractor"] == GEMSPEC_READER
                            && target(GEMSPEC_READER, &item["inputs"]).as_deref() == Some(value.as_str()))
                })
                .and_then(|item| item["id"].as_str());
            let basis = json!({"pattern": pattern, "count": 1, "examples": [file], "file": file, "project": parent(file)});
            candidate(descriptor, id, basis, adopted, definition)
        })
        .collect()
}

/// What a definition of `extractor` with `inputs` reads, spelled as the extractor resolves it: the lockfile for
/// `bundler-dependencies`, the project directory for `mix-dependencies` (`.` when unset); `None` for another
/// extractor. Unset and any of the root lockfile names are one target, the root's lockfile: the extractor reads
/// whichever the root has. An invalid path stays as written, matching only itself.
pub(super) fn target(extractor: &str, inputs: &Value) -> Option<String> {
    let (_, names, input, file_input) = EXTRACTORS.iter().find(|(id, ..)| *id == extractor)?;
    // A gemspec named without a lockfile reads the lockfile beside it once one is tracked, as collection does, so that
    // lockfile is its target: it adopts the proposal that reads that lockfile as well as the gemspec's own.
    if *file_input
        && inputs.get(*input).is_none()
        && let Some(gemspec) = inputs.get("gemspec").and_then(Value::as_str)
    {
        let gemspec = projections_extractor_sdk::repository_path(gemspec).unwrap_or_else(|_| gemspec.into());
        return Some(beside(&gemspec, names[0]));
    }
    let resolved = match inputs.get(*input).and_then(Value::as_str) {
        None => String::new(),
        Some(value) => match projections_extractor_sdk::repository_path(value) {
            Ok(path) => path,
            Err(_) => return Some(value.into()),
        },
    };
    Some(match resolved.as_str() {
        "" if *file_input => names[0].into(),
        "" => ".".into(),
        root if *file_input && names.contains(&root) => names[0].into(),
        _ => resolved,
    })
}

#[cfg(test)]
mod tests {
    use super::super::constants::PROJECTS_PROPOSED_AT_MOST;
    use super::*;

    fn descriptor(id: &str) -> Value {
        crate::extractors::catalog()["extractors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == id)
            .unwrap()
            .clone()
    }

    fn matched<'a>(files: &'a [String], pattern: &'a str) -> Vec<(&'a str, &'a String)> {
        files.iter().map(|file| (pattern, file)).collect()
    }

    #[test]
    fn each_top_most_gemfile_lock_is_proposed_with_its_path() {
        // Two applications and an engine inside one of them, with its own lockfile for its own development.
        let files: Vec<String> = [
            "apps/api/Gemfile.lock",
            "apps/web/Gemfile.lock",
            "apps/web/engines/admin/Gemfile.lock",
        ]
        .map(str::to_owned)
        .into();
        let found = candidates(
            Path::new("."),
            &descriptor("bundler-dependencies"),
            &matched(&files, "**/Gemfile.lock"),
            &[],
        )
        .unwrap();
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["bundler-dependencies-apps-api", "bundler-dependencies-apps-web"]);
        assert_eq!(found[0]["definition"]["inputs"], json!({"lockfile": "apps/api/Gemfile.lock"}));
        assert_eq!(found[0]["definition"]["title"], "Bundler dependencies: apps/api");
        assert_eq!(found[0]["basis"]["project"], "apps/api");
        assert_eq!(found[0]["requiresTrust"], false);
        // A definition reading the same lockfile, however it spells it, adopts it.
        let mine = json!({"id": "mine", "extractor": "bundler-dependencies", "inputs": {"lockfile": "./apps/web//Gemfile.lock"}});
        let found = candidates(
            Path::new("."),
            &descriptor("bundler-dependencies"),
            &matched(&files, "**/Gemfile.lock"),
            &[&mine],
        )
        .unwrap();
        assert_eq!(found[1]["adopted"], "mine");
        assert!(found[0]["adopted"].is_null());
    }

    #[test]
    fn a_root_lockfile_keeps_the_extractors_own_proposal() {
        let files: Vec<String> = ["Gemfile.lock", "engines/billing/Gemfile.lock"].map(str::to_owned).into();
        let matched: Vec<(&str, &String)> = vec![("Gemfile.lock", &files[0]), ("**/Gemfile.lock", &files[1])];
        assert!(candidates(Path::new("."), &descriptor("bundler-dependencies"), &matched, &[]).is_none());
        let files: Vec<String> = ["mix.lock"].map(str::to_owned).into();
        assert!(candidates(Path::new("."), &descriptor("mix-dependencies"), &matched_root(&files), &[]).is_none());
        assert!(candidates(Path::new("."), &json!({"id": "cargo-dependencies"}), &matched, &[]).is_none());
    }

    fn matched_root(files: &[String]) -> Vec<(&str, &String)> {
        files.iter().map(|file| ("mix.lock", file)).collect()
    }

    #[test]
    fn a_nested_mix_project_is_proposed_with_its_directory() {
        let files: Vec<String> = ["services/notifier/mix.lock"].map(str::to_owned).into();
        let found = candidates(
            Path::new("."),
            &descriptor("mix-dependencies"),
            &matched(&files, "**/mix.lock"),
            &[],
        )
        .unwrap();
        assert_eq!(found[0]["id"], "mix-dependencies-services-notifier");
        assert_eq!(found[0]["definition"]["inputs"], json!({"root": "services/notifier"}));
        assert_eq!(target("mix-dependencies", &json!({})).as_deref(), Some("."));
        assert_eq!(target("bundler-dependencies", &json!({})).as_deref(), Some("Gemfile.lock"));
        // Unset reads gems.locked where the root has only it, so a definition naming it reads the same.
        assert_eq!(
            target("bundler-dependencies", &json!({"lockfile": "./gems.locked"})),
            target("bundler-dependencies", &json!({}))
        );
        assert_ne!(
            target("bundler-dependencies", &json!({"lockfile": "apps/web/gems.locked"})),
            target("bundler-dependencies", &json!({}))
        );
    }

    #[test]
    fn each_gemspec_without_a_lockfile_is_proposed() {
        // A gem with no lockfile, an example gem beside it, and an application whose lockfile covers its engine's.
        let files: Vec<String> = [
            "apps/web/Gemfile.lock",
            "apps/web/engines/admin/admin.gemspec",
            "examples/ext/ext.gemspec",
            "sidekiq.gemspec",
        ]
        .map(str::to_owned)
        .into();
        let matched: Vec<(&str, &String)> = files
            .iter()
            .map(|file| (if file.contains('/') { "**/*.gemspec" } else { "*.gemspec" }, file))
            .collect();
        let found = candidates(Path::new("."), &descriptor("bundler-dependencies"), &matched, &[]).unwrap();
        let ids: Vec<&str> = found.iter().map(|candidate| candidate["id"].as_str().unwrap()).collect();
        // The root's gem ranks before the example's.
        assert_eq!(
            ids,
            [
                "bundler-dependencies-apps-web",
                "bundler-dependencies",
                "bundler-dependencies-examples-ext-ext"
            ]
        );
        assert_eq!(found[2]["definition"]["inputs"], json!({"gemspec": "examples/ext/ext.gemspec"}));
        // The root's one gemspec is read unasked: the extractor's own proposal.
        assert!(found[1]["definition"]["inputs"].get("gemspec").is_none());
        // A definition naming the same gemspec adopts it.
        let mine = json!({"id": "mine", "extractor": "bundler-dependencies", "inputs": {"gemspec": "./examples/ext/ext.gemspec"}});
        let found = candidates(Path::new("."), &descriptor("bundler-dependencies"), &matched, &[&mine]).unwrap();
        assert_eq!(found[2]["adopted"], "mine");
        // Once the gem tracks its lockfile, which the definition then reads, it adopts the lockfile's proposal too.
        let locked: Vec<String> = ["examples/ext/Gemfile.lock".to_owned()].into();
        let found = candidates(
            Path::new("."),
            &descriptor("bundler-dependencies"),
            &matched_lockfiles(&locked),
            &[&mine],
        )
        .unwrap();
        assert_eq!(
            (found[0]["id"].as_str(), found[0]["adopted"].as_str()),
            (Some("bundler-dependencies-examples-ext"), Some("mine"))
        );
    }

    fn matched_lockfiles(files: &[String]) -> Vec<(&str, &String)> {
        files.iter().map(|file| ("**/Gemfile.lock", file)).collect()
    }

    /// The proposals and, apart, the projects not proposed.
    fn split(found: Vec<Value>) -> (Vec<String>, Vec<Value>) {
        let (proposed, left) = super::super::not_proposed::split(found);
        (proposed.iter().map(|c| c["id"].as_str().unwrap().to_owned()).collect(), left)
    }

    #[test]
    fn lockfile_projects_past_the_cap_are_ranked_and_listed_as_not_proposed() {
        // A docs site's eight snippet applications sort before the SDK's gem, which a gemspec beside its lockfile names.
        let mut files: Vec<String> = (1..=PROJECTS_PROPOSED_AT_MOST)
            .map(|index| format!("docs/s{index}/Gemfile.lock"))
            .collect();
        files.extend(["sdk/ruby/Gemfile.lock".to_owned(), "sdk/ruby/acme.gemspec".to_owned()]);
        let found = candidates(Path::new("."), &descriptor("bundler-dependencies"), &matched(&files, "**/*"), &[]).unwrap();
        let (ids, left) = split(found);
        assert_eq!(ids.len(), PROJECTS_PROPOSED_AT_MOST);
        assert_eq!(ids[0], "bundler-dependencies-sdk-ruby");
        let last = format!("docs/s{PROJECTS_PROPOSED_AT_MOST}");
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(
            left[0]["projection"],
            format!("bundler-dependencies-docs-s{PROJECTS_PROPOSED_AT_MOST}")
        );
        assert_eq!(left[0]["project"], last.as_str());
        let reason = left[0]["reason"].as_str().unwrap();
        assert!(
            reason.starts_with(&format!(
                "a project past the {PROJECTS_PROPOSED_AT_MOST} below the root explore proposes, ranked 9 of 9 (under docs/, its manifest names no package, 2 directories deep, tracks a lockfile)"
            )),
            "{reason}"
        );
        assert!(
            reason.ends_with(&format!("with inputs.lockfile \"{last}/Gemfile.lock\"")),
            "{reason}"
        );
    }

    #[test]
    fn gemspecs_past_the_cap_are_ranked_and_listed_as_not_proposed() {
        let mut files: Vec<String> = (1..=PROJECTS_PROPOSED_AT_MOST)
            .map(|index| format!("examples/e{index}/e{index}.gemspec"))
            .collect();
        files.push("gems/core/core.gemspec".to_owned());
        let found = candidates(
            Path::new("."),
            &descriptor("bundler-dependencies"),
            &matched(&files, "**/*.gemspec"),
            &[],
        )
        .unwrap();
        let (ids, left) = split(found);
        assert_eq!(ids.len(), PROJECTS_PROPOSED_AT_MOST);
        assert_eq!(ids[0], "bundler-dependencies-gems-core-core");
        let last = format!("examples/e{PROJECTS_PROPOSED_AT_MOST}/e{PROJECTS_PROPOSED_AT_MOST}.gemspec");
        assert_eq!(left.len(), 1, "{left:?}");
        assert_eq!(
            left[0]["projection"],
            format!("bundler-dependencies-examples-e{PROJECTS_PROPOSED_AT_MOST}-e{PROJECTS_PROPOSED_AT_MOST}")
        );
        let reason = left[0]["reason"].as_str().unwrap();
        assert!(
            reason.starts_with(&format!(
                "a gemspec past the {PROJECTS_PROPOSED_AT_MOST} below the root explore proposes, ranked 9 of 9 (under examples/, named \"e{PROJECTS_PROPOSED_AT_MOST}\", 2 directories deep, tracks no lockfile)"
            )),
            "{reason}"
        );
        assert!(reason.ends_with(&format!("with inputs.gemspec {last:?}")), "{reason}");
    }

    #[test]
    fn mix_projects_past_the_cap_are_ranked_and_listed_as_not_proposed() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("services/notifier")).unwrap();
        let manifest =
            "defmodule Notifier.MixProject do\n  def project do\n    [\n      app: :notifier,\n      deps: deps()\n    ]\n  end\nend\n";
        std::fs::write(root.path().join("services/notifier").join(MIX_MANIFEST), manifest).unwrap();
        let mut files: Vec<String> = (1..=PROJECTS_PROPOSED_AT_MOST)
            .map(|index| format!("docs/d{index}/mix.lock"))
            .collect();
        files.push("services/notifier/mix.lock".to_owned());
        let found = candidates(root.path(), &descriptor("mix-dependencies"), &matched(&files, "**/mix.lock"), &[]).unwrap();
        let (ids, left) = split(found);
        assert_eq!(ids.len(), PROJECTS_PROPOSED_AT_MOST);
        assert_eq!(ids[0], "mix-dependencies-services-notifier");
        assert_eq!(left.len(), 1, "{left:?}");
        let last = format!("docs/d{PROJECTS_PROPOSED_AT_MOST}");
        let reason = left[0]["reason"].as_str().unwrap();
        assert!(reason.contains("ranked 9 of 9 (under docs/,"), "{reason}");
        assert!(reason.ends_with(&format!("with inputs.root {last:?}")), "{reason}");
        // As the extractor reads it: a commented-out key isn't one, a quoted atom is, and an umbrella names none.
        let read = projections_extractor_catalog::candidacy::mix_application;
        let project = |keys: &str| format!("defmodule P.MixProject do\n  def project do\n    [\n{keys}    ]\n  end\nend\n");
        assert_eq!(read(manifest).as_deref(), Some("notifier"));
        assert_eq!(
            read(&project("      # app: :old_name,\n      app: :\"acme-client\",\n")).as_deref(),
            Some("acme-client")
        );
        assert_eq!(read(&project("      # app: :old_name,\n      apps_path: \"apps\",\n")), None);
    }
}
