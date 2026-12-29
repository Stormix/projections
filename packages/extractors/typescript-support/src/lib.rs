//! Runs the Node extractor helper this package builds, for the built-in
//! TypeScript compiler extractors (`typescript-public-api`, `effect-di` and `nestjs-di`),
//! and states the rules it reads a package's manifest by for callers that
//! don't run it ([`manifest`]).

use anyhow::{Result, ensure};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Failure, fail, parse_json};
use serde_json::Value;
use std::path::Path;

/// The most bytes the helper reads as its request on stdin (`MAX_REQUEST_BYTES` in its `constants.ts`).
const HELPER_REQUEST_BYTES: usize = 2 * 1024 * 1024;

pub mod failure;
pub mod grouped;
pub mod manifest;
mod present;

#[cfg(test)]
use present::pattern_matches;
pub use present::present_inputs;

/// How to install the Node.js the TypeScript compiler extractors run: the project's own.
pub const INSTALL_NODE: &str = "install Node.js 20 or newer (https://nodejs.org/en/download), as the project's own build does";

/// Runs the Node helper shipped with Projections for the TypeScript compiler
/// extractors.
///
/// These extractors examine Node projects, so they use the project's own Node.js
/// (`node` on PATH) and, those that load the project's code, its own installed `typescript` package, resolved
/// from the repository checkout. A built-in that only reads files runs without a checkout, on a commit read from Git
/// objects too. The helper itself is one self-contained file that needs nothing else; Projections never installs
/// packages.
pub fn node_helper(cx: &Context) -> Result<Value> {
    node_helper_with(cx, cx.request())
}

/// [`node_helper`] with `request` in place of the context's own, for example one
/// whose declared inputs leave out what the revision lacks ([`present_inputs`]).
pub fn node_helper_with(cx: &Context, request: &Value) -> Result<Value> {
    node_helper_reading(cx, request, None)
}

/// [`node_helper_with`] reading only `only` of a grouped definition's `inputs.tsconfigs` (the helper's `--only`), with
/// the entry points the group gives it and the group's compiler: how a group that runs out of memory read together is
/// read one package at a time.
pub fn node_helper_reading(cx: &Context, request: &Value, only: Option<&str>) -> Result<Value> {
    let id = cx.extractor().to_owned();
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("dist").join("extractor.mjs");
    let helper = cx.helper("helpers/node/extractor.mjs", source)?;
    if !helper.is_file() {
        return Err(fail(
            "This installation of Projections is missing its Node extractor helper: reinstall it, or build the helper in a source checkout",
            Some(Diagnostic::new(format!(
                "{id} requires the Node extractor helper shipped with Projections ({}); this distribution is incomplete. \
                 In a source checkout, build it with `npm run build --workspace @githubnext/projections-typescript-support`",
                helper.display()
            ))),
        ));
    }
    let path = cx.environment(&[]).get("PATH").cloned().unwrap_or_default();
    if !std::env::split_paths(&path).any(|directory| ["node", "node.exe"].iter().any(|name| directory.join(name).is_file())) {
        return Err(fail(
            "Node.js isn't on PATH: install Node.js 20 or newer, as the project's own build does",
            Some(Diagnostic::new(format!(
                "{id} examines a Node project with the repository's own Node.js 20 or newer, \
                 which was not found on PATH. Install Node.js as the project's own build does"
            ))),
        ));
    }
    // A built-in that resolves the project's installed packages needs the checkout, which a commit read from Git objects
    // or a run under container isolation doesn't give: the helper says so for those. One that only reads files runs
    // without it.
    let checkout = cx.checkout().ok();
    let request = serde_json::to_string(request)?;
    ensure!(request.len() <= HELPER_REQUEST_BYTES, "Extractor request exceeds 2 MiB");
    let mut argv = Vec::new();
    // A definition that sets Node's heap itself (NODE_OPTIONS in execution.environment) keeps it.
    let options = cx.environment(&cx.granted()?).get("NODE_OPTIONS").cloned().unwrap_or_default();
    if !sets_heap(&options)
        && let Some(heap) = heap_mib(total_memory_mib())
    {
        argv.push(format!("--max-old-space-size={heap}"));
    }
    argv.extend([helper.to_string_lossy().into_owned(), id]);
    argv.extend(checkout.map(|checkout| checkout.to_string_lossy().into_owned()));
    if let Some(only) = only {
        argv.extend(["--only".to_owned(), only.to_owned()]);
    }
    // A commit read from Git objects has no directory on disk: the helper, which reads it through the request, runs in the
    // run's temporary directory instead of the project's.
    let directory = cx
        .directory()
        .filter(|directory| directory.is_dir())
        .map_or_else(std::env::temp_dir, Path::to_path_buf);
    let output = cx
        .tool("node")
        .args(argv)
        .dir(directory)
        .stdin(request)
        .skip_trust_check()
        .run_reporting()
        .map_err(out_of_memory)?;
    parse_json(&output.stdout)
}

