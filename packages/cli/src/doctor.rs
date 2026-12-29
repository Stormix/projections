//! `projections doctor`: what this checkout needs to run its projections,
//! without running any of them. It reads definitions and looks up programs
//! (asking a Python launcher only for its version, and `dotnet` only for the
//! SDKs it has), and never executes repository code, installs anything or
//! changes files.

use crate::{browser, extractors, runtime::Runner, workspace};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

mod charts;
pub(crate) mod dotnet;
pub(crate) mod go;
pub(crate) mod java;
pub(crate) mod lockfiles;
mod lookup;
mod needs;
mod paths;
mod prepare;
pub(crate) mod programs;
pub(crate) mod python;
mod renderer;
pub(crate) mod toolchains;

use lookup::find_trusted;

fn item(status: &str, title: &str, message: impl Into<String>) -> Value {
    json!({"status": status, "title": title, "message": message.into()})
}

/// The checks for one definition, whose paths are relative to its project in
/// the checkout at `root`.
fn projection(
    root: &Path,
    files: &[String],
    definition: &Value,
    catalog: &Value,
    candidates: &[Value],
    sizes: &Value,
    steps: &[crate::environment::Step],
) -> Value {
    let id = definition["id"].as_str().unwrap_or_default();
    let project = crate::project::directory(root);
    let mut items = Vec::new();
    let extractor = &definition["extractor"];
    if let Some(builtin) = extractor.as_str() {
        items.push(builtin_extractor(builtin, catalog));
    } else if let Some(command) = extractor["command"].as_array() {
        items.push(command_extractor(root, &project, command));
    }
    items.push(timeout(definition));
    items.extend(prepare::item(definition, steps));
    if let Some(near) = crate::runtime::sizes::near(definition, sizes) {
        items.push(item("warn", "Extraction size", near));
    }
    let variable = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    items.extend(toolchains::environment(definition, variable));
    items.extend(toolchains::rustup_toolchain(
        definition,
        toolchains::pinned_toolchain(&project),
        toolchains::granted(definition, variable),
    ));
    items.extend(dotnet::need(root, &project, definition).map(|message| item("fail", ".NET SDK", message)));
    // aspire-app-model starts no program on a checkout without C#, so it needs nothing installed there, and nothing is asked.
    let reads_nothing = dotnet::reads_no_csharp(definition, files);
    if !reads_nothing {
        items.extend(dotnet::runtime_need(root, &project, definition).map(|message| item("fail", ".NET runtime", message)));
    }
    items.extend(dotnet::nuget_need(root, definition).map(|(status, message)| item(status, "NuGet", message)));
    items.extend(python::need(root, &project, definition).map(|message| item("fail", "Python", message)));
    items.extend(java::need(root, &project, files, definition).map(|message| item("fail", "Java", message)));
    items.extend(lockfiles::unsupported(root, files, definition).map(|message| item("fail", "Lockfile", message)));
    items.extend(
        programs::missing(root, &project, definition, variable)
            .into_iter()
            .map(|message| item("fail", "Extractor tools", message)),
    );
    items.extend(charts::missing(&project, definition).map(|message| item("fail", "Chart dependencies", message)));
    items.extend(network(definition));
    items.extend(renderer::items(root, definition));
    if let Some(builtin) = crate::artifact::definition_builtin(definition) {
        items.push(item("pass", "Comparator", format!("Built-in comparator {}", builtin.id)));
    } else if let Some(rules) = crate::artifact::custom_comparator(definition) {
        items.push(if project.join(rules).is_file() {
            item("pass", "Comparator", format!("Custom comparator {rules}"))
        } else {
            item("fail", "Comparator", format!("{rules} doesn't exist"))
        });
    }
    items.extend(needs::items(definition, candidates, &items));
    let ok = items.iter().all(|item| item["status"] != "fail");
    json!({"id": id, "title": definition["title"].as_str().unwrap_or(id), "ok": ok, "items": items})
}

