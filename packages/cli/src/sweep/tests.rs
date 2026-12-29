use super::{Cache, Change, since, spread, titles::number};
use serde_json::json;
use std::sync::Arc;

#[test]
fn the_cache_drops_its_oldest_extractions_first() {
    let cache = Cache::default();
    for key in ["a", "b", "c"] {
        cache.insert_bounded(key.to_owned(), Arc::new(json!(key)), 2);
    }
    assert!(cache.get("a").is_none());
    assert_eq!(cache.get("c").as_deref(), Some(&json!("c")));
    // Replacing a key keeps one entry for it.
    cache.insert_bounded("b".to_owned(), Arc::new(json!("B")), 2);
    assert_eq!(cache.get("b").as_deref(), Some(&json!("B")));
    assert_eq!(cache.get("c").as_deref(), Some(&json!("c")));
}

#[test]
fn pull_request_numbers_come_from_messages() {
    assert_eq!(number("Merge pull request #42 from acme/feature", true), Some(42));
    assert_eq!(number("Add exports (#17)", false), Some(17));
    assert_eq!(number("Run reports earlier", false), None);
    // Only the merged pull request counts, never one or an issue the title mentions.
    assert_eq!(number("Fix the proxy (regression from #8284) (#8400)", false), Some(8400));
    assert_eq!(number("issue #2584: keep owners sorted", false), None);
    assert_eq!(number("Revert \"Add exports (#17)\"", false), None);
    assert_eq!(number("Revert \"Add exports (#17)\" (#19)", false), Some(19));
    assert_eq!(number("Close #12 and #13", false), None);
    assert_eq!(number("Merge pull request #42", true), Some(42));
    assert_eq!(number("Merge pull request #x from acme/feature", true), None);
    // A squash merge of a pull request titled like a merge commit is the squash's pull request.
    assert_eq!(number("Merge pull request #42 from acme/feature (#99)", false), Some(99));
    // A merge of GitHub's pull ref, by exactly that shape; other branch names are no pull request.
    assert_eq!(number("Merge remote-tracking branch 'upstream/pull/7156'", true), Some(7156));
    assert_eq!(number("Merge remote-tracking branch 'origin/pull/12' into main", true), Some(12));
    assert_eq!(number("Merge remote-tracking branch 'origin/pull/12-fix'", true), None);
    assert_eq!(number("Merge remote-tracking branch 'origin/feature/pull/12'", true), None);
    assert_eq!(number("Merge remote-tracking branch 'pull/12'", true), None);
    assert_eq!(number("Merge remote-tracking branch 'origin/pull/12' and more", true), None);
    assert_eq!(number("Merge remote-tracking branch 'upstream/pull/7156'", false), None);
}

#[test]
fn merged_pull_requests_are_titled_by_their_own_title() {
    let none = || None;
    assert_eq!(
        super::titles::title("Merge pull request #4 from a/b", "Add posts\n\nMore", true, none),
        "Add posts"
    );
    assert_eq!(
        super::titles::title("Merge pull request #4 from a/b", "", true, none),
        "Merge pull request #4 from a/b"
    );
    assert_eq!(super::titles::title("Add posts (#4)", "Body", false, none), "Add posts (#4)");
    // A merge that says only what it merged is titled by the commit it merged in.
    let merged = || Some("Fix the layer switcher\n".to_owned());
    assert_eq!(
        super::titles::title("Merge remote-tracking branch 'upstream/pull/7156'", "", true, merged),
        "Fix the layer switcher"
    );
    assert_eq!(
        super::titles::title("Merge pull request #4 from a/b", "Add posts", true, merged),
        "Add posts"
    );
    // A merge's body is no title, least of all Git's conflict comments: the commit it merged in names it.
    let conflicts = "# Conflicts:\n#\tpackages/cli/src/main.rs\n";
    assert_eq!(
        super::titles::title("Merge branch 'main' into feature", conflicts, true, merged),
        "Fix the layer switcher"
    );
    assert_eq!(
        super::titles::title("Merge branch 'main' into feature", "Bring in the fixes", true, merged),
        "Fix the layer switcher"
    );
    assert_eq!(
        super::titles::title("Merge pull request #4 from a/b", &format!("{conflicts}Add posts"), true, none),
        "Add posts"
    );
    // A pull request titled by the issue it fixes keeps that title.
    assert_eq!(
        super::titles::title(
            "Merge pull request #4 from a/b",
            "#123: Fix the proxy\n\nThe proxy dropped headers.",
            true,
            none
        ),
        "#123: Fix the proxy"
    );
    // A merge titled in words keeps its title.
    assert_eq!(
        super::titles::title("Merge authentication and billing fixes", "", true, merged),
        "Merge authentication and billing fixes"
    );
}

/// A new repository at `root`, and a function running Git in it without the user's configuration.
fn repository(root: &std::path::Path) -> impl Fn(&[&str]) + '_ {
    let git = move |args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_COUNT", "0")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["commit", "-q", "--allow-empty", "-m", "Start"]);
    git
}

#[test]
fn merges_and_squashes_are_each_one_change_with_or_without_a_window() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let git = repository(root);
    let merge = |number: &str, title: &str| {
        git(&["checkout", "-q", "-b", number]);
        git(&["commit", "-q", "--allow-empty", "-m", title]);
        git(&["checkout", "-q", "main"]);
        let subject = format!("Merge pull request #{number} from acme/{number}");
        git(&["merge", "-q", "--no-ff", number, "-m", &subject, "-m", title]);
    };
    // Merges are most of this history, as on a repository that used to merge and now squashes.
    merge("1", "Add the parser");
    git(&["commit", "-q", "--allow-empty", "-m", "Add exports (#2)"]);
    merge("3", "Add the schema");
    merge("4", "Add the routes");
    git(&["commit", "-q", "--allow-empty", "-m", "Fix the proxy (#5)"]);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    let swept = |changes: Vec<Change>| -> Vec<(Option<u64>, &'static str, String)> {
        changes
            .into_iter()
            .map(|change| (change.number, change.kind, change.title))
            .collect()
    };
    let expected = vec![
        (Some(5), "commit", "Fix the proxy (#5)".to_owned()),
        (Some(4), "merge", "Add the routes".to_owned()),
        (Some(3), "merge", "Add the schema".to_owned()),
        (Some(2), "commit", "Add exports (#2)".to_owned()),
        (Some(1), "merge", "Add the parser".to_owned()),
    ];
    assert_eq!(swept(super::changes(&runner, root, 20, None).unwrap()), expected, "--last");
    assert_eq!(
        swept(
            super::changes(
                &runner,
                root,
                20,
                Some(&super::Window::resolve(&runner, root, "2000-01-01").unwrap())
            )
            .unwrap()
        ),
        expected,
        "--since"
    );
}

#[test]
fn an_invalid_definition_is_swept_and_fails_with_its_error() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let git = repository(root);
    std::fs::create_dir_all(root.join(".github/projections")).unwrap();
    std::fs::write(
        root.join(".github/projections/map.json"),
        r#"{"id": "map", "extractor": "repository-map", "renderer": "file-packing"}"#,
    )
    .unwrap();
    std::fs::write(
        root.join(".github/projections/broken.json"),
        r#"{"id": "broken", "extractor": "repository-map", "renderer": 5}"#,
    )
    .unwrap();
    git(&["add", "."]);
    git(&["commit", "-q", "-m", "Define projections"]);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    let projections = super::projections(&runner, &[]).unwrap();
    assert_eq!(projections, ["map", "broken"]);
    let rows = std::sync::Mutex::new(Vec::new());
    super::run(
        &runner,
        super::Request {
            projections,
            changes: Vec::new(),
            cache: &Cache::default(),
            concurrency: 1,
            stop_early: super::StopEarly::Never,
            reuse: None,
            sampling: None,
        },
        &|row| rows.lock().unwrap().push(row),
        &|_| {},
    )
    .unwrap();
    let rows = rows.into_inner().unwrap();
    let broken = rows.iter().find(|row| row["projection"] == "broken").unwrap();
    assert_eq!(broken["status"], "failed", "{broken}");
    assert!(
        broken["error"].as_str().unwrap().contains(".github/projections/broken.json:1:"),
        "{broken}"
    );
    let text = super::text(&[], &rows, &[], None);
    assert!(text.contains("  broken: failed. .github/projections/broken.json:1:"), "{text}");
}

#[test]
fn failed_cells_keep_the_end_of_the_extractors_stderr() {
    assert_eq!(super::run::tail("short", 10), "short");
    let long = format!("{}é{}", "a".repeat(10), "z".repeat(5));
    // The cut lands inside `é`, so it moves to the next character.
    assert_eq!(super::run::tail(&long, 6), "…zzzzz");
    let change = super::Change {
        before: "a0".into(),
        after: "a1".into(),
        title: String::new(),
        number: Some(7),
        kind: "commit",
        date: String::new(),
        author: None,
        bot: false,
    };
    let rows = vec![json!({"projection": "api", "status": "ready"})];
    let cells = vec![json!({"projection": "api", "before": "a0", "after": "a1", "status": "failed",
        "error": "Extractor api exited with exit status: 1", "stderr": "one\ntwo\nthree\nfour\nfive\nsix\nTypeError: x is undefined"})];
    let text = super::text(&[change], &rows, &cells, None);
    // The reason ends the summary line, the lines before it under it; its only extraction failed, so it is blocked.
    assert!(text.contains("  api: blocked: TypeError: x is undefined\n"), "{text}");
    assert!(text.contains("    its only extraction failed, so it can't run here"), "{text}");
    assert!(text.contains("      six\n") && !text.contains("      TypeError"), "{text}");
    assert!(!text.contains("      two\n"), "only the last lines: {text}");
}

#[test]
fn sweeps_rank_projections_by_signal_and_say_which_are_noise() {
    let changes: Vec<super::Change> = (0..5)
        .map(|index| super::Change {
            before: format!("b{index}"),
            after: format!("a{index}"),
            title: String::new(),
            number: Some(index + 1),
            kind: "commit",
            date: String::new(),
            author: None,
            bot: false,
        })
        .collect();
    let rows: Vec<_> = ["map", "ci", "schema", "flags"]
        .iter()
        .map(|id| match *id {
            "flags" => json!({"projection": id, "status": "trust", "error": "It runs repository code"}),
            _ => json!({"projection": id, "status": "ready"}),
        })
        .collect();
    let mut cells = Vec::new();
    for (index, change) in changes.iter().enumerate() {
        for (id, changed) in [("map", true), ("ci", false), ("schema", index == 2)] {
            cells.push(json!({"projection": id, "before": change.before, "after": change.after,
                "status": if changed { "changed" } else { "unchanged" }, "changes": usize::from(changed), "steps": usize::from(changed)}));
        }
    }
    let text = super::text(&changes, &rows, &cells, None);
    let order: Vec<usize> = ["  schema:", "  map:", "  ci:", "  flags:"]
        .iter()
        .map(|line| text.find(line).unwrap_or_else(|| panic!("{line} in {text}")))
        .collect();
    assert!(
        order.windows(2).all(|pair| pair[0] < pair[1]),
        "rare, noisy, quiet, skipped: {text}"
    );
    assert!(text.contains("    likely noise: it changed on 5 of 5 changes"), "{text}");
    assert!(text.contains("    never changed on these 5 changes"), "{text}");
    assert!(
        text.contains("Worth a look: schema.\nLikely noise (changed on nearly every change): map.\nNever changed here: ci.\n"),
        "{text}"
    );
    // Without anything in between, the sweep says so.
    let rows = vec![
        json!({"projection": "map", "status": "ready"}),
        json!({"projection": "ci", "status": "ready"}),
    ];
    let cells: Vec<_> = cells.into_iter().filter(|cell| cell["projection"] != "schema").collect();
    assert!(super::text(&changes, &rows, &cells, None).contains("None of these singles out particular changes"));
}

#[test]
fn a_few_changes_are_too_few_to_judge() {
    let cells: Vec<_> = (0..3).map(|_| json!({"projection": "map", "status": "changed"})).collect();
    let tally = super::signal::tally("map", &cells, None);
    assert_eq!((tally.changed, tally.judged, tally.failed), (3, 3, 0));
    assert_eq!(tally.signal, super::signal::Signal::Unknown);
    // An unknown projection always says why, and what would judge it.
    assert_eq!(
        super::signal::note(&tally).as_deref(),
        Some("swept on only 3 changes, too few to judge (it takes 4): --last N sweeps more")
    );
    let cells: Vec<_> = (0..5)
        .map(|index| json!({"projection": "map", "status": if index < 4 { "changed" } else { "unchanged" }}))
        .collect();
    assert_eq!(
        super::signal::tally("map", &cells, None).signal,
        super::signal::Signal::Noisy,
        "4 of 5"
    );
}

#[test]
fn presence_comes_before_bot_weighting_and_version_only_changes() {
    use super::signal::Signal;
    let cell = |status: &str, extra: serde_json::Value| {
        let mut cell = json!({"projection": "deps", "status": status});
        cell.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        cell
    };
    // A bot added the lockfile, and bots bumped it twice more; people changed it once in four other changes.
    let cells = [
        cell("changed", json!({"bot": true, "presence": "added"})),
        cell("changed", json!({"bot": true, "versionOnly": true})),
        cell("changed", json!({"bot": true})),
        cell("changed", json!({})),
        cell("unchanged", json!({})),
        cell("unchanged", json!({})),
        cell("unchanged", json!({})),
    ];
    let tally = super::signal::tally("deps", &cells, None);
    // The change that added it isn't judged, though a bot made it: only the other six are, weighted as usual.
    assert_eq!(
        (
            tally.added,
            tally.judged,
            tally.bots_judged,
            tally.changed,
            tally.bots,
            tally.versions
        ),
        (1, 6, 2, 2, 1, 1)
    );
    assert_eq!((tally.weighted_changed(), tally.weighted_judged()), (5, 18));
    assert_eq!(tally.signal, Signal::Steady);
    // Changing only on a bot's change that added it isn't changing on a bot change: with four others judged, it's quiet.
    let mut added = vec![cells[0].clone()];
    added.extend(std::iter::repeat_n(cell("unchanged", json!({})), 4));
    let tally = super::signal::tally("deps", &added, None);
    assert_eq!((tally.added, tally.judged, tally.bots, tally.signal), (1, 4, 0, Signal::Quiet));
}

#[test]
fn a_change_that_adds_or_removes_the_subject_or_lacks_it_is_not_judged() {
    use super::signal::Signal;
    let changes: Vec<super::Change> = (0..10)
        .map(|index| super::Change {
            before: format!("b{index}"),
            after: format!("a{index}"),
            title: String::new(),
            number: Some(index + 1),
            kind: "commit",
            date: String::new(),
            author: None,
            bot: false,
        })
        .collect();
    // A workflow added by the newest change and absent before it: every item of that change shows as added.
    let cells: Vec<_> = changes
        .iter()
        .enumerate()
        .map(|(index, change)| match index {
            0 => json!({"projection": "ci", "before": change.before, "after": change.after, "status": "changed",
                "changes": 40, "steps": 1, "presence": "added"}),
            _ => json!({"projection": "ci", "before": change.before, "after": change.after, "status": "unchanged",
                "changes": 0, "steps": 0, "presence": "absent"}),
        })
        .collect();
    let tally = super::signal::tally("ci", &cells, None);
    assert_eq!(
        (tally.changed, tally.judged, tally.added, tally.removed, tally.absent, tally.swept()),
        (0, 0, 1, 0, 9, 10)
    );
    // Neither quiet (never changed) nor noisy (changed on nearly every change): there is nothing to judge.
    assert_eq!(tally.signal, Signal::Unknown);
    assert_eq!(
        super::signal::note(&tally).as_deref(),
        Some(
            "what it describes isn't on both sides of any of these changes (added on 1, absent on 9), so it isn't judged: --last N or --since sweeps more"
        )
    );
    assert_eq!(super::presence::json(&tally), Some(json!({"added": 1, "removed": 0, "absent": 9})));
    let rows = vec![json!({"projection": "ci", "status": "ready"})];
    let text = super::text(&changes, &rows, &cells, None);
    assert!(
        text.contains("  ci: changed in 0 of 10; added on #1; absent at both revisions of 9 changes\n"),
        "{text}"
    );
    // Removed once among changes that kept it: judged on the rest, which never changed it.
    let cells: Vec<_> = (0..6)
        .map(|index| match index {
            0 => json!({"projection": "ci", "status": "changed", "changes": 40, "presence": "removed"}),
            _ => json!({"projection": "ci", "status": "unchanged"}),
        })
        .collect();
    let tally = super::signal::tally("ci", &cells, None);
    assert_eq!((tally.changed, tally.judged, tally.removed, tally.signal), (0, 5, 1, Signal::Quiet));
    // Failed to compare a change and absent on the rest: partly failed, not failed on every change it was swept on.
    // (Failing to extract it there instead, it would be blocked: it ran only on nothing.)
    let cells = [
        json!({"projection": "ci", "status": "failed", "extracted": 2}),
        json!({"projection": "ci", "status": "unchanged", "presence": "absent"}),
    ];
    let tally = super::signal::tally("ci", &cells, None);
    assert_eq!((tally.signal, tally.failed_text()), (Signal::Partial, "failed 1/2".to_owned()));
}

#[test]
fn a_cell_says_whether_its_change_added_or_removed_the_subject() {
    let side = |presence: Option<&str>, entities: serde_json::Value| {
        let mut extraction = json!({"protocolVersion": 0, "schema": "dag/v0", "entities": entities, "relationships": [],
            "missingInputs": [".github/workflows/ci.yml"]});
        if let Some(presence) = presence {
            extraction["presence"] = json!(presence);
        }
        json!({"extraction": extraction})
    };
    let job = json!([{"id": "job:build", "kind": "job", "label": "build"}]);
    let (absent, present) = (side(Some("absent"), json!([])), side(Some("present"), job.clone()));
    assert_eq!(super::presence::of(&absent, &present), Some("added"));
    assert_eq!(super::presence::of(&present, &absent), Some("removed"));
    assert_eq!(super::presence::of(&absent, &absent), Some("absent"));
    assert_eq!(super::presence::of(&present, &present), None);
    // Reported presence wins: a present, empty extraction that lacks an auxiliary input isn't absent.
    let empty = side(Some("present"), json!([]));
    assert_eq!(super::presence::of(&empty, &present), None);
    // Omitted, it is inferred as before: empty with missing inputs is absent.
    assert_eq!(super::presence::of(&side(None, json!([])), &present), Some("added"));
}

