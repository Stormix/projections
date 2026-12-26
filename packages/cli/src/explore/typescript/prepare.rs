//! The prepare steps a project's environment declares, and which packages of the repository they build.

use std::path::Path;

use crate::environment::Step;

mod installs;
mod select;
pub(in crate::explore) mod shell;

pub(in crate::explore) use installs::installs;

use select::selected;
use shell::command;

/// The prepare steps the project's environment file declares, as the working tree has it; none when it has none, or
/// can't be read.
pub(in crate::explore) fn steps(project: &Path) -> Vec<Step> {
    let Some(root) = project
        .ancestors()
        .nth(crate::project::prefix().split('/').filter(|part| !part.is_empty()).count())
    else {
        return Vec::new();
    };
    crate::project::directories()
        .iter()
        .map(|directory| format!("{directory}/{}", crate::environment::FILE))
        .find_map(|path| {
            // Discovery runs untrusted: a link, a device or an oversized file is never read.
            let text = crate::explore::files::whole(root, &path, crate::explore::constants::MAX_ENVIRONMENT_BYTES)?;
            crate::environment::parse(&path, &text).ok()
        })
        .map(|environment| environment.prepare)
        .unwrap_or_default()
}

/// Whether a prepare step builds the package `name` in `directory` (project-relative), which it then does in every
/// revision's workspace. Its argument list is read by its program: a TypeScript compile that emits (`tsc`, `tsc -b`,
/// not `tsc --noEmit` or `tsc -b --dry`), or a package manager or task runner running a build task (`build`,
/// `build:types`, `compile`). Without a selection it builds what is in its directory (its `--dir`, `--prefix` or
/// `--cwd`, or the project `tsc` names), which must be the package's or one above it. A selection (`--filter`,
/// `--workspace`, `--scope`, `--projects`) must name the package or its directory, or be a pattern matching either, and
/// must not exclude it. One this can't resolve, by dependency (`pkg...`) or by change (`[main]`, `nx affected`),
/// doesn't count, and nor does a shell script (`sh -c`, `cmd /c`), which explore doesn't read. A build task may build
/// less than this says, which only the step's failure would show.
pub(super) fn builds(step: &Step, name: &str, directory: &str) -> bool {
    let package = repository_relative(directory);
    let Some(command) = command(&step.run) else {
        return false;
    };
    match program(command, &join("", &step.directory)) {
        Builds::No => false,
        Builds::In(directories) => directories
            .iter()
            .any(|directory| directory.is_empty() || package == *directory || package.starts_with(&format!("{directory}/"))),
        Builds::Selected { selectors, bare, from } => selected(&selectors, bare, name, &package, &from),
    }
}

/// What one command builds.
#[derive(Debug, PartialEq)]
enum Builds {
    No,
    /// What is in these repository-relative directories.
    In(Vec<String>),
    /// The packages its selectors choose, from the directory it runs in; `bare` where a package's unscoped name (`core`
    /// for `@acme/core`) names it.
    Selected {
        selectors: Vec<String>,
        bare: bool,
        from: String,
    },
}

/// A project-relative directory, repository-relative, as a step's directories are.
fn repository_relative(directory: &str) -> String {
    match crate::project::prefix() {
        "" => directory.to_owned(),
        prefix if directory.is_empty() => prefix.to_owned(),
        prefix => format!("{prefix}/{directory}"),
    }
}

/// A command's program, its first word by its name without a directory or Windows extension (`npm` for `npm.cmd`), and
/// its arguments. A leading `NAME=value` is that program too: no shell runs the step to read it as an assignment.
fn program_of(command: &[String]) -> Option<(&str, &[String])> {
    let (program, args) = command.split_first()?;
    let program = basename(program);
    let program = program
        .strip_suffix(".cmd")
        .or_else(|| program.strip_suffix(".exe"))
        .unwrap_or(program);
    Some((program, args))
}

