//! Running a renderer's build script and following its output.

use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read},
    process::{Command, Stdio},
    sync::Arc,
};

use serde_json::Value;

use super::process::{kill, kill_forcefully, program};
use super::{
    Build, BuildState, MAX_LINE, MAX_LINES, Phase, Plan, RendererBuilds, build_script,
    constants::{COMMAND_TIMEOUT, KILL_GRACE},
    plan_sources, read_build_line,
};
use crate::supervision::Group;

/// The environment a renderer's `build.command` runs with, as a custom extractor's does: `PATH` (and Windows'
/// `SystemRoot`), a fixed locale and time zone, and the variables the definition grants (`execution.environment`).
pub(crate) fn command_environment(definition: &Value) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::from([
        ("LANG".to_owned(), "C.UTF-8".to_owned()),
        ("LC_ALL".to_owned(), "C.UTF-8".to_owned()),
        ("TZ".to_owned(), "UTC".to_owned()),
        ("FORCE_COLOR".to_owned(), "0".to_owned()),
        ("NO_COLOR".to_owned(), "1".to_owned()),
    ]);
    let granted = definition["execution"]["environment"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    for name in ["PATH", "SystemRoot"].into_iter().chain(granted) {
        if let Ok(value) = std::env::var(name) {
            environment.insert(name.to_owned(), value);
        }
    }
    environment
}

