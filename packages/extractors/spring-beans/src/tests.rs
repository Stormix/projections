use super::*;
use crate::constants::{FAILURE_MARKER, HELPER_FAILED, RELEASE};
use crate::helper::SOURCES;
use projections_extractor_sdk::{Failed, Output, Summaries, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// The extraction of the built-in's composition, as spring-di runs it.
fn collect(cx: &projections_extractor_sdk::Context) -> anyhow::Result<Value> {
    extract(cx, defaults)
}

#[test]
fn the_helper_is_first_party_java_source_using_only_the_jdk_and_the_applications_spring() {
    fn walk(directory: &Path, root: &Path, found: &mut Vec<String>) {
        for entry in fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, root, found);
            } else {
                found.push(path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let helper = Path::new(env!("CARGO_MANIFEST_DIR")).join("helper");
    let mut found = Vec::new();
    walk(&helper, &helper, &mut found);
    found.sort();
    let mut expected = SOURCES.to_vec();
    expected.sort();
    assert_eq!(found, expected, "only the helper's own sources ship");
    for source in SOURCES {
        let text = fs::read_to_string(helper.join(source)).unwrap();
        for line in text.lines().filter(|line| line.starts_with("import ")) {
            let name = line.trim_start_matches("import ").trim_start_matches("static ");
            // The JDK's own packages (javax.sql is its java.sql module's) and the application's Spring.
            assert!(
                ["java.", "javax.sql.", "org.springframework."]
                    .iter()
                    .any(|package| name.starts_with(package)),
                "{source} imports {name}"
            );
        }
    }
}

#[test]
fn builds_are_detected_and_wrappers_preferred() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-beans-unit-tests")
        .join(format!("{}-detect", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let root = fs::canonicalize(&root).unwrap();
    let (gradle, maven) = (root.join("gradle"), root.join("maven"));
    for (directory, file) in [(&gradle, "settings.gradle.kts"), (&maven, "pom.xml")] {
        fs::create_dir_all(directory).unwrap();
        fs::write(directory.join(file), "").unwrap();
    }
    assert_eq!(detect(&gradle), Some(Build::Gradle));
    assert_eq!(detect(&maven), Some(Build::Maven));
    assert_eq!(detect(&root), None);
    assert_eq!(launcher(&gradle, &gradle, "gradlew", "gradle"), "gradle");
    let wrapper = if cfg!(windows) { "gradlew.bat" } else { "gradlew" };
    fs::write(root.join(wrapper), "").unwrap();
    assert_eq!(
        launcher(&root, &gradle, "gradlew", "gradle"),
        root.join(wrapper).to_string_lossy(),
        "the wrapper in a parent directory within the repository"
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_wrapper_search_stops_at_the_repository_root_however_it_is_spelled() {
    let parent = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-beans-unit-tests")
        .join(format!("{}-boundary", std::process::id()));
    fs::create_dir_all(parent.join("repo").join("services").join("shop")).unwrap();
    let parent = fs::canonicalize(&parent).unwrap();
    let repository = parent.join("repo");
    let project = repository.join("services").join("shop");
    let wrapper = if cfg!(windows) { "gradlew.bat" } else { "gradlew" };
    fs::write(parent.join(wrapper), "").unwrap();
    let spellings = [repository.clone(), repository.join("."), repository.join("services").join("..")];
    for spelled in &spellings {
        assert_eq!(launcher(spelled, &project, "gradlew", "gradle"), "gradle", "{spelled:?}");
        assert_eq!(launcher(spelled, &project.join("."), "gradlew", "gradle"), "gradle", "{spelled:?}");
    }
    assert_eq!(
        launcher(&repository, &parent, "gradlew", "gradle"),
        "gradle",
        "a project outside the repository"
    );
    fs::write(repository.join(wrapper), "").unwrap();
    for spelled in &spellings {
        assert_eq!(
            launcher(spelled, &project, "gradlew", "gradle"),
            repository.join(wrapper).to_string_lossy(),
            "the repository root's wrapper serves a project directories below it: {spelled:?}"
        );
    }
    let _ = fs::remove_dir_all(&parent);
}

#[test]
fn jdk_tools_are_the_java_home_executables() {
    let bin = Path::new("/opt/jdk").join("bin");
    assert_eq!(jdk_tool(Some("/opt/jdk"), "javac", ".exe"), bin.join("javac.exe").to_string_lossy());
    assert_eq!(jdk_tool(Some("/opt/jdk"), "java", ""), bin.join("java").to_string_lossy());
    assert_eq!(jdk_tool(None, "java", ".exe"), "java");
}

#[test]
fn argument_files_quote_every_argument() {
    assert_eq!(
        argument_file(&["-cp".into(), r#"C:\a b\"x".jar"#.into()]),
        "\"-cp\"\n\"C:\\\\a b\\\\\\\"x\\\".jar\"\n"
    );
}

/// Runs the extractor with tools that record their argv instead of running,
/// answering each like the real tool.
fn orchestrate(build: &str, java_home: Option<&'static str>) -> Vec<Vec<String>> {
    let inputs = json!({"build":build,"mainClass":"com.example.App","profiles":["demo"],"properties":{"app.mode":"x"}});
    orchestrate_with(inputs, java_home).0
}

/// [`orchestrate`] with `inputs`, also returning the properties the helper starts the application with.
fn orchestrate_with(inputs: Value, java_home: Option<&'static str>) -> (Vec<Vec<String>>, BTreeMap<String, String>) {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-beans-unit-tests")
        .join(format!(
            "{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let runs = Arc::new(Mutex::new(Vec::new()));
    let recorded = runs.clone();
    let properties = Arc::new(Mutex::new(BTreeMap::new()));
    let started = properties.clone();
    let definition = json!({"id":"beans","extractor":EXTRACTOR,"inputs":inputs});
    let environment = java_home
        .map(|home| BTreeMap::from([("JAVA_HOME".to_owned(), home.to_owned())]))
        .unwrap_or_default();
    let cx = testing::trusted(&root, definition)
        .with_environment(environment)
        .with_tools(move |call| {
            let argv = call.argv;
            recorded.lock().unwrap().push(argv.to_vec());
            let report = |prefix: &str| argv.iter().find_map(|arg| arg.strip_prefix(prefix));
            let stdout = if let Some(file) = report("-Pprojections.output=") {
                fs::write(file, "/deps/spring-core.jar:/build/classes\n/build/classes\n")?;
                String::new()
            } else if let Some(file) = report("-Dmdep.outputFile=") {
                fs::write(file, "/deps/spring-core.jar")?;
                String::new()
            } else if Path::new(&argv[0]).file_stem().is_some_and(|stem| stem == "java") {
                let arguments = Path::new(argv[1].trim_start_matches('@'));
                for line in fs::read_to_string(arguments.with_file_name("properties.txt"))?.lines() {
                    let (name, value) = line.split_once('=').unwrap();
                    started.lock().unwrap().insert(name.to_owned(), value.to_owned());
                }
                r#"{"mainClass":"com.example.App","applicationPackages":["com.example"],"beans":[]}"#.into()
            } else {
                String::new()
            };
            Ok(Output {
                stdout,
                stderr: String::new(),
            })
        });
    collect(&cx).unwrap();
    let _ = fs::remove_dir_all(&root);
    let runs = runs.lock().unwrap().clone();
    let properties = properties.lock().unwrap().clone();
    (runs, properties)
}

#[test]
fn gradle_reports_the_classpath_and_the_users_jdk_compiles_and_runs_the_helper() {
    let runs = orchestrate("gradle", Some("/opt/jdk"));
    assert_eq!(runs.len(), 3, "{runs:?}");
    assert_eq!(runs[0][0], "gradle");
    for flag in ["--init-script", "--no-daemon", "projectionsClasspath"] {
        assert!(runs[0].contains(&flag.to_owned()), "{:?}", runs[0]);
    }
    let jdk = |tool: &str| {
        Path::new("/opt/jdk")
            .join("bin")
            .join(format!("{tool}{}", std::env::consts::EXE_SUFFIX))
            .to_string_lossy()
            .into_owned()
    };
    assert_eq!(runs[1][0], jdk("javac"));
    assert!(runs[1][1].starts_with('@'));
    assert_eq!(runs[2][0], jdk("java"));
}

#[test]
fn maven_compiles_and_reports_runtime_dependencies() {
    let runs = orchestrate("maven", None);
    assert_eq!(runs[0][0], "mvn");
    for flag in ["process-classes", "-DincludeScope=runtime"] {
        assert!(runs[0].contains(&flag.to_owned()), "{:?}", runs[0]);
    }
    assert_eq!([runs[1][0].as_str(), runs[2][0].as_str()], ["javac", "java"]);
}

#[test]
fn the_application_starts_without_its_services_unless_the_definitions_properties_say_otherwise() {
    let (_, started) = orchestrate_with(json!({"build":"maven","profiles":["demo"]}), None);
    for (name, value) in WITHOUT_SERVICES {
        assert_eq!(started.get(name).map(String::as_str), Some(value), "{name}");
    }
    assert_eq!(started["spring.docker.compose.enabled"], "false");
    assert_eq!(started["spring.profiles.active"], "demo");
    let inputs = json!({"build":"maven","properties":{"spring.docker.compose.enabled":"true","app.mode":"x"}});
    let (_, started) = orchestrate_with(inputs, None);
    assert_eq!(started["spring.docker.compose.enabled"], "true");
    assert_eq!(started["spring.kafka.listener.auto-startup"], "false");
    assert_eq!(started["app.mode"], "x");
}

/// A carriage return would end a line of the properties file the helper reads with `Files.readAllLines`, so a value
/// could add a property of its own, such as turning schema generation on.
#[test]
fn a_property_holding_a_line_terminator_is_refused() {
    let injected = "x\rspring.jpa.properties.jakarta.persistence.schema-generation.database.action=create";
    for (name, value) in [("zzz", injected), ("a\rb", "x"), ("a", "x\r\ny"), ("a", "x\ny")] {
        let properties = BTreeMap::from([(name.to_owned(), value.to_owned())]);
        let error = crate::options::check_properties(&properties, None).unwrap_err();
        assert!(format!("{error:#}").contains("single-line values"), "{name:?}={value:?}: {error:#}");
    }
}

/// The helper's MissingService, compiled and run with the user's JDK: a context that fails because a service it
/// connects to isn't running fails with what it needs; any other failure is Spring's own.
#[test]
fn a_context_that_needs_a_missing_service_fails_with_the_limitation() {
    use std::process::Command;
    let java_home = std::env::var("JAVA_HOME").ok().filter(|home| !home.is_empty());
    let jdk = |tool: &str| jdk_tool(java_home.as_deref(), tool, std::env::consts::EXE_SUFFIX);
    let run = |command: &mut Command| {
        let output = command
            .output()
            .unwrap_or_else(|error| panic!("A JDK (17 or newer) is required to check the Spring helper: {error}"));
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    let output = std::env::temp_dir().join(format!("projections-spring-di-missing-{}", std::process::id()));
    let _ = fs::remove_dir_all(&output);
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    run(Command::new(jdk("javac"))
        .args(["--release", RELEASE, "-d"])
        .arg(&output)
        .arg(manifest.join("helper/projections/spring/MissingService.java"))
        .arg(manifest.join("tests/MissingServiceCheck.java")));
    let printed = run(Command::new(jdk("java"))
        .arg("-cp")
        .arg(&output)
        .arg("projections.spring.MissingServiceCheck"));
    let _ = fs::remove_dir_all(&output);
    let lines: Vec<&str> = printed.lines().collect();
    assert_eq!(lines.len(), 4, "{printed}");
    assert!(
        lines[0].starts_with("com.example.App's application context can't start without a service it connects to while starting (java.net.ConnectException: Connection refused). spring-di starts the application without its services"),
        "{}",
        lines[0]
    );
    assert!(
        lines[0].ends_with("or set inputs.properties to reach a running service."),
        "{}",
        lines[0]
    );
    assert!(
        lines[1].contains("(java.sql.SQLException: Communications link failure)"),
        "{}",
        lines[1]
    );
    assert!(
        lines[2].contains("name it in inputs.properties (spring.jpa.database-platform)"),
        "{}",
        lines[2]
    );
    assert_eq!(lines[3], "null");
}

/// The helper's MissingSchema, compiled and run with the user's JDK: a context that reads a table its in-memory
/// database doesn't have, where Hibernate's schema generation would create it, fails leading with the
/// `inputs.properties` that turns schema generation on, which spring-di's own defaults turn off; any other failure is
/// Spring's own.
#[test]
fn a_context_that_reads_a_table_its_in_memory_database_lacks_fails_naming_hibernates_schema_generation() {
    use std::process::Command;
    let java_home = std::env::var("JAVA_HOME").ok().filter(|home| !home.is_empty());
    let jdk = |tool: &str| jdk_tool(java_home.as_deref(), tool, std::env::consts::EXE_SUFFIX);
    let run = |command: &mut Command| {
        let output = command
            .output()
            .unwrap_or_else(|error| panic!("A JDK (17 or newer) is required to check the Spring helper: {error}"));
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    let output = std::env::temp_dir().join(format!("projections-spring-di-schema-{}", std::process::id()));
    let _ = fs::remove_dir_all(&output);
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    run(Command::new(jdk("javac"))
        .args(["--release", RELEASE, "-d"])
        .arg(&output)
        .arg(manifest.join("helper/projections/spring/Constants.java"))
        .arg(manifest.join("helper/projections/spring/MissingSchema.java"))
        .arg(manifest.join("helper/projections/spring/DataSourceUrls.java"))
        .arg(manifest.join("tests/MissingSchemaCheck.java")));
    let printed = run(Command::new(jdk("java"))
        .arg("-cp")
        .arg(&output)
        .arg("projections.spring.MissingSchemaCheck"));
    let _ = fs::remove_dir_all(&output);
    let action = "spring.jpa.properties.jakarta.persistence.schema-generation.database.action";
    assert!(WITHOUT_SERVICES.contains(&(action, "none")), "spring-di turns {action} off");
    let diagnosis = format!(
        "com.example.App's application context reads a table its in-memory database doesn't have: spring-di starts the application without migrations, SQL scripts or Hibernate's schema generation, so the database starts empty. To let Hibernate create the tables of the application's entities, set inputs.properties {action} to create."
    );
    let lines: Vec<&str> = printed.lines().collect();
    assert_eq!(lines.len(), 27, "{printed}");
    // H2, Spring Boot's embedded database and Derby.
    assert_eq!(lines[..3], [diagnosis.as_str(); 3]);
    // The application's own DataSource, a pool connecting to a file-backed database, an unknown URL, a second data
    // source that isn't in memory, none, JPA that isn't Spring Boot's, schema generation already on, an unknown
    // database, HSQLDB and a failure that misses no table.
    assert_eq!(lines[3..13], ["null"; 10]);
    // A class the application lacks (NoClassDefFoundError), or an unresolvable placeholder, while reading the database.
    assert_eq!(lines[13..15], ["null"; 2]);
    // Data sources' URLs, by the getter each has; unknown when it throws or has none.
    assert_eq!(
        lines[15..19],
        ["jdbc:h2:file:./trading", "jdbc:derby:memory:trading", "null", "null"]
    );
    // A pool connecting through a data source class of its own is unknown, whatever its URL; a known wrapper (Spring's
    // embedded database, without a pool) is read through what it wraps, an unknown one isn't.
    assert_eq!(lines[19..22], ["null", "jdbc:h2:mem:embedded", "null"]);
    // Only Spring Boot's own JPA, started before the failure and not customized, generates the schema.
    assert_eq!(lines[22..], ["true", "false", "false", "false", "false"]);
}

/// The helper's ClasspathNames, compiled and run with the user's JDK (no Spring and no build): the class loader's
/// own URLs for a jar and a directory whose paths contain spaces and characters URLs encode, given through a symbolic
/// link where there is one, name neither where it is.
#[test]
fn classpath_files_are_named_without_where_the_build_or_caches_put_them() {
    use std::process::Command;
    let java_home = std::env::var("JAVA_HOME").ok().filter(|home| !home.is_empty());
    let jdk = |tool: &str| jdk_tool(java_home.as_deref(), tool, std::env::consts::EXE_SUFFIX);
    let run = |command: &mut Command| {
        let output = command
            .output()
            .unwrap_or_else(|error| panic!("A JDK (17 or newer) is required to check the Spring helper: {error}"));
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    let root = std::env::temp_dir().join(format!("projections spring-di {}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    // Characters the class loader encodes as no other URL does (`%3d`, `%5b`, `%c3%bc`); `;` separates Windows classpaths.
    let odd = if cfg!(windows) { "=[1]" } else { "=;[1] ü" };
    let (classes, library, output) = (
        root.join(format!("build dir{odd}/classes")),
        root.join(format!("lib dir{odd}")),
        root.join("helper"),
    );
    for directory in [&classes, &library, &output] {
        fs::create_dir_all(directory).unwrap();
    }
    fs::write(classes.join("messages.properties"), "greeting=Hello\n").unwrap();
    run(Command::new(jdk("jar"))
        .args(["--create", "--file"])
        .arg(library.join("common lib.jar"))
        .arg("-C")
        .arg(&classes)
        .arg("messages.properties"));
    #[cfg(unix)]
    let library = {
        std::os::unix::fs::symlink(&library, root.join("linked lib")).unwrap();
        root.join("linked lib")
    };
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    run(Command::new(jdk("javac"))
        .args(["--release", RELEASE, "-d"])
        .arg(&output)
        .arg(manifest.join("helper/projections/spring/ClasspathNames.java"))
        .arg(manifest.join("tests/ClasspathNamesCheck.java")));
    let classpath = std::env::join_paths([output, classes, library.join("common lib.jar")]).unwrap();
    let printed = run(Command::new(jdk("java"))
        .arg("-cp")
        .arg(classpath)
        .arg("projections.spring.ClasspathNamesCheck"));
    let _ = fs::remove_dir_all(&root);
    assert_eq!(
        printed.lines().collect::<Vec<_>>(),
        [
            "URL [file:messages.properties]",
            "file [messages.properties]",
            "URL [jar:common lib.jar!/messages.properties]",
            "file [messages.properties]",
            "URL [jar:common lib.jar!/messages.properties]",
            "found common lib.jar",
        ]
    );
}

/// The helper's DependencyPoints, compiled and run with the user's JDK (no Spring): a parameter is identified by the type
/// it requests and its occurrence among the parameters requesting it, never its position, so one inserted before the
/// others is the only new dependency and every other keeps its identity; an overloaded injection method's parameters
/// are told apart by its parameter types; and a name reflection made up (`arg0`) is no name.
#[test]
fn a_parameter_inserted_before_the_others_shifts_no_dependencys_identity() {
    use std::process::Command;
    let java_home = std::env::var("JAVA_HOME").ok().filter(|home| !home.is_empty());
    let jdk = |tool: &str| jdk_tool(java_home.as_deref(), tool, std::env::consts::EXE_SUFFIX);
    let run = |command: &mut Command| {
        let output = command
            .output()
            .unwrap_or_else(|error| panic!("A JDK (17 or newer) is required to check the Spring helper: {error}"));
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    let output = std::env::temp_dir().join(format!("projections-spring-di-points-{}", std::process::id()));
    let _ = fs::remove_dir_all(&output);
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    run(Command::new(jdk("javac"))
        .args(["--release", RELEASE, "-d"])
        .arg(&output)
        .arg(manifest.join("helper/projections/spring/DependencyPoints.java"))
        .arg(manifest.join("tests/DependencyPointsCheck.java")));
    let printed = run(Command::new(jdk("java"))
        .arg("-cp")
        .arg(&output)
        .arg("projections.spring.DependencyPointsCheck"));
    let _ = fs::remove_dir_all(&output);
    assert_eq!(
        printed.lines().collect::<Vec<_>>(),
        [
            "Repository Gateway Repository#2 java.util.List<Gateway>",
            "Audit Repository Gateway Repository#2 java.util.List<Gateway>",
            "configure(java.lang.String,Repository)",
            "configure(Repository)",
            "start",
            "null",
            "true false",
        ]
    );
}

/// The error a build that fails the way `stdout` and `stderr` say gives.
fn failed_build(build: &'static str, stdout: &'static str, stderr: &'static str) -> (String, String) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-beans-unit-tests")
        .join(format!("{}-failed-{build}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let definition = json!({"id":"beans","extractor":EXTRACTOR,"inputs":{"build":build,"mainClass":"com.example.App"}});
    let cx = testing::trusted(&root, definition).with_tools(move |call| {
        Err(projections_extractor_sdk::Failure {
            message: format!("{} exited with exit code 1", call.argv[0]),
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
        .into())
    });
    let error = collect(&cx).unwrap_err();
    let _ = fs::remove_dir_all(&root);
    (format!("{error:#}"), Failed::summarized(&error, Summaries::Sdk).summary)
}

#[test]
fn a_failed_build_says_what_the_build_tool_said() {
    // Maven reports its errors on stdout.
    let (error, summary) = failed_build("maven", "[ERROR] No compiler is provided in this environment\n", "");
    assert!(error.contains("[ERROR] No compiler is provided in this environment"), "{error}");
    // What the build said is the first error's, never the shared summary's.
    assert_eq!(
        summary,
        "The project's build failed: make it build where extraction runs, with the JDK and anything else it needs"
    );
    // Only a missing task means the project isn't the application's.
    let (error, summary) = failed_build("gradle", "", "Cannot find a Java installation matching languageVersion=17\n");
    assert!(error.contains("Cannot find a Java installation"), "{error}");
    assert!(!error.contains("inputs.project"), "{error}");
    assert!(!summary.contains("Java installation"), "{summary}");
    let (error, summary) = failed_build("gradle", "", "Task 'projectionsClasspath' not found in root project 'app'.\n");
    assert!(
        error.contains("inputs.project must be the Spring Boot application's project"),
        "{error}"
    );
    assert_eq!(
        summary,
        "inputs.project isn't a Java project: set it to the Spring Boot application's project, which applies the java plugin"
    );
}

/// The error of a run whose build and helper compilation succeed, writing their warnings and notes, and whose helper
/// then fails, writing `helper` to stderr.
fn failed_helper(helper: &str) -> String {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-beans-unit-tests")
        .join(format!("{}-failed-helper", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let helper = helper.to_owned();
    let definition = json!({"id":"beans","extractor":EXTRACTOR,"inputs":{"build":"gradle"}});
    let cx = testing::trusted(&root, definition).with_tools(move |call| {
        let argv = call.argv;
        let tool = Path::new(&argv[0]).file_stem().unwrap().to_string_lossy().into_owned();
        if let Some(file) = argv.iter().find_map(|arg| arg.strip_prefix("-Pprojections.output=")) {
            fs::write(file, "/deps/spring-core.jar\n/build/classes\n")?;
        }
        if tool == "java" {
            return Err(projections_extractor_sdk::Failure {
                message: format!("{} exited with exit code 1", argv[0]),
                stdout: Vec::new(),
                stderr: helper.clone().into_bytes(),
            }
            .into());
        }
        Ok(Output {
            stdout: String::new(),
            stderr: "/app/src/main/java/com/example/Client.java:31: warning: Not generating getKey(): A method with that name already exists\nNote: Recompile with -Xlint:deprecation for details.\n2 warnings\n".into(),
        })
    });
    let error = format!("{:#}", collect(&cx).unwrap_err());
    let _ = fs::remove_dir_all(&root);
    error
}

#[test]
fn a_failed_helpers_diagnosis_is_the_extractors_own_error() {
    let diagnosis = "com.example.App's application context can't start without a service it connects to while starting (java.net.ConnectException: Connection refused). Activate a profile that uses an embedded database or other in-process alternatives (inputs.profiles), or set inputs.properties to reach a running service.";
    // The application's logging and stack trace come before the diagnosis, and its shutdown can log after it.
    let stderr = format!(
        "2026-12-08T10:00:00.000Z ERROR 1 --- [main] o.s.boot.SpringApplication : Application run failed\n\
         org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'client'\n\
         \tat org.springframework.beans.factory.support.AbstractAutowireCapableBeanFactory.doCreateBean(AbstractAutowireCapableBeanFactory.java:1)\n\
         Caused by: java.net.ConnectException: Connection refused\n\n{}\n{diagnosis}\n\
         2026-12-08T10:00:00.100Z INFO 1 --- [ionShutdownHook] o.s.b.SpringApplicationShutdownHook : closed\n",
        FAILURE_MARKER
    );
    assert_eq!(failed_helper(&stderr), format!("{HELPER_FAILED}. First: {diagnosis}"));
    // A helper that failed before it could diagnose anything (its JVM didn't start it) is reported as the tool's failure.
    let error = failed_helper("Error: Could not find or load main class projections.spring.Extractor\n");
    assert!(
        error.contains("Extractor tool") && error.contains("Could not find or load main class projections.spring.Extractor"),
        "{error}"
    );
}

#[test]
fn the_helper_writes_its_diagnosis_after_the_marker_the_extractor_reads() {
    let helper = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("helper/projections/spring/Constants.java")).unwrap();
    assert!(helper.contains(&format!("FAILURE_MARKER = \"{}\";", FAILURE_MARKER)), "{helper}");
}