/// What a command run in `from` builds, by its program.
fn program(command: &[String], from: &str) -> Builds {
    let Some((program, args)) = program_of(command) else {
        return Builds::No;
    };
    let tasks = |tasks: &[&str], selectors: Vec<String>, bare: bool, from: String| {
        if !tasks.iter().any(|task| building(task)) {
            Builds::No
        } else if selectors.is_empty() {
            Builds::In(vec![from])
        } else {
            Builds::Selected { selectors, bare, from }
        }
    };
    match program {
        "npx" | "bunx" => program_after(args, 0, from),
        "tsc" => compile(args, from),
        "node" => {
            let parsed = Parsed::of(
                args,
                &[
                    "-r",
                    "--require",
                    "--import",
                    "--loader",
                    "--experimental-loader",
                    "--env-file",
                    "-C",
                    "--conditions",
                    "--input-type",
                ],
            );
            let running = [
                "--check",
                "-c",
                "--eval",
                "-e",
                "--print",
                "-p",
                "--test",
                "--help",
                "-h",
                "--version",
                "-v",
            ];
            match parsed.positional.first() {
                Some((_, script))
                    if !parsed.flags.iter().any(|flag| running.contains(&flag.as_str()))
                        && building(basename(script).split('.').next().unwrap_or(script)) =>
                {
                    Builds::In(vec![from.to_owned()])
                }
                _ => Builds::No,
            }
        }
        "npm" | "pnpm" | "yarn" | "bun" => {
            let (selecting, excluding, directory, valued): (&[&str], &[&str], &[&str], &[&str]) = match program {
                "npm" => (&["--workspace", "-w"], &[], &["--prefix", "-C"], &["--loglevel"]),
                "pnpm" => (
                    &["--filter", "-F", "--filter-prod"],
                    &[],
                    &["--dir", "-C"],
                    &[
                        "--reporter",
                        "--workspace-concurrency",
                        "--test-pattern",
                        "--changed-files-ignore-pattern",
                    ],
                ),
                "yarn" => (&["--include", "--from"], &["--exclude"], &["--cwd"], &["--jobs", "-j"]),
                _ => (&["--filter", "-F"], &[], &["--cwd"], &[]),
            };
            let parsed = Parsed::of(args, &[selecting, excluding, directory, valued].concat());
            let selectors = parsed.selectors(selecting, excluding);
            let from = parsed
                .values(directory)
                .last()
                .map_or_else(|| from.to_owned(), |directory| join(from, directory));
            let positional: Vec<&str> = parsed.positional.iter().map(|(_, word)| word.as_str()).collect();
            match positional.as_slice() {
                [exec, ..] if ["exec", "dlx", "x"].contains(exec) => match program_after(args, parsed.positional[0].0 + 1, &from) {
                    Builds::In(_) if !selectors.is_empty() => Builds::Selected {
                        selectors,
                        bare: false,
                        from,
                    },
                    built => built,
                },
                ["workspace", package, rest @ ..] if program == "yarn" => tasks(&task_of(rest), vec![(*package).to_owned()], false, from),
                ["workspaces", "foreach", rest @ ..] if program == "yarn" => tasks(&task_of(rest), selectors, false, from),
                [run, task, ..] if ["run", "run-script", "rr", "urn"].contains(run) => tasks(&[task], selectors, false, from),
                [task, ..] if program != "npm" => tasks(&[task], selectors, false, from),
                _ => Builds::No,
            }
        }
        "turbo" => {
            let parsed = Parsed::of(
                args,
                &[
                    "--filter",
                    "-F",
                    "--cwd",
                    "--concurrency",
                    "--cache-dir",
                    "--graph",
                    "--output-logs",
                    "--log-order",
                    "--env-mode",
                    "--cache",
                ],
            );
            let from = parsed
                .values(&["--cwd"])
                .last()
                .map_or_else(|| from.to_owned(), |directory| join(from, directory));
            let positional: Vec<&str> = parsed
                .positional
                .iter()
                .map(|(_, word)| word.as_str())
                .filter(|word| *word != "run")
                .collect();
            tasks(&positional, parsed.selectors(&["--filter", "-F"], &[]), false, from)
        }
        "nx" => {
            let parsed = Parsed::of(
                args,
                &[
                    "--projects",
                    "-p",
                    "--targets",
                    "--target",
                    "-t",
                    "--exclude",
                    "--configuration",
                    "-c",
                    "--parallel",
                ],
            );
            let positional: Vec<&str> = parsed.positional.iter().map(|(_, word)| word.as_str()).collect();
            let targets = parsed.values(&["--targets", "--target", "-t"]);
            let targets: Vec<&str> = targets.iter().map(String::as_str).collect();
            let from = from.to_owned();
            match positional.as_slice() {
                ["run-many", ..] => tasks(&targets, parsed.selectors(&["--projects", "-p"], &["--exclude"]), true, from),
                ["affected", ..] => tasks(&targets, vec!["[affected]".to_owned()], true, from),
                ["run", target, ..] => {
                    let mut parts = target.split(':');
                    let project = parts.next().unwrap_or_default().to_owned();
                    tasks(&[parts.next().unwrap_or_default()], vec![project], true, from)
                }
                [task, project, ..] => tasks(&[task], vec![(*project).to_owned()], true, from),
                [task] => tasks(&[task], vec!["[default]".to_owned()], true, from),
                [] => Builds::No,
            }
        }
        "lerna" => {
            let parsed = Parsed::of(args, &["--scope", "--ignore", "--since", "--concurrency"]);
            let mut selectors = parsed.selectors(&["--scope"], &["--ignore"]);
            if parsed.flags.iter().any(|flag| flag == "--since") || !parsed.values(&["--since"]).is_empty() {
                selectors.push("[since]".to_owned());
            }
            match parsed
                .positional
                .iter()
                .map(|(_, word)| word.as_str())
                .collect::<Vec<_>>()
                .as_slice()
            {
                ["run", task, ..] => tasks(&[task], selectors, false, from.to_owned()),
                _ => Builds::No,
            }
        }
        _ => Builds::No,
    }
}

