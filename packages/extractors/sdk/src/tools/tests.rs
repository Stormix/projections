use crate::report::{Failed, Summaries};
use crate::{Context, Output};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// What the tool runner was handed.
#[derive(Debug, Clone, PartialEq)]
struct Ran {
    argv: Vec<String>,
    cwd: PathBuf,
    stdin: Option<String>,
    environment: BTreeMap<String, String>,
    max_stdout: usize,
}

fn root() -> PathBuf {
    std::env::temp_dir()
}

fn request(execution: Value, trusted: bool) -> Value {
    json!({
        "protocolVersion": 0,
        "projection": {"id": "t", "definition": {"id": "t", "extractor": "t", "execution": execution}},
        "repository": {"root": root(), "revision": {"kind": "working-tree", "ref": "working-tree", "commit": "0".repeat(40), "dirty": false}},
        "capabilities": {"trusted": trusted, "network": false}
    })
}

/// A context whose process received `PATH`, a granted `GRANTED` and an ungranted `SECRET`, and whose tool runner records
/// each run and writes `{"ok":true}`.
fn recording(trusted: bool) -> (Context, Arc<Mutex<Vec<Ran>>>) {
    let ran = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&ran);
    let environment = [("PATH", "/usr/bin"), ("GRANTED", "yes"), ("SECRET", "s3cr3t")];
    let cx = Context::new("t", request(json!({"environment": ["GRANTED"], "maxOutputBytes": 1000}), trusted))
        .unwrap()
        .with_environment(environment.map(|(name, value)| (name.to_owned(), value.to_owned())).into())
        .with_tools(move |invocation| {
            record.lock().unwrap().push(Ran {
                argv: invocation.argv.to_vec(),
                cwd: invocation.cwd.to_path_buf(),
                stdin: invocation.stdin.map(str::to_owned),
                environment: invocation.environment.clone(),
                max_stdout: invocation.max_stdout,
            });
            Ok(Output {
                stdout: r#"{"ok":true}"#.into(),
                stderr: String::new(),
            })
        });
    (cx, ran)
}

fn last(ran: &Arc<Mutex<Vec<Ran>>>) -> Ran {
    ran.lock().unwrap().last().cloned().expect("a run")
}

fn variables<const N: usize>(pairs: [(&str, &str); N]) -> BTreeMap<String, String> {
    pairs.map(|(name, value)| (name.to_owned(), value.to_owned())).into()
}

fn base(path: &str) -> BTreeMap<String, String> {
    variables([
        ("LANG", "C.UTF-8"),
        ("LC_ALL", "C.UTF-8"),
        ("TZ", "UTC"),
        ("PATH", path),
        ("GRANTED", "yes"),
    ])
}