impl RendererBuilds {
    /// Starts the renderer's build: its package's `build.command`, or its npm watch (or build) script; or says why it
    /// can't.
    pub(super) fn start(self: &Arc<Self>, projection: &str, definition: &Value, plan: &Plan) {
        let package = plan.package.as_str();
        let directory = self.root.join(package);
        let script = if plan.command.is_some() {
            "build"
        } else {
            let manifest: Value = std::fs::read(directory.join("package.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or(Value::Null);
            let Some((script, _)) = build_script(&manifest["scripts"]) else {
                return;
            };
            script
        };
        let shown = plan.display(script);
        let paths = plan_sources(definition, plan);
        let sources = self.scan(&paths, plan);
        let id = super::next_id();
        {
            let mut builds = self.builds.lock().unwrap_or_else(|e| e.into_inner());
            let build = builds
                .entry(projection.to_owned())
                .or_insert_with(|| Build::new(sources.clone(), paths.clone(), plan.clone()));
            build.inputs = Some(sources.clone());
            build.sources = sources;
            build.paths = paths;
            build.plan = plan.clone();
            build.unknown_told = false;
            build.run += 1;
            build.id = id;
            build.exit = None;
            build.again = false;
            build.state = BuildState {
                phase: Phase::Building,
                script: Some(script.to_owned()),
                package: Some(package.to_owned()),
                ..BuildState::default()
            };
        }
        let failed = |error: String| BuildState {
            phase: Phase::Failed,
            error: Some(error),
            script: Some(script.to_owned()),
            package: Some(package.to_owned()),
            located: false,
            started: false,
        };
        if !self.trust {
            self.set(
                projection,
                BuildState {
                    phase: Phase::Untrusted,
                    script: Some(script.to_owned()),
                    package: Some(package.to_owned()),
                    ..BuildState::default()
                },
            );
            return;
        }
        let mut command = if let Some(argv) = &plan.command {
            // The team's own toolchain, run as a custom extractor is: from its argv, never through a shell. Whatever
            // it needs installed, it says it's missing in its own words.
            let environment = command_environment(definition);
            let path = environment
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
                .map(|(_, path)| std::ffi::OsString::from(path));
            let found = match program(&argv[0], path.as_deref()) {
                Ok(found) => found,
                Err(error) => {
                    self.set(projection, failed(format!("`{shown}` didn't start: {error}")));
                    return;
                }
            };
            let batch = crate::runtime::batch_environment(&found, &environment, &[]);
            let mut command = Command::new(&found);
            command.args(&argv[1..]).env_clear().envs(environment).envs(batch);
            command
        } else {
            // Node resolves a package's dependencies from its own node_modules or any ancestor's: an npm workspace
            // hoists them to its root.
            if !directory.ancestors().any(|ancestor| ancestor.join("node_modules").is_dir()) {
                self.set(
                    projection,
                    failed(format!("Its dependencies aren't installed: run npm install in {package}.")),
                );
                return;
            }
            let inherited: std::collections::BTreeMap<String, String> = std::env::var_os("PATH")
                .map(|path| ("PATH".to_owned(), path.to_string_lossy().into_owned()))
                .into_iter()
                .collect();
            let npm = match program("npm", std::env::var_os("PATH").as_deref()) {
                Ok(npm) => npm,
                Err(error) => {
                    self.set(projection, failed(format!("`{shown}` didn't start: {error}")));
                    return;
                }
            };
            let mut command = Command::new(&npm);
            command
                .args(["run", script])
                .env("FORCE_COLOR", "0")
                .env("NO_COLOR", "1")
                .envs(crate::runtime::batch_environment(&npm, &inherited, &[]));
            command
        };
        // Offline, the build's tools download nothing where they can help it, whichever way it runs.
        if crate::network::declared::offline_in(&self.root) {
            command.envs(crate::network::declared::offline_variables());
        }
        command
            .current_dir(&directory)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Its own process group (a Job Object on Windows, which ends it with this service), so stopping it stops the
        // bundler npm started.
        let mut group = match Group::new() {
            Ok(group) => group,
            Err(error) => {
                self.set(projection, failed(format!("{shown} didn't start: {error:#}")));
                return;
            }
        };
        group.prepare(&mut command);
        // The bundle it writes is no longer the one the record says was built, and while it runs, it's writing it.
        let prepared = {
            let _transition = self.transitions.lock().unwrap_or_else(|e| e.into_inner());
            self.prepare_writing(projection, id, package)
        };
        let writer = match prepared {
            Ok(writer) => writer,
            Err(error) => {
                self.set(projection, failed(error));
                return;
            }
        };
        // Whatever it leaves running in its process group still writes, after it exits or this service does: it names
        // its group before it runs anything, or doesn't run.
        #[cfg(unix)]
        if let Some(descriptor) = writer.as_ref().and_then(super::record::Writer::descriptor) {
            use std::os::unix::process::CommandExt;
            unsafe {
                command.pre_exec(move || super::record::name_group(descriptor));
            }
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                self.set(projection, failed(format!("{shown} didn't start: {error}")));
                return;
            }
        };
        if let Err(error) = group.adopt(&mut child) {
            self.set(projection, failed(format!("{shown} didn't start: {error:#}")));
            return;
        }

        {
            let mut builds = self.builds.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(build) = builds.get_mut(projection) {
                build.pid = Some(child.id());
                build.state.started = true;
            }
        }
        self.line(projection, id, &format!("> {shown}"));
        if plan.command.is_some() {
            self.time_out(projection, id, child.id());
        }
        let readers: Vec<Box<dyn Read + Send>> = [
            child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
            child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>),
        ]
        .into_iter()
        .flatten()
        .collect();
        let threads: Vec<_> = readers
            .into_iter()
            .map(|reader| {
                let (builds, projection) = (self.clone(), projection.to_owned());
                std::thread::spawn(move || {
                    for line in BufReader::new(reader).lines().map_while(Result::ok) {
                        builds.line(&projection, id, &line);
                    }
                })
            })
            .collect();
        let (builds, projection, definition, plan) = (self.clone(), projection.to_owned(), definition.clone(), plan.clone());
        let leader = child.id();
        std::thread::spawn(move || {
            let code = child.wait().ok().and_then(|status| status.code());
            // On Windows its job ends what it left running, before its output is drained, so nothing it left holds the
            // output open. On Unix a group is only its leader's id: dropping it ends nothing.
            #[allow(clippy::drop_non_drop)]
            drop(group);
            for thread in threads {
                let _ = thread.join();
            }
            // It has exited: unless something it left runs on (see `record.rs`), it writes nothing more, so the run its
            // end starts again isn't overlapping it.
            drop(writer);
            builds.ended(&projection, id, (leader, code), &definition, &plan);
        });
        self.bump();
    }

    /// One line of a run's output: kept, and read for the build's state. A watcher that starts building again is
    /// building from its sources as they are now, and one that built saves what it built from; a one-shot build saves
    /// its record only once it exits successfully (`ended`), since a stage's success line isn't the build's.
    fn line(&self, projection: &str, id: u64, line: &str) {
        self.keep(projection, id, line, true);
    }

    /// A line of the service's own in a run's output: kept, but not read as the build's.
    pub(super) fn note(&self, projection: &str, id: u64, line: &str) {
        self.keep(projection, id, line, false);
    }