/// What the extractor reaches over the network, when it reaches anything ([`crate::network::declared`]): a failure
/// when it asks a live service its definition doesn't name.
fn network(definition: &Value) -> Option<Value> {
    if let Err(error) = crate::network::declared::require_named(definition) {
        return Some(item("fail", "Network", format!("{error:#}")));
    }
    crate::network::declared::summary(definition).map(|summary| item("pass", "Network", summary))
}

/// How long the extractor may run, and where that comes from.
fn timeout(definition: &Value) -> Value {
    let text = crate::runtime::timeout_text(crate::runtime::timeout_ms(definition));
    let set = definition["execution"]["timeoutMs"].is_u64();
    let source = ["by default; execution.timeoutMs changes it", "as execution.timeoutMs sets"][usize::from(set)];
    item("pass", "Timeout", format!("The extractor may run {text}, {source}"))
}

/// Whether the built-in extractor exists, and whether it needs trust.
fn builtin_extractor(builtin: &str, catalog: &Value) -> Value {
    let descriptor = catalog["extractors"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|descriptor| descriptor["id"] == builtin);
    match descriptor {
        None => item(
            "fail",
            "Extractor",
            format!("Unknown built-in extractor {builtin}; projections extractor list shows them"),
        ),
        Some(descriptor) => item(
            "pass",
            "Extractor",
            format!(
                "Built-in extractor {builtin}{}",
                if descriptor["trust"] == "none" {
                    ""
                } else {
                    " (runs repository code, so it needs --trust)"
                }
            ),
        ),
    }
}

/// Whether the extractor command's program is on `PATH` and the files it
/// names exist.
fn command_extractor(root: &Path, project: &Path, command: &[Value]) -> Value {
    let program = command.first().and_then(Value::as_str).unwrap_or_default();
    let files: Vec<&str> = command
        .iter()
        .skip(1)
        .filter_map(Value::as_str)
        .filter(|argument| {
            !argument.starts_with('-') && (argument.contains('/') || argument.contains('.')) && Path::new(argument).extension().is_some()
        })
        .collect();
    let missing: Vec<&&str> = files.iter().filter(|file| !project.join(file).is_file()).collect();
    match (extractor_program(root, project, program), missing.is_empty()) {
        (Err(message), _) => item("fail", "Extractor", message),
        (Ok(_), false) => item(
            "fail",
            "Extractor",
            format!(
                "{} doesn't exist in the working tree",
                missing.iter().map(|file| **file).collect::<Vec<_>>().join(", ")
            ),
        ),
        (Ok(path), true) => item(
            "pass",
            "Extractor",
            format!("{} (runs repository code, so it needs --trust)", path.display()),
        ),
    }
}

/// What an extractor command's `program` runs from the project at `project`, in the checkout at `root`, or why it can't
/// run. A bare python3 or python runs whichever Python 3 the machine has (crate::python::launch).
fn extractor_program(root: &Path, project: &Path, program: &str) -> Result<PathBuf, String> {
    if crate::python::launches_python(program) {
        // The command runs under --trust: its interpreter is the trusted run's, one in the checkout reported unverified.
        return crate::python::find_trusted(program, root)
            .map(|prefix| PathBuf::from(prefix.join(" ")))
            .ok_or_else(|| {
                format!("{program} needs Python 3, but none of python3, python or py -3 on PATH runs it; Projections never installs it")
            });
    }
    find_trusted(project, program).ok_or_else(|| {
        format!("{program} is not on PATH; the extractor runs with this project's own toolchain, which Projections never installs")
    })
}