/// The task a package manager's words name after the package it runs in: `run build`'s, or `build`'s.
fn task_of<'a>(rest: &[&'a str]) -> Vec<&'a str> {
    let task = if rest.first() == Some(&"run") { rest.get(1) } else { rest.first() };
    task.copied().into_iter().collect()
}

/// What `tsc` run in `from` with `args` builds: the directories of the projects it names (`-p`, or `-b`'s), or its own
/// directory's; nothing when it doesn't emit (`--noEmit`, `--showConfig`, `-b --dry`, `-b --clean`, `--version`).
fn compile(args: &[String], from: &str) -> Builds {
    let parsed = Parsed::of(
        args,
        &[
            "--project",
            "-p",
            "--outDir",
            "--declarationDir",
            "--rootDir",
            "--target",
            "--module",
            "--lib",
        ],
    );
    let build = parsed.flags.iter().any(|flag| ["-b", "--build"].contains(&flag.as_str()));
    let mut quiet = vec!["--noEmit", "--help", "-h", "--all", "--showConfig", "--init", "--listFilesOnly"];
    quiet.extend(if build {
        ["--dry", "-d", "--clean"].as_slice()
    } else {
        ["--version", "-v"].as_slice()
    });
    if parsed.flags.iter().any(|flag| quiet.contains(&flag.as_str())) {
        return Builds::No;
    }
    let mut projects = parsed.values(&["--project", "-p"]);
    if build {
        projects.extend(parsed.positional.iter().map(|(_, project)| project.clone()));
    }
    if projects.is_empty() {
        return Builds::In(vec![from.to_owned()]);
    }
    Builds::In(
        projects
            .iter()
            .map(|project| {
                let path = join(from, project);
                match path.rsplit_once('/') {
                    Some((directory, file)) if file.ends_with(".json") => directory.to_owned(),
                    None if path.ends_with(".json") => String::new(),
                    _ => path,
                }
            })
            .collect(),
    )
}

/// What the program `args` names from `start` builds, past its runner's own flags (`npx --yes tsc`, `pnpm exec -- tsc`).
fn program_after(args: &[String], start: usize, from: &str) -> Builds {
    let rest = args.get(start..).unwrap_or_default();
    let skip = rest.iter().position(|arg| !arg.starts_with('-')).unwrap_or(rest.len());
    program(&rest[skip..], from)
}

/// A command's arguments: its positional words with where they are, its flags, and the values of those that take one.
struct Parsed {
    positional: Vec<(usize, String)>,
    flags: Vec<String>,
    valued: Vec<(String, String)>,
}

impl Parsed {
    /// `args`, where the flags in `valued` take the next word (or their `=value`) as their value.
    fn of(args: &[String], valued: &[&str]) -> Self {
        let mut parsed = Self {
            positional: Vec::new(),
            flags: Vec::new(),
            valued: Vec::new(),
        };
        let mut index = 0;
        while let Some(arg) = args.get(index) {
            index += 1;
            if arg == "--" {
                break;
            }
            if !arg.starts_with('-') {
                parsed.positional.push((index - 1, arg.clone()));
                continue;
            }
            let (flag, inline) = arg
                .split_once('=')
                .map_or((arg.as_str(), None), |(flag, value)| (flag, Some(value.to_owned())));
            if !valued.contains(&flag) {
                parsed.flags.push(flag.to_owned());
                continue;
            }
            let value = inline.or_else(|| {
                let value = args.get(index).cloned();
                index += 1;
                value
            });
            if let Some(value) = value {
                parsed.valued.push((flag.to_owned(), value));
            }
        }
        parsed
    }

    /// The values the flags `of` give, split at commas.
    fn values(&self, of: &[&str]) -> Vec<String> {
        self.valued
            .iter()
            .filter(|(flag, _)| of.contains(&flag.as_str()))
            .flat_map(|(_, value)| value.split(',').map(|part| part.trim_matches(['\'', '"']).to_owned()))
            .filter(|value| !value.is_empty())
            .collect()
    }

    /// The selectors the flags `selecting` give, and `!`-prefixed those `excluding` give.
    fn selectors(&self, selecting: &[&str], excluding: &[&str]) -> Vec<String> {
        let mut selectors = self.values(selecting);
        selectors.extend(self.values(excluding).into_iter().map(|value| format!("!{value}")));
        selectors
    }
}

/// Whether a task (a script, a target) is a build: `build`, `compile`, `tsc`, or one of them with a qualifier
/// (`build:types`, `compile-ts`).
fn building(task: &str) -> bool {
    task.split([':', '-', '_']).any(|part| ["build", "compile", "tsc"].contains(&part))
}

/// `path` from the repository-relative directory `from`, without `.`, `..` or trailing slashes.
fn join(from: &str, path: &str) -> String {
    let mut parts: Vec<&str> = if path.starts_with('/') {
        Vec::new()
    } else {
        from.split('/').filter(|part| !part.is_empty()).collect()
    };
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

/// A path's last part.
fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

#[cfg(test)]
mod tests;