#[test]
fn a_projection_that_failed_reads_as_failed_never_quiet_or_unknown() {
    use super::signal::Signal;
    let changes: Vec<Change> = (0..20)
        .map(|index| Change {
            before: format!("b{index}"),
            after: format!("a{index}"),
            title: String::new(),
            number: Some(index),
            kind: "commit",
            date: String::new(),
            author: None,
            bot: false,
        })
        .collect();
    let cell = |projection: &str, change: &Change, status: &str| {
        json!({"projection": projection, "before": change.before, "after": change.after, "status": status,
            "changes": 0, "steps": 0, "error": "Extractor exited with exit status: 1"})
    };
    // Failed on 13 of 20 and unchanged on the rest: once read as quiet.
    let mut cells: Vec<_> = changes
        .iter()
        .enumerate()
        .map(|(index, change)| cell("routes", change, if index < 13 { "failed" } else { "unchanged" }))
        .collect();
    // Failed on all 20: once read as unknown.
    cells.extend(changes.iter().map(|change| cell("schema", change, "failed")));
    // Failed on one, changed on one of the rest.
    cells.extend(
        changes
            .iter()
            .enumerate()
            .map(|(index, change)| cell("deps", change, ["failed", "changed"].get(index).copied().unwrap_or("unchanged"))),
    );
    let partial = super::signal::tally("routes", &cells, None);
    assert_eq!(
        (partial.signal, partial.failed_text()),
        (Signal::Partial, "failed 13/20".to_owned())
    );
    // Failed on all 20, every extraction it made: blocked, not a signal.
    let failed = super::signal::tally("schema", &cells, None);
    assert_eq!((failed.signal, failed.failed_text()), (Signal::Blocked, "failed 20/20".to_owned()));
    assert_eq!(super::signal::tally("deps", &cells, None).signal, Signal::Partial);
    let rows = ["routes", "schema", "deps"].map(|id| json!({"projection": id, "status": "ready"}));
    let text = super::text(&changes, &rows, &cells, None);
    assert!(
        text.contains("  routes: partial, failed 13/20: Extractor exited with exit status: 1; changed in 0 of the 7 it ran on\n"),
        "{text}"
    );
    assert!(text.contains("    failed on 13 of 20 changes, so it isn't judged"), "{text}");
    assert!(text.contains("  schema: blocked: Extractor exited with exit status: 1\n"), "{text}");
    assert!(
        text.contains("    every one of its 20 extractions failed, so it can't run here as defined"),
        "{text}"
    );
    assert!(
        text.contains("Failed on some changes, so not judged: deps (failed 1/20), routes (failed 13/20).\n"),
        "{text}"
    );
    assert!(
        text.contains("Blocked (every extraction failed, so they can't run here as defined; adopt skips them): schema.\n"),
        "{text}"
    );
    for wrong in ["quiet", "unknown", "Never changed", "Worth a look", "None of these singles out"] {
        assert!(!text.contains(wrong), "{wrong}: {text}");
    }
}

#[test]
fn a_failure_is_said_in_the_extractor_s_own_words() {
    let cell = json!({"status": "failed", "error": "Extractor x exited with exit status: 1",
        "stderr": "warming up\nDuplicate workspace package name \"superego\"\n\n"});
    assert_eq!(super::failure_reason(&cell), "Duplicate workspace package name \"superego\"");
    assert_eq!(super::failure_reason(&json!({"error": "Timed out"})), "Timed out");
    // What went wrong, not where: a .NET helper's exception ends with its stack trace.
    let stderr = [
        "System.InvalidOperationException: Source generation failed:",
        "error CS8785: Generator 'ValueObjectGenerator' failed to generate source.",
        "   at Projections.Dotnet.PublicApi.Compile(Arguments arguments)",
        "--- End of stack trace from previous location ---",
        "   at Projections.Dotnet.Program.Main(String[] args)",
    ]
    .join("\n");
    let cell = json!({"status": "failed", "stderr": stderr});
    assert_eq!(
        super::failure_reason(&cell),
        "error CS8785: Generator 'ValueObjectGenerator' failed to generate source."
    );
    // A trace longer than the stderr a cell keeps: its tail starts inside a frame, so the runner's error says why.
    let frames: String = (0..60)
        .map(|step| format!("   at Projections.Dotnet.Generator.Step{step:03}(String[] args)\n"))
        .collect();
    let stderr = super::run::tail(&format!("error CS8785: the generator failed.\n{frames}"), 2048);
    assert!(stderr.starts_with('…') && !stderr.contains("CS8785"), "{stderr}");
    let cell = json!({"status": "failed", "error": "Extractor dotnet-public-api exited with exit status: 1", "stderr": stderr});
    assert_eq!(
        super::failure_reason(&cell),
        "Extractor dotnet-public-api exited with exit status: 1"
    );
}

#[test]
fn a_failure_is_its_first_error_not_the_advice_after_it() {
    // A missing SDK: the extractor's report comes first, then what dotnet said, ending with a link.
    let said = "A compatible .NET SDK was not found.\n\nRequested SDK version: 10.0.0\nglobal.json file: /repo/global.json\n\nInstalled SDKs:\n8.0.100 [/usr/share/dotnet/sdk]\n\nInstall the [10.0.0] .NET SDK or update [/repo/global.json] to match an installed SDK.\n\nLearn about SDK resolution:\nhttps://aka.ms/dotnet/sdk-not-found\n";
    let report =
        "Extractor dotnet-di: Extractor tool dotnet failed: dotnet exited with exit status: 145: A compatible .NET SDK was not found.";
    let stderr = format!("{report}{}{said}", &said[said.find('\n').unwrap()..]);
    let cell = json!({"projection": "di", "before": "a0", "after": "a1", "status": "failed", "error": report, "stderr": stderr});
    assert_eq!(super::failure_reason(&cell), report);
    let change = super::Change {
        before: "a0".into(),
        after: "a1".into(),
        title: String::new(),
        number: Some(7),
        kind: "commit",
        date: String::new(),
        author: None,
        bot: false,
    };
    let text = super::text(&[change], &[json!({"projection": "di", "status": "ready"})], &[cell], None);
    // The details follow it.
    assert!(text.contains("      Requested SDK version: 10.0.0\n"), "{text}");
    assert!(!text.contains("sdk-not-found"), "{text}");
    // The first of several errors is the cause, wherever MSBuild puts it.
    let stderr = "Extractor dotnet-di: Extractor tool dotnet failed: dotnet exited with exit status: 1: [earlier output omitted]\n\
        /repo/App.csproj : warning NU1603: App depends on X\n\
        /usr/share/dotnet/sdk/NuGet.targets(198,5): error : Could not find file '/home/me/.nuget/packages/polly.core/8.7.0/bkp0xn4l.fm0'. [/repo/App.csproj]\n\
        /usr/share/dotnet/sdk/NuGet.targets(198,5): error : The file 'polly.core.8.7.0.nupkg' already exists. [/repo/App.csproj]\n";
    let cell = json!({"status": "failed", "error": "Extractor dotnet-di exited with exit status: 1", "stderr": stderr});
    assert!(
        super::failure_reason(&cell).contains("error : Could not find file"),
        "{}",
        super::failure_reason(&cell)
    );
}

#[test]
fn the_first_error_is_kept_though_stderr_is_cut_to_its_end() {
    let stderr = format!(
        "Extractor dotnet-public-api: Extractor tool dotnet failed: dotnet exited with exit status: 1\n\
         /repo/App.csproj : error NU1101: Unable to find package Missing.Package\n{}\
         /repo/Program.cs(3,1): error CS0246: The type or namespace name 'Missing' could not be found\n",
        "/repo/App.csproj : warning NU1603: App depends on Other (>= 1.0.0) but Other 1.0.0 was not found\n".repeat(40)
    );
    let exited = |timed_out| {
        anyhow::Error::from(crate::runtime::ProcessFailure::exited(
            if timed_out {
                "projections timed out after 30000 ms"
            } else {
                "projections exited with exit status: 1"
            },
            &stderr,
            timed_out,
        ))
    };
    let failure = super::run::failure(&exited(false));
    assert!(!failure["stderr"].as_str().unwrap().contains("NU1101"), "the kept end lacks it");
    let cell = json!({"status": "failed", "error": failure["error"], "reason": failure["reason"], "stderr": failure["stderr"]});
    assert_eq!(
        super::failure_reason(&cell),
        "/repo/App.csproj : error NU1101: Unable to find package Missing.Package"
    );
    // A timeout is the reason, whatever was written before it.
    let failure = super::run::failure(&exited(true));
    assert!(failure["reason"].as_str().unwrap().contains("timed out"), "{failure}");
}

#[test]
fn an_input_no_revision_or_working_tree_has_fails_the_change() {
    let project = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(project.path().join("src/Added")).unwrap();
    std::fs::write(project.path().join("src/Added/Added.csproj"), "").unwrap();
    let missing = |inputs: &[&str]| json!({"extraction": {"missingInputs": inputs}});
    // A placeholder project neither revision nor the working tree has: a failure, not a quiet "unchanged".
    let error = super::run::absent(project.path(), &missing(&["src/App/App.csproj"]), &missing(&["src/App/App.csproj"])).unwrap();
    assert_eq!(
        error,
        "Declared input `src/App/App.csproj` doesn't exist in the working tree or at either revision. Fix the projection's inputs"
    );
    // A project added since these revisions, or one either revision has, is just absent there.
    assert_eq!(
        super::run::absent(
            project.path(),
            &missing(&["src/Added/Added.csproj"]),
            &missing(&["src/Added/Added.csproj"])
        ),
        None
    );
    assert_eq!(
        super::run::absent(project.path(), &missing(&["src/App/App.csproj"]), &missing(&[])),
        None
    );
}

#[test]
fn a_sweep_counts_its_failed_extractions() {
    let cell = |status: &str| json!({"projection": "api", "status": status, "error": "Extractor api exited with exit status: 1"});
    assert_eq!(super::failures(&[cell("changed"), cell("unchanged")]), None);
    assert_eq!(
        super::failures(&[cell("changed"), cell("failed")]).as_deref(),
        Some("1 of 2 extractions failed. The first, api: Extractor api exited with exit status: 1")
    );
    assert!(!super::every_cell_failed(&[cell("changed"), cell("failed")]));
    assert!(super::every_cell_failed(&[cell("failed"), cell("failed")]));
    assert!(!super::every_cell_failed(&[]), "a sweep that ran nothing didn't fail");
}

/// A comparison of `changes`: `(collection, id, status)`.
fn compared(changes: &[(&str, &str, &str)]) -> serde_json::Value {
    json!({"comparison": {"changes": changes.iter().map(|(collection, id, status)| {
        let mut change = json!({"collection": collection, "id": id, "status": status});
        if *status != "added" {
            change["before"] = json!([id]);
        }
        if *status != "removed" {
            change["after"] = json!([id]);
        }
        change
    }).collect::<Vec<_>>()}})
}

/// The version attributes `projections explore` writes into the built-in GitHub Actions and dependency projections.
const ACTIONS: &[&str] = &["ref", "uses", "container", "image", "action"];
const DEPENDENCIES: &[&str] = &["version", "resolved", "revision"];

#[test]
fn only_timeouts_on_consecutive_revisions_run_together() {
    let run = |revisions: &[usize], index| super::stops::consecutive(&revisions.iter().copied().collect(), index);
    assert_eq!(run(&[0, 1, 2], 2), 3);
    // Revisions finishing out of order still make a run once the middle one does.
    assert_eq!(run(&[0, 2, 1], 1), 3);
    assert_eq!(run(&[0, 2, 4, 6], 4), 1);
    assert_eq!(run(&[0, 1, 3, 4], 3), 2);
    assert_eq!(run(&[1], 0), 0, "a revision that didn't time out runs nothing");
}

#[test]
fn a_projection_stops_once_it_fails_the_same_way_on_consecutive_revisions() {
    let failed = |stops: &super::stops::Stops, index, reason: &str| {
        let error = anyhow::anyhow!("sh exited with exit status: 1");
        stops.failed(
            "p",
            index,
            &error,
            &json!({"error": "Extractor p exited with exit status: 1", "reason": reason}),
        );
    };
    let stops = super::stops::Stops::new(super::StopEarly::OnRepeatedFailuresOrTimeouts);
    failed(&stops, 0, "no API");
    // Another reason, or a revision between that didn't fail, breaks a run.
    failed(&stops, 1, "TS2322");
    failed(&stops, 2, "no API");
    failed(&stops, 4, "no API");
    assert!(stops.skip("p", "next").is_none());
    // Revisions finishing out of order make a run once the middle one fails the same way.
    failed(&stops, 3, "no API");
    let skipped = stops.skip("p", "next").unwrap();
    assert_eq!(
        skipped,
        json!({"error": "Skipped: it failed the same way on 3 consecutive revisions before this one: no API", "skipped": true})
    );
    assert!(stops.skip("other", "next").is_none());
    // Without a reason the runner's error is compared; a sweep that doesn't stop early never stops.
    let stops = super::stops::Stops::new(super::StopEarly::Never);
    for index in 0..5 {
        failed(&stops, index, "no API");
    }
    assert!(stops.skip("p", "next").is_none());
    // Adopt's sweep stops on repeated failures but not on timeouts, which it doesn't report as `timedOut`.
    let stops = super::stops::Stops::new(super::StopEarly::OnRepeatedFailures);
    let timeout = anyhow::Error::from(crate::runtime::ProcessFailure::timeout("/bin/sh"));
    for index in 0..3 {
        stops.failed("slow", index, &timeout, &json!({"error": "sh timed out"}));
        failed(&stops, index, "no API");
    }
    assert!(stops.skip("slow", "next").is_none());
    assert!(stops.skip("p", "next").is_some());
    assert_eq!(super::stops::same_reason(&json!({"error": "Not extracted"})), "Not extracted");
    // Failed comparisons run among changes, apart from failed extractions, which number revisions.
    let memory = "Comparator api-compatibility failed (memory-limit)";
    let stops = super::stops::Stops::new(super::StopEarly::OnRepeatedFailures);
    failed(&stops, 0, "Comparator api-compatibility failed (memory-limit)");
    stops.compare_failed("p", Some(1), memory);
    stops.compare_failed("p", Some(2), memory);
    assert!(stops.skip("p", "next").is_none());
    stops.compare_failed("p", Some(3), memory);
    assert!(
        stops.skip("p", "next").unwrap()["error"]
            .as_str()
            .unwrap()
            .contains("comparing 3 consecutive changes")
    );
    let stops = super::stops::Stops::new(super::StopEarly::Never);
    for index in 0..5 {
        stops.compare_failed("p", Some(index), memory);
    }
    assert!(stops.skip("p", "next").is_none());
}

#[test]
fn failures_are_the_same_whatever_revision_or_limit_they_name() {
    // A Git command that timed out on each revision names it, in full or abbreviated.
    let commit = "4c8be4122a5f0e1d2c3b4a5968778695a4b3c2d1";
    let timed_out = |commit: &str| format!("`git ls-tree -r -z {commit}` timed out after 60000 ms (at {})", &commit[..12]);
    assert_eq!(
        super::stops::without_revision(&timed_out(commit), commit),
        "`git ls-tree -r -z <revision>` timed out after 60000 ms (at <revision>)"
    );
    let other = "9f0e8d7c6b5a4938271605f4e3d2c1b0a9876543";
    assert_eq!(
        super::stops::without_revision(&timed_out(commit), commit),
        super::stops::without_revision(&timed_out(other), other)
    );
    // Hex digits that aren't the commit's, or too few of them, stay.
    assert_eq!(
        super::stops::without_revision("deadbeef 4c8be4 added", commit),
        "deadbeef 4c8be4 added"
    );
    // A comparator out of memory fails the same way whatever limit its input's size gave it; other failures by their
    // whole message.
    let failed = |code: &'static str, message: &str| {
        anyhow::Error::new(crate::artifact::ComparatorFailed {
            comparator: "Comparator api-compatibility".to_owned(),
            code,
            message: message.to_owned(),
        })
    };
    let limit = |bytes: usize| {
        failed(
            "memory-limit",
            &format!("comparator tried to grow its memory beyond the {bytes}-byte limit"),
        )
    };
    assert_eq!(
        super::stops::comparison_reason(&limit(268_435_456)),
        "Comparator api-compatibility failed (memory-limit)"
    );
    assert_eq!(
        super::stops::comparison_reason(&limit(268_435_456)),
        super::stops::comparison_reason(&limit(301_989_888))
    );
    assert_eq!(
        super::stops::comparison_reason(&failed("comparator-error", "no rule for kind")),
        "Comparator api-compatibility failed (comparator-error): no rule for kind"
    );
    assert_eq!(
        format!("{:#}", limit(268_435_456)),
        "Comparator api-compatibility failed (memory-limit): comparator tried to grow its memory beyond the 268435456-byte limit"
    );
}

#[test]
fn a_change_with_a_skipped_side_is_skipped_whichever_side_failed_first() {
    let timeout = json!({"error": "sh timed out after 300 ms"});
    let skipped = json!({"error": "Skipped", "skipped": true});
    // Its before revision timed out while its after revision, finished later, was skipped.
    let failure = super::stops::either(Some(timeout.clone()), Some(skipped.clone()));
    assert_eq!(
        (failure["error"].as_str(), failure["skipped"].as_bool()),
        (Some("sh timed out after 300 ms"), Some(true))
    );
    assert_eq!(super::stops::either(None, Some(skipped))["skipped"], true);
    assert!(super::stops::either(Some(timeout), None).get("skipped").is_none());
}

#[test]
fn only_an_extractor_running_past_its_own_timeout_counts_toward_stopping() {
    let timeout = |failure| anyhow::Error::from(failure).context("Extraction failed");
    let program = crate::runtime::ProcessFailure::timeout;
    assert!(super::stops::extractor_timed_out(&timeout(program("/bin/sh"))));
    // An extractor whose executable is called `git` is an extractor.
    assert!(super::stops::extractor_timed_out(&timeout(program("./git"))));
    // Git materializing the revision has its own deadline, which execution.timeoutMs doesn't change.
    assert!(!super::stops::extractor_timed_out(&timeout(program("git").of_runner_git())));
    assert!(!super::stops::extractor_timed_out(&anyhow::anyhow!(
        "sh exited with exit status: 1"
    )));
}

#[test]
fn an_action_bump_only_moves_versions() {
    use super::versions::version_only;
    // As github-actions-jobs extracts a job: its container's image, a service's and a Docker step's.
    let document = |reference: &str, image: &str| {
        json!({"extraction": {"entities": [
            {"id": "job:build", "kind": "job", "label": "build",
             "data": {"steps": {"actions": [{"action": "actions/checkout", "count": 1, "ref": reference},
                                            {"action": format!("docker://{image}"), "count": 1}]},
                      "container": image, "serviceContainers": {"db": {"image": image}}},
             "evidence": [{"kind": "file", "source": ".github/workflows/ci.yml"}]},
        ], "relationships": []}})
    };
    let job = compared(&[("entities", "job:build", "modified")]);
    let actions = |before: &serde_json::Value, after: &serde_json::Value| version_only(ACTIONS, &job, before, after);
    let before = document("v4", "node:20.1.0");
    assert!(actions(&before, &document("v5", "node:20.2.0")));
    assert!(actions(
        &before,
        &document("11bd71901bbe5b1630ceea73d27597364c9af683", "node:20.1.0")
    ));
    let digest = |hash: &str| format!("node@sha256:{}", hash.repeat(64));
    assert!(actions(&document("v4", &digest("a")), &document("v4", &digest("b"))));
    // Another ref or image, or anything outside the version attributes, is a real change.
    assert!(!actions(&before, &document("main", "node:20.1.0")));
    assert!(!actions(&before, &document("v4", "python:3.12.1")));
    let mut renamed = document("v5", "node:20.1.0");
    renamed["extraction"]["entities"][0]["label"] = json!("compile");
    assert!(!actions(&before, &renamed));
    let added = compared(&[("entities", "job:test", "added")]);
    assert!(!version_only(ACTIONS, &added, &before, &before));
    assert!(!version_only(ACTIONS, &compared(&[]), &before, &before));
    // Ruby's patchlevel and Go's toolchain are versions too, in a version attribute; a name next to a version is not.
    let root = |data: serde_json::Value| json!({"extraction": {"entities": [{"id": "root", "kind": "project", "data": data}]}});
    let project = compared(&[("entities", "root", "modified")]);
    let versions = |before: serde_json::Value, after: serde_json::Value| {
        version_only(&["ruby", "toolchain", "version", "name"], &project, &root(before), &root(after))
    };
    assert!(versions(json!({"ruby": "3.4.4p34"}), json!({"ruby": "3.4.13p195"})));
    assert!(versions(json!({"toolchain": "go1.24.2"}), json!({"toolchain": "go1.25.0"})));
    assert!(versions(json!({"toolchain": "go1.24rc1"}), json!({"toolchain": "go1.24beta2"})));
    // PEP 440's pre-, post- and development releases, epochs and local versions; SemVer's pre-releases and builds.
    for (before, after) in [
        ("0.65b0", "0.66b1"),
        ("1.0a1", "1.0rc2"),
        ("2.0.post1", "2.0.post3"),
        ("3.1.dev2", "3.1.0.dev5"),
        ("1!2.0", "1!2.1"),
        ("2.3.1+cu121", "2.4.0+cpu"),
        ("1.0.0-beta.1", "1.0.0+build.5"),
        ("1.0.0-beta1.1", "1.0.0-beta1.2"),
        ("2.0-post1", "2.0-dev3"),
    ] {
        assert!(
            versions(json!({"version": before}), json!({"version": after})),
            "{before} -> {after}"
        );
    }
    // A word that only starts like a pre-release is no version.
    assert!(!versions(json!({"name": "3.4cache"}), json!({"name": "3.4clean"})));
    assert!(!versions(json!({"name": "argo1.2"}), json!({"name": "algo1.2"})));
}

