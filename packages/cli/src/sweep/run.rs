//! Running a sweep: each projection's working-tree definition prepared once,
//! a bounded pool of workers extracting every revision the changes name into
//! the shared cache, and each projection's cell on a change reported as soon
//! as that projection has both of the change's revisions, whatever the other
//! projections are still doing.

use super::{
    Cache, Cell, Change, Request,
    cache::Uses,
    reuse::{Plan, Swept, digest, pure},
    stops::{Stops, comparison_reason, either, without_revision},
    versions::{attributes, version_only},
};
use crate::{
    artifact,
    runtime::{Prepared, Runner, TrustRequired},
};
use anyhow::{Context, Result};
use projections_engine::ChangeCounts;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

/// Runs a sweep, reporting each projection row's failure and each cell as it
/// finishes. Rows: `{projection, status: "ready"|"trust"|"failed", error?, prepares?}`, `prepares` naming the prepare
/// steps an untrusted sweep skipped it for;
/// cells: `{projection, before, after, status: "changed"|"unchanged"|"failed", changes, steps, counts, presence?,
/// error?, reason?, stderr?, skipped?, versionOnly?, bot?, outsideHints?}`, `changes` and `counts` being its changes as a
/// person counts them ([`super::counts`]), `presence` saying whether the change added or removed what
/// the projection describes, or it is absent on both sides ([`super::presence::of`]), `stderr` being the end of a failed
/// extractor's stderr, `reason` why it failed, chosen from all of it, `versionOnly` marking a change that only moved
/// versions ([`super::versions`]), `bot` one a bot made ([`super::bots`]) and `outsideHints` one its projection sampled
/// though it touched none of its relevance hints ([`super::sample::Sampling::mark`]). A cell
/// `request.reuse` still holds is reported first, and its revisions are extracted only for the projections and changes
/// that need them. Unless `stop_early` is [`StopEarly::Never`](super::StopEarly::Never), a projection that failed the
/// same way on [`CONSECUTIVE_FAILURES`](super::CONSECUTIVE_FAILURES) consecutive revisions has the rest skipped (their
/// cells `failed` and `skipped`), and the sweep's notes say so; with
/// [`StopEarly::OnRepeatedFailuresOrTimeouts`](super::StopEarly::OnRepeatedFailuresOrTimeouts), one that timed out on
/// [`CONSECUTIVE_TIMEOUTS`](super::CONSECUTIVE_TIMEOUTS) consecutive revisions has the rest skipped too, and its row
/// reported again once the sweep ends: `{projection, status: "timedOut", timeouts, skipped, error}`.
pub fn run(runner: &Runner, request: Request<'_>, on_row: &(dyn Fn(Value) + Sync), on_cell: &(dyn Fn(Cell) + Sync)) -> Result<Swept> {
    let prepared = prepare(runner, &request.projections, on_row);
    run_prepared(runner, prepared, request, on_row, on_cell)
}

