//! The viewer's process, for `projections view` and its subcommands: finding the running one, starting one in the
//! background, stopping it, and opening its page.

use std::{path::Path, time::Duration};

use anyhow::{Context, Result, bail, ensure};

use crate::view::{client, handover, registry};

/// The viewer running for the repository at `root`, if one answers; a stale record is removed, and one an earlier
/// version started is an error (`registry::live`).
pub(super) async fn running_viewer(root: &Path) -> Result<Option<registry::Record>> {
    registry::live(root, Duration::from_secs(5)).await
}

/// Refuses `--port` when the viewer running for the project listens on another: a project has one viewer, and its
/// URL is the one its pages know.
pub(super) fn same_port(record: &registry::Record, port: Option<u16>) -> Result<()> {
    if let (Some(asked), Some((running, _))) = (port.filter(|port| *port != 0), record.address())
        && asked != running
    {
        bail!(
            "A viewer is already running for this repository on port {running} ({}). Stop it with projections view stop, then start it on port {asked}",
            record.url
        );
    }
    Ok(())
}

/// Stops the viewer `record` names and waits until it no longer proves it holds its token at its URL, so its port is
/// free. The wait asks without the token or the control key (`client::proves`): once the viewer has let the port go,
/// another process may have it.
pub(super) async fn stop_viewer(root: &Path, record: &registry::Record) -> Result<()> {
    let (_, token) = record.address().context("The viewer's record names no token")?;
    let response = client::request(record.endpoint(), "POST", "control/stop", None, Duration::from_secs(10)).await?;
    ensure!(response.status == 200, "The viewer refused to stop ({})", response.status);
    for _ in 0..100 {
        if !client::proves(&record.url, &token, Duration::from_secs(1)).await {
            registry::remove(root, &record.url, record.pid);
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    bail!("The viewer at {} didn't stop", record.url)
}

/// A viewer this process replaces in place (`view --trust` replacing one running without trust), and its listening
/// socket, when it handed it over.
pub(super) struct Replaced {
    record: registry::Record,
    handover: Option<handover::Handover>,
}

/// The first step of replacing the viewer `record` names, if any, in place: it hands over its listening socket and
/// keeps serving on it until [`stop_replaced`], so its port is never free and its token stays only its own (see
/// [`handover`]). Taken before this process starts anything else (its service's watchers and builds), so no process it
/// starts can inherit the socket. A viewer that can't hand it over (an earlier version's) is replaced without it;
/// one that already handed it to another replacement is left to that one.
pub(super) async fn take_socket(record: Option<registry::Record>) -> Result<Option<Replaced>> {
    let Some(record) = record else {
        return Ok(None);
    };
    eprintln!("Replacing the viewer running without trust.");
    let handover = match handover::take(&record).await {
        Ok(handover) => Some(handover),
        Err(error) if error.is::<handover::HandedOver>() => bail!(
            "Another projections view --trust is already replacing the viewer running without trust: use the one it starts (projections view current)"
        ),
        Err(error) => {
            eprintln!("projections: the viewer running without trust didn't hand over its port, so the new one has a new link: {error:#}");
            None
        }
    };
    Ok(Some(Replaced { record, handover }))
}

/// The second step, once this process is ready to serve: stops the viewer [`take_socket`] took the socket of, and
/// gives the socket and token to serve on. A viewer that didn't hand over is stopped too, and the answer is `None`:
/// once its port has been free, whoever took it meanwhile may have caught the token, so the replacement has a new one.
pub(super) async fn stop_replaced(root: &Path, replaced: Option<Replaced>) -> Result<Option<handover::Handover>> {
    let Some(Replaced { record, handover }) = replaced else {
        return Ok(None);
    };
    if let Some(handover) = handover {
        // It still serves, on the socket both now hold, until it is told to stop.
        let stopped = client::request(record.endpoint(), "POST", "control/stop", None, Duration::from_secs(10)).await;
        if stopped.is_ok_and(|response| response.status == 200) {
            registry::remove(root, &record.url, record.pid);
            return Ok(Some(handover));
        }
        // Dropped, the handed-over socket leaves the port to the viewer, as it was.
        eprintln!("projections: the viewer running without trust didn't stop as it handed over its port");
    }
    // It may have stopped meanwhile (its idle exit).
    if let Some(running) = running_viewer(root).await?.filter(|running| running.pid == record.pid) {
        stop_viewer(root, &running).await?;
    }
    Ok(None)
}

/// Whether a viewer this command starts, with `trust` or not, replaces the running one `record` names: one without
/// trust when it has it, one whose `--hold-extractor` or `--offline` differs from this command's ([`mismatch`]), and,
/// when the command's link names a built-in theme (`named`), one an earlier version started, whose page can't resolve
/// it.
pub(super) fn replaces(record: &registry::Record, trust: bool, named: bool) -> bool {
    (trust && !record.trust) || mismatch(record).is_some() || (named && !record.theme_names)
}

/// Why the running viewer `record` names can't run this command's extractions ([`registry::Record::mismatch`]).
fn mismatch(record: &registry::Record) -> Option<String> {
    record.mismatch()
}

/// Whether the viewer's tool `tool` extracts, with the switches the viewer was started with, so the command asking
/// mustn't differ on them: every one but `current_view`, which only says what the viewer shows.
fn extracts(tool: &str) -> bool {
    tool != "current_view"
}

/// The trust a viewer starts with that replaces `replaced`: asked for, or the replaced one's, so one replaced for a
/// switch alone (`--offline`) keeps the trust it was started with.
pub(super) fn kept_trust(trust: bool, replaced: Option<&registry::Record>) -> bool {
    trust || replaced.is_some_and(|record| record.trust)
}

/// The running viewer `record` for its tool `tool`: as it is, unless the tool extracts ([`extracts`]) with switches this
/// command differs on ([`matching`]).
pub(super) fn usable(record: registry::Record, tool: &str) -> Result<registry::Record> {
    if extracts(tool) { matching(record) } else { Ok(record) }
}

/// The running viewer `record` names, for a command that uses it as it is: a failure, saying why, when it differs from
/// this command's switches ([`mismatch`]).
fn matching(record: registry::Record) -> Result<registry::Record> {
    match mismatch(&record) {
        Some(mismatch) => bail!("{mismatch}"),
        None => Ok(record),
    }
}

/// The input of the viewer `record`'s tool `tool`, as that viewer takes it: a `screenshot` for a viewer an earlier
/// version started names its color mode `theme`.
pub(super) fn for_viewer(record: &registry::Record, tool: &str, input: &mut serde_json::Value) {
    if tool != "screenshot" || record.screenshot_color_mode {
        return;
    }
    if let Some(color_mode) = input.as_object_mut().and_then(|input| input.remove("colorMode")) {
        input["theme"] = color_mode;
    }
}

/// Starts `projections view` in the background for this project of `root`,
/// stopping itself when idle, and returns its URL once it is recorded and
/// answers, with the record that says how to reach it. With `trust`, it replaces a viewer running without trust. It
/// listens on `port`, else the project's kept one. Given the built-in theme the command's link names (`named`), it
/// replaces a viewer an earlier version started, whose page can't resolve it, as the command did.
pub(super) async fn start_viewer(root: &Path, trust: bool, port: Option<u16>, named: Option<&str>) -> Result<registry::Record> {
    // Said here, since the viewer's own output goes nowhere.
    crate::view::frame_ancestors_from_environment()?;
    let mut command = std::process::Command::new(std::env::current_exe()?);
    // The same project as this command's, which a viewer started at the repository's root wouldn't find again.
    let project = crate::project::prefix();
    command.arg("-C").arg(root);
    if !project.is_empty() {
        command.arg("--root").arg(project);
    }
    command
        .args(["view", "--idle-exit", "15"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if trust {
        command.arg("--trust");
    }
    if let Some(name) = named {
        command.arg("--theme").arg(name);
    }
    // This command's switches, which the viewer's own runs need as much as its: the variables are inherited.
    if crate::runtime::hold::held() {
        command.arg("--hold-extractor");
    }
    if crate::network::offline() {
        command.arg("--offline");
    }
    if let Some(port) = port {
        // Said here, since the viewer's own output goes nowhere.
        if port != 0 {
            std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
                .with_context(|| format!("Port {port} is taken: stop what uses it, or pass another --port (or none, for any free one)"))?;
        }
        command.arg("--port").arg(port.to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group, so the terminal's Ctrl+C for this command doesn't stop it.
        command.process_group(0);
    }
    #[cfg(windows)]
    keep_standard_handles();
    let mut child = command.spawn().context("Cannot start the viewer")?;
    for _ in 0..300 {
        if let Some(record) = running_viewer(root).await?
            && record.pid == child.id()
        {
            eprintln!("Started the Projections viewer: {}", record.url);
            return Ok(record);
        }
        if let Some(status) = child.try_wait()? {
            bail!("The viewer stopped as it started ({status})");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    bail!("The viewer didn't start in 30 seconds")
}

/// Makes this process's standard handles uninheritable. Windows gives a child every inheritable handle, so the viewer
/// would hold this command's output pipes open for its lifetime, and whoever reads them (`execFile` in the Copilot
/// canvas, a test) would wait until the viewer exits rather than for this command.
#[cfg(windows)]
fn keep_standard_handles() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
    for handle in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        if !handle.is_null() {
            // A handle that isn't one (no console) refuses, which changes nothing.
            unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
        }
    }
}

/// Opens `url` in the default browser, through a launch page ([`crate::view::launch::write`]): the URL, with its token, is in no process's arguments
/// (another user can read those: `/proc` on Linux, `ps` elsewhere), neither the opener's nor a browser it starts.
pub(super) fn open_browser(url: &str) -> Result<()> {
    let page = crate::view::launch::write(&crate::cache::base()?, url)?;
    let mut command = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(windows) {
        let mut command = std::process::Command::new("rundll32");
        command.arg("url.dll,FileProtocolHandler");
        command
    } else {
        std::process::Command::new("xdg-open")
    };
    command
        .arg(&page)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .context("Cannot open the default browser")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// This process neither holds the extractor fixed nor is offline, as a test runs.
    #[test]
    fn a_viewer_whose_switches_differ_is_replaced_and_isnt_used_as_it_is() {
        let record = |hold_extractor: bool, offline: bool| registry::Record {
            url: "http://127.0.0.1:1/t/".into(),
            control: None,
            pid: 7,
            trust: true,
            hold_extractor,
            offline,
            theme_names: true,
            screenshot_color_mode: true,
        };
        assert!(mismatch(&record(false, false)).is_none());
        assert!(!replaces(&record(false, false), true, true));
        assert!(matching(record(false, false)).is_ok());
        let held = format!("{:#}", matching(record(true, false)).unwrap_err());
        assert!(
            held.contains("started with --hold-extractor") && held.contains("without it"),
            "{held}"
        );
        assert!(replaces(&record(true, false), false, false));
        let offline = mismatch(&record(false, true)).unwrap();
        assert!(offline.contains("started with --offline"), "{offline}");
        assert!(replaces(&record(false, true), false, false));
        // A link naming a built-in theme replaces a viewer whose page takes only a seed's JSON, as an earlier version's.
        let earlier = registry::Record {
            theme_names: false,
            screenshot_color_mode: false,
            ..record(false, false)
        };
        assert!(replaces(&earlier, false, true) && !replaces(&earlier, false, false));
        // A screenshot for it names its color mode `theme`; this version's takes it as is.
        let mut input = serde_json::json!({"viewer": "v", "colorMode": "dark"});
        for_viewer(&record(false, false), "screenshot", &mut input);
        assert_eq!(input, serde_json::json!({"viewer": "v", "colorMode": "dark"}));
        for_viewer(&earlier, "screenshot", &mut input);
        assert_eq!(input, serde_json::json!({"viewer": "v", "theme": "dark"}));
        // Asking what it shows extracts nothing, so its switches needn't match; replacing it keeps its trust.
        assert!(!extracts("current_view") && extracts("refresh") && extracts("screenshot"));
        assert!(kept_trust(false, Some(&record(true, false))));
        assert!(!kept_trust(false, None));
    }
}