/// The doctor report, as a `projections.doctor` document.
pub fn doctor(runner: &Runner, ids: &[String]) -> Value {
    let mut items = Vec::new();
    let root = match runner.repository_root() {
        Ok(root) => {
            items.push(item("pass", "Repository", format!("Git checkout at {}", root.display())));
            root
        }
        Err(error) => {
            items.push(item(
                "fail",
                "Repository",
                format!("{error:#}. Run Projections in a Git checkout, or pass -C DIR"),
            ));
            return json!({"format": "projections.doctor", "version": 0, "ok": false, "items": items, "projections": []});
        }
    };
    // A partial or shallow clone lacks what reading some revisions needs: said with how to fetch it.
    items.extend(
        runner
            .clone_shape()
            .findings()
            .into_iter()
            .map(|finding| item("warn", needs::CLONE, finding)),
    );
    if runner.resolve(&root, "HEAD").is_err() {
        items.push(item(
            "fail",
            "Commits",
            "This repository has no commits yet; commit once (git commit --allow-empty -m Start)",
        ));
    }
    items.extend(paths::items(runner));
    if let Some(ignored) = crate::onboard::bookmarks::ignored(runner, &root) {
        items.push(item("warn", "Bookmarks", ignored));
    }
    let (status, message) = crate::skill::health::status(&root);
    items.push(item(status, "Agent skill", message));
    let environment = runner.environment_report();
    let mut toolchains = false;
    let mut valid = Vec::new();
    let mut projections = Vec::new();
    match runner.discover_all("working-tree") {
        Err(error) => items.push(item("fail", "Definitions", format!("{error:#}"))),
        Ok((definitions, invalid)) => {
            for failure in &invalid {
                items.push(item("fail", "Definitions", crate::runtime::invalid_summary(failure)));
            }
            if workspace::authored(&root) {
                items.push(item("pass", "Definitions", format!("{} valid", definitions.len())));
            } else {
                items.push(item(
                    "warn",
                    "Definitions",
                    "This repository defines no projections yet. Find the built-in ones that apply with projections explore, or create one with projections init <id>",
                ));
            }
            let catalog = extractors::catalog();
            // What explore says each adopted proposal still needs; doctor says it too.
            let candidates = match crate::explore::candidates(runner, &root) {
                Ok(candidates) => candidates,
                Err(error) => {
                    items.push(item(
                        "warn",
                        "Definitions",
                        format!("What explore proposes is unknown, so what each definition still needs isn't checked: {error:#}"),
                    ));
                    Vec::new()
                }
            };
            toolchains = definitions.iter().any(|definition| {
                definition["extractor"]
                    .as_str()
                    .is_none_or(|id| !extractors::reads_files_only(id, &definition["inputs"]))
            });
            valid.clone_from(&definitions);
            let steps = runner
                .working_environment()
                .ok()
                .flatten()
                .map(|environment| environment.prepare)
                .unwrap_or_default();
            let sizes = crate::runtime::sizes::read(runner);
            let files = lockfiles::files(runner, &root, &mut items);
            for definition in definitions
                .iter()
                .filter(|definition| ids.is_empty() || ids.iter().any(|id| definition["id"] == id.as_str()))
            {
                projections.push(projection(&root, &files, definition, &catalog, &candidates, &sizes, &steps));
            }
        }
    }
    match &environment {
        Err(error) => items.push(item("fail", "Environment", format!("{error:#}"))),
        Ok(report) => items.extend(environment_items(report, toolchains)),
    }
    items.extend(needs::node_installs(&root, &valid, environment.as_ref().ok()));
    items.extend(needs::renderer_sdk(&valid));
    items.extend(crate::toolchain_caches::doctor_items(runner.cache_base(), toolchains));
    items.push(match browser::find(None) {
        Ok(path) => match browser::sandbox_caveat(browser::Sandbox::from_environment()) {
            Some(caveat) => item("warn", "Browser", format!("{} {caveat}", path.display())),
            None => item("pass", "Browser", format!("{} (for --png and check)", path.display())),
        },
        Err(_) => item(
            "warn",
            "Browser",
            "No Chrome, Chromium or Edge found: --png and the renderer checks in projections check need one (or --browser PATH)",
        ),
    });
    let ok = items.iter().all(|item| item["status"] != "fail") && projections.iter().all(|projection| projection["ok"] == true);
    let mut report = json!({"format": "projections.doctor", "version": 0, "ok": ok, "items": items, "projections": projections});
    if let Ok(environment) = environment {
        report["environment"] = environment;
    }
    report
}