/// [`run`] with `request.projections` already [`prepare`]d: `prepared`, without those the sweep skips. A sweep that
/// samples each projection's changes prepares them first, so one it skips samples none.
pub fn run_prepared(
    runner: &Runner,
    prepared: Vec<(String, Prepared)>,
    request: Request<'_>,
    on_row: &(dyn Fn(Value) + Sync),
    on_cell: &(dyn Fn(Cell) + Sync),
) -> Result<Swept> {
    let sampling = request.sampling;
    // Each cell says whether its change touched none of its projection's relevance hints, a kept one as this sweep sampled it.
    let marked = |mut cell: Cell| {
        if let Some(sampling) = sampling {
            cell.value = sampling.mark(cell.value);
        }
        on_cell(cell);
    };
    let on_cell: &(dyn Fn(Cell) + Sync) = &marked;
    let root = runner.repository_root()?;
    let digests = prepared
        .iter()
        .filter(|(_, definition)| pure(definition))
        .map(|(id, definition)| (id.clone(), digest(definition)))
        .collect();
    let (plan, reuse) = Plan::new(&prepared, &request.changes, request.reuse, request.sampling, on_cell);
    let mut swept = Swept {
        digests,
        reuse,
        notes: Vec::new(),
    };
    // With no projection prepared, none needs a change.
    let changes = plan.changes(&request.changes);
    if changes.is_empty() {
        return Ok(swept);
    }
    let commits = revisions(&changes);
    // Each projection's own revisions in order, so failures are consecutive among those it samples, not the sweep's.
    // A revision whose cells were all reused keeps its place: it wasn't extracted, so it breaks a run of failures
    // rather than joining the ones on either side of it.
    let ordinals = (0..prepared.len())
        .map(|projection| {
            revisions(&plan.sampled(projection, &request.changes))
                .into_iter()
                .enumerate()
                .map(|(ordinal, commit)| (commit, ordinal))
                .collect()
        })
        .collect();
    // Likewise each projection's own changes in order, by their revisions, so comparisons that fail are consecutive
    // among the changes it samples.
    let change_ordinals = (0..prepared.len())
        .map(|projection| {
            plan.sampled(projection, &request.changes)
                .into_iter()
                .enumerate()
                .map(|(ordinal, change)| ((change.before, change.after), ordinal))
                .collect()
        })
        .collect();
    let trees: HashMap<String, String> = commits
        .iter()
        .map(|commit| Ok((commit.clone(), runner.tree(&root, commit)?)))
        .collect::<Result<_>>()?;
    // Each side of each cell to sweep reads its extraction once.
    let uses = Uses::new(prepared.iter().enumerate().flat_map(|(projection, (_, definition))| {
        request
            .changes
            .iter()
            .enumerate()
            .filter(|(position, _)| plan.cell(projection, *position))
            .flat_map(|(_, change)| [&change.before, &change.after])
            .map(|commit| key(definition, &trees[commit]))
            .collect::<Vec<_>>()
    }));
    let sweep = Sweep {
        runner,
        project: crate::project::directory(&root),
        changes: &request.changes,
        cache: request.cache,
        prepared,
        plan,
        commits,
        ordinals,
        change_ordinals,
        trees,
        uses,
        failures: Mutex::new(HashMap::new()),
        stops: Stops::new(request.stop_early),
        done: Mutex::new(BTreeSet::new()),
        emitted: Mutex::new(BTreeSet::new()),
        next: AtomicUsize::new(0),
        on_cell,
    };
    std::thread::scope(|scope| -> Result<()> {
        let handles: Vec<_> = (0..request.concurrency.clamp(1, 8)).map(|_| scope.spawn(|| sweep.work())).collect();
        for handle in handles {
            handle.join().map_err(|_| anyhow::anyhow!("A sweep worker panicked"))??;
        }
        Ok(())
    })
    .context("The sweep failed")?;
    sweep.stops.report(&sweep.prepared, on_row);
    swept.notes = sweep.stops.notes(&sweep.prepared);
    // Said once for the whole sweep, however many revisions couldn't install their packages.
    swept.notes.extend(crate::runtime::install_notices(&runner.take_install_failures()));
    Ok(swept)
}

/// `projection`'s comparison on `change`, extracting both revisions as a sweep does, without reusing kept results,
/// which hold no comparisons: `None` when it changed nothing there or failed. What adopt compares again to draw a
/// change when its turn comes ([`crate::onboard::drawing::on_demand`]); the persistent extraction cache supplies a pure
/// projection's revisions, and none of its extractions are held once it returns, only the comparison.
pub fn comparison(runner: &Runner, projection: &str, change: &Change) -> Result<Option<Arc<Value>>> {
    comparison_with(runner, projection, change, &Cache::for_one_sweep())
}

/// [`comparison`], extracting into `cache`.
pub(super) fn comparison_with(runner: &Runner, projection: &str, change: &Change, cache: &Cache) -> Result<Option<Arc<Value>>> {
    let found = Mutex::new(None);
    run(
        runner,
        Request {
            projections: vec![projection.to_owned()],
            changes: vec![change.clone()],
            cache,
            concurrency: super::DEFAULT_CONCURRENCY,
            stop_early: super::StopEarly::Never,
            reuse: None,
            sampling: None,
        },
        &|_| {},
        &|cell| {
            if let Some(comparison) = cell.comparison {
                *found.lock().unwrap() = Some(comparison);
            }
        },
    )?;
    Ok(found.into_inner().unwrap())
}