#[test]
fn a_tool_runs_in_the_project_with_the_granted_environment_and_the_output_limit() {
    let (cx, ran) = recording(true);
    assert_eq!(cx.tool("npm").run().unwrap().stdout, r#"{"ok":true}"#);
    assert_eq!(
        last(&ran),
        Ran {
            argv: vec!["npm".into()],
            cwd: cx.root().to_path_buf(),
            stdin: None,
            environment: base("/usr/bin"),
            max_stdout: 1000,
        }
    );
}

#[test]
fn each_field_reaches_the_tool_runner_as_it_was_given() {
    let (cx, ran) = recording(true);
    let literal = "$(touch pwned); `id` | cat > out && echo *";
    cx.tool("npm")
        .arg("ls")
        .args(["--json", literal])
        .arg(String::from("--depth=0"))
        .dir("/elsewhere")
        .stdin("{\"request\":1}")
        .env("PATH", "/opt/bin")
        .envs([("EXTRA", "1"), ("MORE", "2")])
        .max_stdout(10)
        .run()
        .unwrap();
    let mut environment = base("/opt/bin");
    environment.extend(variables([("EXTRA", "1"), ("MORE", "2")]));
    assert_eq!(
        last(&ran),
        Ran {
            argv: ["npm", "ls", "--json", literal, "--depth=0"].map(str::to_owned).into(),
            cwd: PathBuf::from("/elsewhere"),
            stdin: Some("{\"request\":1}".into()),
            environment,
            max_stdout: 10,
        }
    );
}

#[test]
fn a_cleared_environment_is_exactly_the_variables_given() {
    let (cx, ran) = recording(true);
    cx.tool("go").env_clear().env("GOFLAGS", "-mod=mod").run().unwrap();
    assert_eq!(last(&ran).environment, variables([("GOFLAGS", "-mod=mod")]));
    cx.tool("go").envs([("A", "1")]).env_clear().run().unwrap();
    assert_eq!(last(&ran).environment, variables([("A", "1")]));
}

#[test]
fn stdout_is_never_bounded_above_the_definitions_limit() {
    let (cx, ran) = recording(true);
    cx.tool("npm").max_stdout(usize::MAX).run().unwrap();
    assert_eq!(last(&ran).max_stdout, 1000);
}

#[test]
fn an_untrusted_tool_never_runs_unless_its_trust_check_is_skipped() {
    let (cx, ran) = recording(false);
    let refused = "t executes ecosystem tools or repository code; review it and pass --trust.";
    let error = cx.tool("npm").run().unwrap_err();
    assert_eq!(format!("{error:#}"), format!("Extractor tool npm failed: {refused}"));
    let error = cx.tool("npm").run_reporting().unwrap_err();
    assert_eq!(format!("{error:#}"), refused);
    assert!(ran.lock().unwrap().is_empty());
    cx.tool("npm").skip_trust_check().run().unwrap();
    assert_eq!(ran.lock().unwrap().len(), 1);
}

#[test]
fn a_json_tool_s_stdout_is_parsed() {
    let (cx, _) = recording(true);
    assert_eq!(cx.tool("npm").run_json().unwrap(), json!({"ok": true}));
    let cx = cx.with_tools(|_| {
        Ok(Output {
            stdout: "not json".into(),
            stderr: String::new(),
        })
    });
    let error = cx.tool("npm").run_json().unwrap_err();
    assert!(
        format!("{error:#}").starts_with("Extractor tool did not produce valid JSON"),
        "{error:#}"
    );
}

#[test]
fn an_empty_tool_or_an_argument_with_a_nul_is_refused() {
    let (cx, ran) = recording(true);
    let refused = "Extractor command must be a nonempty argv without NULs";
    assert_eq!(format!("{:#}", cx.tool("").run_reporting().unwrap_err()), refused);
    assert_eq!(format!("{:#}", cx.tool("npm").arg("a\0b").run_reporting().unwrap_err()), refused);
    assert!(ran.lock().unwrap().is_empty());
}

/// A trusted context that runs real tools, with `PATH`.
#[cfg(unix)]
fn real(execution: Value) -> Context {
    Context::new("t", request(execution, true))
        .unwrap()
        .with_environment(crate::testing::tool_environment())
}

#[cfg(unix)]
#[test]
fn a_purpose_leads_a_failed_tool_s_summary_once_in_either_mode() {
    let cx = real(json!({}));
    let error = cx
        .tool("/bin/sh")
        .args(["-c", "echo 'token=s3cr3t' >&2; exit 3"])
        .purpose("  Building\tthe\n application ")
        .run()
        .unwrap_err();
    assert!(error.downcast_ref::<crate::Failure>().is_some(), "{error:#}");
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "Building the application failed: /bin/sh exited with exit code 3"
    );
    let shared = Failed::summarized(&error, Summaries::Messages).summary;
    assert!(
        shared.starts_with("Building the application failed: Extractor tool /bin/sh failed"),
        "{shared}"
    );
    assert_eq!(shared.matches("Building the application").count(), 1, "{shared}");
    assert!(!shared.contains("s3cr3t"), "{shared}");
}

