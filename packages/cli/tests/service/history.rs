//! Pairs from history, and sweeps across recent commits.

use std::{fs, time::Duration};

use serde_json::{Value, json};

use crate::{
    common::{Fixture, commit, commit_all, git},
    conformance::conforms,
};

#[tokio::test]
async fn pairs_list_history_and_choose_a_default_with_changes() {
    let fixture = Fixture::new(true, false, false).await;
    let repo = fixture.root.join("repo");
    // One commit: nothing to compare, so the default is HEAD alone.
    let first = pairs(&fixture).await;
    assert_eq!(first["default"]["after"], "HEAD");
    assert!(first["default"].get("before").is_none());

    git(&repo, &["tag", "v1"]);
    fs::write(repo.join("data.txt"), "a\n").unwrap();
    git(&repo, &["add", "data.txt"]);
    commit(&repo, "Add data");
    git(&repo, &["tag", "v2"]);
    // HEAD is tagged: the previous tag to it.
    let tagged = pairs(&fixture).await;
    assert_eq!(tagged["default"]["source"], "tag");
    assert_eq!(
        (tagged["default"]["before"].as_str(), tagged["default"]["after"].as_str()),
        (Some("v1"), Some("v2"))
    );
    assert_eq!(tagged["tags"].as_array().unwrap().len(), 2);
    assert!(
        tagged["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["source"] == "parent")
    );

    // A commit that changes no file: its pairs would compare identical sides.
    commit(&repo, "Empty");
    let empty = pairs(&fixture).await;
    assert!(
        empty["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["identical"] == false),
        "{}",
        empty["suggestions"]
    );
    assert_eq!(empty["default"]["source"], "head");

    // On a feature branch: since the merge base with the default branch.
    git(&repo, &["checkout", "--quiet", "-b", "feature"]);
    fs::write(repo.join("data.txt"), "b\n").unwrap();
    git(&repo, &["add", "data.txt"]);
    commit(&repo, "Change data");
    let feature = pairs(&fixture).await;
    assert_eq!(feature["head"]["branch"], "feature");
    assert_eq!(feature["defaultBranch"], "master");
    assert_eq!(feature["default"]["source"], "merge-base");
    assert_eq!(feature["default"]["before"], feature["mergeBase"]);
    assert_eq!(feature["default"]["after"], "working-tree");
    assert_eq!(feature["default"]["label"], "feature since master");
    // The view the default opens on, described once for every surface, names both sides and counts the commits.
    let described = view(&fixture, "projection=example&choices=true").await;
    assert_eq!(described["choice"]["id"], "branch");
    assert_eq!(described["text"], "Branch changes · master → your files · 1 commit");
    assert_eq!(
        (described["base"]["ref"].as_str(), described["commits"].as_u64()),
        (Some("master"), Some(1))
    );
    assert_eq!(described["base"]["mergeBase"], feature["mergeBase"]);
    let compact = view(&fixture, "choice=last-commit&verbosity=compact").await;
    assert_eq!(compact["text"], "Last commit");
    assert_eq!(fixture.get("/api/view?opening=sideways").await.status, 400);
    assert_eq!(described["base"]["ahead"], 1);
    // The other facts hosts ask the CLI for instead of Git: changed files, a definition's edits, a scope's identity
    // and the open pull requests (none to list without a remote).
    let changed = fixture.get("/api/files?from=master&to=working-tree").await.json();
    conforms("files", &changed);
    assert_eq!(changed["files"], json!(["data.txt"]));
    let scoped = fixture
        .get(&format!(
            "/api/scoped-tree?tree={}&scope=%5B%22data.txt%22%5D",
            changed["to"].as_str().unwrap()
        ))
        .await
        .json();
    conforms("scopedTree", &scoped);
    conforms("definitionEdits", &fixture.get("/api/definition-edits").await.json());
    let pulls = fixture.get("/api/pulls").await.json();
    conforms("pulls", &pulls);
    assert_eq!(
        (pulls["available"].as_bool(), pulls["reason"].as_str()),
        (Some(false), Some("this repository has no remote"))
    );
    assert!(
        feature["branches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|branch| branch["name"] == "feature" && branch["current"] == true)
    );

    // Bookmarks come first, except one whose sides are identical; other projections' are listed, not suggested.
    fs::write(
        repo.join(".projections-bookmarks.json"),
        serde_json::to_vec(&json!({"format": "projections.bookmarks", "version": 0, "bookmarks": [
            {"id": "same", "title": "Same", "projectionId": "example", "before": "v2", "after": "v2"},
            {"id": "release", "title": "v1 → v2", "projectionId": "example", "before": "v1", "after": "v2"},
            {"id": "other", "title": "Other", "projectionId": "other", "before": "v1", "after": "v2"},
        ]}))
        .unwrap(),
    )
    .unwrap();
    let bookmarked = pairs(&fixture).await;
    assert_eq!(bookmarked["bookmarks"].as_array().unwrap().len(), 3);
    assert_eq!(bookmarked["default"]["bookmark"], "release");
    assert_eq!(bookmarked["default"]["label"], "v1 → v2");
    let suggested: Vec<&Value> = bookmarked["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["source"] == "bookmark")
        .collect();
    assert_eq!(suggested.len(), 2);
    let same = suggested.iter().find(|item| item["bookmark"] == "same").unwrap();
    assert_eq!(same["identical"], true, "{}", bookmarked["suggestions"]);

    // A bookmark that runs backwards (After older than Before) is listed and flagged, but never the default.
    fs::write(
        repo.join(".projections-bookmarks.json"),
        serde_json::to_vec(&json!({"format": "projections.bookmarks", "version": 0, "bookmarks": [
            {"id": "reversed", "title": "v2 → v1", "projectionId": "example", "before": "v2", "after": "v1"},
        ]}))
        .unwrap(),
    )
    .unwrap();
    let reversed = pairs(&fixture).await;
    let listed = reversed["suggestions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["bookmark"] == "reversed")
        .unwrap();
    assert_eq!(listed["backwards"], true, "{}", reversed["suggestions"]);
    assert_ne!(reversed["default"]["bookmark"], "reversed");
    assert!(reversed["default"].get("backwards").is_none());
    assert!(
        reversed["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["source"] != "bookmark")
            .all(|item| item.get("backwards").is_none()),
        "{}",
        reversed["suggestions"]
    );

    // Offline review has no history.
    let offline = Fixture::new(false, true, false).await;
    assert_eq!(offline.get("/api/pairs").await.status, 403);
    assert_eq!(offline.get("/api/view").await.status, 403);
}

#[tokio::test]
async fn held_branch_view_describes_its_committed_after() {
    let fixture = Fixture::new(true, false, false).await;
    let repo = fixture.root.join("repo");
    git(&repo, &["checkout", "--quiet", "-b", "feature"]);
    fs::write(repo.join("feature.txt"), "held\n").unwrap();
    let after = commit_all(&repo);
    fs::write(repo.join("feature.txt"), "newer\n").unwrap();
    commit_all(&repo);
    fs::write(repo.join("draft.txt"), "uncommitted\n").unwrap();

    let held = view(&fixture, &format!("choice=branch&before=master&after={after}&hold=true")).await;
    assert_eq!(held["pair"]["after"], after);
    assert_eq!(held["commits"], 1);
    assert_eq!(held["choice"]["size"], "1 commit");
    assert_eq!(held["choice"]["fact"], "1 commit");
    let after_name = held["after"]["name"].as_str().unwrap();
    assert_eq!(held["text"], format!("Branch changes · master → {after_name} · 1 commit"));

    let live = view(&fixture, "choice=branch").await;
    assert_eq!(live["pair"]["after"], "working-tree");
    assert_eq!(live["commits"], 2);
    assert_eq!(live["choice"]["size"], "2 commits + 1 uncommitted");
}

/// `GET /api/view?{query}`, which must conform.
async fn view(fixture: &Fixture, query: &str) -> Value {
    let view = fixture.get(&format!("/api/view?{query}")).await.json();
    conforms("view", &view);
    view
}

/// `GET /api/pairs?projection=example`, which must conform.
async fn pairs(fixture: &Fixture) -> Value {
    let pairs = fixture.get("/api/pairs?projection=example").await.json();
    conforms("pairs", &pairs);
    pairs
}

async fn finished_sweep(fixture: &Fixture, body: Value) -> Value {
    let started = fixture
        .request("POST", "/api/sweep", fixture.auth(), &serde_json::to_vec(&body).unwrap())
        .await;
    assert_eq!(started.status, 202);
    conforms("sweepStart", &started.json());
    let id = started.json()["id"].as_str().unwrap().to_owned();
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        let response = fixture.get("/api/sweep").await.json();
        conforms("sweep", &response);
        let sweep = response["sweep"].clone();
        assert_eq!(sweep["id"], id.as_str());
        if sweep["status"] != "running" {
            return sweep;
        }
        assert!(std::time::Instant::now() < deadline, "the sweep never finished: {sweep}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[tokio::test]
async fn sweeps_run_projections_across_recent_commits() {
    let fixture = Fixture::new(true, false, false).await;
    let none = fixture.get("/api/sweep").await.json();
    conforms("sweep", &none);
    assert_eq!(none["sweep"], Value::Null);
    let repo = fixture.root.join("repo");
    for (index, message) in ["Add data", "Change data (#4)"].into_iter().enumerate() {
        fs::write(repo.join("data.txt"), format!("{index}\n")).unwrap();
        git(&repo, &["add", "data.txt"]);
        commit(&repo, message);
    }
    let sweep = finished_sweep(&fixture, json!({"projections": ["example"], "last": 5})).await;
    assert_eq!(sweep["status"], "completed", "{sweep}");
    let changes = sweep["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 2, "{changes:?}");
    assert_eq!(changes[0]["number"], 4);
    assert_eq!(changes[0]["kind"], "commit");
    assert_eq!(sweep["projections"][0]["status"], "ready");
    let cells = sweep["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 2);
    // The fixture extractor prints the same state every time.
    assert!(cells.iter().all(|cell| cell["status"] == "unchanged"), "{cells:?}");
    // Only changed cells have a thumbnail.
    let query = format!(
        "/api/sweep/thumbnail?projection=example&before={}&after={}",
        changes[0]["before"].as_str().unwrap(),
        changes[0]["after"].as_str().unwrap()
    );
    assert_eq!(fixture.get(&query).await.status, 404);
    assert_eq!(fixture.get("/api/sweep/thumbnail").await.status, 400);
    // A color mode: light (the default) or dark, nothing else; `theme` is its former name.
    assert_eq!(fixture.get(&format!("{query}&color-mode=dark")).await.status, 404);
    assert_eq!(fixture.get(&format!("{query}&color-mode=purple")).await.status, 400);
    assert_eq!(fixture.get(&format!("{query}&theme=dark")).await.status, 404);
    assert_eq!(fixture.get(&format!("{query}&theme=purple")).await.status, 400);

    // Bad requests are refused before any work.
    for body in [json!({"last": 0}), json!({"last": 101}), json!({"projections": "example"})] {
        let refused = fixture
            .request("POST", "/api/sweep", fixture.auth(), &serde_json::to_vec(&body).unwrap())
            .await;
        assert_eq!(refused.status, 400, "{body}");
    }
}

#[tokio::test]
async fn sweeps_take_pairs_and_stop_when_asked() {
    let fixture = Fixture::new(true, false, false).await;
    let repo = fixture.root.join("repo");
    for (index, message) in ["One", "Two", "Three"].into_iter().enumerate() {
        fs::write(repo.join("data.txt"), format!("{index}\n")).unwrap();
        git(&repo, &["add", "data.txt"]);
        commit(&repo, message);
    }
    // Only the pairs (a bookmark, say), at their commits; one that names no commit here is left out.
    let sweep = finished_sweep(
        &fixture,
        json!({"projections": ["example"], "last": 0, "pairs": [
            {"before": "HEAD~2", "after": "HEAD", "title": "Two steps"},
            {"before": "no-such-ref", "after": "HEAD"},
        ]}),
    )
    .await;
    assert_eq!(sweep["status"], "completed", "{sweep}");
    let changes = sweep["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "{changes:?}");
    assert_eq!(changes[0]["kind"], "pair");
    assert_eq!(changes[0]["title"], "Two steps");
    assert_eq!(changes[0]["after"].as_str().unwrap().len(), 40);
    assert_eq!(sweep["cells"].as_array().unwrap().len(), 1);
    // Cancel answers with the sweep as it stands.
    let cancelled = fixture
        .request(
            "POST",
            "/api/sweep",
            fixture.auth(),
            &serde_json::to_vec(&json!({"cancel": true})).unwrap(),
        )
        .await;
    assert_eq!(cancelled.status, 202);
    conforms("sweep", &cancelled.json());
    assert_eq!(cancelled.json()["sweep"]["id"], sweep["id"]);
    for body in [json!({"pairs": [{"before": "HEAD"}]}), json!({"last": 0}), json!({"pairs": "HEAD"})] {
        let refused = fixture
            .request("POST", "/api/sweep", fixture.auth(), &serde_json::to_vec(&body).unwrap())
            .await;
        assert_eq!(refused.status, 400, "{body}");
    }
}

#[tokio::test]
async fn sweeps_skip_projections_that_need_trust() {
    let fixture = Fixture::new(false, false, false).await;
    commit(&fixture.root.join("repo"), "Second");
    let sweep = finished_sweep(&fixture, json!({"projections": ["example"]})).await;
    assert_eq!(sweep["status"], "completed", "{sweep}");
    assert_eq!(sweep["projections"][0]["status"], "trust");
    assert_eq!(sweep["cells"], json!([]));
}