/// Each projection's working-tree definition, prepared once, reporting each
/// projection's row. One that needs `--trust` or failed to prepare is left out:
/// its row says why, and the sweep extracts nothing of it.
pub fn prepare(runner: &Runner, projections: &[String], on_row: &(dyn Fn(Value) + Sync)) -> Vec<(String, Prepared)> {
    let mut prepared = Vec::new();
    for id in projections {
        match runner
            .prepare(id, "working-tree")
            .and_then(|prepared| Ok((runner.skipped_preparation(&prepared)?, prepared)))
        {
            // Its prepare steps run repository code: untrusted, it is skipped as one whose extractor does is, not
            // extracted on every revision without what they prepare.
            Ok((steps, _)) if !steps.is_empty() => on_row(json!({
                "projection": id, "status": "trust",
                "error": format!(
                    "It runs the environment's prepare steps ({}), which run repository code: start with --trust to sweep it",
                    steps.join(", ")
                ),
                "prepares": steps,
            })),
            Ok((_, definition)) => {
                on_row(
                    json!({"projection": id, "status": "ready", "requiresTrust": crate::extractors::requires_trust(&definition.definition)}),
                );
                prepared.push((id.clone(), definition));
            }
            Err(error) if error.chain().any(|cause| cause.is::<TrustRequired>()) => on_row(json!({
                "projection": id, "status": "trust",
                "error": "It runs repository code: start with --trust to sweep it",
            })),
            Err(error) => on_row(json!({"projection": id, "status": "failed", "error": format!("{error:#}")})),
        }
    }
    prepared
}

/// Revisions in the order their changes come, each once.
fn revisions(changes: &[Change]) -> Vec<String> {
    let mut commits: Vec<String> = Vec::new();
    for change in changes {
        for commit in [&change.after, &change.before] {
            if !commits.contains(commit) {
                commits.push(commit.clone());
            }
        }
    }
    commits
}

/// One running sweep's state, shared by its workers.
struct Sweep<'a> {
    runner: &'a Runner,
    /// The project's directory in the working tree, whose definitions the sweep tries.
    project: std::path::PathBuf,
    changes: &'a [Change],
    cache: &'a Cache,
    prepared: Vec<(String, Prepared)>,
    /// Which cells each prepared projection needs swept (those not reused).
    plan: Plan,
    /// The revisions to extract, in order.
    commits: Vec<String>,
    /// Each prepared projection's revisions (those it needs), by commit: their order among them.
    ordinals: Vec<HashMap<String, usize>>,
    /// Each prepared projection's changes (those it samples), by their before and after commits: their order among
    /// them.
    change_ordinals: Vec<HashMap<(String, String), usize>>,
    /// Each revision's Git tree.
    trees: HashMap<String, String>,
    /// The cells still to report that read each extraction, which the cache drops after the last when it keeps
    /// extractions only for this sweep.
    uses: Uses,
    /// Failures by (projection, commit), for this sweep only: `{error, stderr?, skipped?}`.
    failures: Mutex<HashMap<(String, String), Value>>,
    /// Each projection's failures, skipping the rest of one that keeps failing.
    stops: Stops,
    /// Revisions each projection has finished, by its index in `prepared`.
    done: Mutex<BTreeSet<(usize, String)>>,
    /// Cells reported, by projection index and change index.
    emitted: Mutex<BTreeSet<(usize, usize)>>,
    /// The next revision a worker takes.
    next: AtomicUsize,
    on_cell: &'a (dyn Fn(Cell) + Sync),
}

/// A revision's extraction's key in the cache: the definition's digest and the revision's Git tree.
fn key(prepared: &Prepared, tree: &str) -> String {
    format!("{}|{tree}", prepared.digest)
}