#[test]
fn a_pep_440_suffix_that_appears_or_disappears_only_moves_versions() {
    use super::versions::version_only;
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("../../../schemas/fixtures/pep440-versions.json")).expect("the PEP 440 cases");
    // As python-project extracts a project's own version: it may gain or drop a `.dev` suffix with nothing else moving.
    let root = |version: &str| {
        json!({"extraction": {"entities": [{"id": "project:click", "kind": "project", "label": "click",
                                            "data": {"name": "click", "version": version}}]}})
    };
    let project = compared(&[("entities", "project:click", "modified")]);
    let versions = |before: &str, after: &str| version_only(&["version"], &project, &root(before), &root(after));
    let order: Vec<&str> = cases["order"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(serde_json::Value::as_str)
        .collect();
    let changes = cases["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| (case["before"].as_str().unwrap(), case["after"].as_str().unwrap()));
    for (before, after) in order.windows(2).map(|pair| (pair[0], pair[1])).chain(changes) {
        assert!(versions(before, after), "{before} -> {after}");
    }
    // A word that only starts like a suffix is no version's: `devops` and `postops` aren't `.dev` and `.post` with `ops`.
    assert!(!versions("1.0.devops", "1.0.postops"));
    assert!(!versions("1.0aloha", "1.0bloha"));
}

#[test]
fn a_bump_that_unifies_or_splits_an_actions_refs_only_moves_versions() {
    use super::versions::version_only;
    // As github-actions-jobs tallies a job's steps: one entry per action and ref, in order of first use.
    let document = |actions: &[(&str, &str, u64)]| {
        let actions: Vec<_> = actions
            .iter()
            .map(|(action, reference, count)| json!({"action": action, "count": count, "ref": reference}))
            .collect();
        json!({"extraction": {"entities": [
            {"id": "job:build", "kind": "job", "label": "build", "data": {"steps": {"actions": actions, "run": 2, "total": 5}}},
        ], "relationships": []}})
    };
    let job = compared(&[("entities", "job:build", "modified")]);
    let actions = |before: &serde_json::Value, after: &serde_json::Value| version_only(ACTIONS, &job, before, after);
    let mixed = document(&[
        ("actions/cache", "v5", 1),
        ("actions/checkout", "v4", 1),
        ("actions/cache", "v6", 1),
    ]);
    let unified = document(&[("actions/cache", "v6", 2), ("actions/checkout", "v4", 1)]);
    assert!(actions(&mixed, &unified));
    assert!(actions(&unified, &mixed));
    let pinned = document(&[
        ("actions/cache", "0057852bfaa89a56745cba8c7296529d2fc39830", 1),
        ("actions/checkout", "v5", 1),
        ("actions/cache", "v6", 1),
    ]);
    assert!(actions(&unified, &pinned));
    // A use added or dropped, another action, or the actions in another order is a real change.
    assert!(!actions(
        &mixed,
        &document(&[("actions/cache", "v6", 3), ("actions/checkout", "v4", 1)])
    ));
    assert!(!actions(
        &mixed,
        &document(&[("actions/cache", "v6", 1), ("actions/checkout", "v4", 1)])
    ));
    assert!(!actions(
        &mixed,
        &document(&[
            ("actions/cache", "v6", 1),
            ("actions/checkout", "v4", 1),
            ("actions/upload-artifact", "v4", 1)
        ])
    ));
    assert!(!actions(
        &mixed,
        &document(&[("actions/checkout", "v4", 1), ("actions/cache", "v6", 2)])
    ));
    // Moving an action's entries without moving its refs is a real change, even beside a bump of another action.
    let reordered = |checkout: &str| {
        document(&[
            ("actions/cache", "v5", 1),
            ("actions/cache", "v6", 1),
            ("actions/checkout", checkout, 1),
        ])
    };
    assert!(!actions(&mixed, &reordered("v4")));
    assert!(!actions(&mixed, &reordered("v5")));
    // Only entries with a version of their own regroup: a matrix's values that count something don't.
    let matrix = |workers: serde_json::Value| {
        json!({"extraction": {"entities": [
            {"id": "job:build", "kind": "job", "label": "build",
             "data": {"matrix": {"dimensions": {"os": "${{ inputs.os }}", "workers": workers}}}},
        ], "relationships": []}})
    };
    assert!(!actions(
        &matrix(json!([{"count": 1}, {"count": 2}])),
        &matrix(json!([{"count": 3}]))
    ));
}

/// A Node workspace's dependency graph, as workspace-dependencies extracts it: the workspace `web` (at
/// `version`) declares `a`, which pulls in `b` at `transitive`, and `b` pulls in each of `extra`.
fn graph(version: &str, transitive: &str, extra: &[&str]) -> serde_json::Value {
    let mut entities = vec![
        json!({"id": "workspace:web", "kind": "package", "label": "web",
               "data": {"workspaceMember": true, "path": ".", "version": version}}),
        json!({"id": "package:a", "kind": "external-package", "label": "a", "data": {"version": "1.0.0"}}),
        json!({"id": "package:b", "kind": "external-package", "label": "b", "data": {"version": transitive}}),
    ];
    let mut relationships = vec![
        json!({"id": "dependency:[\"web\",\"dependencies\",\"a\"]", "kind": "dependencies", "from": "workspace:web",
               "to": "package:a", "label": "^1.0.0", "data": {"type": "dependencies", "version": "^1.0.0", "resolved": "1.0.0"}}),
        json!({"id": "dependency:[\"package:a\",\"dependencies\",\"b\"]", "kind": "dependencies", "from": "package:a",
               "to": "package:b", "label": format!("^{transitive}"), "data": {"type": "dependencies", "version": format!("^{transitive}")},
               "evidence": [{"kind": "file", "source": "package-lock.json"}]}),
    ];
    for name in extra {
        entities.push(json!({"id": format!("package:{name}"), "kind": "external-package", "label": name, "data": {"version": "0.1.0"}}));
        relationships.push(json!({"id": format!("dependency:[\"package:b\",\"dependencies\",\"{name}\"]"), "kind": "dependencies",
            "from": "package:b", "to": format!("package:{name}"), "label": "^0.1.0", "data": {"type": "dependencies", "version": "^0.1.0"}}));
    }
    json!({"extraction": {"entities": entities, "relationships": relationships}})
}

#[test]
fn lockfile_only_transitive_churn_only_moves_versions() {
    use super::versions::version_only;
    let dependencies = |changes: &[(&str, &str, &str)], before: &serde_json::Value, after: &serde_json::Value| {
        version_only(DEPENDENCIES, &compared(changes), before, after)
    };
    let b_edge = "dependency:[\"package:a\",\"dependencies\",\"b\"]";
    let c_edge = "dependency:[\"package:b\",\"dependencies\",\"c\"]";
    let before = graph("1.0.0", "2.0.0", &[]);
    // A Renovate bump that only rewrote the lockfile: a transitive package moved, pulling in another.
    let churned = graph("1.0.0", "2.1.0", &["c"]);
    let churn = [
        ("entities", "package:b", "modified"),
        ("entities", "package:c", "added"),
        ("relationships", b_edge, "modified"),
        ("relationships", c_edge, "added"),
    ];
    assert!(dependencies(&churn, &before, &churned));
    // And the reverse: the transitive package dropped.
    let reverse = [
        ("entities", "package:b", "modified"),
        ("entities", "package:c", "removed"),
        ("relationships", b_edge, "modified"),
        ("relationships", c_edge, "removed"),
    ];
    assert!(dependencies(&reverse, &churned, &before));
    // A workspace's own version moving is a bump too.
    assert!(dependencies(
        &[("entities", "workspace:web", "modified")],
        &before,
        &graph("1.1.0", "2.0.0", &[])
    ));

    // A direct dependency added, or a workspace added or changed otherwise, is a real change.
    let mut declared = graph("1.0.0", "2.0.0", &[]);
    declared["extraction"]["relationships"].as_array_mut().unwrap().push(json!({
        "id": "dependency:[\"web\",\"dependencies\",\"d\"]", "kind": "dependencies", "from": "workspace:web", "to": "package:d",
        "label": "^1.0.0", "data": {"type": "dependencies", "version": "^1.0.0"}}));
    declared["extraction"]["entities"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "package:d", "kind": "external-package", "label": "d", "data": {"version": "1.0.0"}}));
    let direct = [
        ("entities", "package:d", "added"),
        ("relationships", "dependency:[\"web\",\"dependencies\",\"d\"]", "added"),
    ];
    assert!(!dependencies(&direct, &before, &declared));
    assert!(!dependencies(&[("entities", "workspace:web", "removed")], &before, &before));
    let mut moved = before.clone();
    moved["extraction"]["entities"][0]["data"]["path"] = json!("apps/web");
    assert!(!dependencies(&[("entities", "workspace:web", "modified")], &before, &moved));
    // So is a package that changed in anything but its version, even a transitive one.
    let mut sourced = before.clone();
    sourced["extraction"]["entities"][2]["data"]["source"] = json!("git+https://example.invalid/b.git");
    assert!(!dependencies(&[("entities", "package:b", "modified")], &before, &sourced));
    // A package's integrity changes with its version, but the same version with other contents is a real change.
    let integrity = |graph: &serde_json::Value, fingerprint: &str| {
        let mut graph = graph.clone();
        graph["extraction"]["entities"][2]["data"]["integrity"] = json!({"algorithm": "sha512", "fingerprint": fingerprint});
        graph
    };
    let bumped = [("entities", "package:b", "modified"), ("relationships", b_edge, "modified")];
    assert!(dependencies(
        &bumped,
        &integrity(&before, "aaaa"),
        &integrity(&graph("1.0.0", "2.1.0", &[]), "bbbb")
    ));
    assert!(!dependencies(
        &[("entities", "package:b", "modified")],
        &integrity(&before, "aaaa"),
        &integrity(&before, "bbbb")
    ));
    // An integrity with more than the fingerprint's two fields is the projection's own data.
    let checked = |graph: &serde_json::Value, verified: bool| {
        let mut graph = graph.clone();
        graph["extraction"]["entities"][2]["data"]["integrity"] =
            json!({"algorithm": "sha512", "fingerprint": "aaaa", "verified": verified});
        graph
    };
    assert!(!dependencies(
        &bumped,
        &checked(&before, true),
        &checked(&graph("1.0.0", "2.1.0", &[]), false)
    ));
    // Another projection's `integrity` is its own data, even beside a version that moved.
    let verified = |graph: &serde_json::Value, outcome: &str| {
        let mut graph = graph.clone();
        graph["extraction"]["entities"][2]["data"]["integrity"] = json!(outcome);
        graph
    };
    assert!(!dependencies(
        &bumped,
        &verified(&before, "verified"),
        &verified(&graph("1.0.0", "2.1.0", &[]), "failed")
    ));
    // Only dependency graphs, with roots, add and drop transitive packages as churn.
    let mut rootless = churned.clone();
    rootless["extraction"]["entities"][0]["data"]["workspaceMember"] = json!(false);
    assert!(!dependencies(&churn, &before, &rootless));
}

#[test]
fn a_requirement_that_gains_or_loses_a_bound_only_moves_versions() {
    use super::versions::version_only;
    // As bundler-dependencies extracts a gem's requirement on another: the requirement in `version`, and again as the
    // label it's drawn with.
    let requirement = |constraint: &str| {
        json!({"extraction": {"entities": [
            {"id": "project-root", "kind": "project", "label": "Gemfile", "data": {}},
        ], "relationships": [
            {"id": "depends-on:package%3Awidget-rails:package%3Awidget", "kind": "depends-on", "from": "package:widget-rails",
             "to": "package:widget", "label": constraint, "data": {"version": constraint}},
        ]}})
    };
    let edge = compared(&[("relationships", "depends-on:package%3Awidget-rails:package%3Awidget", "modified")]);
    let versions = |before: &str, after: &str| version_only(DEPENDENCIES, &edge, &requirement(before), &requirement(after));
    assert!(versions("~> 0.1", "~> 0.1, >= 0.1.14"));
    assert!(versions("~> 0.1, >= 0.1.14", "~> 0.2"));
    // As other ecosystems write their ranges: npm's, Cargo's, Python's, Swift's and NuGet's.
    assert!(versions("^1.2.0", ">=1.2.0 <3.0.0 || ^4.0.0"));
    assert!(versions(">=1.0, <2.0", "~=1.4"));
    assert!(versions("==1.2.*", "1.0.0..<2.0.0"));
    assert!(versions("[1.0,2.0)", "1.0.0"));
    // An integer bound is a version too, gained or dropped, and so is a bare integer.
    assert!(versions(">= 1.6", ">= 1.6, < 2"));
    assert!(versions(">= 1.6, < 2", ">= 1.6"));
    assert!(versions("^1", "^2"));
    assert!(versions("1", "2"));
    // A bare integer's pre-, post- and development release (PEP 440) too.
    assert!(versions(">=1.0", ">=1.0,<2a0"));
    assert!(versions(">=1.0,<2rc1", ">=1.0,<2dev0"));
    assert!(versions("==1.0", "==1.0,!=2+cpu"));
    assert!(versions("==1.0", "==1.0,!=2+ubuntu-1_x"));
    assert!(versions("==1.0", "==1.0,!=2.0+ubuntu_1"));
    // As is npm's wildcard component, but not an `x` anywhere else.
    assert!(versions(">=1.2.0", ">=1.2.0 <2.x"));
    assert!(versions("1.2.X", "1.3.x"));
    assert!(!versions("^1.0", "x^1.0"));
    // A requirement that names something other than versions, or no version at all, is a real change.
    assert!(!versions("~> 0.1", "*"));
    assert!(!versions(">= 0.1.14", "workspace:>= 0.1.14"));
    assert!(!versions("~> 0.1", "~> 0.1, path: ../widget"));
}

#[test]
fn a_requirement_declared_for_the_first_time_only_gains_a_bound() {
    use super::versions::version_only;
    // As bundler-dependencies extracts i18n-tasks 1.1.2 to 1.2.1 (mastodon #41665): its lockfile entry's `prism`
    // became `prism (>= 0.28)`, so the dependency gained a `version` and a label where it had neither.
    let requirement = |data: serde_json::Value, label: Option<&str>| {
        let mut edge = json!({"id": "depends-on:package%3Ai18n-tasks:package%3Aprism", "kind": "depends-on",
                              "from": "package:i18n-tasks", "to": "package:prism", "data": data});
        if let Some(label) = label {
            edge["label"] = json!(label);
        }
        json!({"extraction": {"entities": [
            {"id": "project-root", "kind": "project", "label": "Gemfile", "data": {}},
        ], "relationships": [edge]}})
    };
    let edge = compared(&[("relationships", "depends-on:package%3Ai18n-tasks:package%3Aprism", "modified")]);
    let versions = |before: &serde_json::Value, after: &serde_json::Value| version_only(DEPENDENCIES, &edge, before, after);
    let unbounded = requirement(json!({}), None);
    let bounded = requirement(json!({"version": ">= 0.28"}), Some(">= 0.28"));
    assert!(versions(&unbounded, &bounded));
    assert!(versions(&bounded, &unbounded));
    // A requirement that names something other than versions, or a label of its own, is still a real change.
    assert!(!versions(&unbounded, &requirement(json!({"version": "path: ../prism"}), None)));
    assert!(!versions(&unbounded, &requirement(json!({"version": ">= 0.28"}), Some("prism"))));
    // Outside a dependency graph, a version where there was none is a change.
    let rootless = |mut document: serde_json::Value| {
        document["extraction"]["entities"] = json!([]);
        document
    };
    assert!(!versions(&rootless(unbounded), &rootless(bounded)));
}