/// The environment's items: what is declared, what is prepared in the working
/// tree, what is stale or missing, and the workspace strategy and why.
fn environment_items(report: &Value, toolchains: bool) -> Vec<Value> {
    let mut items = Vec::new();
    if let Some(error) = report["error"].as_str() {
        items.push(item("fail", "Environment", error));
    } else if let Some(path) = report["declared"].as_str() {
        let steps = report["prepare"].as_array().map_or(0, Vec::len);
        items.push(item(
            "pass",
            "Environment",
            format!("{path} declares {steps} prepare step{}", if steps == 1 { "" } else { "s" }),
        ));
        for step in report["prepare"].as_array().into_iter().flatten() {
            let id = step["id"].as_str().unwrap_or_default();
            let title = format!("Prepare {id}");
            let log = step["last"]["log"].as_str().unwrap_or_default();
            items.push(match step["state"].as_str() {
                Some("current") => item("pass", &title, "prepared in the working tree; its key files are unchanged since"),
                Some("stale") => match step["after"].as_str() {
                    Some(earlier) => item(
                        "warn",
                        &title,
                        format!(
                            "{earlier}, before it, is due, and what that writes may undo what this step did, so it runs again after it; run projections prepare --trust"
                        ),
                    ),
                    None => item(
                        "warn",
                        &title,
                        "its key files changed since it last ran in the working tree; run projections prepare --trust",
                    ),
                },
                Some("failed") => item(
                    "warn",
                    &title,
                    format!("its last run in the working tree failed (log: {log}); run projections prepare --trust"),
                ),
                _ => item(
                    "warn",
                    &title,
                    "never run in the working tree (nothing runs there automatically); run projections prepare --trust",
                ),
            });
        }
        for program in report["missing"].as_array().into_iter().flatten() {
            items.push(item(
                "fail",
                "Environment tools",
                format!("{} isn't on PATH; the environment needs it", program.as_str().unwrap_or_default()),
            ));
        }
        if let Some(devcontainer) = report["devcontainer"].as_str() {
            items.push(item(
                "pass",
                "Devcontainer",
                format!("{devcontainer} describes the same environment (reported; Projections doesn't run it)"),
            ));
        }
    } else if toolchains {
        items.push(item(
            "warn",
            "Environment",
            "None declared: toolchain extractors of other commits borrow the working tree's installed dependencies, and are labelled approximate when the lockfiles differ; with --trust, those that read Node packages install a commit's own (scripts disabled) when its JavaScript lockfile differs. Declare prepare steps in .github/projections/environment.json",
        ));
    } else {
        items.push(item("pass", "Environment", "None declared; no projection runs a toolchain"));
    }
    items.push(workspaces::item(report));
    items
}

/// The report as text, status words first.
pub fn text(report: &Value) -> String {
    let mut text = String::new();
    let line = |text: &mut String, indent: &str, item: &Value| {
        text.push_str(&format!(
            "{indent}{:<4} {}: {}\n",
            item["status"].as_str().unwrap_or_default(),
            item["title"].as_str().unwrap_or_default(),
            item["message"].as_str().unwrap_or_default()
        ));
    };
    for item in report["items"].as_array().into_iter().flatten() {
        line(&mut text, "", item);
    }
    for projection in report["projections"].as_array().into_iter().flatten() {
        text.push_str(&format!(
            "{} [{}]\n",
            projection["title"].as_str().unwrap_or_default(),
            projection["id"].as_str().unwrap_or_default()
        ));
        for item in projection["items"].as_array().into_iter().flatten() {
            line(&mut text, "  ", item);
        }
    }
    text.push_str(&needs::summary(report));
    text
}

#[cfg(test)]
mod tests;
mod workspaces;