impl Sweep<'_> {
    fn key(&self, prepared: &Prepared, commit: &str) -> String {
        key(prepared, &self.trees[commit])
    }

    fn cancelled(&self) -> bool {
        self.runner.cancel.load(Ordering::SeqCst)
    }

    /// Takes revisions until none are left (or the sweep is cancelled),
    /// extracting each and reporting the cells it completes.
    fn work(&self) -> Result<()> {
        loop {
            if self.cancelled() {
                return Ok(());
            }
            let index = self.next.fetch_add(1, Ordering::SeqCst);
            let Some(commit) = self.commits.get(index) else {
                return Ok(());
            };
            self.extract(index, commit);
        }
    }

    /// Extracts `commit`, the `index`th revision, for every projection that
    /// needs it and the cache lacks it for, recording failures and skipping
    /// projections that stopped, and finishes each projection's
    /// revision as soon as it's done. Stops when the sweep is cancelled.
    fn extract(&self, index: usize, commit: &str) {
        let (cached, missing): (Vec<usize>, Vec<usize>) = (0..self.prepared.len())
            .filter(|&projection| self.plan.needs(projection, self.changes, commit))
            .partition(|&projection| self.cache.get(&self.key(&self.prepared[projection].1, commit)).is_some());
        let (skipped, missing): (Vec<usize>, Vec<usize>) = missing
            .into_iter()
            .partition(|&projection| self.skipped(&self.prepared[projection].0, commit));
        for projection in cached.into_iter().chain(skipped) {
            self.finish(projection, commit);
        }
        if missing.is_empty() {
            return;
        }
        // A fresh runner per revision: its own revision state, and its recorded output freed after.
        let local = self.runner.detached();
        let captured = match local.captured(commit) {
            Ok(captured) => captured,
            Err(error) => {
                // Materializing the revision failed, for every projection that needed it: each counts it as a failed
                // extraction, so one whose every revision fails to materialize the same way stops too.
                let failure = json!({"error": format!("{error:#}")});
                // What it says can name the revision (a Git command that timed out on it); failing the same way doesn't.
                let same = json!({"error": without_revision(&format!("{error:#}"), commit)});
                for projection in missing {
                    let id = &self.prepared[projection].0;
                    self.stops.failed(id, self.ordinal(projection, commit, index), &error, &same);
                    self.fail(id, commit, failure.clone());
                    self.finish(projection, commit);
                }
                return;
            }
        };
        // A projection can stop while this revision is extracted for the ones before it.
        for projection in missing {
            if self.cancelled() {
                return;
            }
            let (id, definition) = &self.prepared[projection];
            if !self.skipped(id, commit) {
                match local.detached().extract_captured(&captured, definition) {
                    Ok(document) => self.cache.insert(self.key(definition, commit), Arc::new(document)),
                    Err(error) => {
                        let failure = failure(&error);
                        self.stops.failed(id, self.ordinal(projection, commit, index), &error, &failure);
                        self.fail(id, commit, failure);
                    }
                }
            }
            self.finish(projection, commit);
        }
        // Between revisions, the toolchain caches the extractors built into go back under their budgets.
        if let Ok(base) = self.runner.cache_base() {
            crate::toolchain_caches::maintain(&base);
        }
    }

    /// `commit`'s order among the projection at `projection`'s revisions, else `index`, its order among the sweep's.
    fn ordinal(&self, projection: usize, commit: &str, index: usize) -> usize {
        self.ordinals[projection].get(commit).copied().unwrap_or(index)
    }

    /// Records that comparing the projection at `projection`'s extractions of `change`'s two revisions failed with
    /// `failure` for `reason`, so a projection whose comparisons keep failing the same way stops
    /// ([`Stops::compare_failed`]), and returns the failed cell.
    fn compare_failed(&self, projection: usize, change: &Change, base: Value, failure: Value, reason: &str) -> Cell {
        let ordinal = self.change_ordinals[projection].get(&(change.before.clone(), change.after.clone()));
        self.stops.compare_failed(&self.prepared[projection].0, ordinal.copied(), reason);
        failed(base, failure, BOTH)
    }

    /// Whether `id` stopped, recording `commit` as skipped for it if so.
    fn skipped(&self, id: &str, commit: &str) -> bool {
        let Some(failure) = self.stops.skip(id, commit) else {
            return false;
        };
        self.fail(id, commit, failure);
        true
    }

    fn fail(&self, id: &str, commit: &str, error: Value) {
        self.failures.lock().unwrap().insert((id.to_owned(), commit.to_owned()), error);
    }

    fn extraction(&self, id: &str, prepared: &Prepared, commit: &str) -> Result<Arc<Value>, Value> {
        if let Some(error) = self.failures.lock().unwrap().get(&(id.to_owned(), commit.to_owned())) {
            return Err(error.clone());
        }
        self.cache
            .get(&self.key(prepared, commit))
            .ok_or_else(|| json!({"error": "Not extracted"}))
    }

    /// Marks `commit` done for the projection at `index` and reports its cell
    /// on every change that completes, each once.
    fn finish(&self, index: usize, commit: &str) {
        let complete: Vec<&Change> = {
            let mut done = self.done.lock().unwrap();
            done.insert((index, commit.to_owned()));
            let mut emitted = self.emitted.lock().unwrap();
            self.changes
                .iter()
                .enumerate()
                .filter(|(_, change)| change.before == commit || change.after == commit)
                .filter(|(_, change)| {
                    [&change.before, &change.after]
                        .into_iter()
                        .all(|side| done.contains(&(index, side.clone())))
                })
                .filter(|(position, _)| self.plan.cell(index, *position) && emitted.insert((index, *position)))
                .map(|(_, change)| change)
                .collect()
        };
        let definition = &self.prepared[index].1;
        for change in complete {
            (self.on_cell)(self.cell(index, change));
            for commit in [&change.before, &change.after] {
                let key = self.key(definition, commit);
                if self.uses.done(&key) {
                    self.cache.release(&key);
                }
            }
        }
    }

    /// One projection on one change: its comparison, or why it failed, recording a skipped one.
    fn cell(&self, projection: usize, change: &Change) -> Cell {
        let cell = self.outcome(projection, change);
        self.stops
            .skipped_change(&self.prepared[projection].0, &change.before, &change.after, &cell.value);
        cell
    }

    /// One projection on one change: its comparison, or why it failed.
    fn outcome(&self, projection: usize, change: &Change) -> Cell {
        let (id, definition) = &self.prepared[projection];
        let mut base = json!({"projection": id, "before": change.before, "after": change.after});
        if change.bot {
            base["bot"] = json!(true);
        }
        let (before, after) = match (
            self.extraction(id, definition, &change.before),
            self.extraction(id, definition, &change.after),
        ) {
            (Ok(before), Ok(after)) => (before, after),
            (before, after) => {
                let extracted = [&before, &after]
                    .into_iter()
                    .filter(|side| side.as_ref().is_ok_and(|side| !super::presence::lacks(side)))
                    .count();
                return failed(base, either(before.err(), after.err()), extracted);
            }
        };
        if let Some(skipped) = self.stops.skip_comparison(id) {
            return failed(base, skipped, BOTH);
        }
        if let Some(error) = absent(&self.project, &before, &after) {
            return self.compare_failed(projection, change, base, json!({"error": error}), &error);
        }
        match artifact::compare_extractions_with(&before, &after, definition.rules.as_deref()).and_then(|comparison| {
            let counted = super::counts::counted(&comparison)?;
            Ok((comparison, counted))
        }) {
            Ok((comparison, counted)) => {
                let versions = version_only(&attributes(&definition.definition), &comparison, &before, &after);
                let mut cell = compared(base, comparison, &counted);
                super::presence::mark(&mut cell.value, &before, &after);
                // A change that adds or removes what it describes isn't judged at all, so it is never only versions.
                if versions && !super::presence::outside(&cell.value) {
                    cell.value["versionOnly"] = json!(true);
                }
                cell
            }
            Err(error) => {
                let reason = comparison_reason(&error);
                self.compare_failed(projection, change, base, json!({"error": format!("{error:#}")}), &reason)
            }
        }
    }
}