#[test]
fn a_direct_dependencys_major_upgrade_is_a_real_change() {
    use super::versions::version_only;
    // As nuget-dependencies extracts TMDbLib 3.0.0 to 4.0.0 (jellyfin #18566): a framework declares TMDbLib, which
    // needed Newtonsoft.Json until its new major version.
    let nuget = |tmdblib: &str, newtonsoft: &str, edge: bool| {
        let mut relationships = vec![
            json!({"id": "direct:net9.0:tmdblib", "kind": "direct-dependency", "from": "framework:net9.0", "to": "package:tmdblib",
                   "data": {"version": tmdblib}}),
            json!({"id": "resolved:net9.0:newtonsoft.json", "kind": "resolved", "from": "framework:net9.0",
                   "to": "package:newtonsoft.json", "data": {}}),
        ];
        if edge {
            relationships.push(
                json!({"id": "depends-on:tmdblib:newtonsoft.json", "kind": "depends-on", "from": "package:tmdblib",
                                      "to": "package:newtonsoft.json", "data": {"version": ">= 12.0.0"}}),
            );
        }
        json!({"extraction": {"entities": [
            {"id": "framework:net9.0", "kind": "target-framework", "label": "net9.0", "data": {}},
            {"id": "package:tmdblib", "kind": "package", "label": "TMDbLib", "data": {"version": tmdblib}},
            {"id": "package:newtonsoft.json", "kind": "package", "label": "Newtonsoft.Json", "data": {"version": newtonsoft}},
        ], "relationships": relationships}})
    };
    let upgrade = compared(&[
        ("entities", "package:tmdblib", "modified"),
        ("relationships", "direct:net9.0:tmdblib", "modified"),
        ("relationships", "depends-on:tmdblib:newtonsoft.json", "removed"),
    ]);
    let versions = |changes: &serde_json::Value, before: &serde_json::Value, after: &serde_json::Value| {
        version_only(DEPENDENCIES, changes, before, after)
    };
    assert!(!versions(
        &upgrade,
        &nuget("3.0.0", "13.0.1", true),
        &nuget("4.0.0", "13.0.1", false)
    ));
    // A patch or minor bump stays version-only, though its lockfile drops a transitive edge.
    assert!(versions(
        &upgrade,
        &nuget("3.0.0", "13.0.1", true),
        &nuget("3.1.0", "13.0.1", false)
    ));
    // Below 1.0, a minor bump is a major one; a patch isn't.
    assert!(!versions(
        &upgrade,
        &nuget("0.3.1", "13.0.1", true),
        &nuget("0.4.0", "13.0.1", false)
    ));
    assert!(versions(
        &upgrade,
        &nuget("0.3.1", "13.0.1", true),
        &nuget("0.3.2", "13.0.1", false)
    ));
    // A transitive package's major upgrade is lockfile churn.
    let transitive = compared(&[("entities", "package:newtonsoft.json", "modified")]);
    assert!(versions(
        &transitive,
        &nuget("3.0.0", "12.0.3", true),
        &nuget("3.0.0", "13.0.1", true)
    ));
    // A commit has no major version, so moving from one to another is still a bump.
    let pinned = |commit: &str| nuget(commit, "13.0.1", true);
    let declared = compared(&[("entities", "package:tmdblib", "modified")]);
    assert!(versions(&declared, &pinned(&"1".repeat(40)), &pinned(&"2".repeat(40))));

    // Go's `// indirect` requirement, though drawn from the module that lists it, is transitive.
    let go = |version: &str| {
        json!({"extraction": {"entities": [
            {"id": "module:app", "kind": "module", "label": "app", "data": {"workspaceMember": true}},
            {"id": "module:golang.org/x/sys", "kind": "module", "label": "golang.org/x/sys", "data": {"version": version}},
        ], "relationships": [
            {"id": "require:app:sys", "kind": "requires", "from": "module:app", "to": "module:golang.org/x/sys",
             "data": {"version": version, "indirect": true}},
        ]}})
    };
    let sys = compared(&[
        ("entities", "module:golang.org/x/sys", "modified"),
        ("relationships", "require:app:sys", "modified"),
    ]);
    assert!(versions(&sys, &go("v0.31.0"), &go("v0.32.0")));
    // A package a Swift manifest declares that no target uses is direct, unless marked transitive.
    let swift = |requirement: &str, version: &str, transitive: bool| {
        json!({"extraction": {"entities": [
            {"id": "target:App", "kind": "target", "label": "App", "data": {}},
            {"id": "unused", "kind": "external-package", "label": "unused",
             "data": {"requirement": requirement, "version": version, "transitive": transitive}},
        ], "relationships": []}})
    };
    let unused = compared(&[("entities", "unused", "modified")]);
    let swift_versions =
        |before: &serde_json::Value, after: &serde_json::Value| version_only(&["version", "requirement"], &unused, before, after);
    assert!(!swift_versions(
        &swift("1.0.0..<2.0.0", "1.4.0", false),
        &swift("2.0.0..<3.0.0", "2.0.0", false)
    ));
    assert!(swift_versions(
        &swift("1.0.0..<2.0.0", "1.4.0", true),
        &swift("2.0.0..<3.0.0", "2.0.0", true)
    ));
    // Xcode's per-project pins: one project's direct pin moving to another major counts.
    let xcode = |app: &str| {
        json!({"extraction": {"entities": [
            {"id": "project:App", "kind": "project", "label": "App", "data": {}},
            {"id": "package:kit", "kind": "external-package", "label": "kit",
             "data": {"requirement": "1.0.0..<3.0.0", "resolved": {"App": app, "Widget": "1.0.0"}}},
        ], "relationships": [
            {"id": "uses:App:kit", "kind": "uses", "from": "project:App", "to": "package:kit", "data": {}},
        ]}})
    };
    let kit = compared(&[("entities", "package:kit", "modified")]);
    let pins =
        |before: &serde_json::Value, after: &serde_json::Value| version_only(&["version", "requirement", "resolved"], &kit, before, after);
    assert!(!pins(&xcode("1.2.0"), &xcode("2.0.0")));
    assert!(pins(&xcode("1.2.0"), &xcode("1.3.0")));
}

#[test]
fn a_public_api_constant_that_only_moves_a_version_is_version_only() {
    use super::versions::version_only;
    // As go-public-api extracts a constant: its signature restates its value, which `value` holds exactly.
    let constant = |value: &str, shown: &str| {
        json!({"extraction": {"entities": [
            {"id": "go:dagger.io/dagger/engineconn.CLIVersion", "kind": "constant", "label": "CLIVersion",
             "data": {"signature": format!("const CLIVersion untyped string = {shown}"),
                      "contract": {"kind": "constant", "facts": {"type": "untyped string", "value": value}}}},
        ], "relationships": []}})
    };
    let exact = |value: &str| constant(value, value);
    let change = compared(&[("entities", "go:dagger.io/dagger/engineconn.CLIVersion", "modified")]);
    let versions = |before: &serde_json::Value, after: &serde_json::Value| version_only(&["value"], &change, before, after);
    assert!(versions(&exact("\"v0.19.3\""), &exact("\"v0.19.4\"")));
    // An image reference's tag and digest, which Go shows shortened in the signature once it's long.
    let image = |tag: &str, digest: char| format!("\"registry.dagger.io/engine:{tag}@sha256:{}\"", digest.to_string().repeat(64));
    let shortened = |value: &str| format!("{}...", value.chars().take(69).collect::<String>());
    let (old, new) = (image("v0.19.3", 'a'), image("v0.19.4", 'b'));
    assert!(versions(&constant(&old, &shortened(&old)), &constant(&new, &shortened(&new))));
    // Any other value is a real change, and so is anything else about the constant.
    assert!(!versions(&exact("3"), &exact("5")));
    assert!(!versions(&exact("\"stable\""), &exact("\"beta\"")));
    // As typescript-public-api extracts one: its literal type restates its value too.
    let typescript = |value: &str| {
        json!({"extraction": {"entities": [
            {"id": "go:dagger.io/dagger/engineconn.CLIVersion", "kind": "variable", "label": "VERSION",
             "data": {"signature": format!("VERSION: {value}"),
                      "contract": {"term": "variable", "type": {"text": value}, "value": value}}},
        ], "relationships": []}})
    };
    assert!(versions(&typescript("\"1.2.3\""), &typescript("\"1.2.4\"")));
    assert!(!versions(&typescript("\"fast\""), &typescript("\"slow\"")));
    let mut retyped = exact("\"v0.19.4\"");
    retyped["extraction"]["entities"][0]["data"]["contract"]["facts"]["type"] = json!("string");
    assert!(!versions(&exact("\"v0.19.3\""), &retyped));
}

#[test]
fn a_python_release_that_only_moves_its_version_is_version_only_and_never_bookmarked() {
    use super::versions::{attributes, version_only};
    // The definition explore proposes for python-public-api, and its `__version__` as the extractor writes it.
    let catalog = projections_extractor_catalog::catalog();
    let definition = &catalog["extractors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|extractor| extractor["id"] == "python-public-api")
        .unwrap()["template"];
    let release = |value: &str| {
        json!({"extraction": {"entities": [
            {"id": "python:httpx:__version__", "kind": "variable", "label": "__version__",
             "data": {"signature": format!("__version__ = {value}"),
                      "contract": {"declaration": "variable", "term": "variable", "visibility": "public", "value": value}}},
        ], "relationships": []}})
    };
    let change = compared(&[("entities", "python:httpx:__version__", "modified")]);
    let versions = |before: &str, after: &str| version_only(&attributes(definition), &change, &release(before), &release(after));
    assert!(versions("'1.0.0'", "'1.1.0'"));
    assert!(!versions("'httpx'", "'httpx2'"));
    // So adopt bookmarks nothing for it.
    let bump = Change {
        before: "a0".into(),
        after: "a1".into(),
        title: "Release 1.1.0".into(),
        number: Some(3871),
        kind: "merge",
        date: String::new(),
        author: None,
        bot: false,
    };
    let cell = json!({"projection": "python-public-api", "before": "a0", "after": "a1", "status": "changed", "changes": 1,
        "versionOnly": versions("'1.0.0'", "'1.1.0'")});
    let found = crate::onboard::bookmarks::highlights("python-public-api", &[bump], &[cell], 3, &mut crate::onboard::bookmarks::unmeasured);
    assert!(found.found.is_empty());
}

#[test]
fn a_dependency_a_manifest_declares_is_never_churn_though_nothing_uses_it() {
    use super::versions::version_only;
    // A Swift package's graph: a target, and a package Package.resolved pins that no manifest declares.
    let package = |id: &str, data: serde_json::Value| json!({"id": id, "kind": "external-package", "label": id, "data": data});
    let swift = |packages: &[serde_json::Value]| {
        let mut entities = vec![json!({"id": "target:App", "kind": "target", "label": "App", "data": {}})];
        entities.extend_from_slice(packages);
        json!({"extraction": {"entities": entities, "relationships": []}})
    };
    let before = swift(&[]);
    let pinned = package("pin", json!({"version": "1.0.0", "transitive": true}));
    let added = compared(&[("entities", "pin", "added")]);
    assert!(version_only(DEPENDENCIES, &added, &before, &swift(&[pinned])));
    // A dependency the manifest declares, though no target uses it yet, is no lockfile churn.
    let unused = package("unused", json!({"requirement": "1.0.0..<2.0.0", "version": "1.0.0"}));
    let declared = compared(&[("entities", "unused", "added")]);
    assert!(!version_only(
        DEPENDENCIES,
        &declared,
        &before,
        &swift(std::slice::from_ref(&unused))
    ));
    let removed = compared(&[("entities", "unused", "removed")]);
    assert!(!version_only(DEPENDENCIES, &removed, &swift(&[unused]), &before));
}

#[test]
fn only_projections_that_name_their_version_attributes_are_version_only() {
    use super::versions::{attributes, version_only};
    let declared = json!({"renderer": "dependencies", "presentation": {"versionAttributes": ["version", "resolved"]}});
    assert_eq!(attributes(&declared), ["version", "resolved"]);
    // A custom projection whose items carry versions (each release's, say) shows them: without the field, even a change
    // to nothing but a version is a change, whatever its renderer.
    for definition in [
        json!({"renderer": "graph"}),
        json!({"renderer": "dependencies"}),
        json!({"renderer": "graph", "presentation": {}}),
    ] {
        assert!(attributes(&definition).is_empty(), "{definition}");
    }
    let bumped = graph("1.0.0", "2.1.0", &[]);
    let bump = compared(&[("entities", "package:b", "modified")]);
    assert!(!version_only(&[], &bump, &graph("1.0.0", "2.0.0", &[]), &bumped));
    assert!(version_only(&["version"], &bump, &graph("1.0.0", "2.0.0", &[]), &bumped));
}

#[test]
fn kept_results_are_keyed_by_each_version_attribute_name() {
    use super::reuse::keyed;
    let with = |attributes: serde_json::Value| keyed("d", &json!({"presentation": {"versionAttributes": attributes}}));
    assert_ne!(with(json!(["version,resolved"])), with(json!(["version", "resolved"])));
    assert_ne!(with(json!(["version"])), with(json!(["version", "resolved"])));
    assert_eq!(keyed("d", &json!({"renderer": "graph"})), "d");
}

#[test]
fn a_projection_that_changed_only_versions_is_quiet() {
    let cell = |status: &str, versions: bool| json!({"projection": "ci", "status": status, "versionOnly": versions});
    let cells: Vec<_> = (0..5)
        .map(|index| cell(if index < 2 { "changed" } else { "unchanged" }, index < 2))
        .collect();
    let tally = super::signal::tally("ci", &cells, None);
    assert_eq!((tally.changed, tally.versions, tally.judged), (0, 2, 5));
    assert_eq!(tally.signal, super::signal::Signal::Quiet);
    assert!(
        super::signal::note(&tally)
            .unwrap()
            .contains("only versions changed on these 5 changes (a dependency or action bump on 2 of them)")
    );
    let rows = [json!({"projection": "ci", "status": "ready"})];
    let ranked = super::signal::ranked(&rows, &cells.iter().collect::<Vec<_>>(), None);
    let advice = super::signal::advice(&ranked);
    assert!(
        advice.contains("Only versions changed (dependency or action bumps): ci."),
        "{advice}"
    );
    assert!(!advice.contains("Worth a look"), "{advice}");
}

#[test]
fn bot_changes_count_a_quarter_in_a_ranking() {
    use super::signal::{Signal, tally};
    // `human` and `bot` changes, the first `human_changed` and `bot_changed` of each changed.
    let cells = |human: usize, human_changed: usize, bot: usize, bot_changed: usize| -> Vec<serde_json::Value> {
        let cell =
            |changed: bool, bot: bool| json!({"projection": "deps", "status": if changed { "changed" } else { "unchanged" }, "bot": bot});
        (0..human)
            .map(|index| cell(index < human_changed, false))
            .chain((0..bot).map(|index| cell(index < bot_changed, true)))
            .collect()
    };
    // Changing on every one of 7 bot bumps and 1 of 13 other changes: 8 of 20 would be steady; it's rare on the
    // changes people made.
    let busy = tally("deps", &cells(13, 1, 7, 7), None);
    assert_eq!((busy.changed, busy.bots, busy.judged, busy.bots_judged), (8, 7, 20, 7));
    assert_eq!(busy.signal, Signal::Rare);
    // Changing on every change people made, and no bot bump: 13 of 20 would be steady; it's noisy.
    assert_eq!(tally("deps", &cells(13, 13, 7, 0), None).signal, Signal::Noisy);
    // Changing only on bot changes is quiet, once enough other changes were judged, and says so.
    let botted = tally("deps", &cells(13, 0, 7, 7), None);
    assert_eq!(botted.signal, Signal::Quiet);
    assert!(
        super::signal::note(&botted)
            .unwrap()
            .contains("changed only on bot updates (7 of them), never on the 13 other changes"),
        "{:?}",
        super::signal::note(&botted)
    );
    let rows = [json!({"projection": "deps", "status": "ready"})];
    let swept = cells(13, 0, 7, 7);
    let advice = super::signal::advice(&super::signal::ranked(&rows, &swept.iter().collect::<Vec<_>>(), None));
    assert!(advice.contains("Changed only on bot updates: deps."), "{advice}");
    assert!(!advice.contains("Worth a look"), "{advice}");
    // A sweep of mostly bot changes still judges by them, at their weight.
    assert_eq!(tally("deps", &cells(2, 0, 18, 3), None).signal, Signal::Rare);
    // Within a signal, more weighted changes rank first: changes people made outweigh bot changes.
    let rows = [
        json!({"projection": "bots", "status": "ready"}),
        json!({"projection": "people", "status": "ready"}),
    ];
    let mut swept: Vec<serde_json::Value> = cells(16, 1, 4, 3);
    swept.extend(cells(16, 2, 4, 0).into_iter().map(|mut cell| {
        cell["projection"] = json!("people");
        cell
    }));
    for cell in swept.iter_mut().take(20) {
        cell["projection"] = json!("bots");
    }
    let ranked = super::signal::ranked(&rows, &swept.iter().collect::<Vec<_>>(), None);
    let order: Vec<_> = ranked.iter().map(|(row, _)| row["projection"].as_str().unwrap()).collect();
    assert_eq!(order, ["people", "bots"]);
}

#[test]
fn a_sweep_says_how_many_changes_bots_made() {
    assert_eq!(super::bots::note(0, 20), None);
    assert_eq!(
        super::bots::note(7, 20).unwrap(),
        "7 of 20 changes were bot updates (Renovate, Dependabot, release bots), which count a quarter as much as other changes when ranking"
    );
    assert!(super::bots::note(1, 20).unwrap().starts_with("1 of 20 changes was a bot update "));
}

#[test]
fn since_takes_a_date_or_a_duration_back_from_now() {
    assert_eq!(since("2026-11-01").unwrap(), "2026-11-01");
    assert_eq!(since("2026-11-01T12:00:00Z").unwrap(), "2026-11-01T12:00:00Z");
    assert_eq!(since("30d").unwrap(), "30.days.ago");
    assert_eq!(since("2 weeks").unwrap(), "2.weeks.ago");
    assert_eq!(since("3m").unwrap(), "3.months.ago");
    assert_eq!(since("6H").unwrap(), "6.hours.ago");
    let error = since("last tuesday").unwrap_err().to_string();
    assert!(error.contains("a date (2026-11-01) or a duration"), "{error}");
}

#[test]
fn a_window_is_swept_at_evenly_spaced_changes_newest_and_oldest_included() {
    let changes = |count: usize| -> Vec<Change> {
        (0..count)
            .map(|index| Change {
                before: format!("{}", index + 1),
                after: format!("{index}"),
                title: String::new(),
                number: None,
                kind: "merge",
                date: String::new(),
                author: None,
                bot: false,
            })
            .collect()
    };
    let picked = |count, last| {
        spread(changes(count), last)
            .into_iter()
            .map(|change| change.after)
            .collect::<Vec<_>>()
    };
    assert_eq!(picked(1000, 5), ["0", "250", "500", "749", "999"]);
    assert_eq!(picked(3, 20), ["0", "1", "2"]);
    assert_eq!(picked(10, 1), ["0"]);
    assert_eq!(picked(101, 100).len(), 100);
}

/// The range of a sweep of the last `last` changes.
#[cfg(unix)]
fn range(last: usize) -> super::Range {
    super::Range {
        last,
        ..Default::default()
    }
}

#[cfg(unix)]
#[test]
fn recording_a_sweep_keeps_the_cache_private() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let base = home.path().join("projections");
    super::range::record_at(&base.join("sweeps").join("repository.json"), &range(20)).unwrap();
    for directory in [&base, &base.join("sweeps")] {
        let mode = std::fs::metadata(directory).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "{}", directory.display());
    }
    // The helpers that unpack later accept the base the record created.
    crate::cache::private_directory(&base).unwrap();
}

#[cfg(unix)]
#[test]
fn a_record_an_older_version_left_writable_by_the_group_says_how_to_fix_it() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let sweeps = home.path().join("projections").join("sweeps");
    let record = sweeps.join("repository.json");
    super::range::record_at(&record, &range(20)).unwrap();
    // As a sweep under umask 002 left it before records were private.
    std::fs::set_permissions(&sweeps, std::fs::Permissions::from_mode(0o775)).unwrap();
    let error = format!("{:#}", super::range::record_at(&record, &range(50)).unwrap_err());
    assert!(error.contains("Cannot record this sweep's range for `adopt`"), "{error}");
    assert!(error.contains(&format!("chmod go-w {}", sweeps.display())), "{error}");
    std::fs::set_permissions(&sweeps, std::fs::Permissions::from_mode(0o755)).unwrap();
    super::range::record_at(&record, &range(50)).unwrap();
    assert_eq!(super::range::recorded_at(&record), super::range::Ranges(vec![range(50)]));
}