    fn keep(&self, projection: &str, id: u64, line: &str, read: bool) {
        // Its stdout and stderr are read at once: each line's transition, claim, rescan and publication happen together.
        let _transition = self.transitions.lock().unwrap_or_else(|e| e.into_inner());
        let line: String = line.chars().take(MAX_LINE).collect();
        let sequence = self.bump();
        let (before, after, watch) = {
            let mut builds = self.builds.lock().unwrap_or_else(|e| e.into_inner());
            let Some(build) = builds.get_mut(projection).filter(|build| build.id == id) else {
                return;
            };
            let before = build.state.phase;
            if read {
                build.state = read_build_line(&line, &build.state);
            }
            build.lines.push_back((sequence, line));
            while build.lines.len() > MAX_LINES {
                build.lines.pop_front();
            }
            (before, build.state.phase, build.state.script.as_deref() == Some("watch"))
        };
        if !watch || before == after {
            return;
        }
        if after == Phase::Building {
            if let Some(package) = self.package(projection, id) {
                // A watcher's later claim that fails leaves it nothing to publish; its first already superseded others.
                let _ = self.claim_record(projection, id, &package);
            }
            self.rescan_inputs(projection, id);
        }
        if after == Phase::Built {
            self.save_record(projection, id);
        }
    }

    /// Stops a run of a `build.command` still running after [`COMMAND_TIMEOUT`], and says so.
    fn time_out(self: &Arc<Self>, projection: &str, id: u64, pid: u32) {
        let (builds, projection) = (self.clone(), projection.to_owned());
        std::thread::spawn(move || {
            std::thread::sleep(COMMAND_TIMEOUT);
            let running = {
                let builds = builds.builds.lock().unwrap_or_else(|e| e.into_inner());
                builds
                    .get(&projection)
                    .is_some_and(|build| build.id == id && build.pid == Some(pid))
            };
            if !running {
                return;
            }
            builds.note(
                &projection,
                id,
                &format!("The build was stopped after {} seconds.", COMMAND_TIMEOUT.as_secs()),
            );
            kill(pid);
            // Whatever ignores being asked to stop is stopped.
            std::thread::sleep(KILL_GRACE);
            kill_forcefully(pid);
        });
    }

    fn ended(self: &Arc<Self>, projection: &str, id: u64, exit: (u32, Option<i32>), definition: &Value, plan: &Plan) {
        let (leader, code) = exit;
        // A one-shot build that exited successfully (it didn't report a failure) built its bundle from the sources it
        // started with, once nothing it left in its process group runs on, still writing it: its record is published
        // before its exit shows, so whoever sees the exit sees the record.
        let saved = code == Some(0) && !super::record::group_running(leader) && {
            let builds = self.builds.lock().unwrap_or_else(|e| e.into_inner());
            builds
                .get(projection)
                .filter(|build| build.id == id)
                .is_some_and(|build| build.state.phase != Phase::Failed && build.state.script.as_deref() != Some("watch"))
        };
        if saved {
            let _transition = self.transitions.lock().unwrap_or_else(|e| e.into_inner());
            self.save_record(projection, id);
        }
        let again = {
            let mut builds = self.builds.lock().unwrap_or_else(|e| e.into_inner());
            let Some(build) = builds.get_mut(projection).filter(|build| build.id == id) else {
                return;
            };
            build.pid = None;
            build.exit = Some(code.unwrap_or(-1));
            // A build that exits before saying it built failed (a watch ends only when stopped).
            match code {
                Some(0) if build.state.phase == Phase::Building => build.state.phase = Phase::Built,
                Some(0) => {}
                _ if build.state.phase != Phase::Failed => {
                    build.state.phase = Phase::Failed;
                    if build.state.error.is_none() {
                        build.state.error = Some(format!(
                            "{} exited with {}",
                            build.plan.display(build.state.script.as_deref().unwrap_or("build")),
                            code.map_or("a signal".to_owned(), |code| code.to_string())
                        ));
                    }
                }
                _ => {}
            }
            std::mem::take(&mut build.again).then(|| build.pending.take())
        };
        self.bump();
        if let Some(pending) = again {
            // The rebuild runs what the package says now: its renderer.json may have changed while this run ran.
            let definition = pending.unwrap_or_else(|| definition.clone());
            let plan = super::renderer_plan(&self.root, &definition).unwrap_or_else(|| plan.clone());
            self.start(projection, &definition, &plan);
        }
    }
}
