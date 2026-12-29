//! The agent viewer's server (`projections view`): its token, its loopback
//! `Host` check, the routes it forwards and refuses, the view state pages poll
//! and report to, and `open_projection`'s choices.

mod support;

use std::{fs, path::Path, process::Command, sync::Arc, time::Duration};

use projections_cli::{
    service::{InspectorOptions, Service},
    view::{Viewer, ViewerOptions, client, registry},
};
use serde_json::{Value, json};
use uuid::Uuid;

#[path = "../src/test_support.rs"]
mod test_support;

fn git(root: &Path, arguments: &[&str]) {
    git_output(root, arguments);
}

/// Runs Git in `root` and returns what it printed, trimmed.
fn git_output(root: &Path, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .args(["--no-pager", "-c", "core.hooksPath=/dev/null"])
        .args(["-c", "user.name=Viewer Fixture", "-c", "user.email=fixture@example.invalid"])
        .args(arguments)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .current_dir(root)
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn assets(root: &Path) {
    fs::create_dir_all(root.join("engine")).unwrap();
    fs::write(root.join("mount.js"), "export {};").unwrap();
    fs::write(root.join("mount.css"), "body{margin:0}").unwrap();
    fs::create_dir_all(root.join("engine/constants")).unwrap();
    for name in ["worker-entry.js", "wasm-transport.js", "transport.js", "constants/worker.js"] {
        fs::write(root.join("engine").join(name), "export {};").unwrap();
    }
    fs::write(root.join("engine/engine.wasm"), b"\0asm\x01\0\0\0").unwrap();
}

struct Fixture {
    root: std::path::PathBuf,
    repo: std::path::PathBuf,
    viewer: Viewer,
    service: Arc<Service>,
}

impl Fixture {
    async fn new() -> Self {
        Self::with(false, |_| {}).await
    }

    /// A fixture whose repository `prepare` adds to, with a service that may run repository code.
    async fn with(trust: bool, prepare: impl FnOnce(&Path)) -> Self {
        Self::starting(trust, None, prepare).await
    }

    /// [`Fixture::with`], its viewer applying the definition from `definition_revision` (`view --definition-revision`).
    async fn starting(trust: bool, definition_revision: Option<&str>, prepare: impl FnOnce(&Path)) -> Self {
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("view-test-{}", Uuid::new_v4()));
        let repo = root.join("repo");
        assets(&root.join("assets"));
        fs::create_dir_all(repo.join(".github/projections")).unwrap();
        fs::create_dir_all(repo.join("packages/a")).unwrap();
        fs::write(
            repo.join("package.json"),
            r#"{"name": "root", "private": true, "workspaces": ["packages/*"]}"#,
        )
        .unwrap();
        fs::write(repo.join("packages/a/package.json"), r#"{"name": "a", "version": "1.0.0"}"#).unwrap();
        fs::write(
            repo.join(".github/projections/packages.json"),
            r#"{"id": "packages", "title": "Package map", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
        )
        .unwrap();
        prepare(&repo);
        git(&repo, &["init", "--quiet", "--initial-branch=main"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "--quiet", "-m", "Add the package map"]);
        fs::write(repo.join("packages/a/package.json"), r#"{"name": "a", "version": "2.0.0"}"#).unwrap();
        git(&repo, &["commit", "--quiet", "-am", "Bump a"]);
        let service = Arc::new(
            Service::new(InspectorOptions {
                repo: repo.clone(),
                trust,
                document: None,
                custom_renderers: false,
                renderer_bundle: None,
                assets: root.join("assets"),
                fixtures: None,
                executable: Some(env!("CARGO_BIN_EXE_projections").into()),
                explore: None,
                candidates: Vec::new(),
                execution: crate::support::policy(),
            })
            .await
            .unwrap(),
        );
        let viewer = Viewer::start(
            service.clone(),
            ViewerOptions {
                port: 0,
                listener: None,
                idle: None,
                definition_revision: definition_revision.map(str::to_owned),
                token: None,
                frame_ancestors: None,
            },
        )
        .unwrap();
        Self {
            root,
            repo,
            viewer,
            service,
        }
    }

    async fn request(&self, method: &str, path: &str, body: Option<&Value>) -> client::Response {
        client::request(self.endpoint(), method, path, body, Duration::from_secs(30))
            .await
            .unwrap()
    }

    /// The viewer, with its control key, as the CLI reaches it.
    fn endpoint(&self) -> client::Endpoint<'_> {
        client::Endpoint {
            url: self.viewer.url(),
            control: Some(self.viewer.control_key()),
        }
    }

    async fn close(self) {
        self.viewer.close().await;
        self.service.close().await;
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A raw request to the viewer's port, without its token or with another `Host`.
async fn raw(url: &str, path: &str, host: Option<&str>) -> u16 {
    let answer = raw_answer(url, path, host).await;
    answer.split(' ').nth(1).unwrap().parse().unwrap()
}

/// [`raw`]'s whole answer: its status line, headers and body.
async fn raw_answer(url: &str, path: &str, host: Option<&str>) -> String {
    let address = url.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    let host = host.unwrap_or(&address);
    raw_request(url, &format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n")).await
}

/// Sends `request` as it is, its request line and headers included, to the viewer's port: its whole answer.
async fn raw_request(url: &str, request: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let address = url.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    let mut stream = tokio::net::TcpStream::connect(&address).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.unwrap();
    answer
}

/// The status of an answer [`raw_request`] read.
fn status_of(answer: &str) -> u16 {
    answer.split(' ').nth(1).unwrap().parse().unwrap()
}

#[tokio::test]
async fn requests_need_the_token_and_a_loopback_host() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    let token = url.trim_end_matches('/').rsplit('/').next().unwrap().to_owned();
    assert_eq!(raw(&url, "/", None).await, 404);
    assert_eq!(raw(&url, "/mount.js", None).await, 404);
    assert_eq!(raw(&url, &format!("/{}/", "0".repeat(64)), None).await, 404);
    assert_eq!(raw(&url, &format!("/{token}x/"), None).await, 404);
    assert_eq!(raw(&url, &format!("/{token}/"), Some("attacker.example")).await, 403);
    assert_eq!(raw(&url, &format!("/{token}/"), None).await, 200);
    // Nearly loopback is not loopback; no Host at all, or a request line naming another host, is refused too.
    let address = url.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    let port = address.rsplit(':').next().unwrap();
    assert_eq!(raw(&url, &format!("/{token}/"), Some(&format!("localhost.:{port}"))).await, 403);
    let hostless = raw_request(&url, &format!("GET /{token}/ HTTP/1.1\r\nConnection: close\r\n\r\n")).await;
    assert!(matches!(status_of(&hostless), 400 | 403), "{hostless}");
    let elsewhere = raw_request(
        &url,
        &format!("GET http://attacker.example/{token}/ HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert_eq!(status_of(&elsewhere), 403, "{elsewhere}");
    let absolute = raw_request(
        &url,
        &format!("GET http://{address}/{token}/ HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert_eq!(status_of(&absolute), 200, "a request line naming this server is fine");
    // Without its trailing slash, the page's relative script would fall outside the token: it redirects to it.
    let answer = raw_answer(&url, &format!("/{token}?viewer=side"), None).await;
    assert!(answer.starts_with("HTTP/1.1 308"), "{answer}");
    assert!(
        answer
            .to_ascii_lowercase()
            .contains(&format!("location: /{token}/?viewer=side\r\n")),
        "{answer}"
    );
    // Only the page itself and pages on loopback may frame it, unless more are asked for.
    let page = raw_answer(&url, &format!("/{token}/"), None).await;
    assert!(
        page.contains("frame-ancestors 'self' http://127.0.0.1:* http://localhost:*;"),
        "{page}"
    );
    let page = fixture.request("GET", "", None).await;
    assert_eq!(page.status, 200);
    assert!(page.content_type.starts_with("text/html"));
    assert!(String::from_utf8_lossy(&page.body).contains("./viewer.js"));
    assert_eq!(fixture.request("GET", "mount.js", None).await.status, 200);
    fixture.close().await;
}

#[tokio::test]
async fn the_link_shows_the_viewer_but_only_the_control_key_drives_it() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    let request = |control: Option<String>, method: &'static str, path: &'static str| {
        let url = url.clone();
        async move {
            let endpoint = client::Endpoint {
                url: &url,
                control: control.as_deref(),
            };
            client::request(endpoint, method, path, Some(&json!({})), Duration::from_secs(30))
                .await
                .unwrap()
        }
    };
    // With the link alone, or another key, no control answers: a page holding the URL can't drive the viewer.
    for control in [None, Some("0".repeat(64)), Some(String::new())] {
        for (method, path) in [
            ("GET", "control/defaults"),
            ("POST", "control/show"),
            ("POST", "control/refresh"),
            ("POST", "control/stop"),
            ("POST", "control/tool/open_projection"),
            ("POST", "control/tool/current_view"),
        ] {
            let refused = request(control.clone(), method, path).await;
            assert_eq!(refused.status, 403, "{method} {path} with {control:?}");
            assert!(String::from_utf8_lossy(&refused.body).contains("control key"), "it says why");
        }
    }
    // Paths that spell a control endpoint another way, and other methods, without the key: refused, never answered.
    let token = url.trim_end_matches('/').rsplit('/').next().unwrap().to_owned();
    let address = url.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    let key = fixture.viewer.control_key().to_owned();
    let send = |method: &str, path: String, headers: &str| {
        let url = url.clone();
        let request = format!(
            "{method} {path} HTTP/1.1\r\nHost: {address}\r\n{headers}Content-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
        );
        async move { raw_request(&url, &request).await }
    };
    for (method, path) in [
        ("POST", format!("/{token}//control/stop")),
        ("POST", format!("/{token}/%63ontrol/stop")),
        ("POST", format!("/{token}/control/../control/stop")),
        ("POST", format!("/{token}/control/./stop")),
        ("HEAD", format!("/{token}/control/state")),
        ("OPTIONS", format!("/{token}/control/state")),
        ("OPTIONS", format!("/{token}/control/stop")),
        ("PUT", format!("/{token}/control/stop")),
    ] {
        let answer = send(method, path.clone(), "").await;
        assert!(matches!(status_of(&answer), 403 | 404), "{method} {path}: {answer}");
    }
    // The key only as the one exact header: not another scheme's case, not with two spaces, not twice.
    for headers in [
        format!("Authorization: bearer {key}\r\n"),
        format!("Authorization: Bearer  {key}\r\n"),
        format!("Authorization: Bearer {key}x\r\n"),
        format!("Authorization: Bearer {key}\r\nAuthorization: Bearer {key}\r\n"),
        format!("Authorization: Bearer {}\r\nAuthorization: Bearer {key}\r\n", "0".repeat(64)),
        format!("Authorization: Bearer {key}\r\nAuthorization: Bearer {}\r\n", "0".repeat(64)),
    ] {
        let answer = send("POST", format!("/{token}/control/stop"), &headers).await;
        assert_eq!(status_of(&answer), 403, "{headers:?}: {answer}");
    }
    // Trailing whitespace isn't part of a header's value in HTTP: with the right key, it is the right key.
    let answer = send(
        "GET",
        format!("/{token}/control/defaults"),
        &format!("Authorization: Bearer {key}\t\r\n"),
    )
    .await;
    assert_eq!(status_of(&answer), 200, "{answer}");
    assert!(!fixture.viewer.closing(), "an unkeyed stop stops nothing");
    // Without the key, its state says only that it runs, as which process: an earlier version's CLI probes it so, and
    // must not take a running viewer for a stale one.
    let alive = request(None, "GET", "control/state").await;
    assert_eq!(alive.status, 200);
    assert_eq!(alive.json().unwrap(), json!({"pid": std::process::id()}));
    // A page's own requests need only the link.
    assert_eq!(request(None, "GET", "view/state").await.status, 200);
    // With its key, the controls answer; nothing the viewer answers, to a page or to an agent, carries the key.
    let mut answers = Vec::new();
    for (method, path, body) in [
        ("POST", "control/show", Some(json!({"choice": "last-commit"}))),
        ("GET", "control/state", None),
        ("GET", "control/defaults", None),
        ("POST", "control/tool/current_view", Some(json!({}))),
        ("POST", "control/tool/open_projection", Some(json!({}))),
        ("POST", "control/refresh", Some(json!({}))),
        ("GET", "", None),
        ("GET", "viewer.js", None),
        ("GET", "view/state", None),
        ("GET", "api/definitions?ref=working-tree", None),
    ] {
        let answer = fixture.request(method, path, body.as_ref()).await;
        assert_eq!(answer.status, 200, "{method} {path}");
        answers.push(String::from_utf8_lossy(&answer.body).into_owned());
    }
    answers.push(raw_answer(&url, "/", None).await);
    assert_ne!(key, "");
    assert!(!url.contains(&key), "the key is never in the URL");
    for answer in &answers {
        assert!(!answer.contains(&key), "{answer}");
    }
    fixture.close().await;
}

#[tokio::test]
async fn a_page_post_must_say_it_is_json() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    let token = url.trim_end_matches('/').rsplit('/').next().unwrap().to_owned();
    let address = url.trim_start_matches("http://").split('/').next().unwrap().to_owned();
    let report = r#"{"page": "p1", "generation": 0, "selection": "package:a"}"#;
    // What a web page elsewhere can send without a CORS preflight: text/plain, a form, or no type at all.
    for kind in [
        "Content-Type: text/plain\r\n",
        "Content-Type: application/x-www-form-urlencoded\r\n",
        "Content-Type: multipart/form-data; boundary=x\r\n",
        "",
    ] {
        for path in ["view/report", "view/choose", "api/jobs"] {
            let answer = raw_request(
                &url,
                &format!(
                    "POST /{token}/{path} HTTP/1.1\r\nHost: {address}\r\n{kind}Content-Length: {}\r\nConnection: close\r\n\r\n{report}",
                    report.len()
                ),
            )
            .await;
            assert_eq!(status_of(&answer), 415, "{path} as {kind:?}: {answer}");
        }
    }
    let state = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert_eq!(state["pages"], 0, "the refused report counted no page: {state}");
    // The page's own requests say so, and are answered.
    let answer = raw_request(
        &url,
        &format!(
            "POST /{token}/view/report HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{report}",
            report.len()
        ),
    )
    .await;
    assert_eq!(status_of(&answer), 200, "{answer}");
    fixture.close().await;
}

#[tokio::test]
async fn the_bare_port_says_how_to_get_the_link_without_giving_it() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    let token = url.trim_end_matches('/').rsplit('/').next().unwrap().to_owned();
    for path in ["/", "/favicon.ico", &format!("/{}/", "0".repeat(64))] {
        let answer = raw_answer(&url, path, None).await;
        assert!(answer.starts_with("HTTP/1.1 404"), "{answer}");
        assert!(answer.contains("This viewer needs its full link"), "{answer}");
        assert!(answer.contains("projections view current"), "{answer}");
        assert!(!answer.contains(&token), "the page never gives the token");
        assert!(!answer.to_ascii_lowercase().contains("location:"), "no redirect");
        assert!(answer.contains("default-src 'none'"), "no script runs: {answer}");
    }
    // Another host still learns nothing, not even that.
    let refused = raw_answer(&url, "/", Some("attacker.example")).await;
    assert!(refused.starts_with("HTTP/1.1 403") && !refused.contains("full link"), "{refused}");
    fixture.close().await;
}

#[tokio::test]
async fn the_viewer_proves_it_holds_its_token_without_giving_it() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    let token = url.trim_end_matches('/').rsplit('/').next().unwrap().to_owned();
    // A reconnecting page asks without the token, and checks the answer with the token it has.
    let challenge = projections_cli::view::address::new_challenge();
    let answer = raw_answer(&url, &format!("/proof?challenge={challenge}"), None).await;
    let body = answer.rsplit("\r\n\r\n").next().unwrap().trim();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    assert_eq!(Some(body), projections_cli::view::address::proof(&token, &challenge).as_deref());
    assert!(!answer.contains(&token), "the proof never gives the token");
    // A challenge it won't sign, and another host, get nothing.
    assert_eq!(raw(&url, "/proof?challenge=abc", None).await, 400);
    assert_eq!(raw(&url, "/proof", None).await, 400);
    assert_eq!(
        raw(&url, &format!("/proof?challenge={challenge}"), Some("attacker.example")).await,
        403
    );
    fixture.close().await;
}

#[tokio::test]
async fn a_viewer_hands_its_listening_socket_to_the_one_replacing_it() {
    let Fixture { root, viewer, service, .. } = Fixture::new().await;
    let url = viewer.url().to_owned();
    let record = registry::Record {
        url: url.clone(),
        control: Some(viewer.control_key().to_owned()),
        pid: std::process::id(),
        trust: false,
        hold_extractor: false,
        offline: false,
        theme_names: false,
        screenshot_color_mode: false,
    };
    let (port, token) = record.address().unwrap();
    let limit = Duration::from_secs(10);
    // Only with the control key.
    let refused = client::request(client::Endpoint::page(&url), "POST", "control/handover", Some(&json!({})), limit)
        .await
        .unwrap();
    assert_eq!(refused.status, 403);
    let handover = projections_cli::view::handover::take(&record).await.unwrap();
    assert_eq!(handover.token, token);
    assert_eq!(handover.listener.local_addr().unwrap().port(), port);
    // Only once, so two replacements never serve one URL.
    let again = projections_cli::view::handover::take(&record).await.unwrap_err();
    assert!(again.is::<projections_cli::view::handover::HandedOver>(), "{again:#}");
    // It serves until it is stopped; stopped, its port stays bound by the socket it handed over.
    assert!(client::proves(&url, &token, limit).await);
    viewer.close().await;
    assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err(), "the port is never free");
    let replacement = Viewer::start(
        service.clone(),
        ViewerOptions {
            port: 0,
            listener: Some(handover.listener),
            idle: None,
            definition_revision: None,
            token: Some(handover.token),
            frame_ancestors: None,
        },
    )
    .unwrap();
    assert_eq!(replacement.url(), url, "the replacement serves at the same URL");
    assert!(client::proves(&url, &token, limit).await);
    // Once the replacement stops too, the port is free (a process another test starts meanwhile may hold a copy for a
    // moment, until it runs its program).
    replacement.close().await;
    wait_for("the port to be free", || std::net::TcpListener::bind(("127.0.0.1", port)).ok());
    service.close().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn current_view_names_the_definition_the_viewer_applies_and_modes_in_host_order() {
    let fixture = Fixture::starting(false, Some("HEAD"), |_| {}).await;
    // A local edit the viewer deliberately doesn't apply.
    fs::write(
        fixture.repo.join(".github/projections/packages.json"),
        r#"{"id": "packages", "title": "Edited map", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
    )
    .unwrap();
    let shown = fixture
        .request("POST", "control/show", Some(&json!({"choice": "last-commit"})))
        .await
        .json()
        .unwrap();
    let generation = shown["state"]["generation"].clone();
    let report = json!({"page": "p1", "generation": generation, "view": {"mode": "diff", "modes": ["animated", "swipe", "diff"], "showAs": "renderer"},
        "summary": {"projection": {"id": "packages"}, "status": "ok"}});
    assert_eq!(fixture.request("POST", "view/report", Some(&report)).await.status, 200);
    let read = fixture
        .request("POST", "control/tool/current_view", Some(&json!({})))
        .await
        .json()
        .unwrap();
    let text = read["content"][0]["text"].as_str().unwrap();
    assert!(
        text.contains("\n> Definition applied: HEAD's: the definition's uncommitted edits are not applied.\n"),
        "{text}"
    );
    assert!(!text.contains("with any uncommitted edits"), "{text}");
    assert!(text.contains("\n> Mode: Diff (of Diff, Animated, Swipe).\n"), "{text}");
    assert!(
        text.contains("\nShowing: Last commit (previous commit → last commit). Before "),
        "{text}"
    );
    let description = &read["structuredContent"]["description"];
    assert_eq!(description["definition"]["source"], "revision");
    assert_eq!(description["definition"]["edits"], "edited");
    fixture.close().await;
}

#[tokio::test]
async fn the_description_follows_the_repository_as_it_moves() {
    let fixture = Fixture::new().await;
    fixture
        .request("POST", "control/show", Some(&json!({"choice": "last-commit"})))
        .await;
    let read = || async {
        fixture
            .request("POST", "control/tool/current_view", Some(&json!({})))
            .await
            .json()
            .unwrap()["structuredContent"]["description"]
            .clone()
    };
    let before = read().await;
    // A commit moves HEAD: the pair still names HEAD~1 → HEAD, and the description names its new commits.
    fs::write(fixture.repo.join("packages/a/package.json"), r#"{"name": "a", "version": "3.0.0"}"#).unwrap();
    git(&fixture.repo, &["commit", "--quiet", "-am", "Bump a again"]);
    let head = git_output(&fixture.repo, &["rev-parse", "HEAD"]);
    let after = read().await;
    assert_ne!(before["after"]["commit"], after["after"]["commit"]);
    assert_eq!(after["after"]["commit"], head.as_str());
    assert_eq!(after["after"]["subject"], "Bump a again");
    let state = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert_eq!(state["state"]["description"], after, "pages see it too");
    fixture.close().await;
}

#[tokio::test]
async fn current_view_says_what_it_saw_when_no_page_counts() {
    let fixture = Fixture::new().await;
    let url = fixture.viewer.url().to_owned();
    fixture
        .request("POST", "control/show", Some(&json!({"choice": "last-commit"})))
        .await;
    let current = || async {
        let read = fixture
            .request("POST", "control/tool/current_view", Some(&json!({})))
            .await
            .json()
            .unwrap();
        (
            read["content"][0]["text"].as_str().unwrap().to_owned(),
            read["structuredContent"].clone(),
        )
    };
    let (text, _) = current().await;
    assert!(
        text.contains("no page is open.\nNothing has loaded its page in the last 10 minutes"),
        "{text}"
    );
    // A page loaded but never ran its script, then ran it but never asked: each said as it is.
    assert_eq!(fixture.request("GET", "", None).await.status, 200);
    let (text, _) = current().await;
    assert!(text.contains("A page was loaded just now but never loaded its script"), "{text}");
    assert_eq!(fixture.request("GET", "viewer.js", None).await.status, 200);
    let (text, _) = current().await;
    assert!(text.contains("loaded its script, but never asked for the view"), "{text}");
    // Requests it refused: counted, never quoted.
    raw(&url, "/", Some("preview.proxy.example:1234")).await;
    raw(&url, "/", None).await;
    let (text, structured) = current().await;
    assert!(
        text.contains("One request was refused for naming a host other than 127.0.0.1"),
        "{text}"
    );
    assert!(text.contains("One request came without the viewer's token"), "{text}");
    assert!(!text.contains("preview.proxy.example"), "{text}");
    assert_eq!(structured["seen"]["foreignHost"]["count"], 1);
    // A capture's poll (no page ID) isn't the person's page; a page's poll is.
    fixture.request("GET", "view/state", None).await;
    assert_eq!(fixture.request("GET", "control/state", None).await.json().unwrap()["pages"], 0);
    fixture.request("GET", "view/state?page=p1", None).await;
    let (text, structured) = current().await;
    assert_eq!(structured["pages"], 1);
    assert!(text.contains("one page is open.") && !text.contains("never asked"), "{text}");
    fixture.close().await;
}

#[tokio::test]
async fn it_reads_but_never_writes() {
    let fixture = Fixture::new().await;
    let definitions = fixture.request("GET", "api/definitions?ref=working-tree", None).await;
    assert_eq!(definitions.status, 200);
    let listed = definitions.json().unwrap();
    assert_eq!(listed["definitions"][0]["id"], "packages", "{listed}");
    for path in [
        "api/definition",
        "api/adopt",
        "api/prepare",
        "api/sweep",
        "api/comparator-tests/run",
    ] {
        let refused = fixture.request("POST", path, Some(&json!({}))).await;
        assert_eq!(refused.status, 403, "{path}");
    }
    assert_eq!(fixture.request("GET", "api/sweep/thumbnail", None).await.status, 403);
    fixture.close().await;
}

#[tokio::test]
async fn show_resolves_choices_and_pages_follow_and_report() {
    let fixture = Fixture::new().await;
    let shown = fixture
        .request(
            "POST",
            "control/show",
            Some(&json!({"choice": "last-commit", "mode": "side-by-side"})),
        )
        .await;
    assert_eq!(shown.status, 200);
    let state = &shown.json().unwrap()["state"];
    assert_eq!(state["projection"], "packages");
    assert_eq!(state["title"], "Package map");
    assert_eq!((state["before"].as_str(), state["after"].as_str()), (Some("HEAD~1"), Some("HEAD")));
    assert_eq!(state["compared"], "Last commit");
    assert_eq!(state["mode"], "side-by-side");
    let generation = state["generation"].as_u64().unwrap();

    assert_eq!(state["description"]["choice"]["id"], "last-commit");
    assert_eq!(state["description"]["text"], "Last commit · previous commit → last commit");

    // Named revisions are described by the runner, each side named with its subject.
    let named = fixture
        .request("POST", "control/show", Some(&json!({"before": "HEAD~1", "after": "working-tree"})))
        .await
        .json()
        .unwrap();
    assert_eq!(named["state"]["compared"], "Two revisions");
    let description = &named["state"]["description"];
    assert_eq!(description["before"]["subject"], "Add the package map");
    assert_eq!(description["after"]["name"], "Working tree");
    assert_eq!(named["state"]["mode"], "side-by-side", "the same projection keeps its mode");

    // A page long-polls for the next generation; a report from a page that has caught up applies the selection.
    let poll = fixture
        .request("GET", &format!("view/state?page=p1&since={generation}"), None)
        .await;
    let current = poll.json().unwrap();
    assert_eq!(current["generation"], generation + 1);
    let notice = "`packages.json` doesn't exist at `caf6ab7e`, so its contents show as added.";
    let report = json!({"page": "p1", "generation": current["generation"], "selection": "workspace:a", "mode": "swipe", "view": {"status": "ok"},
        "summary": {"projection": {"id": "packages"}, "status": "ok", "notices": [notice]}});
    assert_eq!(fixture.request("POST", "view/report", Some(&report)).await.status, 200);
    let control = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert_eq!(control["state"]["selection"], "workspace:a");
    assert_eq!(control["state"]["mode"], "swipe");
    assert_eq!(control["pages"], 1);
    assert_eq!(control["page"]["view"]["status"], "ok");
    // The agent reads the notices the page shows, as VS Code's current view says its tab's.
    let read = fixture
        .request("POST", "control/tool/current_view", Some(&json!({})))
        .await
        .json()
        .unwrap();
    let text = read["content"][0]["text"].as_str().unwrap();
    assert!(text.contains(&format!("\n> Notice: {notice}\n")), "{text}");
    // A page that hasn't caught up never undoes the agent's change.
    let stale = json!({"page": "p2", "generation": 1, "selection": null});
    fixture.request("POST", "view/report", Some(&stale)).await;
    let control = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert_eq!(control["state"]["selection"], "workspace:a");

    let refreshed = fixture.request("POST", "control/refresh", None).await.json().unwrap();
    assert_eq!(refreshed["state"]["refresh"], 1);

    for (input, error) in [
        (json!({"projection": "nope"}), "no projection nope"),
        (json!({"choice": "branch"}), "Branch changes doesn't apply here"),
        (json!({"scenario": "nope"}), "no scenario nope"),
        (json!({"before": "no-such-ref"}), "no-such-ref"),
    ] {
        let refused = fixture.request("POST", "control/show", Some(&input)).await;
        assert_eq!(refused.status, 400, "{input}");
        let message = refused.json().unwrap()["diagnostics"][0]["message"].as_str().unwrap().to_owned();
        assert!(message.contains(error), "{message}");
    }
    fixture.close().await;
}

#[tokio::test]
async fn named_viewers_show_projections_side_by_side_and_the_person_chooses() {
    let fixture = Fixture::with(false, |repo| {
        fs::write(
            repo.join(".github/projections/versions.json"),
            r#"{"id": "versions", "title": "Versions", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
        )
        .unwrap();
    })
    .await;
    let server = &fixture;
    let show = |input: Value| async move { server.request("POST", "control/show", Some(&input)).await };
    let default = show(json!({"projection": "packages", "choice": "last-commit"}))
        .await
        .json()
        .unwrap();
    assert_eq!(default["url"].as_str().unwrap(), fixture.viewer.url());
    let named = show(json!({"projection": "versions", "choice": "now", "viewer": "side"}))
        .await
        .json()
        .unwrap();
    assert_eq!(named["url"].as_str().unwrap(), format!("{}?viewer=side", fixture.viewer.url()));
    assert_eq!(named["state"]["generation"], 1, "a named viewer has its own state");
    assert_eq!(named["state"]["chosenBy"], "agent");

    // Each viewer's pages poll and report its own state.
    let side = fixture.request("GET", "view/state?page=s1&viewer=side", None).await.json().unwrap();
    assert_eq!(
        (side["projection"].as_str(), side["viewer"].as_str()),
        (Some("versions"), Some("side"))
    );
    let main = fixture.request("GET", "view/state?page=d1", None).await.json().unwrap();
    assert_eq!(
        (main["projection"].as_str(), main["viewer"].as_str()),
        (Some("packages"), Some("default"))
    );
    let report = json!({"page": "s1", "viewer": "side", "generation": 1, "selection": "workspace:a"});
    fixture.request("POST", "view/report", Some(&report)).await;
    let main = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert!(main["state"]["selection"].is_null(), "another viewer's report doesn't reach it");
    let names: Vec<&str> = main["viewers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|view| view["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["default", "side"]);

    // The person picks another projection from a page's title: that viewer shows it, comparing what it compared.
    let chosen = fixture
        .request("POST", "view/choose", Some(&json!({"viewer": "side", "projection": "packages"})))
        .await;
    assert_eq!(chosen.status, 200);
    let state = &chosen.json().unwrap()["state"];
    assert_eq!(
        (state["projection"].as_str(), state["compared"].as_str()),
        (Some("packages"), Some("Current state"))
    );
    assert_eq!(state["chosenBy"], "person");
    assert!(state["selection"].is_null(), "another projection's selection is cleared");
    let read = fixture
        .request("POST", "control/tool/current_view", Some(&json!({"viewer": "side"})))
        .await
        .json()
        .unwrap();
    let text = read["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("The viewer side shows \"Package map\""), "{text}");
    assert!(text.contains("The person chose this projection themselves"), "{text}");
    assert!(
        text.contains("Other viewers (current_view with viewer reads one): default shows packages (Last commit)"),
        "{text}"
    );
    let main = fixture.request("GET", "control/state", None).await.json().unwrap();
    assert_eq!(main["state"]["chosenBy"], "agent", "the default viewer is unchanged");

    for (path, body, status) in [
        ("view/choose", json!({"projection": "nope"}), 400),
        ("view/choose", json!({}), 400),
        ("control/show", json!({"viewer": "Not A Name"}), 400),
    ] {
        assert_eq!(fixture.request("POST", path, Some(&body)).await.status, status, "{path} {body}");
    }
    assert_eq!(fixture.request("GET", "view/state?viewer=..%2F", None).await.status, 400);
    fixture.close().await;
}

#[tokio::test]
async fn the_shown_projections_renderer_builds_and_rebuilds_on_save() {
    let fixture = Fixture::with(true, |repo| {
        let package = repo.join("cards");
        fs::create_dir_all(package.join("src")).unwrap();
        fs::create_dir_all(package.join("node_modules")).unwrap();
        fs::write(package.join("src/main.ts"), "export const cards = 1\n").unwrap();
        // The build copies its source into the bundle, and says it built.
        let build = "node -e \"const fs=require('fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.html',fs.readFileSync('src/main.ts'));console.log('built in 1ms')\"";
        fs::write(package.join("package.json"), json!({"scripts": {"build": build}}).to_string()).unwrap();
        fs::write(
            repo.join(".github/projections/cards.json"),
            r#"{"id": "cards", "title": "Cards", "extractor": "workspace-dependencies", "renderer": {"bundle": "cards/dist"}}"#,
        )
        .unwrap();
        fs::write(repo.join(".gitignore"), "node_modules\ndist\n").unwrap();
    })
    .await;
    let builds = || async { fixture.request("GET", "api/renderer-builds", None).await.json().unwrap()["builds"][0].clone() };
    let until = |run: u64| async move {
        for _ in 0..400 {
            let build = builds().await;
            if build["run"] == run && build["exit"] == 0 {
                return build;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("run {run} never built: {}", builds().await);
    };
    // Shown with no bundle yet: its sources are newer, so it builds.
    let shown = fixture
        .request("POST", "control/show", Some(&json!({"projection": "cards", "choice": "now"})))
        .await;
    assert_eq!(shown.status, 200);
    let first = until(1).await;
    assert_eq!(
        (first["projection"].as_str(), first["phase"].as_str()),
        (Some("cards"), Some("built"))
    );
    assert_eq!(
        fs::read_to_string(fixture.repo.join("cards/dist/index.html")).unwrap(),
        "export const cards = 1\n"
    );
    // A saved source: the viewer sees the working tree change and builds again.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    fs::write(fixture.repo.join("cards/src/main.ts"), "export const cards = 2\n").unwrap();
    until(2).await;
    assert_eq!(
        fs::read_to_string(fixture.repo.join("cards/dist/index.html")).unwrap(),
        "export const cards = 2\n"
    );
    // The agent reads the build.
    let current = fixture
        .request("POST", "control/tool/current_view", Some(&json!({})))
        .await
        .json()
        .unwrap();
    assert_eq!(current["structuredContent"]["rendererBuild"]["phase"], "built");
    assert!(
        current["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Renderer build: built (npm run build in cards)")
    );
    fixture.close().await;
}

/// Waits up to 30 seconds for `ready`, polling.
fn wait_for<T>(what: &str, mut ready: impl FnMut() -> Option<T>) -> T {
    for _ in 0..300 {
        if let Some(value) = ready() {
            return value;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("timed out waiting for {what}")
}

#[test]
fn a_stale_record_is_replaced_and_a_viewer_stops_or_is_replaced_with_trust() {
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("view-cli-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    assets(&root.join("assets"));
    fs::create_dir_all(repo.join(".github/projections")).unwrap();
    fs::write(repo.join("package.json"), r#"{"name": "root", "private": true}"#).unwrap();
    fs::write(
        repo.join(".github/projections/packages.json"),
        r#"{"id": "packages", "title": "Package map", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
    )
    .unwrap();
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "--quiet", "-m", "Start"]);
    // The repository's root as the CLI keys its record: canonical, in the platform's own spelling (on Windows, Git
    // reports C:/… where the CLI keys C:\…).
    let top = projections_extractor_sdk::canonical(&repo).unwrap();
    let cache = root.join("cache");
    let record_file = registry::path_in(&cache, &top, "");
    let record = || {
        let value: Value = serde_json::from_slice(&fs::read(&record_file).ok()?).ok()?;
        Some((
            value["url"].as_str()?.to_owned(),
            value["pid"].as_u64()? as u32,
            value["trust"] == true,
        ))
    };
    let projections = |arguments: &[&str]| {
        let mut command = crate::support::projections();
        command
            .arg("-C")
            .arg(&repo)
            .args(arguments)
            .env("PROJECTIONS_CACHE_DIR", &cache)
            .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        command
    };
    let exits = |child: &mut std::process::Child| wait_for("the viewer to exit", || child.try_wait().unwrap());
    // Which server answers a page at `url`: a page that reconnects to another one loads afresh.
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let instance = |url: &str| {
        let state = runtime
            .block_on(client::request(
                client::Endpoint::page(url),
                "GET",
                "view/state",
                None,
                Duration::from_secs(10),
            ))
            .unwrap();
        state.json().unwrap()["instance"].as_str().unwrap().to_owned()
    };

    // A viewer that was killed left its record: a process that is gone, at a port nothing answers.
    let mut gone = Command::new(if cfg!(windows) { "cmd" } else { "true" })
        .args(if cfg!(windows) { &["/C", "exit"][..] } else { &[][..] })
        .spawn()
        .unwrap();
    gone.wait().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let stale = format!("http://127.0.0.1:{port}/{}/", "a".repeat(64));
    fs::create_dir_all(record_file.parent().unwrap()).unwrap();
    let json = registry::Record {
        url: stale.clone(),
        control: None,
        pid: gone.id(),
        trust: false,
        hold_extractor: false,
        offline: false,
        theme_names: false,
        screenshot_color_mode: false,
    }
    .json();
    fs::write(&record_file, json.to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&record_file, fs::Permissions::from_mode(0o600)).unwrap();
    }

    let mut first = projections(&["view"]).spawn().unwrap();
    let (url, _, trusted) = wait_for("the stale record to be replaced", || {
        record().filter(|(_, pid, _)| *pid == first.id())
    });
    assert_ne!(url, stale);
    assert!(!trusted);
    // Recorded only once it shows its first pair: a process that starts it (`view show --choice now`) and shows
    // something else through it is never undone by that first show.
    let state = runtime
        .block_on(client::request(
            client::Endpoint::page(&url),
            "GET",
            "view/state",
            None,
            Duration::from_secs(10),
        ))
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        (state["generation"].as_u64(), state["projection"].as_str()),
        (Some(1), Some("packages"))
    );
    let again = projections(&["view"]).output().unwrap();
    assert!(
        String::from_utf8_lossy(&again.stdout).contains(&format!("already running for this repository: {url}")),
        "{}",
        String::from_utf8_lossy(&again.stderr)
    );

    // A replacement that fails as it starts leaves the viewer as it was, and doesn't keep the next from replacing it.
    let failed = projections(&["view", "--trust"])
        .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("missing"))
        .output()
        .unwrap();
    assert!(!failed.status.success());

    // Asked for trust, the untrusted viewer is replaced at its URL, so its open pages reconnect, and load afresh. It
    // hands over its listening socket, so its port is never free for another process to take meanwhile.
    let untrusted = instance(&url);
    let port = url
        .trim_start_matches("http://127.0.0.1:")
        .split('/')
        .next()
        .unwrap()
        .parse::<u16>()
        .unwrap();
    let replaced = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let squatter = std::thread::spawn({
        let replaced = replaced.clone();
        move || {
            let mut free = 0;
            while !replaced.load(std::sync::atomic::Ordering::SeqCst) {
                free += usize::from(std::net::TcpListener::bind(("127.0.0.1", port)).is_ok());
                std::thread::sleep(Duration::from_millis(5));
            }
            free
        }
    });
    let mut trusting = projections(&["view", "--trust"]).spawn().unwrap();
    exits(&mut first);
    let (replacement, _, trusted) = wait_for("the trusted viewer", || record().filter(|(_, pid, _)| *pid == trusting.id()));
    replaced.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(squatter.join().unwrap(), 0, "the port was free during the replacement");
    assert_eq!((replacement.as_str(), trusted), (url.as_str(), true));
    assert_ne!(instance(&url), untrusted);

    let stopped = projections(&["view", "stop"]).output().unwrap();
    assert!(stopped.status.success(), "{}", String::from_utf8_lossy(&stopped.stderr));
    assert!(String::from_utf8_lossy(&stopped.stdout).contains(&format!("Stopped the viewer at {url}")));
    exits(&mut trusting);
    assert!(record().is_none(), "a stopped viewer's record is removed");
    let none = projections(&["view", "stop"]).output().unwrap();
    assert!(String::from_utf8_lossy(&none.stdout).contains("No viewer is running"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_viewer_that_cant_hand_over_its_port_is_replaced_with_a_new_token() {
    use projections_cli::view::address;
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("view-fallback-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    assets(&root.join("assets"));
    fs::create_dir_all(repo.join(".github/projections")).unwrap();
    fs::write(repo.join("package.json"), r#"{"name": "root", "private": true}"#).unwrap();
    fs::write(
        repo.join(".github/projections/packages.json"),
        r#"{"id": "packages", "title": "Package map", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
    )
    .unwrap();
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "--quiet", "-m", "Start"]);
    let top = projections_extractor_sdk::canonical(&repo).unwrap();
    let cache = root.join("cache");

    // A viewer an earlier version started, without trust: it proves its token, names its process and stops when asked,
    // but can't hand over its socket.
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let listener = runtime.block_on(tokio::net::TcpListener::bind("127.0.0.1:0")).unwrap();
    let port = listener.local_addr().unwrap().port();
    let token = address::new_token();
    let url = format!("http://127.0.0.1:{port}/{token}/");
    let stop = Arc::new(tokio::sync::Notify::new());
    let earlier = {
        let (token, asked) = (token.clone(), stop.clone());
        let answer = move |request: axum::extract::Request| {
            let (token, stop) = (token.clone(), asked.clone());
            async move {
                let path = request.uri().path().to_owned();
                let query = request.uri().query().unwrap_or_default().to_owned();
                let challenge = query.strip_prefix("challenge=").unwrap_or_default();
                match path.strip_prefix(&format!("/{token}")) {
                    _ if path == "/proof" => (200, address::proof(&token, challenge).unwrap_or_default()),
                    Some("/control/state") => (200, json!({"pid": std::process::id()}).to_string()),
                    Some("/control/stop") => {
                        stop.notify_one();
                        (200, json!({"stopped": true}).to_string())
                    }
                    _ => (404, "Not found".to_owned()),
                }
            }
        };
        let router = axum::Router::new().fallback(move |request| async move {
            let (status, body) = answer(request).await;
            (axum::http::StatusCode::from_u16(status).unwrap(), body)
        });
        runtime.spawn(async move {
            axum::serve(listener, router)
                .with_graceful_shutdown(async move { stop.notified().await })
                .await
        })
    };
    let private = |file: &Path, value: Value| {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, value.to_string()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(file, fs::Permissions::from_mode(0o600)).unwrap();
        }
    };
    let record_file = registry::path_in(&cache, &top, "");
    private(
        &record_file,
        registry::Record {
            url: url.clone(),
            control: Some(address::new_token()),
            pid: std::process::id(),
            trust: false,
            hold_extractor: false,
            offline: false,
            theme_names: false,
            screenshot_color_mode: false,
        }
        .json(),
    );
    private(
        &address::path_in(&cache, &top, ""),
        json!({"format": "projections.viewer-address", "version": 1, "port": port, "token": token}),
    );

    // Asked for trust, it is stopped and replaced at its port, the kept one; but the port was free meanwhile, so the
    // replacement has a new token, and the old link stops working.
    let mut trusting = crate::support::projections()
        .arg("-C")
        .arg(&repo)
        .args(["view", "--trust"])
        .env("PROJECTIONS_CACHE_DIR", &cache)
        .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let replacement = wait_for("the trusted viewer", || {
        let record: Value = serde_json::from_slice(&fs::read(&record_file).ok()?).ok()?;
        (record["pid"].as_u64() == Some(u64::from(trusting.id()))).then(|| record["url"].as_str().unwrap().to_owned())
    });
    assert!(runtime.block_on(earlier).unwrap().is_ok(), "the earlier viewer was stopped");
    let (replaced_port, replaced_token) = registry::Record {
        url: replacement,
        control: None,
        pid: 0,
        trust: false,
        hold_extractor: false,
        offline: false,
        theme_names: false,
        screenshot_color_mode: false,
    }
    .address()
    .unwrap();
    assert_eq!(replaced_port, port, "at the kept port");
    assert_ne!(replaced_token, token, "with a new token");
    let _ = trusting.kill();
    let output = trusting.wait_with_output().unwrap();
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("didn't hand over its port, so the new one has a new link"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_restarted_viewer_keeps_its_port_with_a_new_token_and_ports_are_never_silently_ignored() {
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("view-address-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    assets(&root.join("assets"));
    fs::create_dir_all(repo.join(".github/projections")).unwrap();
    fs::write(repo.join("package.json"), r#"{"name": "root", "private": true}"#).unwrap();
    fs::write(
        repo.join(".github/projections/packages.json"),
        r#"{"id": "packages", "title": "Package map", "extractor": "workspace-dependencies", "renderer": "dependencies"}"#,
    )
    .unwrap();
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "--quiet", "-m", "Start"]);
    let top = projections_extractor_sdk::canonical(&repo).unwrap();
    let cache = root.join("cache");
    let projections = |arguments: &[&str]| {
        crate::support::projections()
            .arg("-C")
            .arg(&repo)
            .args(arguments)
            .env("PROJECTIONS_CACHE_DIR", &cache)
            .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap()
    };
    let show = |extra: &[&str]| {
        let output = projections(&[&["view", "show", "--json"], extra].concat());
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        result["url"].as_str().unwrap().to_owned()
    };
    let port_of = |url: &str| {
        registry::Record {
            url: url.to_owned(),
            control: None,
            pid: 0,
            trust: false,
            hold_extractor: false,
            offline: false,
            theme_names: false,
            screenshot_color_mode: false,
        }
        .address()
        .unwrap()
    };
    let free_port = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();

    let first = show(&[]);
    // A theme seed goes only in the link it prints, wherever it prints it; one the page would ignore is refused.
    let seed = r##"{"light": {"border": "#e4e2dd", "background": "#f7f6f3"}}"##;
    let seeded = format!("{first}?theme=%7B%22light%22%3A%7B%22background%22%3A%22%23f7f6f3%22%2C%22border%22%3A%22%23e4e2dd%22%7D%7D");
    assert_eq!(show(&["--theme", seed]), seeded);
    let said = projections(&["view", "show", "--theme", seed]);
    assert!(String::from_utf8_lossy(&said.stdout).contains(&format!("Showing Package map in the viewer: {seeded}\n")));
    let said = projections(&["view", "--theme", seed]);
    assert!(String::from_utf8_lossy(&said.stdout).contains(&format!("already running for this repository: {seeded}\n")));
    // A built-in theme goes in the link by its name, which the page resolves.
    assert_eq!(show(&["--theme", "github"]), format!("{first}?theme=github"));
    // A viewer an earlier version started, whose record doesn't say its page resolves names, is replaced at its link for
    // one that names a built-in theme.
    let record_file = registry::path_in(&cache, &top, "");
    let mut earlier: Value = serde_json::from_slice(&fs::read(&record_file).unwrap()).unwrap();
    let pid = earlier["pid"].clone();
    earlier.as_object_mut().unwrap().remove("themeNames");
    fs::write(&record_file, earlier.to_string()).unwrap();
    assert_eq!(show(&["--theme", "claude"]), format!("{first}?theme=claude"));
    let replaced: Value = serde_json::from_slice(&fs::read(&record_file).unwrap()).unwrap();
    assert_ne!(replaced["pid"], pid, "the earlier viewer was replaced");
    assert_eq!(replaced["themeNames"], json!(true));
    let refused = projections(&["view", "show", "--theme", r#"{"light": {"background": "white"}}"#]);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("theme.light.background isn't a color"));
    let kept = projections_cli::view::address::path_in(&cache, &top, "");
    assert!(kept.exists(), "the project's address is kept in the cache");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&kept).unwrap().permissions().mode() & 0o777, 0o600);
        // So is the lock its record is written under: another user holding it would block every viewer.
        let lock = registry::path_in(&cache, &top, "").with_extension("lock");
        assert_eq!(fs::metadata(&lock).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // Asked for another port while it runs on its own: refused, saying what to do.
    let other = free_port();
    let refused = projections(&["view", "show", "--port", &other.to_string()]);
    assert!(!refused.status.success());
    let said = String::from_utf8_lossy(&refused.stderr);
    assert!(
        said.contains(&format!("already running for this repository on port {}", port_of(&first).0)),
        "{said}"
    );
    assert!(said.contains("projections view stop"), "{said}");
    let refused = projections(&["view", "--port", &other.to_string()]);
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains("already running"),
        "the server's own --port too"
    );
    // Its own port is no conflict, nor is replacing it with a trusted viewer there.
    assert_eq!(show(&["--port", &port_of(&first).0.to_string()]), first);
    assert_eq!(show(&["--trust", "--port", &port_of(&first).0.to_string()]), first);

    // Stopped and started again, it listens at the same port with a new token: a page reopened at the old link (a
    // reload, a restored tab, a bookmark) sends the token before anything can check who answers there.
    assert!(projections(&["view", "stop"]).status.success());
    let restarted = show(&[]);
    assert_eq!(port_of(&restarted).0, port_of(&first).0, "the port is kept");
    assert_ne!(port_of(&restarted).1, port_of(&first).1, "the token isn't");
    let first = restarted;

    // Its kept port taken while it was stopped, the viewer moves to another and makes a new token there: the pages still
    // asking at the old port would hand the token to whoever took it.
    assert!(projections(&["view", "stop"]).status.success());
    let squatter = std::net::TcpListener::bind(("127.0.0.1", port_of(&first).0)).unwrap();
    let moved_away = show(&[]);
    assert_ne!(port_of(&moved_away).0, port_of(&first).0);
    assert_ne!(port_of(&moved_away).1, port_of(&first).1, "a new token at the new port");
    drop(squatter);
    let first = moved_away;

    // The record holding the control key is owner-only, and one that isn't is never used; nothing the CLI prints carries
    // the key.
    let record_file = registry::path_in(&cache, &top, "");
    let record: Value = serde_json::from_slice(&fs::read(&record_file).unwrap()).unwrap();
    let key = record["control"].as_str().expect("the record holds the control key").to_owned();
    for arguments in [
        &["view", "show"][..],
        &["view", "show", "--json"],
        &["view", "current"],
        &["view", "current", "--json"],
        &["view", "refresh", "--json"],
        &["view"],
    ] {
        let output = projections(arguments);
        let said = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(!said.contains(&key), "{arguments:?}: {said}");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&record_file).unwrap().permissions().mode() & 0o777, 0o600);
        fs::set_permissions(&record_file, fs::Permissions::from_mode(0o644)).unwrap();
        let current = projections(&["view", "current"]);
        assert!(!current.status.success(), "another user could have read or planted it");
        assert!(String::from_utf8_lossy(&current.stderr).contains("No viewer is running"));
        fs::set_permissions(&record_file, fs::Permissions::from_mode(0o600)).unwrap();
    }
    let stopped = projections(&["view", "stop"]);
    assert!(stopped.status.success());
    assert!(!String::from_utf8_lossy(&stopped.stdout).contains(&key) && !String::from_utf8_lossy(&stopped.stderr).contains(&key));
    let restarted = show(&[]);
    assert_eq!(port_of(&restarted).0, port_of(&first).0);
    assert_ne!(port_of(&restarted).1, port_of(&first).1);
    let first = restarted;

    // Rotated, the next viewer has a new token.
    let rotated = projections(&["view", "stop", "--rotate"]);
    assert!(
        String::from_utf8_lossy(&rotated.stdout).contains("Forgot its link"),
        "{}",
        String::from_utf8_lossy(&rotated.stdout)
    );
    assert!(!kept.exists());
    let second = show(&[]);
    assert_ne!(port_of(&second).1, port_of(&first).1);

    // A port another program holds is refused, not swapped for another.
    assert!(projections(&["view", "stop"]).status.success());
    let holder = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let taken = holder.local_addr().unwrap().port();
    let refused = projections(&["view", "show", "--port", &taken.to_string()]);
    assert!(!refused.status.success());
    assert!(
        String::from_utf8_lossy(&refused.stderr).contains(&format!("Port {taken} is taken")),
        "{}",
        String::from_utf8_lossy(&refused.stderr)
    );
    // Asked for a free one, it listens there, with a new token, and keeps that port for the next start. A port found
    // free is free only until the viewer binds it, in another process: a parallel test may take it first, and then the
    // viewer refuses it (or stops as it starts), so the test asks again with another.
    let (free, moved) = (0..5)
        .find_map(|_| {
            let free = free_port();
            let output = projections(&["view", "show", "--json", "--port", &free.to_string()]);
            if output.status.success() {
                let result: Value = serde_json::from_slice(&output.stdout).unwrap();
                return Some((free, result["url"].as_str().unwrap().to_owned()));
            }
            let said = String::from_utf8_lossy(&output.stderr);
            assert!(
                said.contains(&format!("Port {free} is taken")) || said.contains("stopped as it started"),
                "{said}"
            );
            None
        })
        .expect("a free port within five tries");
    assert_eq!(port_of(&moved).0, free);
    assert_ne!(port_of(&moved).1, port_of(&second).1, "a new viewer has a new token");
    assert!(projections(&["view", "stop"]).status.success());
    let again = show(&[]);
    assert_eq!(port_of(&again).0, free, "the port it was asked for is kept");
    assert_ne!(port_of(&again).1, port_of(&moved).1);
    assert!(projections(&["view", "stop"]).status.success());
    drop(holder);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_nested_project_has_a_viewer_of_its_own() {
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("view-project-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    assets(&root.join("assets"));
    fs::create_dir_all(repo.join("sub/.github/projections")).unwrap();
    fs::write(
        repo.join("sub/.github/projections/files.json"),
        r#"{"id": "files", "title": "Files", "extractor": "repository-map", "renderer": "tree"}"#,
    )
    .unwrap();
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "--quiet", "-m", "Start"]);
    let top = projections_extractor_sdk::canonical(&repo).unwrap();
    let cache = root.join("cache");
    let projections = |directory: &Path, arguments: &[&str]| {
        crate::support::projections()
            .arg("-C")
            .arg(directory)
            .args(arguments)
            .env("PROJECTIONS_CACHE_DIR", &cache)
            .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
            .stdin(std::process::Stdio::null())
            .output()
            .unwrap()
    };
    // Shown from inside the project, the background viewer serves that project, recorded as its own.
    let shown = projections(&repo.join("sub"), &["view", "show", "--json"]);
    assert!(shown.status.success(), "{}", String::from_utf8_lossy(&shown.stderr));
    assert!(registry::path_in(&cache, &top, "sub").exists());
    assert!(
        !registry::path_in(&cache, &top, "").exists(),
        "the root project's viewer is another"
    );
    let current = projections(&repo.join("sub"), &["view", "current", "--json"]);
    assert!(current.status.success(), "{}", String::from_utf8_lossy(&current.stderr));
    let stopped = projections(&repo.join("sub"), &["view", "stop"]);
    assert!(String::from_utf8_lossy(&stopped.stdout).contains("Stopped the viewer"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn canvas_install_writes_the_copilot_extension_once() {
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("canvas-test-{}", Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    git(&root, &["init", "--quiet"]);
    let install = |extra: &[&str]| {
        crate::support::projections()
            .args(["-C"])
            .arg(&root)
            .args(["canvas", "install"])
            .args(extra)
            .output()
            .unwrap()
    };
    let file = root.join(".github/extensions/projections/extension.mjs");
    let written = install(&[]);
    assert!(written.status.success(), "{}", String::from_utf8_lossy(&written.stderr));
    let source = fs::read_to_string(&file).unwrap();
    assert!(source.contains("createCanvas") && source.contains("joinSession"));
    assert!(
        !source.contains("console.log"),
        "standard output is the extension's JSON-RPC channel"
    );
    // Again: up to date. A changed file is replaced only with --force.
    assert!(String::from_utf8_lossy(&install(&[]).stdout).contains("up to date"));
    fs::write(&file, "// mine\n").unwrap();
    let refused = install(&[]);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("--force"));
    assert!(install(&["--force"]).status.success());
    assert_eq!(fs::read_to_string(&file).unwrap(), source);
    let _ = fs::remove_dir_all(&root);
}

/// `GET /api/definitions` decides each custom renderer's trust from its definition alone, so the Git processes it
/// runs don't grow with the custom renderers it lists (#928). It used to compare each bundle with the one at the merge
/// base with the default branch, dozens of Git processes per definition.
///
/// The server's working-tree watcher runs Git of its own every half second, which a slow machine's reads overlap, so
/// the test parks the watcher first: armed with nothing in flight, the Git wrapper holds the first Git that starts,
/// which can only be background work, until the read is counted.
#[test]
#[cfg(unix)]
fn listing_definitions_runs_no_git_per_custom_renderer() {
    use std::io::{BufRead, BufReader, Write};
    let real = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|directory| directory.join("git"))
        .find(|file| file.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    let git_processes = |renderers: usize| -> usize {
        let root = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(format!("definitions-git-test-{}", Uuid::new_v4()));
        let repo = root.join("repo");
        assets(&root.join("assets"));
        fs::create_dir_all(repo.join(".projections")).unwrap();
        for index in 0..renderers {
            let bundle = repo.join(format!("ui{index}"));
            fs::create_dir_all(&bundle).unwrap();
            fs::write(
                bundle.join("renderer.json"),
                r#"{"format":"projections.renderer","version":0,"name":"cards","title":"Cards","handles":[]}"#,
            )
            .unwrap();
            fs::write(bundle.join("index.html"), format!("<!doctype html><p>{index}</p>")).unwrap();
            fs::write(
                repo.join(format!(".projections/custom{index}.json")),
                json!({"id": format!("custom{index}"), "extractor": "repository-map", "renderer": {"bundle": format!("ui{index}")}})
                    .to_string(),
            )
            .unwrap();
        }
        git(&repo, &["init", "--quiet", "--initial-branch=main"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "--quiet", "-m", "Start"]);
        // The default branch holds these very bundles, which the comparison used to look for.
        git(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        git(&repo, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        let tools = root.join("tools");
        let log = root.join("git.log");
        let (armed, parked, released) = (root.join("armed"), root.join("parked"), root.join("released"));
        fs::create_dir_all(&tools).unwrap();
        test_support::write_executable(
            &tools.join("git"),
            &format!(
                "#!/bin/sh\necho >> '{log}'\nif [ -e '{armed}' ] && mkdir '{parked}' 2>/dev/null; then\n  while [ ! -e '{released}' ]; do sleep 0.05; done\nfi\nexec '{real}' \"$@\"\n",
                log = log.display(),
                armed = armed.display(),
                parked = parked.display(),
                released = released.display(),
                real = real.display(),
            ),
        );
        let path = std::env::join_paths(std::iter::once(tools).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
        let mut child = crate::support::projections()
            .args(["serve", "--stdio", "-C"])
            .arg(&repo)
            .env("PATH", path)
            .env("PROJECTIONS_CACHE_DIR", root.join("cache"))
            .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        // Lets the watcher go even when an assertion fails, so the backend can exit.
        struct Release(std::path::PathBuf);
        impl Drop for Release {
            fn drop(&mut self) {
                let _ = fs::write(&self.0, "");
            }
        }
        let mut input = child.stdin.take().unwrap();
        let release = Release(released);
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut call = |id: u64, method: &str, params: Value| -> Value {
            writeln!(input, "{}", json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})).unwrap();
            input.flush().unwrap();
            loop {
                let mut line = String::new();
                assert!(output.read_line(&mut line).unwrap() > 0, "the backend exited");
                let message: Value = serde_json::from_str(&line).unwrap();
                if message["id"] == id {
                    return message["result"].clone();
                }
            }
        };
        let logged = || fs::read_to_string(&log).map_or(0, |text| text.lines().count());
        call(1, "initialize", json!({}));
        let mut list = |id: u64| {
            let response = call(id, "request", json!({"method": "GET", "path": "/api/definitions?ref=working-tree"}));
            assert_eq!(response["status"], 200, "{response}");
            let policies = response["body"]["policies"].as_array().unwrap();
            assert_eq!(policies.len(), renderers, "{response}");
            assert!(policies.iter().all(|policy| policy["rendererRequiresTrust"] == true), "{response}");
        };
        // Whatever the first read starts once, before the watcher is parked.
        list(2);
        fs::write(&armed, "").unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while !parked.exists() {
            assert!(std::time::Instant::now() < deadline, "the working-tree watcher never ran Git");
            std::thread::sleep(Duration::from_millis(20));
        }
        let before = logged();
        list(3);
        let listed = logged() - before;
        drop(release);
        drop(input);
        child.wait().unwrap();
        let _ = fs::remove_dir_all(&root);
        listed
    };
    let (one, six) = (git_processes(1), git_processes(6));
    assert_eq!(six, one, "{one} Git processes listing one custom renderer, {six} listing six");
}

/// An idle backend's working-tree watcher runs one Git process a poll, `git status`: where the default branch is
/// comes from Git again only once the refs change, not every half second.
#[test]
#[cfg(unix)]
fn an_idle_working_tree_poll_runs_only_git_status() {
    use std::io::{BufRead, BufReader, Write};
    let real = std::env::split_paths(&std::env::var_os("PATH").unwrap())
        .map(|directory| directory.join("git"))
        .find(|file| file.is_file())
        .unwrap()
        .canonicalize()
        .unwrap();
    let root = std::env::current_dir()
        .unwrap()
        .join("target")
        .join(format!("idle-git-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    assets(&root.join("assets"));
    fs::create_dir_all(&repo).unwrap();
    fs::write(repo.join("README.md"), "# Idle\n").unwrap();
    git(&repo, &["init", "--quiet", "--initial-branch=main"]);
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "--quiet", "-m", "Start"]);
    git(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(&repo, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    // Refs written long ago, as a repository's usually are: just-written ones are read again until they are older.
    fn backdate(path: &Path) {
        fs::File::open(path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        for entry in fs::read_dir(path).unwrap().flatten() {
            if entry.file_type().unwrap().is_dir() {
                backdate(&entry.path());
            }
        }
    }
    backdate(&repo.join(".git/refs"));
    let tools = root.join("tools");
    let log = root.join("git.log");
    fs::create_dir_all(&tools).unwrap();
    test_support::write_executable(
        &tools.join("git"),
        &format!("#!/bin/sh\necho \"$*\" >> '{}'\nexec '{}' \"$@\"\n", log.display(), real.display()),
    );
    let path = std::env::join_paths(std::iter::once(tools).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
    let mut child = crate::support::projections()
        .args(["serve", "--stdio", "-C"])
        .arg(&repo)
        .env("PATH", path)
        .env("PROJECTIONS_CACHE_DIR", root.join("cache"))
        .env("PROJECTIONS_INSPECTOR_ASSETS", root.join("assets"))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    writeln!(
        input,
        "{}",
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
    )
    .unwrap();
    input.flush().unwrap();
    loop {
        let mut line = String::new();
        assert!(output.read_line(&mut line).unwrap() > 0, "the backend exited");
        if serde_json::from_str::<Value>(&line).unwrap()["id"] == 1 {
            break;
        }
    }
    // Startup fingerprints the working tree once, and then each poll does: the first is startup's, the rest polls'.
    let status = |line: &&str| line.split(' ').any(|word| word == "status");
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    let logged = loop {
        // No Git has run yet when there is no log.
        let logged = match fs::read_to_string(&log) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            read => read.unwrap(),
        };
        if logged.lines().filter(status).count() >= 6 {
            break logged;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the working-tree watcher stopped polling:\n{logged}"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    drop(input);
    child.wait().unwrap();
    let _ = fs::remove_dir_all(&root);
    // From the third poll on, nothing of startup's can still be running.
    let third = logged.lines().enumerate().filter(|(_, line)| status(line)).nth(3).unwrap().0;
    let idle: Vec<&str> = logged.lines().skip(third).collect();
    assert!(
        idle.iter().all(status),
        "idle polls ran more Git than git status:\n{}",
        idle.join("\n")
    );
}
