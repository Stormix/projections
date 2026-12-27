//! Interim, until the Java extractor SDK publishes to Maven Central
//! (`.decisions/0091-sdks-bundled-until-their-registry-publishes.md`): the Java extractor SDK's jar
//! (`packages/extractors/sdk-java/extractor`), which lets a Java extractor read its request and write its extraction
//! without handling the protocol's JSON. A distribution embeds it (`helpers/java-sdk`, packed by
//! `packages/extractors/sdk-java/scripts/publish.mjs`) and unpacks it into the per-user cache on first use; a source
//! build uses the jar `publish.mjs` wrote in its checkout. For a custom extractor whose program is the bare name `java`,
//! the runner puts the jar on the class path ([`class_path`]), after any class path the extractor names itself, so a
//! copy of the SDK its own build provides comes first. A team's repository then holds only its own source.

use std::{
    borrow::Cow,
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use anyhow::Result;

/// The jar's file name.
pub const JAR: &str = "projections-extractor.jar";

/// Where a distribution keeps the jar, relative to its helper directory.
const INSTALLED: &str = "helpers/java-sdk/projections-extractor.jar";

/// Where `publish.mjs` writes the jar in a source checkout, from this crate.
const SOURCE: &str = "../extractors/sdk-java/extractor/publish/projections-extractor.jar";

/// Where the jar is mounted in a container.
pub const CONTAINER_JAR: &str = "/projections/java/projections-extractor.jar";

/// The variable a class path may come from when the command names none, as `java` reads it.
pub const VARIABLE: &str = "CLASSPATH";

/// The variable the JDK's launcher reads more options from, before the command's own.
pub const OPTIONS_VARIABLE: &str = "JDK_JAVA_OPTIONS";

/// Why a Java extractor can't run with this CLI, and what to do about it.
pub const MISSING: &str = "This Projections CLI was built without the Java extractor SDK's jar, which the runner puts on \
                           a Java extractor's class path. Install a release of Projections, or build the CLI from its \
                           checkout after `node packages/extractors/sdk-java/scripts/publish.mjs`, which packs the jar \
                           with a JDK 22 or newer";

/// The jar: under the helper directory `PROJECTIONS_COLLECTOR_ASSETS` names, else the one this executable embeds,
/// unpacked and verified under the cache base `base` (default: the per-user cache), else, in a source build, the one in
/// this checkout. `None` when there is none.
pub fn jar_in(base: Option<&Path>) -> Result<Option<PathBuf>> {
    if let Some(directory) = crate::assets::collector_override()? {
        let jar = directory.join(INSTALLED);
        return Ok(jar.is_file().then_some(jar));
    }
    if let Some(bytes) = crate::assets::embedded_helper(INSTALLED) {
        let base = match base {
            Some(base) => base.to_owned(),
            None => crate::cache::base()?,
        };
        let directory = crate::cache::unpack(&base, env!("CARGO_PKG_VERSION"), &[(JAR, bytes)])?;
        Ok(Some(directory.join(JAR)))
    } else if crate::assets::embedded_helpers() {
        Ok(None)
    } else {
        let jar = Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE);
        Ok(jar.is_file().then_some(jar))
    }
}

/// The launcher's options that take their value as the next argument, other than a class path's (`java --help`).
const VALUED: &[&str] = &[
    "-p",
    "--module-path",
    "--upgrade-module-path",
    "--add-modules",
    "--enable-native-access",
    "--add-reads",
    "--add-exports",
    "--add-opens",
    "--limit-modules",
    "--patch-module",
    "--source",
];

/// Where a class path goes in an argv run with a bare `java`.
enum Placement {
    /// The value of the class path option at this index.
    Value(usize),
    /// The `--class-path=` option at this index.
    Inline(usize),
    /// A new class path option, right after `java`.
    New,
}