/// Why a change can't show a projection whose declared inputs exist at neither of its revisions nor in `project`, the
/// working tree: they name nothing in this repository (a template's placeholder project, say), so every change would
/// read as unchanged. An input only the older revisions lack (added since) is just absent there.
pub(super) fn absent(project: &std::path::Path, before: &Value, after: &Value) -> Option<String> {
    let later = artifact::missing_inputs(after);
    let absent: Vec<String> = artifact::missing_inputs(before)
        .into_iter()
        .filter(|input| {
            later.contains(input) && !input.contains(['*', '?', '[']) && std::fs::symlink_metadata(project.join(input)).is_err()
        })
        .collect();
    (!absent.is_empty()).then(|| {
        format!(
            "Declared {} {} {} exist in the working tree or at either revision. Fix the projection's inputs",
            if absent.len() == 1 { "input" } else { "inputs" },
            absent
                .iter()
                .map(|input| crate::runtime::code(input))
                .collect::<Vec<_>>()
                .join(", "),
            if absent.len() == 1 { "doesn't" } else { "don't" },
        )
    })
}

/// A compared cell. Its `changes` and `counts` are the comparison's changes as a person counts them (`counted`):
/// entities and relationships apart, a containment relationship counted with the entity it holds
/// ([`projections_engine::change_counts`]), so a change that adds 13 declarations says 13, not 13 and the 12
/// relationships placing them.
fn compared(mut value: Value, comparison: Value, counted: &ChangeCounts) -> Cell {
    let listed = comparison["comparison"]["changes"].as_array().map_or(0, Vec::len);
    let steps = comparison["comparison"]["steps"].as_array().map_or(0, Vec::len);
    value["status"] = json!(crate::runtime::changed(&comparison));
    value["changes"] = json!(counted.total());
    value["steps"] = json!(steps);
    value["items"] = json!(drawn(&comparison));
    value["counts"] = super::counts::json(counted);
    Cell {
        value,
        comparison: (listed > 0).then(|| Arc::new(comparison)),
        reused: false,
    }
}