#[test]
fn each_projection_keeps_the_range_it_was_last_swept_across() {
    use super::range::Ranges;
    let range = |last: usize| super::Range {
        last,
        ..Default::default()
    };
    let sampled = |last: usize, ids: &[&str]| super::Range {
        last,
        samples: ids.iter().map(|id| ((*id).to_owned(), vec!["a".repeat(40)])).collect(),
        ..Default::default()
    };
    let ids = |ids: &[&str]| ids.iter().map(|id| (*id).to_owned()).collect::<Vec<_>>();
    // A sweep of every candidate over 20 changes, then one of go-public-api alone over 5.
    let ranges = Ranges::default()
        .with(sampled(20, &["go-dependencies", "go-public-api"]))
        .with(sampled(5, &["go-public-api"]));
    assert_eq!(
        ranges,
        Ranges(vec![sampled(5, &["go-public-api"]), sampled(20, &["go-dependencies"])])
    );
    // Each projection is looked for across its own sweep's range.
    assert_eq!(ranges.applying("", &ids(&["go-dependencies"])).map(|range| range.last), Some(20));
    assert_eq!(ranges.applying("", &ids(&["go-public-api"])).map(|range| range.last), Some(5));
    // Several from different sweeps: the newest that swept any of them; none swept, no range.
    assert_eq!(
        ranges
            .applying("", &ids(&["go-dependencies", "go-public-api"]))
            .map(|range| range.last),
        Some(5)
    );
    assert_eq!(ranges.applying("", &ids(&["prisma-schema"])), None);
    // A range that sampled no projection in particular covers every one, and replaces every older range.
    let everything = ranges.clone().with(range(10));
    assert_eq!(everything, Ranges(vec![range(10)]));
    assert_eq!(everything.applying("", &ids(&["prisma-schema"])).map(|range| range.last), Some(10));
    assert_eq!(
        everything
            .with(sampled(3, &["prisma-schema"]))
            .applying("", &ids(&["go-public-api"]))
            .map(|range| range.last),
        Some(10)
    );
    // Each project's ranges are its own: a nested project's sweep of the same ID leaves the root's range alone.
    let nested = super::Range {
        project: "tools".to_owned(),
        ..sampled(1, &["go-dependencies"])
    };
    let both = ranges.clone().with(nested.clone()).with(super::Range {
        project: "tools".to_owned(),
        ..range(2)
    });
    assert_eq!(both.applying("", &ids(&["go-dependencies"])).map(|range| range.last), Some(20));
    assert_eq!(both.applying("tools", &ids(&["go-dependencies"])).map(|range| range.last), Some(2));
    assert_eq!(both.0.len(), 3, "{both:?}");
    // An older version's record, a single range, still reads.
    let older = serde_json::json!({"last": 20, "samples": {}});
    assert_eq!(Ranges::from_json(&older), Ranges(vec![range(20)]));
}

#[test]
fn a_history_without_pull_request_numbers_says_it_looks_rebase_merged() {
    let change = |number: Option<u64>, kind: &'static str| super::Change {
        before: "a".repeat(40),
        after: "b".repeat(40),
        title: "Fix the parser".into(),
        number,
        kind,
        date: "2026-12-01T00:00:00Z".into(),
        author: None,
        bot: false,
    };
    let rebased = vec![change(None, "commit"); 3];
    let note = super::history_note(&rebased).unwrap();
    assert!(
        note.starts_with("None of these 3 commits ends with the pull request that merged it (`(#N)`), so this branch looks rebase-merged"),
        "{note}"
    );
    // Squash merges and merge commits name theirs; one change is too few to tell.
    assert_eq!(super::history_note(&[change(Some(12), "commit"), change(None, "commit")]), None);
    assert_eq!(super::history_note(&[change(None, "merge"), change(None, "merge")]), None);
    assert_eq!(super::history_note(&[change(None, "commit")]), None);
}

#[test]
fn a_merge_is_named_by_what_it_merged_not_its_first_parents_latest_commit() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let git = repository(root);
    git(&["checkout", "-q", "-b", "pull/7156"]);
    git(&["commit", "-q", "--allow-empty", "-m", "Fix the layer switcher"]);
    git(&["checkout", "-q", "main"]);
    // Another change lands on main after the pull request's commit: the newest commit that isn't a merge.
    git(&["commit", "-q", "--allow-empty", "-m", "Localisation updates (#7150)"]);
    git(&[
        "merge",
        "-q",
        "--no-ff",
        "pull/7156",
        "-m",
        "Merge remote-tracking branch 'upstream/pull/7156'",
    ]);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    assert_eq!(super::merge_title(&runner, root, "HEAD").as_deref(), Some("Fix the layer switcher"));
    assert_eq!(super::merge_title(&runner, root, "HEAD~1"), None);
    let changes = super::changes(&runner, root, 1, None).unwrap();
    assert_eq!(changes[0].number, Some(7156));
    assert_eq!(changes[0].title, "Fix the layer switcher");
}

/// Sweeps `changes` with the counting projections `a` and `b`, reusing `results`: its cells, sorted, and what it reused.
#[cfg(unix)]
fn counted_sweep(
    runner: &crate::runtime::Runner,
    changes: &[Change],
    results: Option<&super::Results>,
) -> (Vec<serde_json::Value>, super::Swept) {
    let cells = std::sync::Mutex::new(Vec::new());
    let swept = super::run(
        runner,
        super::Request {
            projections: vec!["a".to_owned(), "b".to_owned()],
            changes: changes.to_vec(),
            cache: &Cache::default(),
            concurrency: 2,
            stop_early: super::StopEarly::Never,
            reuse: results,
            sampling: None,
        },
        &|_| {},
        &|cell| cells.lock().unwrap().push(cell.value),
    )
    .unwrap();
    let mut cells = cells.into_inner().unwrap();
    cells.sort_by_key(|cell| format!("{}|{}|{}", cell["projection"], cell["before"], cell["after"]));
    (cells, swept)
}

/// A kept cell's revisions keep their place among a projection's revisions: a change it reuses between failed ones
/// breaks their run, so the failures on either side of it don't make 3 consecutive ones and skip nothing.
#[test]
#[cfg(unix)]
fn a_reused_change_between_failures_breaks_their_run() {
    let repository = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let root = repository.path();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q", "-b", "main"]);
    // It extracts the revisions whose file says ok, and fails the same way on the rest.
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    // It reads the revision's root from its request.
    let script = format!(
        "root=$(tr -d '\\n' | sed -n 's/.*\"root\": *\"\\([^\"]*\\)\".*/\\1/p'); \
         if grep -q ok \"$root/file.txt\"; then printf '%s' '{extraction}'; else echo 'error: no API here' >&2; exit 1; fi"
    );
    std::fs::create_dir_all(root.join(".projections")).unwrap();
    std::fs::write(
        root.join(".projections/a.json"),
        json!({"id": "a", "title": "A", "renderer": "graph", "execution": {"determinism": "pure"},
            "extractor": {"command": ["/bin/sh", "-c", script]}})
        .to_string(),
    )
    .unwrap();
    let revisions: Vec<String> = ["bad 1", "bad 2", "ok 3", "ok 4", "bad 5", "bad 6"]
        .iter()
        .map(|content| {
            std::fs::write(root.join("file.txt"), content).unwrap();
            git(&["add", "-A"]);
            git(&["commit", "-q", "-m", content]);
            git(&["rev-parse", "HEAD"])
        })
        .collect();
    // Three changes apart, as a sample spread over a window picks them, newest first.
    let change = |before: usize, after: usize| super::Change {
        before: revisions[before].clone(),
        after: revisions[after].clone(),
        title: String::new(),
        number: None,
        kind: "commit",
        date: String::new(),
        author: None,
        bot: false,
    };
    let changes = [change(4, 5), change(2, 3), change(0, 1)];
    let runner = crate::runtime::Runner::new(root.to_path_buf(), true).with_cache_base(cache.path());
    let sweep = |changes: &[super::Change], stop_early, reuse| {
        let cells = std::sync::Mutex::new(Vec::new());
        let swept = super::run(
            &runner,
            super::Request {
                projections: vec!["a".to_owned()],
                changes: changes.to_vec(),
                cache: &Cache::default(),
                concurrency: 1,
                stop_early,
                reuse,
                sampling: None,
            },
            &|_| {},
            &|cell| cells.lock().unwrap().push(cell.value),
        )
        .unwrap();
        (cells.into_inner().unwrap(), swept)
    };
    let (kept, swept) = sweep(&changes[1..2], super::StopEarly::Never, None);
    assert_eq!(kept[0]["status"], "unchanged", "{kept:?}");
    let results = super::Results::new(&swept.digests, &kept, false);

    let (cells, swept) = sweep(&changes, super::StopEarly::OnRepeatedFailures, Some(&results));
    assert_eq!(cells.len(), 3, "{cells:?}");
    assert!(cells.iter().all(|cell| cell.get("skipped").is_none()), "{cells:?}");
    assert_eq!(cells.iter().filter(|cell| cell["status"] == "failed").count(), 2, "{cells:?}");
    assert!(swept.notes.is_empty(), "{:?}", swept.notes);
}

/// Sweeps, newest first, the changes between consecutive commits of `contents` (each a revision's `file.txt`) with a
/// projection `a` whose comparator file can't compile, so every comparison fails the same way: its cells, what the
/// sweep says, and how many extractions it ran.
#[cfg(unix)]
fn broken_comparator_sweep(contents: &[&str]) -> (Vec<serde_json::Value>, super::Swept, usize) {
    let repository = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let root = repository.path();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q", "-b", "main"]);
    // Every revision extracts, each extraction counted in a log outside the repository; comparing any two fails.
    let log = cache.path().join("extractions.log");
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    let script = format!("cat >/dev/null; echo x >> '{}'; printf '%s' '{extraction}'", log.display());
    std::fs::create_dir_all(root.join(".projections")).unwrap();
    std::fs::write(root.join(".projections/broken.comparator.yaml"), "rules: [").unwrap();
    std::fs::write(
        root.join(".projections/a.json"),
        json!({"id": "a", "title": "A", "renderer": "graph", "comparator": ".projections/broken.comparator.yaml",
            "extractor": {"command": ["/bin/sh", "-c", script]}})
        .to_string(),
    )
    .unwrap();
    let revisions: Vec<String> = contents
        .iter()
        .enumerate()
        .map(|(revision, content)| {
            std::fs::write(root.join("file.txt"), content).unwrap();
            git(&["add", "-A"]);
            git(&["commit", "-q", "--allow-empty", "-m", &revision.to_string()]);
            git(&["rev-parse", "HEAD"])
        })
        .collect();
    let changes: Vec<Change> = (0..revisions.len() - 1)
        .rev()
        .map(|before| super::Change {
            before: revisions[before].clone(),
            after: revisions[before + 1].clone(),
            title: String::new(),
            number: None,
            kind: "commit",
            date: String::new(),
            author: None,
            bot: false,
        })
        .collect();
    let runner = crate::runtime::Runner::new(root.to_path_buf(), true).with_cache_base(cache.path());
    let cells = std::sync::Mutex::new(Vec::new());
    let swept = super::run(
        &runner,
        super::Request {
            projections: vec!["a".to_owned()],
            changes,
            cache: &Cache::default(),
            concurrency: 1,
            stop_early: super::StopEarly::OnRepeatedFailuresOrTimeouts,
            reuse: None,
            sampling: None,
        },
        &|_| {},
        &|cell| cells.lock().unwrap().push(cell.value),
    )
    .unwrap();
    let extractions = std::fs::read_to_string(&log).map_or(0, |log| log.lines().count());
    (cells.into_inner().unwrap(), swept, extractions)
}

/// A projection whose comparator fails the same way on 3 consecutive changes, though both revisions of each extracted,
/// has the rest of its revisions skipped rather than extracted only for its comparator to fail again, each skipped cell
/// and the sweep's note saying why.
#[test]
#[cfg(unix)]
fn a_comparator_that_fails_the_same_way_three_changes_running_skips_the_rest() {
    let (cells, swept, extractions) = broken_comparator_sweep(&["0", "1", "2", "3", "4", "5", "6"]);
    assert_eq!(cells.len(), 6, "{cells:?}");
    assert!(cells.iter().all(|cell| cell["status"] == "failed"), "{cells:?}");
    let (skipped, compared): (Vec<_>, Vec<_>) = cells.iter().partition(|cell| cell["skipped"] == true);
    // The 3 newest changes compared and failed; the 3 older ones were skipped, never extracting their 3 older revisions.
    assert_eq!((compared.len(), skipped.len()), (3, 3), "{cells:?}");
    let reason = compared[0]["error"].as_str().unwrap();
    assert!(compared.iter().all(|cell| cell["error"] == reason), "{cells:?}");
    assert_eq!(
        skipped[0]["error"],
        format!("Skipped: it failed the same way comparing 3 consecutive changes before this one: {reason}")
    );
    assert_eq!(extractions, 4);
    assert_eq!(
        swept.notes,
        vec![format!(
            "a failed the same way comparing 3 consecutive changes, so the sweep skipped its other 3 changes: {reason}"
        )]
    );
}

/// Once its comparisons stopped a projection, a change whose revisions it already holds (here, every one: the
/// revisions alternate between two trees, so all but two come from the sweep's cache) is skipped too, rather than
/// compared only to fail again.
#[test]
#[cfg(unix)]
fn a_stopped_comparator_skips_changes_whose_revisions_are_cached() {
    let (cells, swept, extractions) = broken_comparator_sweep(&["a", "b", "a", "b", "a", "b", "a"]);
    assert_eq!(extractions, 2);
    let (skipped, compared): (Vec<_>, Vec<_>) = cells.iter().partition(|cell| cell["skipped"] == true);
    assert_eq!((compared.len(), skipped.len()), (3, 3), "{cells:?}");
    assert!(
        skipped.iter().all(|cell| cell["error"]
            .as_str()
            .unwrap()
            .starts_with("Skipped: it failed the same way comparing 3")),
        "{cells:?}"
    );
    assert_eq!(swept.notes.len(), 1, "{:?}", swept.notes);
    assert!(
        swept.notes[0].contains("so the sweep skipped its other 3 changes"),
        "{:?}",
        swept.notes
    );
}

#[test]
#[cfg(unix)]
fn a_sweep_reuses_the_kept_cells_that_still_match_and_extracts_only_the_rest() {
    use super::results::{Reuse, Why};
    let repository = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let root = repository.path();
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    };
    // Each commit has its own tree, which a sweep extracts once.
    let commit = |number: usize| {
        std::fs::write(root.join("file.txt"), number.to_string()).unwrap();
        git(&["add", "file.txt"]);
        git(&["commit", "-q", "-m", &format!("Change (#{number})")]);
    };
    git(&["init", "-q", "-b", "main"]);
    (1..=3).for_each(commit);
    // Each projection's extractor counts its runs in its own log.
    let log = |id: &str| cache.path().join(format!("{id}.log"));
    let runs = |id: &str| std::fs::read_to_string(log(id)).map_or(0, |text| text.lines().count());
    // Pure, unless `determinism` says otherwise: only a pure projection's results are reused.
    let define = |id: &str, title: &str, determinism: &str| {
        let extraction =
            r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
        let script = format!("echo run >> '{}'; printf '%s' '{extraction}'", log(id).display());
        std::fs::create_dir_all(root.join(".projections")).unwrap();
        std::fs::write(
            root.join(format!(".projections/{id}.json")),
            json!({"id": id, "title": title, "renderer": "graph", "execution": {"determinism": determinism},
                "extractor": {"command": ["/bin/sh", "-c", script]}})
            .to_string(),
        )
        .unwrap();
    };
    define("a", "A", "pure");
    define("b", "B", "pure");
    let runner = crate::runtime::Runner::new(root.to_path_buf(), true).with_cache_base(cache.path());
    let two = super::changes(&runner, root, 2, None).unwrap();
    assert_eq!(two.len(), 2);

    let (cells, swept) = counted_sweep(&runner, &two, None);
    assert_eq!((cells.len(), runs("a"), runs("b")), (4, 3, 3), "{cells:?}");
    // A failed cell isn't kept, so nothing below would be reused: say why (such as an unbuilt default comparator).
    assert!(cells.iter().all(|cell| cell["status"] != "failed"), "{cells:?}");
    assert!(swept.reuse.is_empty());
    let results = super::Results::new(&swept.digests, &cells, false);
    let reuse = |swept: &super::Swept, id: &str| swept.reuse.iter().find(|reuse| reuse.projection == id).cloned().unwrap();

    // The same changes and definitions: every cell reused, nothing extracted.
    let (reused, swept) = counted_sweep(&runner, &two, Some(&results));
    assert_eq!(reused, cells);
    assert_eq!((runs("a"), runs("b")), (3, 3));
    let whole = |id: &str, changes| Reuse {
        projection: id.to_owned(),
        why: Why::Matched,
        reused: changes,
        changes,
    };
    assert_eq!(swept.reuse, vec![whole("a", 2), whole("b", 2)]);
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&results)),
        ["Reused the latest `explore --sweep` results for a, b on all 2 changes, extracting nothing again"]
    );

    // A newer change: only its revisions are extracted.
    commit(4);
    let three = super::changes(&runner, root, 3, None).unwrap();
    let (cells, swept) = counted_sweep(&runner, &three, Some(&results));
    assert_eq!(cells.len(), 6);
    assert_eq!((runs("a"), runs("b")), (5, 5));
    assert_eq!(reuse(&swept, "a").reused, 2);
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&results))[0],
        "Reused the latest `explore --sweep` results for a on 2 of 3 changes, and swept the other 1"
    );

    // A changed definition: only that projection is extracted again.
    define("a", "Another title", "pure");
    let (_, swept) = counted_sweep(&runner, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (8, 5));
    assert_eq!(reuse(&swept, "a").why, Why::Definition);
    assert_eq!(reuse(&swept, "b").reused, 2);
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&results)),
        [
            "Reused the latest `explore --sweep` results for b on all 2 changes, extracting nothing again",
            "a's definition changed since the latest `explore --sweep`, so it was swept again",
        ]
    );
    define("a", "A", "pure");

    // An environmental projection: its results depend on more than the files, so it is extracted again.
    define("b", "B", "environmental");
    let (_, swept) = counted_sweep(&runner, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (8, 8));
    assert_eq!(reuse(&swept, "b").why, Why::Environment);
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&results)),
        [
            "Reused the latest `explore --sweep` results for a on all 2 changes, extracting nothing again",
            "b depends on the environment it runs in (its toolchain, variables or dependencies), not only the repository's files, so it was swept, extracting only what wasn't cached in this same environment",
        ]
    );
    assert!(!swept.digests.iter().any(|(id, _)| id == "b"), "its results aren't kept");
    // With the persistent extraction cache, which keys its extractions by the environment too, it extracts once.
    let cached = runner.clone().with_cache_in(cache.path()).unwrap();
    counted_sweep(&cached, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (8, 11));
    let (_, swept) = counted_sweep(&cached, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (8, 11), "extracted again in the same environment");
    assert_eq!(reuse(&swept, "b").why, Why::Environment);
    // An observed projection's extractions are never reused.
    define("b", "B", "observed");
    counted_sweep(&cached, &two, Some(&results));
    let (_, swept) = counted_sweep(&cached, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (8, 17));
    assert_eq!(reuse(&swept, "b").why, Why::Observed);
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&results))[1],
        "b's extractions are observations, which are never reused, so it was swept"
    );
    define("b", "B", "pure");

    // Another CLI version's results: everything is extracted again.
    let older = super::Results {
        cli_version: "0.0.0-older".to_owned(),
        ..results.clone()
    };
    let (_, swept) = counted_sweep(&runner, &two, Some(&older));
    assert_eq!((runs("a"), runs("b")), (11, 20));
    assert_eq!(
        super::results::notes(&swept.reuse, Some(&older)),
        [format!(
            "The latest `explore --sweep` ran with projections 0.0.0-older, not {}, so its results were not reused",
            super::results::cli_version()
        )]
    );

    // Version attributes change no extraction, but decide which cells are `versionOnly`: a changed definition too.
    let file = root.join(".projections/a.json");
    let mut versioned: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    versioned["presentation"] = json!({"versionAttributes": ["version"]});
    std::fs::write(&file, versioned.to_string()).unwrap();
    let (_, swept) = counted_sweep(&runner, &two, Some(&results));
    assert_eq!((runs("a"), runs("b")), (14, 20));
    assert_eq!(reuse(&swept, "a").why, Why::Definition);
    assert_eq!(reuse(&swept, "b").reused, 2);
    define("a", "A", "pure");

    // Kept and read back as they were; a failed cell isn't kept, so it is retried.
    let path = cache.path().join("sweeps/repository.results.json");
    super::results::keep_at(&path, &results).unwrap();
    assert_eq!(super::results::latest_at(&path), Some(results.clone()));
    let mut failed = cells.clone();
    failed[0]["status"] = json!("failed");
    let kept = super::Results::new(&swept.digests, &failed, false);
    assert_eq!(
        (failed[0]["projection"].as_str(), kept.projections["a"].cells.len()),
        (Some("a"), 2)
    );
    // Merged into earlier results with the same definition, a change that failed now keeps no earlier success, so it
    // is tried again; the others are kept.
    let key = |cell: &serde_json::Value| format!("{}..{}", cell["before"].as_str().unwrap(), cell["after"].as_str().unwrap());
    let index = cells
        .iter()
        .position(|cell| cell["projection"] == "a" && results.projections["a"].cells.contains_key(&key(cell)))
        .unwrap();
    let mut failed = cells.clone();
    failed[index]["status"] = json!("failed");
    let digests: Vec<(String, String)> = results
        .projections
        .iter()
        .map(|(id, kept)| (id.clone(), kept.digest.clone()))
        .collect();
    let merged = results.clone().with(super::Results::new(&digests, &failed, false));
    assert!(!merged.projections["a"].cells.contains_key(&key(&failed[index])));
    assert_eq!(merged.projections["b"].cells.len(), 3);
}