#[cfg(unix)]
#[test]
fn a_blank_purpose_is_none() {
    let cx = real(json!({}));
    for blank in ["", " \n\t "] {
        let error = cx.tool("/bin/sh").args(["-c", "exit 3"]).purpose(blank).run().unwrap_err();
        assert_eq!(
            Failed::summarized(&error, Summaries::Sdk).summary,
            "/bin/sh exited with exit code 3"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_purposed_tool_s_typed_errors_still_downcast() {
    let cx = real(json!({"maxOutputBytes": 4}));
    let missing = cx.tool("/nonexistent/tool").purpose("Listing").run().unwrap_err();
    assert!(missing.downcast_ref::<crate::process::NotStarted>().is_some(), "{missing:#}");
    assert_eq!(
        Failed::summarized(&missing, Summaries::Sdk).summary,
        "Listing failed: Could not start /nonexistent/tool"
    );
    let over = cx
        .tool("/bin/sh")
        .args(["-c", "echo too much"])
        .purpose("Listing")
        .run_reporting()
        .unwrap_err();
    assert!(over.downcast_ref::<crate::TooMuchOutput>().is_some(), "{over:#}");
    let exited = cx
        .tool("/bin/sh")
        .args(["-c", "exit 1"])
        .purpose("Listing")
        .run_reporting()
        .unwrap_err();
    assert!(exited.downcast_ref::<crate::Failure>().is_some(), "{exited:#}");
}

#[cfg(unix)]
#[test]
fn a_real_tool_gets_its_arguments_literally_and_only_its_environment() {
    let mut environment = crate::testing::tool_environment();
    environment.insert("SECRET".into(), "s3cr3t".into());
    let cx = real(json!({})).with_environment(environment);
    let script = "printf '%s|%s|%s|' \"$1\" \"${SECRET-unset}\" \"$GIVEN\"; cat";
    let output = cx
        .tool("/bin/sh")
        .args(["-c", script, "sh", "$(id); *"])
        .env("GIVEN", "given")
        .stdin("read")
        .run()
        .unwrap();
    assert_eq!(output.stdout, "$(id); *|unset|given|read");
}

/// The deprecated positional functions, which [`crate::ToolCommand`] replaces, run tools as their replacements do.
#[cfg(unix)]
#[allow(deprecated)]
mod deprecated {
    use super::*;
    use std::path::Path;

    /// An outcome as a reader sees it: the stdout, or the error and both of its summaries.
    fn seen(result: anyhow::Result<String>) -> String {
        match result {
            Ok(stdout) => format!("ok {stdout}"),
            Err(error) => format!(
                "{error:#} | {} | {}",
                Failed::summarized(&error, Summaries::Sdk).summary,
                Failed::summarized(&error, Summaries::Messages).summary
            ),
        }
    }

    fn argv(script: &str) -> Vec<String> {
        ["/bin/sh", "-c", script].map(str::to_owned).into()
    }

    /// Succeeds with stdin and an override, fails, writes JSON, writes too much, and isn't JSON.
    const SCRIPTS: [&str; 5] = [
        "printf \"$WHO:\"; cat",
        "echo 'failed' >&2; exit 3",
        "echo '{\"a\":1}'",
        "head -c 100 /dev/zero",
        "echo not json",
    ];

    fn who() -> BTreeMap<String, String> {
        variables([("WHO", "me")])
    }

    #[test]
    fn they_run_tools_as_their_replacements_do() {
        let stdout = |output: Output| output.stdout;
        let dir = Path::new("/");
        for trusted in [true, false] {
            let cx = Context::new("t", request(json!({"maxOutputBytes": 50}), trusted))
                .unwrap()
                .with_environment(crate::testing::tool_environment());
            for script in SCRIPTS {
                for purpose in [None, Some("Reading it")] {
                    let command = || {
                        cx.tool("/bin/sh")
                            .args(["-c", script])
                            .dir(dir)
                            .stdin("in")
                            .envs(who())
                            .purpose(purpose.unwrap_or_default())
                    };
                    let old = crate::execute(&cx, dir, argv(script), Some("in"), who(), true, purpose);
                    assert_eq!(seen(old), seen(command().run().map(stdout)));
                    let old = crate::execute(&cx, dir, argv(script), Some("in"), who(), false, purpose);
                    assert_eq!(seen(old), seen(command().skip_trust_check().run().map(stdout)));
                    let old = crate::execute_reporting(&cx, dir, argv(script), Some("in"), who(), true, purpose);
                    assert_eq!(seen(old), seen(command().run_reporting().map(stdout)));
                    let old = crate::execute_reporting(&cx, dir, argv(script), Some("in"), who(), false, purpose);
                    assert_eq!(seen(old), seen(command().skip_trust_check().run_reporting().map(stdout)));
                    let old = cx.run(dir, &argv(script), Some("in"), &who(), purpose).map(stdout);
                    let new = command().env_clear().skip_trust_check().run_reporting().map(stdout);
                    assert_eq!(seen(old), seen(new));
                }
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn a_tool_over_the_command_s_own_limit_is_told_to_raise_that_limit() {
    let cx = real(json!({"maxOutputBytes": 1000}));
    let over = |bytes: usize, cap: usize| {
        cx.tool("/bin/sh")
            .args(["-c", &format!("head -c {bytes} /dev/zero")])
            .max_stdout(cap)
            .run_reporting()
            .unwrap_err()
    };
    let error = over(11, 10);
    let too_much = error.downcast_ref::<crate::TooMuchOutput>().expect("too much output");
    assert_eq!((too_much.limit, too_much.extraction_limit), (10, Some(1000)));
    assert_eq!(
        Failed::summarized(&error, Summaries::Sdk).summary,
        "/bin/sh wrote 11 bytes (11 bytes) to stdout, more than the command's limit of 10 bytes (10 bytes), which its \
         max_stdout sets: set max_stdout to at least 11 (it may be up to the extraction's limit of 1000 bytes, 1000 bytes)"
    );
    // Past the extraction's limit too, both must rise.
    let shown = format!("{:#}", over(2000, 10));
    assert!(
        shown.ends_with(
            "more than the command's limit of 10 bytes (10 bytes), which its max_stdout sets: set max_stdout and \
             execution.maxOutputBytes to at least 2000 (execution.maxOutputBytes may be up to 134217728, 128 MiB)"
        ),
        "{shown}"
    );
    // A cap above the extraction's limit doesn't bind: the extraction's limit does, as without one.
    let error = over(2000, 5000);
    let too_much = error.downcast_ref::<crate::TooMuchOutput>().expect("too much output");
    assert_eq!((too_much.limit, too_much.extraction_limit), (1000, None));
    assert!(
        format!("{error:#}").contains("set execution.maxOutputBytes to at least 2000"),
        "{error:#}"
    );
}