/// The heap Node may grow the helper's to, in MiB, for a machine (or container) with `total` MiB of memory: three
/// tenths of it, at most 8 GiB, so a large program (a monorepo's packages read together) has room. A sweep runs two
/// extractions at once by default, which together may then take three fifths, leaving the rest to the system. None
/// where that is no more than Node's own default (about 2 GiB on a 64-bit machine with enough memory), or the memory
/// isn't known.
fn heap_mib(total: Option<u64>) -> Option<u64> {
    let heap = (total? * 3 / 10).min(8 * 1024);
    (heap > 2 * 1024).then_some(heap)
}

/// The memory this process may use, in MiB: the machine's, and on Linux at most its control group's limit.
fn total_memory_mib() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        let machine = std::fs::read_to_string("/proc/meminfo").ok().and_then(|text| {
            let line = text.lines().find(|line| line.starts_with("MemTotal:"))?;
            line.split_whitespace().nth(1)?.parse::<u64>().ok().map(|kib| kib / 1024)
        });
        let limit = cgroup_limit_mib(|path| std::fs::read_to_string(path).ok());
        match (machine, limit) {
            (Some(machine), Some(limit)) => Some(machine.min(limit)),
            (machine, limit) => machine.or(limit),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("/usr/sbin/sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()?;
        String::from_utf8(output.stdout)
            .ok()?
            .trim()
            .parse::<u64>()
            .ok()
            .map(|bytes| bytes / (1024 * 1024))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

/// Whether `NODE_OPTIONS` sets Node's heap itself, in either spelling Node accepts.
fn sets_heap(options: &str) -> bool {
    options.replace('_', "-").contains("--max-old-space-size")
}

/// The tightest memory limit, in MiB, of the control groups `/proc/self/cgroup` lists this process in and of their
/// ancestors, read through `read`: a service's limit can be on its own group while the root's is `max`. A group whose
/// directory isn't under the mount (a container without its own cgroup namespace) is passed over, and the mount root,
/// the container's own group then, still counts.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn cgroup_limit_mib(read: impl Fn(&str) -> Option<String>) -> Option<u64> {
    let groups = read("/proc/self/cgroup")?;
    let mut limits = Vec::new();
    for line in groups.lines() {
        let mut fields = line.splitn(3, ':');
        let (Some(_), Some(controllers), Some(path)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };
        let (mount, file) = if controllers.is_empty() {
            ("/sys/fs/cgroup", "memory.max")
        } else if controllers.split(',').any(|controller| controller == "memory") {
            ("/sys/fs/cgroup/memory", "memory.limit_in_bytes")
        } else {
            continue;
        };
        let mut directory = mount.to_owned();
        let mut read_limit = |directory: &str| {
            if let Some(bytes) = read(&format!("{directory}/{file}")).and_then(|text| text.trim().parse::<u64>().ok()) {
                limits.push(bytes / (1024 * 1024));
            }
        };
        read_limit(&directory);
        for segment in path.split('/').filter(|segment| !segment.is_empty()) {
            directory = format!("{directory}/{segment}");
            read_limit(&directory);
        }
    }
    limits.into_iter().min()
}

/// A helper that ran out of heap: what makes the program smaller or gives Node more. Callers that can make the program
/// smaller themselves, as a grouped extraction can by reading one package at a time, recognise it with
/// [`is_out_of_memory`].
#[derive(Debug)]
pub struct OutOfMemory;

/// The summary of a helper that ran out of heap, whose [`OutOfMemory`] says what to do in full.
pub const OUT_OF_MEMORY: &str =
    "The TypeScript program ran out of memory: select a smaller tsconfig or name its entry points, or give Node more memory";

impl std::fmt::Display for OutOfMemory {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(
            "Node.js reached its heap limit loading and checking it. \
             Select a tsconfig that includes only this package's sources (inputs.tsconfig), or name its entry points \
             (inputs.entrypoints) so the program holds only what they import. Or give Node more memory: set NODE_OPTIONS \
             to --max-old-space-size=<MiB> and list NODE_OPTIONS in the definition's execution.environment",
        )
    }
}