#[test]
fn a_picture_draws_the_items_of_either_side_once() {
    let comparison = json!({
        "before": {"extraction": {"entities": [{"id": "a"}, {"id": "b"}], "relationships": [{"id": "a"}]}},
        "after": {"extraction": {"entities": [{"id": "b"}, {"id": "c"}], "relationships": [], "meta": "x"}},
    });
    assert_eq!(super::run::drawn(&comparison), 4);
    assert_eq!(super::run::drawn(&json!({})), 0);
}

#[test]
fn results_adopt_adds_come_first_and_never_outgrow_one_sweep() {
    let cells = |range: std::ops::Range<usize>, status: &str| -> Vec<serde_json::Value> {
        range
            .map(|index| json!({"projection": "a", "before": format!("{index}"), "after": format!("{}", index + 1), "status": status}))
            .collect()
    };
    let digests = [("a".to_owned(), "d".to_owned())];
    let swept = super::Results::new(&digests, &cells(0..super::MAX_LAST, "unchanged"), false);
    let adopted = super::Results::new(&digests, &cells(super::MAX_LAST - 1..super::MAX_LAST + 9, "changed"), false);
    let kept = &swept.with(adopted).projections["a"].cells;
    assert_eq!(kept.len(), super::MAX_LAST);
    // What adopt swept is all there, the newest; the sweep's fill the rest.
    assert_eq!(kept.values().filter(|cell| cell["status"] == "changed").count(), 10);
    // Another definition's results are replaced, not joined.
    let other = super::Results::new(&[("a".to_owned(), "e".to_owned())], &cells(0..1, "changed"), false);
    assert_eq!(
        super::Results::new(&digests, &cells(0..5, "unchanged"), false)
            .with(other)
            .projections["a"]
            .cells
            .len(),
        1
    );
}

#[test]
fn a_sample_takes_peoples_changes_before_bots_and_bots_fill_the_rest() {
    use super::sample::{Sampling, Touched, pool};
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let git = repository(root);
    let release = "--author=github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";
    // Oldest first: a person's change, a release bot's version bumps either side of another person's, and a
    // Dependabot pull request a maintainer merged, which is still the bot's.
    git(&["commit", "-q", "--allow-empty", "-m", "Reshape the schema (#1)"]);
    git(&["commit", "-q", "--allow-empty", release, "-m", "chore: release v11.36.0"]);
    git(&["checkout", "-q", "-b", "dependabot/npm_and_yarn/zod-3.24.0"]);
    let dependabot = "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";
    git(&["commit", "-q", "--allow-empty", dependabot, "-m", "Bump zod from 3.23.0 to 3.24.0"]);
    git(&["checkout", "-q", "main"]);
    let merged = "Merge pull request #3 from acme/dependabot/npm_and_yarn/zod-3.24.0";
    git(&["merge", "-q", "--no-ff", "dependabot/npm_and_yarn/zod-3.24.0", "-m", merged]);
    git(&["commit", "-q", "--allow-empty", "-m", "Add the routes (#4)"]);
    git(&["commit", "-q", "--allow-empty", release, "-m", "chore: release v11.36.1"]);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    let pool = pool(&runner, root, 20, None).unwrap();
    // Newest first: the release, the routes, the merge, the release, the schema.
    assert_eq!(pool.bots, [true, false, true, true, false]);
    let every = |id: &str| {
        let hits = vec![true; pool.commits.len()];
        (
            id.to_owned(),
            Touched {
                hits,
                ..Default::default()
            },
        )
    };
    let touched = std::collections::HashMap::from([every("api")]);
    let people = [pool.commits[1].clone(), pool.commits[4].clone()];
    // Evenly spread, two slots took the newest and the oldest, a release among them; now both people's changes.
    assert_eq!(Sampling::new(&pool, &touched, 2).samples["api"].commits, people);
    // Bots' changes fill the slots people's leave, spread across theirs, newest first as the pool is.
    let filled = Sampling::new(&pool, &touched, 4).samples["api"].commits.clone();
    let expected: Vec<String> = [0, 1, 3, 4].map(|index| pool.commits[index].clone()).to_vec();
    assert_eq!(filled, expected);
    // A projection only bots' changes touch still samples theirs.
    let bots_only = Touched {
        hits: pool.bots.clone(),
        ..Default::default()
    };
    let touched = std::collections::HashMap::from([("dependencies".to_owned(), bots_only)]);
    let sampled = Sampling::new(&pool, &touched, 2).samples["dependencies"].commits.clone();
    assert_eq!(sampled, [pool.commits[0].clone(), pool.commits[3].clone()]);
}

#[test]
fn each_projection_samples_the_changes_that_touch_it_and_is_judged_by_both_rates() {
    use super::sample::{Pool, Sampling, Touch};
    use super::signal::{Signal, tally};
    let commits: Vec<String> = (0..10).map(|index| format!("{index:040}")).collect();
    let pool = Pool {
        commits: commits.clone(),
        files: vec![Vec::new(); 10],
        held: 10,
        bots: Vec::new(),
    };
    let touched = |hits: Vec<bool>| super::sample::Touched {
        hits,
        hinted: false,
        reachable: Vec::new(),
    };
    let touched = std::collections::HashMap::from([
        ("busy".to_owned(), touched(vec![true; 10])),
        ("some".to_owned(), touched((0..10).map(|index| index % 3 == 0).collect())),
        ("none".to_owned(), touched(vec![false; 10])),
    ]);
    let sampling = Sampling::new(&pool, &touched, 2);
    // Spread across the changes that touch each: the newest and the oldest of them.
    assert_eq!(sampling.samples["busy"].commits, [commits[0].clone(), commits[9].clone()]);
    assert_eq!(sampling.samples["some"].touching, 4);
    assert_eq!(sampling.samples["some"].commits, [commits[0].clone(), commits[9].clone()]);
    // None touched, none sampled; fewer than asked for, all of them.
    assert_eq!((sampling.samples["none"].touching, sampling.samples["none"].commits.len()), (0, 0));
    let few = Sampling::new(&pool, &touched, 5);
    assert_eq!(few.samples["some"].commits.len(), 4);
    assert_eq!(sampling.commits(&pool), [commits[0].clone(), commits[9].clone()]);
    assert!(!sampling.includes("none", &commits[0]) && sampling.includes("busy", &commits[9]));
    assert!(
        sampling.includes("unsampled", &commits[5]),
        "a projection without a sample sweeps every change"
    );
    let row = sampling.annotate(json!({"projection": "some", "status": "ready"}));
    assert_eq!(super::sample::sampled_text(&row).as_deref(), Some("sampled 2 of 4 touching"));

    let cells = |id: &str, changed: usize, of: usize| -> Vec<serde_json::Value> {
        (0..of)
            .map(|index| json!({"projection": id, "status": if index < changed { "changed" } else { "unchanged" }}))
            .collect()
    };
    let touch = |touching: usize, window: usize| Some(Touch { touching, window });
    // Changed on every one of its 5 sampled changes, but changes touch it on 5 of 40: rare, not noisy.
    assert_eq!(tally("p", &cells("p", 5, 5), None).signal, Signal::Noisy);
    assert_eq!(tally("p", &cells("p", 5, 5), touch(5, 40)).signal, Signal::Rare);
    // Touching every change, it is judged as before.
    assert_eq!(tally("p", &cells("p", 4, 5), touch(5, 5)).signal, Signal::Noisy);
    // Having swept every change that touches it, it is judged however few: 2 of 10 changes changed it.
    assert_eq!(tally("p", &cells("p", 2, 2), touch(2, 10)).signal, Signal::Rare);
    // Rare because changes seldom touch it, not because the changes that do seldom change it: its note says both.
    let note_of = |changed: usize, of: usize, touching: usize, window: usize| {
        let rare = tally("p", &cells("p", changed, of), touch(touching, window));
        assert_eq!(rare.signal, Signal::Rare);
        super::signal::note(&rare).unwrap()
    };
    assert_eq!(
        note_of(18, 18, 18, 296),
        "changes on every change to its files, and only 18 of 296 changes touch them, so it changes only on a few, likely the structural ones: worth a look"
    );
    assert_eq!(
        note_of(5, 5, 8, 296),
        "changed on every one of the 5 sampled changes to its files, and only 8 of 296 changes touch them, so it changes only on a few, likely the structural ones: worth a look"
    );
    assert_eq!(
        note_of(3, 5, 8, 296),
        "changed on 3 of the 5 sampled changes to its files, and only 8 of 296 changes touch them, so it changes only on a few, likely the structural ones: worth a look"
    );
    // Rare among the changes that touch it too, it says so as before.
    assert_eq!(
        note_of(1, 5, 49, 475),
        "changes only on a few changes, sampled from the 49 of 475 that touched its files, likely the structural ones: worth a look"
    );
    assert_eq!(
        note_of(1, 5, 5, 5),
        "changes only on a few changes, likely the structural ones: worth a look"
    );
    let unknown = tally("p", &cells("p", 2, 2), touch(4, 10));
    assert_eq!(unknown.signal, Signal::Unknown);
    assert_eq!(
        super::signal::note(&unknown).as_deref(),
        Some(
            "swept on only 2 changes, sampled from the 4 of 10 that touched its files, too few to judge (it takes 4): --last N sweeps more"
        )
    );
    // No change touched it: quiet, and said so.
    let none = tally("p", std::iter::empty(), touch(0, 10));
    assert_eq!(none.signal, Signal::Quiet);
    assert_eq!(
        super::signal::note(&none).unwrap(),
        "none of these 10 changes touched its files, so it wasn't extracted: nothing to show unless older or other changes touch what it reads (--since sweeps more)"
    );
}

#[test]
fn a_projection_none_of_whose_changes_could_be_judged_is_unknown_never_quiet() {
    use super::sample::Touch;
    use super::signal::{Signal, advice, note, tally};
    let touch = |touching: usize, window: usize| Some(Touch { touching, window });
    let added = json!({"projection": "p", "status": "changed", "presence": "added", "changes": 3});
    // Its only change touching its files added what it describes: every such change was swept, but none judged.
    let only_added = tally("p", [&added], touch(1, 20));
    assert_eq!((only_added.added, only_added.judged, only_added.signal), (1, 0, Signal::Unknown));
    assert_eq!(
        note(&only_added).as_deref(),
        Some(
            "what it describes isn't on both sides of any of these changes (added on 1), so it isn't judged: --last N or --since sweeps more"
        )
    );
    let row = json!({"projection": "p", "status": "ready"});
    let said = advice(&[(&row, Some(only_added))]);
    assert!(
        !said.contains("Never changed") && !said.contains("None of these singles out"),
        "{said}"
    );
    // Removed, or absent on both sides, the same; and so for a sweep that doesn't sample.
    for presence in ["removed", "absent"] {
        let cell = json!({"projection": "p", "status": "unchanged", "presence": presence});
        assert_eq!(tally("p", [&cell], touch(1, 20)).signal, Signal::Unknown, "{presence}");
    }
    assert_eq!(tally("p", [&added, &added, &added, &added], None).signal, Signal::Unknown);
    // One change it could judge beside it, having swept every one that touches it, is judged however few.
    let unchanged = json!({"projection": "p", "status": "unchanged"});
    assert_eq!(tally("p", [&added, &unchanged], touch(2, 20)).signal, Signal::Quiet);
    // A failure still comes first, and no change touching it at all is still quiet.
    let failed = json!({"projection": "p", "status": "failed"});
    assert_eq!(tally("p", [&added, &failed], touch(2, 20)).signal, Signal::Partial);
    assert_eq!(tally("p", std::iter::empty(), touch(0, 20)).signal, Signal::Quiet);
}