/// Where `argv`'s class path is, or `None` when it takes none of the runner's: its program isn't the bare name
/// `java` (a path to a JDK's `java` runs as written), or it runs a jar (`-jar`, whose manifest names its class path)
/// or a module (`-m`). The launcher's options end at the main class or source file, and what follows is its
/// arguments; of several class path options, the last is the one `java` uses. An argument file (`@file`) is read only
/// by `java`, so the scan stops there and leaves it and what follows as written; a class path read from one is the
/// command's own, which runs as written.
fn placement(argv: &[String]) -> Option<Placement> {
    if argv.first().is_none_or(|program| program != "java") {
        return None;
    }
    let mut found = Placement::New;
    let mut index = 1;
    while let Some(argument) = argv.get(index).map(String::as_str) {
        // `java` expands an argument file (`@file`) even as an option's value: a class path read from one is the
        // command's own, and after one, what follows can't be told apart from the program's arguments.
        let from_file = argv.get(index + 1).is_some_and(|value| value.starts_with('@'));
        if is_class_path_option(argument) && from_file {
            return None;
        } else if is_class_path_option(argument) {
            found = Placement::Value(index + 1);
            index += 2;
        } else if argument.starts_with("--class-path=") {
            found = Placement::Inline(index);
            index += 1;
        } else if matches!(argument, "-jar" | "-m" | "--module") || argument.starts_with("--module=") {
            return None;
        } else if VALUED.contains(&argument) && from_file {
            break;
        } else if VALUED.contains(&argument) {
            index += 2;
        } else if argument.starts_with('-') {
            index += 1;
        } else {
            break;
        }
    }
    Some(found)
}

/// Whether `argument` is a class path option that takes its value as the next argument.
fn is_class_path_option(argument: &str) -> bool {
    matches!(argument, "-cp" | "-classpath" | "--class-path")
}

/// Whether `argv` runs with a class path the runner adds the jar to ([`class_path`]).
pub fn takes_class_path(argv: &[String]) -> bool {
    placement(argv).is_some()
}

/// Whether launcher options from [`OPTIONS_VARIABLE`] name a class path: a class path option the runner added to the
/// command would replace it, so the command runs as written.
pub fn options_name_class_path(options: Option<&str>) -> bool {
    options.is_some_and(|options| {
        launcher_options(options)
            .iter()
            .any(|option| is_class_path_option(option) || option.starts_with("--class-path="))
    })
}

/// `options` split as the launcher splits [`OPTIONS_VARIABLE`]: at white space outside quotes, a pair of single or
/// double quotes grouping what is between them into the option and dropped.
fn launcher_options(options: &str) -> Vec<String> {
    let mut split = Vec::new();
    let mut current: Option<String> = None;
    let mut quote: Option<char> = None;
    for character in options.chars() {
        match quote {
            Some(open) if character == open => quote = None,
            Some(_) => current.get_or_insert_default().push(character),
            None if matches!(character, '"' | '\'') => {
                quote = Some(character);
                current.get_or_insert_default();
            }
            None if character.is_whitespace() => split.extend(current.take()),
            None => current.get_or_insert_default().push(character),
        }
    }
    split.extend(current);
    split
}

/// `argv` with `jar` on its class path, joined with `separator`: last on the class path it names, else on
/// `inherited` (the `CLASSPATH` its environment passes, which a class path option would replace), in a class path
/// option after `java`. A class path that is absent or empty is the current directory to `java`, so `.` stays before
/// the jar. Any other argv (see [`takes_class_path`]) as it is.
pub fn class_path(argv: &[String], jar: &str, separator: char, inherited: Option<&str>) -> Vec<String> {
    let appended = |existing: &str| {
        let existing = if existing.is_empty() { "." } else { existing };
        format!("{existing}{separator}{jar}")
    };
    let mut argv = argv.to_vec();
    match placement(&argv) {
        Some(Placement::Value(index)) => {
            if let Some(value) = argv.get_mut(index) {
                *value = appended(value);
            }
        }
        Some(Placement::Inline(index)) => {
            let value = argv[index]["--class-path=".len()..].to_owned();
            argv[index] = format!("--class-path={}", appended(&value));
        }
        Some(Placement::New) => {
            argv.splice(1..1, ["-cp".to_owned(), appended(inherited.unwrap_or_default())]);
        }
        None => {}
    }
    argv
}