/// The items a comparison's picture draws: those of either side, each once.
pub(super) fn drawn(comparison: &Value) -> usize {
    let mut ids = std::collections::HashSet::new();
    for side in ["before", "after"] {
        for (collection, items) in comparison[side]["extraction"].as_object().into_iter().flatten() {
            for id in items.as_array().into_iter().flatten().filter_map(|item| item["id"].as_str()) {
                ids.insert((collection.as_str(), id));
            }
        }
    }
    ids.len()
}

/// A cell's two revisions, both extracted: what failed was what came after (comparing them, or their inputs).
const BOTH: usize = 2;

/// A failed cell: `error`, `reason` and `stderr` when the extractor wrote
/// some, `skipped` when its projection stopped (see [`Stops`]) before
/// extracting it, and how many of its revisions `extracted`, so a projection
/// whose every extraction failed is told from one whose comparisons did
/// ([`super::signal::Tally::every_extraction_failed`]). A revision that lacks
/// what the projection describes (before it was added) isn't counted: running
/// on nothing doesn't show that the extractor can run here.
fn failed(mut value: Value, failure: Value, extracted: usize) -> Cell {
    value["status"] = json!("failed");
    value["extracted"] = json!(extracted);
    value["error"] = failure["error"].clone();
    for field in ["reason", "stderr", "skipped"] {
        if !failure[field].is_null() {
            value[field] = failure[field].clone();
        }
    }
    Cell {
        value,
        comparison: None,
        reused: false,
    }
}

/// Bytes of an extractor's stderr a failed cell keeps: the end, where the error usually is.
pub(super) const STDERR_TAIL: usize = 2048;

/// Why an extraction failed: `{error, reason?, stderr?}`, with the tail of the
/// extractor's stderr and the reason a summary gives. When the extractor exited unsuccessfully, `error` is
/// in its own words if it said any (a traceback's last line, say) rather than
/// only how it exited; a timeout, cancellation or output limit keeps the
/// runner's reason, which stderr written before it doesn't explain.
pub(super) fn failure(error: &anyhow::Error) -> Value {
    let report = crate::diagnostics::report(error);
    let exited = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<crate::runtime::ProcessFailure>())
        .is_some_and(|failure| !failure.timed_out() && failure.message().contains(" exited with "));
    // A sweep is read where it runs, so it says what the tool said, as the run's log does.
    let reason = if exited {
        Value::from(crate::runtime::detail(error))
    } else {
        report["message"].clone()
    };
    let mut failure = json!({"error": reason});
    if let Some(stderr) = report["stderr"].as_str().map(str::trim_end).filter(|stderr| !stderr.is_empty()) {
        // The extractor's own report of its failure is the reason. Else the first error can come before the tail a
        // cell keeps, so the reason is chosen from all of it; a timeout, cancellation or output limit is the reason
        // itself.
        failure["reason"] = json!(super::reason::chosen(error, exited, &failure["error"], stderr));
        failure["stderr"] = json!(tail(stderr, STDERR_TAIL));
    }
    failure
}

/// The last `limit` bytes of `text` at most, from a character boundary,
/// marked with `…` when cut.
pub(super) fn tail(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_owned();
    }
    let mut start = text.len() - limit;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &text[start..])
}
