//! What an extractor's command runs, read from its arguments without running it: Node's own options that evaluate or
//! preload code, a package runner, a shell.

use std::path::Path;

use super::INSTALLED;

/// The programs that run a package's executable by name, putting `node_modules/.bin` on `PATH`.
pub(super) const PACKAGE_RUNNERS: [&str; 7] = ["npx", "pnpx", "bunx", "npm", "pnpm", "yarn", "bun"];

/// A package runner's subcommands that come before the executable it runs (`npm exec tsx`).
const RUNNER_SUBCOMMANDS: [&str; 4] = ["exec", "dlx", "x", "run"];

/// Node's options whose value is code it runs (`node -e "require('x')"`).
const INLINE_CODE: [&str; 5] = ["-e", "--eval", "-p", "--print", "-pe"];

/// Node's options whose value is a module it loads first (`node --import tsx`).
const PRELOADS: [&str; 5] = ["-r", "--require", "--import", "--loader", "--experimental-loader"];

/// Node's short options whose value may be attached (`-ritems-hook`).
const ATTACHED: [&str; 3] = ["-e", "-p", "-r"];

/// The programs that run a Node module given as an argument, besides a package runner.
const NODE_PROGRAMS: [&str; 3] = ["node", "tsx", "ts-node"];

/// The shells, whose commands (`sh -c "npx tool"`) aren't read.
const SHELLS: [&str; 9] = ["sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "powershell", "pwsh"];

/// What the command evaluates or preloads through Node's options ([`INLINE_CODE`], [`PRELOADS`]), each followed by
/// its value or given it attached: only Node's own, before the script (and before `--`), or a package runner's
/// executable's.
pub(super) fn node_options<'a>(command: &[&'a str]) -> Vec<NodeOption<'a>> {
    let mut programs = usize::from(command.first().is_some_and(|program| runs_executables(program)));
    let mut options = Vec::new();
    let mut arguments = command.iter().skip(1).copied();
    while let Some(argument) = arguments.next() {
        if argument == "--" {
            break;
        }
        if !argument.starts_with('-') {
            if programs == 0 {
                break;
            }
            if !RUNNER_SUBCOMMANDS.contains(&argument) {
                programs -= 1;
            }
            continue;
        }
        let (flag, attached) = option_value(argument);
        let takes = INLINE_CODE.contains(&flag) || PRELOADS.contains(&flag);
        let Some(value) = attached.or_else(|| arguments.next().filter(|_| takes)) else {
            continue;
        };
        if INLINE_CODE.contains(&flag) {
            options.push(NodeOption::Code(value));
        } else if PRELOADS.contains(&flag) {
            options.push(NodeOption::Preload(value));
        }
    }
    options
}

/// An option `argument`'s flag and the value attached to it: after `=` for a long one, after the letter for a short one
/// that takes one ([`ATTACHED`]).
fn option_value(argument: &str) -> (&str, Option<&str>) {
    if argument.starts_with("--") {
        return argument
            .split_once('=')
            .map_or((argument, None), |(flag, value)| (flag, Some(value)));
    }
    match ATTACHED.iter().find(|flag| argument.starts_with(**flag)) {
        Some(flag) if argument.len() > flag.len() && !INLINE_CODE.contains(&argument) => (flag, Some(&argument[flag.len()..])),
        _ => (argument, None),
    }
}

/// Code the command runs, or a module it loads first.
pub(super) enum NodeOption<'a> {
    Code(&'a str),
    Preload(&'a str),
}

/// Whether what `command` loads can't be read: it runs a shell (or another program's `-c` code), or an argument is a
/// path through `node_modules`, which loads an installed package by path.
pub(super) fn unread_command(command: &[&str]) -> bool {
    command.first().is_some_and(|program| SHELLS.contains(&stem(program).as_ref()))
        || command
            .iter()
            .any(|argument| *argument == "-c" || argument.split(['/', '\\']).any(|part| part == INSTALLED))
}

/// Whether `program` runs Node modules: Node, a TypeScript loader or a package runner.
pub(super) fn node_program(program: &str) -> bool {
    let program = stem(program);
    NODE_PROGRAMS.contains(&program.as_ref()) || PACKAGE_RUNNERS.contains(&program.as_ref())
}

/// A program's name without its directory or extension (`node` for `/usr/bin/node`, `npx` for `npx.cmd`).
fn stem(program: &str) -> std::borrow::Cow<'_, str> {
    Path::new(program)
        .file_stem()
        .map(|stem| stem.to_string_lossy())
        .unwrap_or_default()
}

/// Whether a command's `argument` runs a package's executable: a package runner, or a path through `.bin`.
pub(super) fn runs_executables(argument: &str) -> bool {
    PACKAGE_RUNNERS.contains(&stem(argument).as_ref()) || argument.split(['/', '\\']).any(|part| part == ".bin")
}