/// `argv` with `jar`, when there is one, on its class path ([`class_path`]), joined with this platform's separator,
/// after the `CLASSPATH` `environment` passes.
pub fn on_class_path<'a>(argv: &'a [String], jar: Option<&Path>, environment: &BTreeMap<String, String>) -> Cow<'a, [String]> {
    match jar.and_then(Path::to_str) {
        Some(jar) => {
            let inherited = environment.get(VARIABLE).map(String::as_str);
            Cow::Owned(class_path(argv, jar, crate::python::SEPARATOR, inherited))
        }
        None => Cow::Borrowed(argv),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_owned()).collect()
    }

    #[test]
    fn a_bare_java_gets_the_jar_on_a_class_path_of_its_own_after_the_current_directory() {
        assert_eq!(
            class_path(
                &argv(&["java", "--enable-native-access=ALL-UNNAMED", "p/Extract.java", "-cp", "x"]),
                "/cache/sdk.jar",
                ':',
                None
            ),
            argv(&[
                "java",
                "-cp",
                ".:/cache/sdk.jar",
                "--enable-native-access=ALL-UNNAMED",
                "p/Extract.java",
                "-cp",
                "x"
            ]),
            "the class path java searches without one, then the jar; the program's own arguments are left alone"
        );
        assert_eq!(
            class_path(&argv(&["java", "Extract.java"]), "/sdk.jar", ';', Some("C:\\lib\\a.jar")),
            argv(&["java", "-cp", "C:\\lib\\a.jar;/sdk.jar", "Extract.java"]),
            "a CLASSPATH the environment passes stays first"
        );
        assert_eq!(
            class_path(&argv(&["java", "Main"]), "/sdk.jar", ':', Some("")),
            argv(&["java", "-cp", ".:/sdk.jar", "Main"])
        );
    }

    #[test]
    fn the_class_path_the_command_names_comes_first() {
        for (option, written, expected) in [
            ("-cp", "lib/own.jar", "lib/own.jar:/sdk.jar"),
            ("-classpath", "lib/own.jar", "lib/own.jar:/sdk.jar"),
            ("--class-path", "", ".:/sdk.jar"),
        ] {
            assert_eq!(
                class_path(
                    &argv(&["java", "--add-modules", "jdk.incubator.vector", option, written, "Extract.java"]),
                    "/sdk.jar",
                    ':',
                    Some("ignored")
                ),
                argv(&["java", "--add-modules", "jdk.incubator.vector", option, expected, "Extract.java"])
            );
        }
        assert_eq!(
            class_path(&argv(&["java", "--class-path=a.jar", "Main"]), "/sdk.jar", ':', None),
            argv(&["java", "--class-path=a.jar:/sdk.jar", "Main"])
        );
        assert_eq!(
            class_path(&argv(&["java", "-cp", "a", "-cp", "b", "Main"]), "/sdk.jar", ':', None),
            argv(&["java", "-cp", "a", "-cp", "b:/sdk.jar", "Main"]),
            "java uses the last class path option"
        );
        assert_eq!(
            class_path(&argv(&["java", "@options", "-cp", "x"]), "/sdk.jar", ':', None),
            argv(&["java", "-cp", ".:/sdk.jar", "@options", "-cp", "x"]),
            "what follows an argument file may be the program's own arguments"
        );
        assert_eq!(
            class_path(
                &argv(&["java", "--add-modules", "@modules", "-cp", "x", "Main"]),
                "/sdk.jar",
                ':',
                None
            ),
            argv(&["java", "-cp", ".:/sdk.jar", "--add-modules", "@modules", "-cp", "x", "Main"]),
            "an argument file as an option's value is opaque too"
        );
    }

    #[test]
    fn launcher_options_that_name_a_class_path_keep_it() {
        for options in [
            "-cp /opt/libs/*",
            "-Xmx1g --class-path=/opt/a.jar",
            "-classpath a",
            "\"-cp\" \"/opt/lib/*\"",
            "'--class-path=/opt/my libs/*'",
        ] {
            assert!(options_name_class_path(Some(options)), "{options}");
        }
        for options in [
            None,
            Some(""),
            Some("-Xmx1g -Dcp=x"),
            Some("-Dmessage=\"use -cp here\""),
            Some("'-Dnote=a -classpath b'"),
        ] {
            assert!(!options_name_class_path(options), "{options:?}");
        }
    }

    #[test]
    fn jars_modules_and_other_programs_run_as_written() {
        for written in [
            argv(&["java", "-jar", "extractor.jar"]),
            argv(&["java", "-cp", "a", "-jar", "extractor.jar"]),
            argv(&["java", "-cp", "@classpath", "Extract.java"]),
            argv(&["java", "-Xmx1g", "-m", "app/app.Main"]),
            argv(&["java", "--module=app/app.Main"]),
            argv(&["/opt/jdk/bin/java", "Extract.java"]),
            argv(&["python3", "extract.py"]),
            argv(&[]),
        ] {
            assert!(!takes_class_path(&written), "{written:?}");
            assert_eq!(class_path(&written, "/sdk.jar", ':', None), written);
        }
        assert!(takes_class_path(&argv(&["java", "Extract.java"])));
    }
}