#[test]
fn a_projection_reads_its_relevance_hints_else_its_scope_else_its_default_hints_else_anywhere() {
    use super::footprint::{Footprint, footprint};
    let definition = |extractor: serde_json::Value, inputs: serde_json::Value| json!({"id": "x", "extractor": extractor, "inputs": inputs});
    let builtin = |extractor: &str, inputs: serde_json::Value| definition(json!(extractor), inputs);
    // Which of `files` a change to each alone touches.
    let touching = |definition: &serde_json::Value, files: &[&str]| -> Vec<String> {
        let footprint = footprint(definition);
        files
            .iter()
            .filter(|file| footprint.touched(&[(**file).to_owned()]))
            .map(|file| (*file).to_owned())
            .collect()
    };
    // What `execution.scope` names is all the extractor is given, whatever extractor it is: exact, not a hint.
    let mut custom = definition(json!({"command": ["./extract"]}), json!({}));
    custom["execution"] = json!({"scope": ["./modules/caddyhttp", "go.mod"]});
    assert!(matches!(footprint(&custom), Footprint::Scope(ref paths) if paths == &["modules/caddyhttp", "go.mod"]));
    assert_eq!(
        touching(&custom, &["modules/caddyhttp/app.go", "go.mod", "README.md"]),
        ["modules/caddyhttp/app.go", "go.mod"]
    );
    // A custom extractor without them may read anywhere, as may a built-in that reads every file.
    assert!(matches!(
        footprint(&definition(json!({"command": ["./extract"]}), json!({}))),
        Footprint::Anywhere
    ));
    assert!(matches!(footprint(&builtin("repository-map", json!({}))), Footprint::Anywhere));
    assert!(matches!(footprint(&builtin("code-statistics", json!({}))), Footprint::Anywhere));

    // Built-ins' default hints, for applications at the repository's root, where a projection used to read it all.
    // Rails: the schema and routes, and the configuration beside them, not the application's code or anything else.
    let rails = [
        "db/schema.rb",
        "config/routes.rb",
        "config/routes/admin.rb",
        "config/initializers/inflections.rb",
        "app/models/user.rb",
        "README.md",
    ];
    assert_eq!(
        touching(&builtin("rails-schema", json!({"schema": "db/schema.rb"})), &rails),
        ["db/schema.rb", "config/initializers/inflections.rb"]
    );
    assert_eq!(
        touching(&builtin("rails-routes", json!({})), &rails),
        ["config/routes.rb", "config/routes/admin.rb", "config/initializers/inflections.rb"]
    );
    // Elixir: the Mix projects and lockfile; Ecto's schema modules and migrations.
    let elixir = [
        "mix.exs",
        "mix.lock",
        "apps/web/mix.exs",
        "lib/shop/order.ex",
        "priv/repo/migrations/1_orders.exs",
        "assets/app.js",
    ];
    assert_eq!(
        touching(&builtin("mix-dependencies", json!({})), &elixir),
        ["mix.exs", "mix.lock", "apps/web/mix.exs"]
    );
    // PHP: every Composer manifest and lockfile, a monorepo's packages' too, not the application's code.
    let php = [
        "composer.json",
        "composer.lock",
        "packages/billing/composer.json",
        "src/Kernel.php",
        "phpunit.xml",
    ];
    assert_eq!(
        touching(&builtin("composer-dependencies", json!({})), &php),
        ["composer.json", "composer.lock", "packages/billing/composer.json"]
    );
    assert_eq!(
        touching(&builtin("ecto-schema", json!({})), &elixir),
        ["lib/shop/order.ex", "priv/repo/migrations/1_orders.exs"]
    );
    // Asked to discover its migrations, as when the input is omitted.
    assert_eq!(
        touching(&builtin("ecto-schema", json!({"migrations": true})), &elixir),
        ["lib/shop/order.ex", "priv/repo/migrations/1_orders.exs"]
    );
    // JPA: its entities' sources, or a pre-exported snapshot it reads instead.
    let jpa = ["src/main/java/shop/Order.java", "build/schema.json", "README.md"];
    assert_eq!(touching(&builtin("jpa-schema", json!({})), &jpa), ["src/main/java/shop/Order.java"]);
    assert_eq!(
        touching(&builtin("jpa-schema", json!({"snapshot": "build/schema.json"})), &jpa),
        ["build/schema.json"]
    );
    // Go: the module's go.mod for its dependencies, its Go files for its API.
    let go = ["go.mod", "cmd/server/main.go", "web/index.html"];
    assert_eq!(touching(&builtin("go-dependencies", json!({})), &go), ["go.mod"]);
    assert_eq!(
        touching(&builtin("go-public-api", json!({})), &go),
        ["go.mod", "cmd/server/main.go"]
    );
    assert_eq!(
        touching(
            &builtin("go-dependencies", json!({"module": "services/./api/"})),
            &["services/api/go.mod", "go.mod"]
        ),
        ["services/api/go.mod"]
    );
    // .NET with EF Core: migrations, contexts, entities and project files, not controllers or static files.
    let dotnet = [
        "Migrations/20240101_Init.cs",
        "Data/ShopContext.cs",
        "Models/Order.cs",
        "Shop.csproj",
        "Directory.Packages.props",
        "Controllers/HomeController.cs",
        "wwwroot/site.css",
    ];
    assert_eq!(
        touching(&builtin("efcore-schema", json!({"project": "Shop.csproj"})), &dotnet),
        [
            "Migrations/20240101_Init.cs",
            "Data/ShopContext.cs",
            "Models/Order.cs",
            "Shop.csproj",
            "Directory.Packages.props"
        ]
    );
    assert_eq!(
        touching(&builtin("nuget-dependencies", json!({})), &dotnet),
        ["Shop.csproj", "Directory.Packages.props"]
    );
    // A TypeScript monorepo: manifests and lockfile for its dependencies, one package's sources for its API.
    let typescript = [
        "package.json",
        "pnpm-lock.yaml",
        "packages/a/package.json",
        "packages/a/src/index.ts",
        "packages/b/src/index.ts",
        "website/guide.md",
    ];
    assert_eq!(
        touching(&builtin("workspace-dependencies", json!({})), &typescript),
        ["package.json", "pnpm-lock.yaml", "packages/a/package.json"]
    );
    assert_eq!(
        touching(
            &builtin("typescript-public-api", json!({"tsconfig": "packages/a/tsconfig.json"})),
            &typescript
        ),
        ["packages/a/package.json", "packages/a/src/index.ts"]
    );
    // Python: its project files, lockfiles and requirements; Django's migrations.
    let python = [
        "pyproject.toml",
        "uv.lock",
        "requirements/dev.txt",
        "shop/migrations/0001_initial.py",
        "shop/views.py",
    ];
    assert_eq!(
        touching(&builtin("python-dependencies", json!({})), &python),
        ["pyproject.toml", "uv.lock", "requirements/dev.txt"]
    );
    assert_eq!(
        touching(&builtin("django-migrations", json!({})), &python),
        ["shop/migrations/0001_initial.py"]
    );
    // What the inputs name: one workflow, one document, a lockfile's default.
    assert_eq!(
        touching(
            &builtin("github-actions-jobs", json!({"workflowPath": ".github/workflows/ci.yml"})),
            &[".github/workflows/ci.yml", ".github/workflows/release.yml"]
        ),
        [".github/workflows/ci.yml"]
    );
    assert_eq!(
        touching(
            &builtin("bundler-dependencies", json!({})),
            &["Gemfile.lock", "Gemfile", "gems.locked"]
        ),
        ["Gemfile.lock", "gems.locked"]
    );

    // A definition's own `relevance` replaces the default; a directory holds everything in it.
    let mut schema = builtin("rails-schema", json!({"schema": "db/schema.rb"}));
    schema["relevance"] = json!(["db", "app/models/*.rb"]);
    assert_eq!(touching(&schema, &rails), ["db/schema.rb", "app/models/user.rb"]);
    // A definition's own hints steer its sample even with a scope, which bounds what it can read: lobsters'
    // `user-lifecycle` reads all of `app` and `lib`, but changes with its model and login controller.
    let mut lifecycle = definition(json!({"command": ["ruby", "extract.rb"]}), json!({}));
    lifecycle["execution"] = json!({"scope": ["app", "lib"]});
    lifecycle["relevance"] = json!(["app/models/user.rb", "app/controllers/login_controller.rb"]);
    let hinted = footprint(&lifecycle);
    assert!(matches!(hinted, Footprint::Hints(_, Some(ref scope)) if scope == &["app", "lib"]));
    assert_eq!(
        touching(&lifecycle, &["app/models/user.rb", "app/models/post.rb", "README.md"]),
        ["app/models/user.rb"]
    );
    // Its sample outside the hints is drawn from the changes its scope can see.
    assert!(hinted.reachable(&["app/models/post.rb".to_owned()]));
    assert!(!hinted.reachable(&["README.md".to_owned()]));
    // A built-in's default hints don't: its scope comes first.
    schema.as_object_mut().unwrap().remove("relevance");
    schema["execution"] = json!({"scope": ["db/schema.rb"]});
    assert!(matches!(footprint(&schema), Footprint::Scope(_)));
    // A scope's globs are matched as they name files or directories, a new one included.
    let mut gradle = definition(json!({"command": ["./extract"]}), json!({}));
    gradle["execution"] = json!({"scope": ["settings.gradle.kts", "**/build.gradle.kts", "packages/**/tasker/trigger"]});
    assert_eq!(
        touching(
            &gradle,
            &[
                "settings.gradle.kts",
                "feature/new/build.gradle.kts",
                "feature/new/src/A.kt",
                "packages/mail/tasker/trigger/run.ts"
            ]
        ),
        [
            "settings.gradle.kts",
            "feature/new/build.gradle.kts",
            "packages/mail/tasker/trigger/run.ts"
        ]
    );
    // Hints that all leave the repository still hint, and no change in it touches them.
    let mut beyond = builtin("go-dependencies", json!({}));
    beyond["relevance"] = json!(["../shared/**"]);
    assert!(matches!(footprint(&beyond), Footprint::Hints(..)));
    assert!(touching(&beyond, &["go.mod", "shared/a.go"]).is_empty());
    // What inputs name is matched as they mean it: a literal `[id]` directory, an SDK glob's `[` and `{`.
    let routes = ["src/app/[id]/page.tsx", "src/app/i/page.tsx", "lib/{a}/x.rs"];
    assert_eq!(
        touching(
            &builtin("code-statistics", json!({"include": ["src/app/[id]/**", "lib/{a}/*.rs"]})),
            &routes
        ),
        ["src/app/[id]/page.tsx", "lib/{a}/x.rs"]
    );
    assert_eq!(
        touching(
            &builtin("efcore-schema", json!({"snapshot": "src/[db]/model.json"})),
            &["src/[db]/model.json", "src/d/model.json"]
        ),
        ["src/[db]/model.json"]
    );
    // Inputs that are SDK globs stay globs: Django apps, requirements files, Tetragon policies.
    assert_eq!(
        touching(
            &builtin("django-migrations", json!({"apps": ["wagtail/*"]})),
            &["wagtail/images/migrations/0001_initial.py", "shop/migrations/0001_initial.py"]
        ),
        ["wagtail/images/migrations/0001_initial.py"]
    );
    assert_eq!(
        touching(
            &builtin("python-dependencies", json!({"requirements": ["deps/*.txt"]})),
            &["deps/prod.txt", "deps/notes.md"]
        ),
        ["deps/prod.txt"]
    );
    assert_eq!(
        touching(
            &builtin("tetragon-policies", json!({"paths": ["policies/*.yaml"]})),
            &["policies/a.yaml", "other/b.yaml"]
        ),
        ["policies/a.yaml"]
    );
    // Inputs that change what an extractor reads: an assembly read without a project, an agentic workflow's lock
    // file, a TypeScript configuration of any name, a Helm chart's values.
    assert_eq!(
        touching(
            &builtin("dotnet-di", json!({"assembly": "artifacts/App.dll"})),
            &["artifacts/App.dll", "src/App.cs"]
        ),
        ["artifacts/App.dll"]
    );
    assert_eq!(
        touching(
            &builtin("efcore-schema", json!({"assembly": "artifacts/App.dll"})),
            &["artifacts/App.dll", "Data/AppContext.cs"]
        ),
        ["artifacts/App.dll"]
    );
    assert_eq!(
        touching(
            &builtin("github-agentic-workflows", json!({})),
            &[
                ".github/workflows/triage.md",
                ".github/workflows/triage.lock.yml",
                ".github/workflows/ci.yml"
            ]
        ),
        [".github/workflows/triage.md", ".github/workflows/triage.lock.yml"]
    );
    assert_eq!(
        touching(
            &builtin("typescript-public-api", json!({"tsconfig": "config/build.json"})),
            &["config/build.json", "config/other.json"]
        ),
        ["config/build.json"]
    );
    assert_eq!(
        touching(
            &builtin(
                "tetragon-policies",
                json!({"helm": {"chart": "charts/policies", "values": ["environments/prod.yaml"]}})
            ),
            &["charts/policies/values.yaml", "environments/prod.yaml", "environments/dev.yaml"]
        ),
        ["charts/policies/values.yaml", "environments/prod.yaml"]
    );
    // Hints that hold every file are none.
    let mut everything = builtin("go-dependencies", json!({}));
    everything["relevance"] = json!(["**"]);
    assert!(matches!(footprint(&everything), Footprint::Anywhere));
    assert!(super::sample::within("cmd/main.go", ""));
}

#[test]
fn a_hinted_projection_also_samples_a_few_changes_outside_its_hints_to_check_them() {
    use super::sample::{Pool, Sampling, Touch, Touched};
    use super::signal::{Signal, tally};
    let commits: Vec<String> = (0..30).map(|index| format!("{index:040}")).collect();
    let pool = Pool {
        commits: commits.clone(),
        files: vec![Vec::new(); 30],
        held: 30,
        bots: Vec::new(),
    };
    let hits: Vec<bool> = (0..30).map(|index| index % 3 == 0).collect();
    let touched = std::collections::HashMap::from([
        (
            "hinted".to_owned(),
            Touched {
                hits: hits.clone(),
                hinted: true,
                reachable: Vec::new(),
            },
        ),
        (
            "scoped".to_owned(),
            Touched {
                hits,
                hinted: false,
                reachable: Vec::new(),
            },
        ),
        (
            "missed".to_owned(),
            Touched {
                hits: vec![false; 30],
                hinted: true,
                reachable: Vec::new(),
            },
        ),
        (
            // Hinted within a scope only the last change touches besides its hints.
            "bounded".to_owned(),
            Touched {
                hits: vec![false; 30],
                hinted: true,
                reachable: (0..30).map(|index| index == 29).collect(),
            },
        ),
    ]);
    let sampling = Sampling::new(&pool, &touched, 5);
    // 5 of the 10 changes that touch its hints, and one of the 20 that don't (one for every ten, at least one).
    let hinted = &sampling.samples["hinted"];
    assert_eq!((hinted.touching, hinted.sampled(), hinted.commits.len()), (10, 5, 6));
    let outside = hinted.outside.clone().unwrap();
    assert_eq!(outside.len(), 1);
    assert!(
        hinted.commits.windows(2).all(|pair| pair[0] < pair[1]),
        "newest first, the pool's order"
    );
    assert_eq!(super::sample::outside(20), 2);
    assert_eq!(super::sample::outside(1), 1);
    // Scoped, nothing outside its scope can change it, so it samples nothing there.
    assert_eq!(sampling.samples["scoped"].outside, None);
    assert_eq!(sampling.samples["scoped"].commits.len(), 5);
    // Touching no change, a hinted projection still checks its hints on some.
    assert_eq!(sampling.samples["missed"].commits.len(), 1);
    // Within a scope, only from the changes it can see.
    assert_eq!(sampling.samples["bounded"].commits, [commits[29].clone()]);
    // The changes outside its hints are one for every ten it sampled, not for every ten it might have: with --last
    // 100, the 10 that touch it take one, and the one that touches none of them still one.
    let wide = Sampling::new(&pool, &touched, 100);
    assert_eq!(wide.samples["hinted"].outside.as_ref().map(Vec::len), Some(1));
    assert_eq!(wide.samples["missed"].outside.as_ref().map(Vec::len), Some(1));
    // A sweep's recorded samples keep them all for adopt: --last's, and those outside the hints.
    let full: Vec<String> = (0..super::sample::MAX_SAMPLE).map(|index| format!("{index:040x}")).collect();
    let recorded = super::Range::from_json(&json!({"last": 100, "samples": {"hinted": full}})).unwrap();
    assert_eq!(recorded.samples["hinted"].len(), 110);
    // Rows and cells say which changes were outside its hints.
    let row = sampling.annotate(json!({"projection": "hinted", "status": "ready"}));
    assert_eq!((row["sampled"].clone(), row["outsideHints"].clone()), (json!(5), json!(1)));
    assert_eq!(
        super::sample::sampled_text(&row).as_deref(),
        Some("sampled 5 of 10 touching, 1 outside its relevance hints")
    );
    assert!(sampling.annotate(json!({"projection": "scoped"})).get("outsideHints").is_none());
    let marked = sampling.mark(json!({"projection": "hinted", "after": outside[0]}));
    assert_eq!(marked["outsideHints"], true);
    let unmarked = sampling.mark(json!({"projection": "hinted", "after": commits[0], "outsideHints": true}));
    assert!(
        unmarked.get("outsideHints").is_none(),
        "a kept cell is marked as this sweep sampled it"
    );
    assert_eq!(
        sampling.span("hinted", "the last 30 changes"),
        "the 5 changes sampled from the 10 of the last 30 changes that touched its files, and 1 of the rest"
    );

    // Its changes outside its hints judge nothing: the rate is the hinted changes', and the misses are counted apart.
    let mut cells: Vec<serde_json::Value> = (0..5)
        .map(|index| json!({"projection": "p", "status": if index == 0 { "changed" } else { "unchanged" }}))
        .collect();
    cells.push(json!({"projection": "p", "status": "changed", "outsideHints": true}));
    cells.push(json!({"projection": "p", "status": "failed", "outsideHints": true}));
    let touch = Some(Touch { touching: 10, window: 30 });
    let judged = tally("p", &cells, touch);
    assert_eq!((judged.changed, judged.judged, judged.failed), (1, 5, 0));
    assert_eq!(
        (judged.beyond_hints, judged.changed_beyond_hints, judged.failed_beyond_hints),
        (1, 1, 1)
    );
    assert_eq!(judged.signal, Signal::Rare);
    // Touching no change, and unchanged on those outside its hints: quiet, and said so.
    let quiet = tally(
        "p",
        &[json!({"projection": "p", "status": "unchanged", "outsideHints": true})],
        Some(Touch { touching: 0, window: 30 }),
    );
    assert_eq!(quiet.signal, Signal::Quiet);
    assert_eq!(
        super::signal::note(&quiet).unwrap(),
        "none of these 30 changes touched its relevance hints, and it didn't change on the 1 sampled outside them: nothing to show unless older or other changes touch what it reads (--since sweeps more)"
    );
    // Changing only on a change outside them, it is still quiet, but says to widen them rather than that it never
    // changed, and the closing advice says so too.
    let missed = tally(
        "p",
        &[json!({"projection": "p", "status": "changed", "outsideHints": true})],
        Some(Touch { touching: 0, window: 30 }),
    );
    assert_eq!((missed.signal, missed.changed_beyond_hints), (Signal::Quiet, 1));
    assert!(
        super::signal::note(&missed)
            .unwrap()
            .starts_with("changed only on changes outside its relevance hints"),
        "{:?}",
        super::signal::note(&missed)
    );
    let row = json!({"projection": "p"});
    let advice = super::advice::advice(&[(&row, Some(missed))]);
    assert!(
        advice.contains("Changed only outside their relevance hints (widen them and sweep again): p.") && !advice.contains("Never changed"),
        "{advice}"
    );
    // Failing on the change outside them, its only extraction, it is blocked (aspire, trials#291): never ready and
    // quiet, its row giving the first error instead of a signal.
    let only = json!({"projection": "p", "status": "failed", "outsideHints": true,
        "error": "Extractor typescript-public-api exited with exit status: 1",
        "reason": "No `typescript` package is installed there. Run your package manager's install"});
    let failed = tally("p", std::slice::from_ref(&only), Some(Touch { touching: 0, window: 30 }));
    assert_eq!((failed.failed, failed.failed_beyond_hints, failed.signal), (0, 1, Signal::Blocked));
    let row = super::signalled(
        &json!({"projection": "p", "status": "ready", "sampled": 0, "touching": 0, "outsideHints": 1}),
        Some(failed),
        &std::collections::HashMap::new(),
        std::slice::from_ref(&only),
    );
    assert_eq!(row["status"], "blocked");
    assert_eq!(
        row["error"],
        "No `typescript` package is installed there. Run your package manager's install"
    );
    assert!(row.get("signal").is_none(), "{row}");
    assert_eq!((row["sampled"].clone(), row["failedOutsideHints"].clone()), (json!(0), json!(1)));
    assert_eq!(
        super::blocked::among(&[json!({"projection": "p", "status": "ready"})], std::slice::from_ref(&only)).len(),
        1
    );
    let advice = super::advice::advice(&[(&row, Some(failed))]);
    assert!(
        advice.contains("Blocked (every extraction failed") && !advice.contains("Never changed"),
        "{advice}"
    );
    // One that ran on any change, outside its hints or not, isn't blocked.
    let ran = tally(
        "p",
        &[
            only.clone(),
            json!({"projection": "p", "status": "unchanged", "outsideHints": true}),
        ],
        Some(Touch { touching: 0, window: 30 }),
    );
    assert_eq!(ran.signal, Signal::Quiet);
    let partly = tally("p", &[only, json!({"projection": "p", "status": "unchanged"})], None);
    assert_ne!(partly.signal, Signal::Blocked);
    // Nor is one whose failures extracted a revision: comparing failed, or only the other revision's extraction did.
    let compared = json!({"projection": "p", "status": "failed", "extracted": 2, "error": "Comparison failed"});
    let parent = json!({"projection": "p", "status": "failed", "extracted": 1, "error": "Extractor x exited"});
    for cell in [compared, parent] {
        let failed = tally("p", std::slice::from_ref(&cell), None);
        assert_eq!((failed.signal, failed.failed_but_extracted), (Signal::Failed, 1), "{cell}");
    }
    // A span of only changes outside its hints says so.
    let missed = &sampling.samples["missed"];
    assert_eq!((missed.sampled(), missed.touching), (0, 0));
    assert_eq!(
        sampling.span("missed", "the last 30 changes"),
        "the 1 change of the last 30 changes sampled outside its relevance hints"
    );
}

#[test]
fn adopt_asks_for_the_sweeps_range_when_its_since_means_the_same_window() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let _git = repository(root);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    let resolve = |given: &str| super::Window::resolve(&runner, root, given).ok().map(|window| window.start);
    let range = |given: &str| super::Range {
        last: 3,
        since: Some(super::Window::resolve(&runner, root, given).unwrap()),
        head: Some("a".repeat(40)),
        commits: vec!["b".repeat(40)],
        ..Default::default()
    };
    let head = "a".repeat(40);
    let asks =
        |range: &super::Range, last: Option<u16>, since: &str| super::range::asks_for(range, last, Some(since), Some(&head), resolve);
    // A date, however it is written: by when it starts.
    let dated = range("2026-11-01T00:00:00Z");
    assert!(asks(&dated, None, "2026-11-01T00:00:00+00:00"));
    assert!(asks(&dated, Some(3), "2026-11-01T00:00:00Z"));
    assert!(!asks(&dated, None, "2026-11-02"));
    assert!(!asks(&dated, Some(20), "2026-11-01T00:00:00Z"));
    // A duration as written, however long ago the sweep resolved it.
    let relative = range("30d");
    assert!(asks(&relative, None, "30 days"));
    assert!(!asks(&relative, None, "29d"));
    // Not once HEAD has moved.
    assert!(!super::range::asks_for(
        &relative,
        None,
        Some("30d"),
        Some(&"c".repeat(40)),
        resolve
    ));
}

#[test]
fn the_files_each_change_touched_are_read_whatever_their_names_hold() {
    let (a, b) = ("a".repeat(40), "b".repeat(40));
    // As `git log -z --name-only --format=/%H` lists them: a path may hold any byte but NUL, `\x01` and newlines too.
    let listed = format!("/{a}\0\na\x01b\0b/go.mod\0\nweird\0/{b}\0\nc\0");
    let files = super::sample::parse_files(listed.as_bytes());
    assert_eq!(files[&a], ["a\x01b", "b/go.mod", "\nweird"]);
    assert_eq!(files[&b], ["c"]);
}