impl std::error::Error for OutOfMemory {}

/// Whether an extraction failed because the helper ran out of heap ([`OutOfMemory`]).
pub fn is_out_of_memory(error: &anyhow::Error) -> bool {
    error.downcast_ref::<OutOfMemory>().is_some()
}

/// Node stops a helper that runs out of heap with an abort and a garbage collector trace, which reads like a crash: the
/// error says it ran out of memory instead, and what makes the program smaller or gives Node more.
fn out_of_memory(error: anyhow::Error) -> anyhow::Error {
    let heap = error.chain().filter_map(|cause| cause.downcast_ref::<Failure>()).any(|failure| {
        let stderr = String::from_utf8_lossy(&failure.stderr);
        stderr.contains("JavaScript heap out of memory") || stderr.contains("Reached heap limit")
    });
    if !heap {
        return error;
    }
    // Reported as a failure, its summary the built-in's words, and still found as one that ran out of heap.
    anyhow::Error::new(OutOfMemory).context(Failed {
        summary: OUT_OF_MEMORY.to_owned(),
        first: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn a_commit_read_from_git_objects_runs_the_helper_with_no_directory_on_disk() {
        let helper = Path::new(env!("CARGO_MANIFEST_DIR")).join("dist").join("extractor.mjs");
        let path = std::env::var_os("PATH").unwrap_or_default();
        let node = std::env::split_paths(&path).any(|directory| directory.join("node").is_file());
        if !helper.is_file() || !node {
            eprintln!("skipped: the helper isn't built ({}) or Node.js isn't on PATH", helper.display());
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git")
                .args(args)
                .current_dir(root.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        git(&["init", "-q"]);
        std::fs::write(root.path().join("app.module.ts"), "export class AppModule {}\n").unwrap();
        git(&["add", "-A"]);
        let tree = git(&["write-tree"]);
        let request = json!({
            "protocolVersion": 0,
            "projection": {"id": "services", "definition": {"id": "services", "extractor": "nestjs-di", "inputs": {}}},
            "repository": {
                "mode": "git-objects",
                "git": {"directory": root.path().join(".git"), "tree": tree},
                "revision": {"kind": "commit", "ref": "HEAD", "commit": tree, "dirty": false},
            },
            "capabilities": {"trusted": true, "network": false},
        });
        let cx = Context::new("nestjs-di", request).unwrap();
        assert!(cx.directory().is_none());
        // The helper starts, with no directory or checkout, and the built-in that loads the project's packages says why
        // it can't run.
        let error = format!("{:#}", node_helper(&cx).unwrap_err());
        assert!(error.contains("resolves the project's installed packages"), "{error}");
    }

    #[test]
    fn the_heap_grows_with_the_machine_up_to_a_bound() {
        assert_eq!(super::heap_mib(None), None);
        // No more than Node's own default: left to Node.
        assert_eq!(super::heap_mib(Some(2 * 1024)), None);
        assert_eq!(super::heap_mib(Some(3 * 1024)), None);
        assert_eq!(super::heap_mib(Some(6 * 1024)), None);
        // A 16 GiB machine gives each of a sweep's two extractions the 4 GiB a monorepo's packages read together needed.
        assert_eq!(super::heap_mib(Some(16 * 1024)), Some(4915));
        assert_eq!(super::heap_mib(Some(64 * 1024)), Some(8 * 1024));
        assert!(super::total_memory_mib().is_none_or(|total| total > 0));
    }

    #[test]
    fn the_heap_node_options_set_is_kept_in_either_spelling() {
        assert!(sets_heap("--max-old-space-size=4096"));
        assert!(sets_heap("--trace-warnings --max_old_space_size=4096"));
        assert!(!sets_heap("--trace-warnings"));
    }

    #[test]
    fn the_memory_limit_is_the_tightest_of_the_process_groups_and_their_ancestors() {
        let files = |entries: &[(&str, &str)]| {
            let entries: BTreeMap<String, String> = entries
                .iter()
                .map(|(path, text)| ((*path).to_owned(), (*text).to_owned()))
                .collect();
            move |path: &str| entries.get(path).cloned()
        };
        const GIB: &str = "4294967296\n";
        // A service limited to 4 GiB under a root without a limit.
        let service = files(&[
            ("/proc/self/cgroup", "0::/system.slice/build.service\n"),
            ("/sys/fs/cgroup/memory.max", "max\n"),
            ("/sys/fs/cgroup/system.slice/memory.max", "max\n"),
            ("/sys/fs/cgroup/system.slice/build.service/memory.max", GIB),
        ]);
        assert_eq!(cgroup_limit_mib(service), Some(4096));
        // cgroup v1, its limit on a parent group, the leaf's absent.
        let v1 = files(&[
            ("/proc/self/cgroup", "12:cpu,cpuacct:/a\n4:memory:/a/b\n"),
            ("/sys/fs/cgroup/memory/memory.limit_in_bytes", "9223372036854771712\n"),
            ("/sys/fs/cgroup/memory/a/memory.limit_in_bytes", GIB),
        ]);
        assert_eq!(cgroup_limit_mib(v1), Some(4096));
        // A container's own group is the mount root; the host's path for it isn't under the mount.
        let container = files(&[("/proc/self/cgroup", "0::/docker/abc\n"), ("/sys/fs/cgroup/memory.max", GIB)]);
        assert_eq!(cgroup_limit_mib(container), Some(4096));
        assert_eq!(
            cgroup_limit_mib(files(&[("/proc/self/cgroup", "0::/\n"), ("/sys/fs/cgroup/memory.max", "max")])),
            None
        );
    }

    #[test]
    fn a_helper_out_of_heap_says_it_ran_out_of_memory() {
        let failure = |stderr: &str| {
            anyhow::Error::from(Failure {
                message: "node was stopped by SIGABRT".into(),
                stdout: Vec::new(),
                stderr: stderr.as_bytes().to_vec(),
            })
        };
        let trace = "<--- Last few GCs --->\n[1:0x1]    25000 ms: Mark-Compact 4000.1 (4100.0) -> 3990.2 (4101.0) MB\n\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n";
        assert!(is_out_of_memory(&out_of_memory(failure(trace))));
        let message = format!("{:#}", out_of_memory(failure(trace)));
        assert!(message.starts_with("The TypeScript program ran out of memory"), "{message}");
        // Its summary is the built-in's own words, which say what to do.
        let failed = Failed::summarized(&out_of_memory(failure(trace)), projections_extractor_sdk::Summaries::Sdk);
        assert_eq!(failed.summary, OUT_OF_MEMORY);
        assert!(
            message.contains("--max-old-space-size") && !message.contains("Mark-Compact"),
            "{message}"
        );
        let other = format!("{:#}", out_of_memory(failure("TypeScript analysis failed")));
        assert!(other.contains("TypeScript analysis failed"), "{other}");
    }

    #[test]
    fn an_entry_point_pattern_is_present_when_it_matches_a_file() {
        let root = tempfile::tempdir().unwrap();
        for file in ["tsconfig.json", "src/index.ts", "src/button.ts", "src/deep/one.ts"] {
            let path = root.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "export {};").unwrap();
        }
        let entrypoints = json!({".": "src/index.ts", "./*": "./src/./*.ts", "./components/*": "components/*.tsx"});
        let definition =
            json!({"id": "api", "extractor": "typescript-public-api", "inputs": {"tsconfig": "tsconfig.json", "entrypoints": entrypoints}});
        let cx = projections_extractor_sdk::testing::context(root.path(), definition);
        let request = present_inputs(&cx).unwrap().unwrap();
        // A pattern that matches files is kept beside the fixed entry point; one that matches none is missing.
        assert_eq!(
            request["projection"]["definition"]["inputs"]["entrypoints"],
            json!({".": "src/index.ts", "./*": "./src/./*.ts", "./components/*": null})
        );
        assert_eq!(cx.missing_inputs(), ["components/*.tsx"]);
        // Outside a declared scope, a pattern can't be examined: that's an error, as it is for a path.
        let mut request = projections_extractor_sdk::testing::request(
            root.path(),
            json!({"id": "api", "extractor": "typescript-public-api", "inputs": {"entrypoints": {".": "src/index.ts", "./*": "other/*.ts"}}}),
            false,
        );
        request["repository"]["scope"] = json!(["src"]);
        std::fs::create_dir_all(root.path().join("other")).unwrap();
        std::fs::write(root.path().join("other/one.ts"), "export {};").unwrap();
        let scoped = Context::new("typescript-public-api", request.clone()).unwrap();
        let error = present_inputs(&scoped).unwrap_err();
        assert!(format!("{error:#}").contains("outside its declared scope"), "{error:#}");
        // A scope of files is one a pattern of their directory reaches.
        request["repository"]["scope"] = json!(["src/index.ts", "src/button.ts"]);
        request["projection"]["definition"]["inputs"]["entrypoints"] = json!({".": "src/index.ts", "./*": "src/*.ts"});
        let files = Context::new("typescript-public-api", request).unwrap();
        let kept = present_inputs(&files).unwrap().unwrap();
        assert_eq!(
            kept["projection"]["definition"]["inputs"]["entrypoints"],
            json!({".": "src/index.ts", "./*": "src/*.ts"})
        );
        assert!(pattern_matches("src/*/*.ts", "src/one/one.ts"));
        assert!(!pattern_matches("src/*/*.ts", "src/one/two.ts"));
        assert!(!pattern_matches("src/*.ts", "src/.ts"));
    }

    #[test]
    fn an_entry_point_pattern_anchors_the_subject() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("README.md"), "").unwrap();
        let definition = json!({"id": "api", "extractor": "typescript-public-api", "inputs": {"entrypoints": {"./*": "src/*.ts"}}});
        let cx = projections_extractor_sdk::testing::context(root.path(), definition);
        assert!(present_inputs(&cx).unwrap().is_none());
        // A pattern that matches nothing is the only anchor checked, so the subject is absent, and missing once.
        let extraction = cx.finish(json!({"entities": [], "relationships": []})).unwrap();
        assert_eq!(extraction["presence"], "absent");
        assert_eq!(extraction["missingInputs"], json!(["src/*.ts"]));

        std::fs::create_dir_all(root.path().join("src/deep")).unwrap();
        std::fs::write(root.path().join("src/deep/one.ts"), "export {};").unwrap();
        let entrypoints = json!({".": "src/index.ts", "./*": "src/*.ts"});
        let definition = json!({"id": "api", "extractor": "typescript-public-api", "inputs": {"entrypoints": entrypoints}});
        let cx = projections_extractor_sdk::testing::context(root.path(), definition);
        assert!(present_inputs(&cx).unwrap().is_some());
        // A pattern that matches (`*` spanning directories, as Node's does) keeps the subject present beside a missing path.
        let extraction = cx.finish(json!({"entities": [], "relationships": []})).unwrap();
        assert_eq!(extraction["presence"], "present");
        assert_eq!(extraction["missingInputs"], json!(["src/index.ts"]));
    }

    #[test]
    fn a_definition_without_inputs_keeps_none() {
        let root = std::env::temp_dir();
        let cx = projections_extractor_sdk::testing::context(&root, json!({"id": "api", "extractor": "typescript-public-api"}));
        let request = present_inputs(&cx).unwrap().unwrap();
        assert!(request["projection"]["definition"].get("inputs").is_none(), "{request}");
    }

    #[test]
    fn several_packages_entry_points_keep_those_the_revision_has() {
        let root = tempfile::tempdir().unwrap();
        for file in ["a/tsconfig.json", "a/src/index.ts", "b/src/index.ts"] {
            std::fs::create_dir_all(root.path().join(file).parent().unwrap()).unwrap();
            std::fs::write(root.path().join(file), "").unwrap();
        }
        let cx = projections_extractor_sdk::testing::context(
            root.path(),
            json!({"id": "api", "extractor": "typescript-public-api", "inputs": {
                "tsconfigs": ["a/tsconfig.json", "c/tsconfig.json"],
                "entrypoints": [
                    {".": "a/src/index.ts", "./gone": "a/src/gone.ts", "./internal/*": null},
                    {".": "b/src/index.ts"},
                    {".": "c/src/index.ts", "./internal/*": null},
                ],
            }}),
        );
        let request = present_inputs(&cx).unwrap().unwrap();
        // A package the revision lacks entirely drops out, its `null`s with it, and an entry point it lacks is excluded,
        // so no pattern beside it reaches it from another file.
        assert_eq!(
            request["projection"]["definition"]["inputs"],
            json!({"tsconfigs": ["a/tsconfig.json"], "entrypoints": [{".": "a/src/index.ts", "./gone": null, "./internal/*": null}, {".": "b/src/index.ts"}]})
        );
        // One map's `null`s alone, once its sources are gone, are left out, while a map that never named a source, or
        // names something else, is kept for the helper to reject.
        let inputs = |entrypoints: Value| {
            let definition = json!({"id": "api", "extractor": "typescript-public-api", "inputs": {"tsconfig": "a/tsconfig.json", "entrypoints": entrypoints}});
            present_inputs(&projections_extractor_sdk::testing::context(root.path(), definition))
                .unwrap()
                .unwrap()["projection"]["definition"]["inputs"]
                .clone()
        };
        assert_eq!(
            inputs(json!({".": "a/src/gone.ts", "./internal/*": null})),
            json!({"tsconfig": "a/tsconfig.json"})
        );
        assert_eq!(
            inputs(json!([{"./internal/*": null}, {".": false}])),
            json!({"tsconfig": "a/tsconfig.json", "entrypoints": [{"./internal/*": null}, {".": false}]})
        );
        assert_eq!(
            inputs(json!({"./internal/*": null})),
            json!({"tsconfig": "a/tsconfig.json", "entrypoints": {"./internal/*": null}})
        );
        // An exact entry point whose source is missing stays excluded beside a pattern that would reach it.
        assert_eq!(
            inputs(json!({"./*": "a/src/*.ts", "./index": "a/special.ts"})),
            json!({"tsconfig": "a/tsconfig.json", "entrypoints": {"./*": "a/src/*.ts", "./index": null}})
        );
        // Entry points written empty, or holding a value that is neither a path nor `null`, stay for the helper to reject.
        for entrypoints in [json!({}), json!([])] {
            assert_eq!(
                inputs(entrypoints.clone()),
                json!({"tsconfig": "a/tsconfig.json", "entrypoints": entrypoints})
            );
        }
        assert_eq!(
            inputs(json!({".": "a/src/gone.ts", "./broken": false})),
            json!({"tsconfig": "a/tsconfig.json", "entrypoints": {".": null, "./broken": false}})
        );
        assert_eq!(
            inputs(json!([{".": "a/src/gone.ts", "./broken": false}])),
            json!({"tsconfig": "a/tsconfig.json", "entrypoints": [{".": null, "./broken": false}]})
        );
    }
}