#[test]
fn a_candidate_no_definition_stands_for_is_still_tried_so_its_row_says_why() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let _git = repository(root);
    let runner = crate::runtime::Runner::new(root.to_path_buf(), false);
    let candidates = [json!({"id": "ghost", "adopted": null}), json!({"id": "kept", "adopted": "renamed"})];
    let projections = super::projections(&runner, &candidates).unwrap();
    assert!(projections.contains(&"ghost".to_owned()), "{projections:?}");
    // One adopted under another ID that no definition has either is tried by its own.
    assert!(projections.contains(&"kept".to_owned()), "{projections:?}");
}

#[test]
fn bot_weighting_and_a_touch_window_combine() {
    use super::sample::Touch;
    use super::signal::{Signal, tally};
    // 4 changes people made (`human_changed` of them changed it) and 4 bot changes that all changed it.
    let cells = |human_changed: usize| -> Vec<serde_json::Value> {
        let cell =
            |changed: bool, bot: bool| json!({"projection": "deps", "status": if changed { "changed" } else { "unchanged" }, "bot": bot});
        (0..4)
            .map(|index| cell(index < human_changed, false))
            .chain((0..4).map(|_| cell(true, true)))
            .collect()
    };
    let touch = |touching: usize, window: usize| Some(Touch { touching, window });
    // Every sampled change changed it: noisy when every change of the window touches it, rare when few do.
    assert_eq!(tally("deps", &cells(4), None).signal, Signal::Noisy);
    assert_eq!(tally("deps", &cells(4), touch(8, 10)).signal, Signal::Noisy);
    assert_eq!(tally("deps", &cells(4), touch(8, 40)).signal, Signal::Rare);
    // 1 of 4 people's changes and every bot bump, weighted to 8 of 20 shares: steady over the whole window, rare when
    // changes touch it on 8 of 40.
    let mixed = tally("deps", &cells(1), touch(8, 8));
    assert_eq!(
        (mixed.weighted_changed(), mixed.weighted_judged(), mixed.signal),
        (8, 20, Signal::Steady)
    );
    assert_eq!(tally("deps", &cells(1), touch(8, 40)).signal, Signal::Rare);
    // Changing only on bot bumps is quiet however rarely changes touch it, once every change that does was swept.
    assert_eq!(tally("deps", &cells(0), touch(8, 40)).signal, Signal::Quiet);
}

#[test]
fn an_aspire_proposal_samples_only_the_changes_that_touch_its_app_host() {
    let directory = tempfile::tempdir().unwrap();
    let root = std::fs::canonicalize(directory.path()).unwrap();
    let git = repository(&root);
    let write = |file: &str, text: &str| {
        let path = root.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    let commit = |message: &str| {
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", message]);
    };
    write(
        "AppHost/AppHost.csproj",
        r#"<Project Sdk="Aspire.AppHost.Sdk"><ItemGroup><ProjectReference Include="..\src\Api\Api.csproj" /></ItemGroup></Project>"#,
    );
    write(
        "AppHost/AppHost.cs",
        "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.AddProject<Projects.Api>(\"api\");\nbuilder.Build().Run();\n",
    );
    write("src/Api/Api.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />");
    write("src/Api/Program.cs", "var builder = WebApplication.CreateBuilder(args);\n");
    commit("Add the shop");
    write(
        "src/Api/Program.cs",
        "var builder = WebApplication.CreateBuilder(args);\nbuilder.Build().Run();\n",
    );
    commit("Run the API");
    write(
        "AppHost/Resources/Cache.cs",
        "// extension(IDistributedApplicationBuilder builder)\n",
    );
    commit("Add a cache helper");
    write("README.md", "# Shop\n");
    commit("Describe the shop");
    let runner = crate::runtime::Runner::new(root.clone(), false);
    let candidates = crate::explore::candidates(&runner, &root).unwrap();
    let aspire = candidates
        .iter()
        .find(|candidate| candidate["extractor"] == "aspire-app-model")
        .unwrap_or_else(|| panic!("{candidates:?}"));
    // Wherever an AppHost may be and its resource's project file, not the API's code or the rest of the repository.
    assert_eq!(
        aspire["definition"]["execution"]["scope"],
        json!(["**/*AppHost", "**/AppHost.cs", "**/apphost.cs", "src/Api/Api.csproj"])
    );
    assert!(crate::artifact::validate_definition(&aspire["definition"]).is_ok());
    let pool = super::sample::pool(&runner, &root, 4, None).unwrap();
    let touched = super::sample::touching(&pool, &["aspire-app-model".to_owned()], &candidates, &[]);
    // Newest first: only the changes to the AppHost's project touch it.
    assert_eq!(touched["aspire-app-model"].hits, [false, true, false, true]);
    assert!(!touched["aspire-app-model"].hinted, "its scope is exact");
}

#[test]
fn an_aspire_proposal_reads_an_app_host_an_older_revision_holds_elsewhere() {
    let directory = tempfile::tempdir().unwrap();
    // Without Windows' `\\?\` prefix, which Git doesn't take as a repository's directory.
    let root = projections_extractor_sdk::canonical(directory.path()).unwrap();
    let git = repository(&root);
    let write = |file: &str, text: &str| {
        let path = root.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    let commit = |message: &str| {
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", message]);
    };
    let output = |args: &[&str]| {
        let output = std::process::Command::new("git").args(args).current_dir(&root).output().unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    };
    write("samples/shop/Shop.Api/Shop.Api.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />");
    write(
        "samples/shop/Shop.Api/Program.cs",
        "var builder = WebApplication.CreateBuilder(args);\n",
    );
    write(
        "samples/shop/Shop.AppHost/Shop.AppHost.csproj",
        r#"<Project Sdk="Aspire.AppHost.Sdk"><ItemGroup><ProjectReference Include="..\Shop.Api\Shop.Api.csproj" /></ItemGroup></Project>"#,
    );
    write(
        "samples/shop/Shop.AppHost/AppHost.cs",
        "var builder = DistributedApplication.CreateBuilder(args);\nvar cache = builder.AddRedis(\"cache\");\nbuilder.AddProject<Projects.Shop_Api>(\"api\").WithReference(cache);\nbuilder.Build().Run();\n",
    );
    commit("Add the shop");
    // The project AppHost becomes a file-based one, a directory up.
    git(&["rm", "-q", "-r", "samples/shop/Shop.AppHost"]);
    write(
        "samples/shop/apphost.cs",
        "#:sdk Aspire.AppHost.Sdk\n#:project Shop.Api\nvar builder = DistributedApplication.CreateBuilder(args);\nvar cache = builder.AddRedis(\"cache\");\nbuilder.AddProject<Projects.Shop_Api>(\"api\").WithReference(cache);\nbuilder.Build().Run();\n",
    );
    commit("Convert the AppHost to a file-based app");
    let runner = crate::runtime::Runner::new(root.clone(), false);
    let candidates = crate::explore::candidates(&runner, &root).unwrap();
    let definition = &candidates
        .iter()
        .find(|candidate| candidate["extractor"] == "aspire-app-model")
        .unwrap_or_else(|| panic!("{candidates:?}"))["definition"];
    // The revision before the conversion, read as the runner reads it: its Git objects, within the scope resolved
    // against its own files.
    let tree = output(&["rev-parse", "HEAD~1^{tree}"]).trim().to_owned();
    let files: Vec<String> = output(&["ls-tree", "-r", "--name-only", &tree])
        .lines()
        .map(str::to_owned)
        .collect();
    let declared = crate::runtime::definition_scope(definition).expect("a scoped proposal");
    let scope = crate::runtime::scope::expand(&declared, &files);
    // Git's own spelling of its directory: on Windows the canonical root is a verbatim path (`\\?\C:\…`), which Git
    // doesn't take as a repository.
    let directory = output(&["rev-parse", "--absolute-git-dir"]).trim().to_owned();
    // The scope holds the older revision's AppHost, wherever it is.
    let older: Vec<&String> = files.iter().filter(|file| file.starts_with("samples/shop/Shop.AppHost/")).collect();
    assert!(!older.is_empty());
    for file in older {
        assert!(
            scope.iter().any(|path| file == path || file.starts_with(&format!("{path}/"))),
            "{file} is outside {scope:?}"
        );
    }
    // Its extraction is drawn by the built-in's program, where it is published and a .NET 10 runtime is on PATH.
    if !aspire_program_runs() {
        return;
    }
    let request = json!({
        "protocolVersion": 0,
        "projection": {"id": definition["id"], "definition": definition},
        "repository": {
            "mode": "git-objects",
            "git": {"directory": directory, "tree": tree},
            "scope": scope,
            "declaredScope": declared,
            "revision": {"kind": "commit", "ref": "HEAD~1", "commit": "0".repeat(40), "dirty": false},
        },
        "capabilities": {"trusted": false, "network": false},
    });
    let cx = projections_extractor_sdk::Context::new("aspire-app-model", request).unwrap();
    let extraction = projections_extractor_catalog::collect("aspire-app-model", &cx).unwrap();
    let ids: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|entity| entity["id"].as_str())
        .filter(|id| id.starts_with("app-host:"))
        .collect();
    // The older revision's AppHost, at its own path, so a comparison draws it moved rather than only the new one added.
    assert_eq!(ids, ["app-host:samples/shop/Shop.AppHost"], "{extraction}");
}

/// Whether `aspire-app-model`'s program can run here: published (`node packages/extractors/dotnet-support/scripts/publish.mjs`),
/// with a .NET 10 runtime on PATH. The native .NET suites (`PROJECTIONS_NATIVE_DOTNET=1`) require it.
fn aspire_program_runs() -> bool {
    let published = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../extractors/sdk-dotnet/cmd/publish/Projections.AspireAppModel.dll")
        .is_file();
    let runtime = std::process::Command::new("dotnet")
        .arg("--list-runtimes")
        .output()
        .is_ok_and(|output| {
            String::from_utf8_lossy(&output.stdout).lines().any(|line| {
                line.strip_prefix("Microsoft.NETCore.App ")
                    .and_then(|version| version.split('.').next()?.parse::<u32>().ok())
                    .is_some_and(|major| major >= 10)
            })
        });
    let required = ["PROJECTIONS_NATIVE_DOTNET", "PROJECTIONS_NATIVE_TESTS"]
        .iter()
        .any(|name| std::env::var(name).as_deref() == Ok("1"));
    assert!(
        !required || (published && runtime),
        "aspire-app-model's program needs publishing and a .NET 10 runtime"
    );
    published && runtime
}

#[test]
fn an_extraction_is_done_with_after_the_last_cell_reading_it() {
    // A revision two changes share is read by both, and the second is the last.
    let uses = super::cache::Uses::new(["shared", "shared", "once"].map(str::to_owned));
    assert!(!uses.done("shared"));
    assert!(uses.done("once"));
    assert!(uses.done("shared"));
    // A key no cell reads, or one already done with, is never done again.
    assert!(!uses.done("shared"));
    assert!(!uses.done("unknown"));
}

/// A repository whose `changes` commits each have their own tree, defining the pure projection `api`, whose extractor
/// prints one small extraction; and a runner for it whose persistent cache is under `cache`.
#[cfg(unix)]
fn api_repository(root: &std::path::Path, cache: &std::path::Path, changes: usize) -> crate::runtime::Runner {
    let git = repository(root);
    let extraction =
        r#"{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"one","kind":"item","label":"one"}],"relationships":[]}"#;
    std::fs::create_dir_all(root.join(".projections")).unwrap();
    std::fs::write(
        root.join(".projections/api.json"),
        json!({"id": "api", "renderer": "graph", "execution": {"determinism": "pure"},
            "extractor": {"command": ["/bin/sh", "-c", format!("printf '%s' '{extraction}'")]}})
        .to_string(),
    )
    .unwrap();
    for number in 1..=changes {
        std::fs::write(root.join("file.txt"), number.to_string()).unwrap();
        git(&["add", "."]);
        git(&["commit", "-q", "-m", &format!("Change (#{number})")]);
    }
    crate::runtime::Runner::new(root.to_path_buf(), true).with_cache_base(cache)
}

/// Sweeps `changes` with `api` into `cache`, one revision at a time: how many cells it reported, and the most
/// extractions the cache held while it reported one.
#[cfg(unix)]
fn sweep_api(runner: &crate::runtime::Runner, changes: Vec<Change>, cache: &Cache) -> (usize, usize) {
    let cells = std::sync::Mutex::new(Vec::new());
    let held = std::sync::atomic::AtomicUsize::new(0);
    super::run(
        runner,
        super::Request {
            projections: vec!["api".to_owned()],
            changes,
            cache,
            concurrency: 1,
            stop_early: super::StopEarly::Never,
            reuse: None,
            sampling: None,
        },
        &|_| {},
        &|cell| {
            held.fetch_max(cache.len(), std::sync::atomic::Ordering::SeqCst);
            cells.lock().unwrap().push(cell.value);
        },
    )
    .unwrap();
    let cells = cells.into_inner().unwrap();
    assert!(cells.iter().all(|cell| cell["status"] != "failed"), "{cells:?}");
    (cells.len(), held.into_inner())
}

#[test]
#[cfg(unix)]
fn a_sweep_for_one_command_holds_a_change_s_extractions_not_every_change_s() {
    const CHANGES: usize = 6;
    let (repository, persistent) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let runner = api_repository(repository.path(), persistent.path(), CHANGES);
    let changes = super::changes(&runner, repository.path(), CHANGES, None).unwrap();
    assert_eq!(changes.len(), CHANGES);

    // However many changes it sweeps, it holds only the two revisions of the change it reports, then nothing.
    let cache = Cache::for_one_sweep();
    assert_eq!(sweep_api(&runner, changes.clone(), &cache), (CHANGES, 2));
    assert_eq!(cache.len(), 0);

    // A shared cache keeps every revision for the sweeps after it.
    let shared = Cache::default();
    assert_eq!(sweep_api(&runner, changes, &shared), (CHANGES, CHANGES + 1));
    assert_eq!(shared.len(), CHANGES + 1);
}

#[test]
fn a_cells_counts_read_entities_then_relationships() {
    let counts = json!({"entities": {"added": 12, "modified": 1}, "relationships": {"added": 1, "removed": 2}});
    assert_eq!(
        super::counts::text(&counts),
        "12 added, 1 modified, 1 relationship added, 2 relationships removed"
    );
    assert_eq!(super::counts::text(&json!({"entities": {}, "relationships": {}})), "no changes");
}

#[test]
#[cfg(unix)]
fn comparing_a_change_again_holds_only_its_comparison() {
    let (repository, persistent) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let runner = api_repository(repository.path(), persistent.path(), 3);
    let changes = super::changes(&runner, repository.path(), 3, None).unwrap();
    // As adopt compares the changes it draws again, one after another: each time, none of their extractions stay.
    let cache = Cache::for_one_sweep();
    for change in &changes {
        super::run::comparison_with(&runner, "api", change, &cache).unwrap();
        assert_eq!(cache.len(), 0);
    }
}

#[test]
fn what_the_run_borrowed_is_said_once_after_the_reason() {
    let borrowed = "This commit's lockfiles differ from the working tree's (package-lock.json), and it used the working tree's packages.";
    let failed = |stderr: &str| {
        anyhow::Error::from(crate::runtime::ProcessFailure::exited(
            "node exited with exit status: 1",
            stderr,
            false,
        ))
        .context(crate::runtime::Circumstance(borrowed.to_owned()))
    };
    // A line of stderr chosen as the reason: what the run borrowed follows it.
    let located = super::run::failure(&failed("Loading\nsrc/a.ts:3: TS2304: Cannot find name 'x'.\n"));
    assert_eq!(located["reason"], format!("src/a.ts:3: TS2304: Cannot find name 'x'. {borrowed}"));
    // The runner's own reason, which says it already: once.
    let plain = super::run::failure(&failed("cannot read the schema\n"));
    assert_eq!(plain["reason"], plain["error"]);
    assert_eq!(plain["reason"].as_str().unwrap().matches(borrowed).count(), 1, "{plain}");
}

#[test]
fn kept_results_remember_blocked_candidates_until_a_sweep_tries_them_again() {
    let failed = |id: &str| json!({"projection": id, "before": "b", "after": "a", "status": "failed", "error": "No `typescript` package"});
    let ran = |id: &str| json!({"projection": id, "before": "b", "after": "a", "status": "unchanged"});
    // Environmental projections have no digests, so no cells are kept; whether they were blocked is.
    let first = super::Results::new(&[], &[failed("nuxt"), failed("kafka")], false);
    assert_eq!(first.blocked_here().keys().collect::<Vec<_>>(), ["kafka", "nuxt"]);
    // Kept by project: the file is the repository's, and another project's `nuxt` is another candidate.
    let mut first = first;
    first
        .blocked
        .insert("apps/other".to_owned(), [("nuxt".to_owned(), "Elsewhere".to_owned())].into());
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("results.json");
    super::results::keep_at(&path, &first).unwrap();
    let kept = super::results::latest_at(&path).unwrap();
    assert_eq!(kept.blocked_here()["nuxt"], "No `typescript` package");
    // A later sweep that tried one replaces what it says of that one only, in its own project.
    let merged = kept.with(super::Results::new(&[], &[ran("nuxt")], false));
    assert_eq!(merged.blocked_here().keys().collect::<Vec<_>>(), ["kafka"]);
    assert_eq!(merged.blocked["apps/other"]["nuxt"], "Elsewhere");
}

#[test]
fn kept_results_remember_which_blocked_candidates_an_offline_sweep_found() {
    let failed = |id: &str| json!({"projection": id, "before": "b", "after": "a", "status": "failed", "error": "dotnet build failed"});
    let ran = |id: &str| json!({"projection": id, "before": "b", "after": "a", "status": "unchanged"});
    // Swept offline, a network need may be why they failed; `adopt` reads that from the kept results.
    let offline = super::Results::new(&[], &[failed("dotnet-di"), failed("dotnet-public-api")], true);
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("results.json");
    super::results::keep_at(&path, &offline).unwrap();
    let kept = super::results::latest_at(&path).unwrap();
    assert_eq!(kept, offline, "read back as they were");
    assert!(kept.blocked_offline_here("dotnet-di") && kept.blocked_offline_here("dotnet-public-api"));
    let online = super::Results::new(&[], &[failed("dotnet-di")], false);
    super::results::keep_at(&path, &online).unwrap();
    assert_eq!(super::results::latest_at(&path), Some(online), "an online sweep's too");
    // A later online sweep that finds one blocked again replaces its mode, and leaves the other's.
    let merged = kept.with(super::Results::new(&[], &[failed("dotnet-di")], false));
    assert!(!merged.blocked_offline_here("dotnet-di"));
    assert!(merged.blocked_offline_here("dotnet-public-api"));
    // One no longer blocked is neither.
    let merged = merged.with(super::Results::new(&[], &[ran("dotnet-public-api")], true));
    assert!(!merged.blocked_offline_here("dotnet-public-api"));
    // A file from before the mode was kept has none: its candidates count as found online.
    let older = json!({"format": "projections.sweep-results", "version": 0, "cliVersion": super::results::cli_version(),
        "projections": {}, "blocked": {"": {"dotnet-di": "dotnet build failed"}}});
    std::fs::write(&path, older.to_string()).unwrap();
    assert!(super::results::latest_at(&path).is_some_and(|older| !older.blocked_offline_here("dotnet-di")));
}
