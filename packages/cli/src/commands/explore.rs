//! `explore` and `adopt`: finding the projections that apply, and keeping them.

use std::{
    io::{self, Write},
    path::Path,
    sync::atomic::Ordering,
};

use anyhow::{Result, bail};
use clap::Args;
use serde_json::{Value, json};

use super::{install_cancellation, output, reported, sweep_progress::SweepProgress};
use crate::{help_text, runtime::Runner};

#[derive(Args)]
#[command(
    long_about = help_text::from_markdown(include_str!("help/explore.long-about.md")),
    after_help = help_text::from_markdown(include_str!("help/explore.after-help.md"))
)]
pub struct Explore {
    /// Print only the candidates
    #[arg(long, conflicts_with = "sweep")]
    pub list: bool,
    /// Try the candidates (and the projections already adopted) on recent changes and print what each shows
    #[arg(long)]
    pub sweep: bool,
    /// With --sweep, the projections to try, each one the repository defines or explore proposes: an ID that names neither fails the sweep before it starts [default: the candidates and adopted projections, at most 5 of each extractor's per-project candidates]
    #[arg(short = 'p', long = "projection", value_name = "ID", requires = "sweep")]
    pub projections: Vec<String>,
    /// With --sweep, try every candidate, not only the 5 of each extractor's per-project candidates whose files the window's changes touched most
    #[arg(long, requires = "sweep", conflicts_with = "projections")]
    pub all: bool,
    /// The recent changes to sweep: the current branch's last first-parent commits, each merge or squash one change (1-100). Each projection sweeps those of them that touch the files it reads
    #[arg(long, value_name = "N", default_value_t = crate::sweep::DEFAULT_LAST as u16, value_parser = clap::value_parser!(u16).range(1..=100))]
    pub last: u16,
    /// Sample each projection's --last changes from every change since this date (2026-11-01) or duration (30d, 2w, 3m) that touches the files it reads, spread evenly across them, not just the latest ones: for a busy repository, whose last 100 changes may span only hours
    #[arg(long, value_name = "DATE|DURATION", requires = "sweep")]
    pub since: Option<String>,
    /// Extractor processes to run at once
    #[arg(long, value_name = "N", default_value_t = crate::sweep::DEFAULT_CONCURRENCY as u8, value_parser = clap::value_parser!(u8).range(1..=8))]
    pub concurrency: u8,
    /// With --list or --sweep, print JSON
    #[arg(long)]
    pub json: bool,
    /// With --sweep, print JSON Lines as the sweep goes: a line per candidate and per change as each finishes, each flushed at once, then the --json document as the last line
    #[arg(long, requires = "sweep")]
    pub json_lines: bool,
    /// With --sweep, let candidates and projections that run repository code run
    #[arg(long, requires = "sweep")]
    pub trust: bool,
    /// With --sweep and --trust, let a commit whose lockfiles differ from the working tree's install its own Node packages, which may download from your registry [default: the configuration's remote]
    #[arg(long, requires = "sweep")]
    pub remote: bool,
}

pub async fn explore(directory: &Path, args: Explore) -> Result<()> {
    let runner = Runner::at_checkout(directory.to_path_buf(), false);
    let root = runner.repository_root()?;
    let crate::explore::Explored { candidates, not_proposed } = crate::explore::explored(&runner, &root, &args.projections)?;
    if args.sweep {
        return explore_sweep(&root, args, candidates, not_proposed);
    }
    if args.list && args.json {
        return output(
            &json!({"format": "projections.explore", "version": 0, "candidates": candidates, "notProposed": not_proposed}),
            None,
            32 * 1024 * 1024,
        );
    }
    let mut out = io::stdout().lock();
    out.write_all(crate::explore::text(&candidates).as_bytes())?;
    out.write_all(crate::explore::not_proposed::text(&not_proposed).as_bytes())?;
    if !args.list && !candidates.is_empty() {
        writeln!(
            out,
            "Run `projections explore --sweep` to try them on recent changes, or `projections adopt <id>...` to keep the useful ones."
        )?;
    }
    Ok(())
}

#[derive(Args)]
#[command(
    about = "Keep explored projections: write their definitions and bookmark their best changes",
    long_about = help_text::from_markdown(include_str!("help/adopt.long-about.md")),
    after_help = help_text::from_markdown(include_str!("help/adopt.after-help.md"))
)]
pub struct Adopt {
    /// The candidates to adopt (see projections explore --list), or built-in extractor IDs
    #[arg(value_name = "ID", required = true)]
    pub projections: Vec<String>,
    /// Bookmark each projection's N most-changed recent changes (0 sweeps nothing)
    #[arg(long, value_name = "N", default_value_t = 3, value_parser = clap::value_parser!(u8).range(0..=20))]
    pub bookmarks: u8,
    /// The recent changes to look for them in (1-100) [default: as many as the latest `explore --sweep` swept, else 20]
    #[arg(long, value_name = "N", value_parser = clap::value_parser!(u16).range(1..=100))]
    pub last: Option<u16>,
    /// Spread those changes evenly across every change since this date or duration, as `explore --sweep --since` does; the latest sweep's own, while HEAD hasn't moved, means the very changes it swept [default: the latest sweep's]
    #[arg(long, value_name = "DATE|DURATION")]
    pub since: Option<String>,
    /// Print what would be written, writing nothing
    #[arg(long)]
    pub dry_run: bool,
    /// Let candidates that run repository code extract, to find their bookmarks
    #[arg(long)]
    pub trust: bool,
    /// With --trust, let a commit whose lockfiles differ from the working tree's install its own Node packages, which may download from your registry [default: the configuration's remote]
    #[arg(long)]
    pub remote: bool,
    /// Print the result as JSON
    #[arg(long)]
    pub json: bool,
}

pub fn adopt(directory: &Path, args: Adopt) -> Result<()> {
    use crate::{explore, onboard, sweep};
    let runner = Runner::at_checkout(directory.to_path_buf(), args.trust);
    install_cancellation(&runner)?;
    let root = runner.repository_root()?;
    let candidates = explore::adoptable(&runner, &root, &args.projections)?;
    // A candidate explore says can't extract as proposed (a need it marks blocking) is left out, neither swept nor
    // written, as one whose every extraction failed is: the others are adopted.
    let (projections, unmet) = onboard::set_aside_unmet(&root, &candidates, &args.projections);
    // Fails early on an unknown or adopted ID, before any sweep.
    onboard::adopt(&root, &candidates, &projections, &[], None, true)?;
    let mut highlights = Vec::new();
    let mut skipped = Vec::new();
    let mut notes = Vec::new();
    // The candidates found blocked, with their first errors: by the latest sweep, whatever adopt sweeps itself, then by
    // adopt's own sweep of those it sweeps.
    let latest = sweep::results::latest(&runner);
    let mut blocked: Vec<(String, String, sweep::blocked::Swept)> = latest
        .as_ref()
        .map(|results| results.blocked_here())
        .unwrap_or_default()
        .into_iter()
        .filter(|(id, _)| projections.contains(id))
        .map(|(id, error)| (id, error, sweep::blocked::Swept::Kept))
        .collect();
    if args.bookmarks > 0 && !projections.is_empty() {
        // Unset, the range is the latest sweep's: the very changes it swept, while HEAD hasn't moved.
        let (definitions, _) = runner.discover_all("working-tree")?;
        let adopting = sweep::adopt_changes(
            &runner,
            &root,
            args.last,
            args.since.as_deref(),
            &projections,
            &candidates,
            &definitions,
        )?;
        let changes = adopting.changes.clone();
        notes.extend(adopting.notes.iter().cloned());
        notes.extend(sweep::history_note(&changes));
        // A candidate no change touched has nothing to sweep, whether or not another does, unless the sweep checked its
        // relevance hints on changes outside them, whose results may show it.
        let untouched = |id: &str| {
            adopting
                .sampling
                .samples
                .get(id)
                .is_some_and(|sample| sample.touching == 0 && sample.commits.is_empty())
        };
        for id in projections.iter().filter(|id| untouched(id)) {
            notes.push(format!("{id} has no bookmarks: none of {} touched its files", adopting.pool));
        }
        if !changes.is_empty() {
            // The persistent extraction cache supplies what the latest sweep extracted in this same environment, so an
            // environmental projection, whose kept results aren't reused, is compared again without extracting again.
            let trial = Runner::new(root.clone(), args.trust);
            let network = trial.configured_network(remote(args.remote), false);
            let trial = trial
                .with_network(network)
                .with_trials(explore::trials(&candidates))?
                .with_cache_if_possible();
            install_cancellation(&trial)?;
            let rows = std::sync::Mutex::new(Vec::new());
            let cells = std::sync::Mutex::new(Vec::new());
            let cache = sweep::Cache::for_one_sweep();
            let results = sweep::results::latest(&runner);
            let progress = SweepProgress::new(&changes, Some(&adopting.sampling));
            let swept = sweep::run(
                &trial,
                sweep::Request {
                    projections: projections.clone(),
                    changes: changes.clone(),
                    cache: &cache,
                    concurrency: sweep::DEFAULT_CONCURRENCY,
                    // As the sweep does, a candidate that fails the same way 3 times running isn't extracted on
                    // its other revisions only to fail again, so one the sweep found blocked costs adopt a few
                    // extractions, not one per revision.
                    stop_early: sweep::StopEarly::OnRepeatedFailures,
                    reuse: results.as_ref(),
                    sampling: Some(&adopting.sampling),
                },
                &|row| rows.lock().unwrap().push(row),
                &|cell| {
                    // A cell finished by stopping its extractor says nothing about the change.
                    if trial.cancel.load(Ordering::SeqCst) {
                        return;
                    }
                    let mut cells = cells.lock().unwrap();
                    progress.report(&rows.lock().unwrap(), &cell);
                    cells.push(cell.value);
                },
            );
            progress.finish();
            // Stopped partway, it concludes nothing and writes nothing: no definitions, bookmarks or kept results.
            if crate::signals::received_code().is_some() {
                let rows = rows.lock().unwrap();
                return Err(progress.interrupted(&rows, "so nothing was adopted or bookmarked").into());
            }
            let swept = swept?;
            let cells = cells.into_inner().unwrap();
            // What adopt swept itself is kept beside the sweep's results, so running it again (after --dry-run,
            // say) reuses it.
            let kept = sweep::Results::new(&swept.digests, &cells, crate::network::declared::offline(&trial));
            let kept = results.clone().map_or(kept.clone(), |results| results.with(kept));
            if let Err(error) = sweep::results::keep(&runner, &kept) {
                eprintln!("projections: warning: {error:#}");
            }
            // Said on stderr whatever the output, so a person and an agent reading --json both see it.
            for note in sweep::results::notes(&swept.reuse, results.as_ref())
                .into_iter()
                .chain(swept.notes.iter().cloned())
            {
                eprintln!("projections: note: {note}");
                if args.json {
                    notes.push(note);
                }
            }
            let drawing = onboard::drawing::Drawing::new(&root, args.trust, trial.cancel.clone());
            let rows = rows.into_inner().unwrap();
            // A candidate whose every extraction failed can't run here as proposed: writing it would only fail later.
            let swept: Vec<&str> = cells.iter().filter_map(|cell| cell["projection"].as_str()).collect();
            blocked.retain(|(id, _, _)| !swept.contains(&id.as_str()));
            blocked.extend(
                sweep::blocked::among(&rows, &cells)
                    .into_iter()
                    .map(|(id, error)| (id, error, sweep::blocked::Swept::Now)),
            );
            for row in rows {
                let id = row["projection"].as_str().unwrap_or_default();
                if untouched(id) || blocked.iter().any(|(blocked, _, _)| blocked == id) {
                    continue;
                }
                if row["status"] != "ready" {
                    notes.push(format!("{id} has no bookmarks: {}", row["error"].as_str().unwrap_or_default()));
                    continue;
                }
                // A change the policy draws is compared again now: the sweep kept no comparisons.
                let mut draw = |cell: &Value| drawing.measure_cell(&trial, id, cell, &changes);
                let found = onboard::bookmarks::highlights(id, &changes, &cells, usize::from(args.bookmarks), &mut draw);
                let mine: Vec<&Value> = cells.iter().filter(|cell| cell["projection"] == id).collect();
                notes.extend(onboard::bookmarks::unbookmarked(
                    id,
                    &adopting.span(id),
                    changes.len(),
                    &mine,
                    &found,
                ));
                highlights.extend(found.found);
                skipped.extend(found.skipped);
            }
            notes.extend(drawing.notes());
        }
    }
    if crate::signals::received_code().is_some() {
        return Err(crate::signals::Interrupted::new("Interrupted, so nothing was adopted or bookmarked").into());
    }
    // A network need explore reported may be why a candidate's extractions failed only when they ran offline
    // ([`sweep::needs::applying`]): in the kept sweep that found it blocked, or in this adopt's own
    // ([`sweep::needs::told`]).
    let offline_now = crate::network::declared::configured_offline(&runner);
    let kept_offline = |id: &str| latest.as_ref().is_some_and(|results| results.blocked_offline_here(id));
    let told = sweep::needs::told(&candidates, &blocked, kept_offline, offline_now);
    // Each candidate left out, in the order it was named: for an unmet need, or because every extraction of it failed.
    let not_adopted = onboard::not_adopted(&args.projections, &unmet, &blocked, &told);
    let adopted: Vec<String> = projections
        .iter()
        .filter(|id| !blocked.iter().any(|(blocked, _, _)| blocked == *id))
        .cloned()
        .collect();
    let mut result = onboard::adopt(&root, &candidates, &adopted, &highlights, None, args.dry_run)?;
    notes.extend(onboard::bookmarks::warn_if_ignored(&runner, &root, &result, args.json));
    result["skipped"] = json!(skipped.iter().map(onboard::bookmarks::Skipped::json).collect::<Vec<_>>());
    result["notAdopted"] = json!(not_adopted.iter().map(onboard::NotAdopted::json).collect::<Vec<_>>());
    if !skipped.is_empty() {
        let mut lines: String = skipped.iter().map(|skipped| format!("{}\n", skipped.line())).collect();
        lines.push_str(&format!(
            "Changes too large to read aren't bookmarked: their pictures draw over {max} changes (or, where a renderer doesn't say what it draws, they changed over {max} items), or are past the renderers' limits.\n",
            max = onboard::legibility::MAX_READABLE_CHANGES
        ));
        io::stderr().lock().write_all(lines.as_bytes())?;
    }
    // Any candidate left out fails the command, after its output: the others are still adopted.
    let left_out: Vec<&str> = not_adopted.iter().map(|left_out| left_out.projection.as_str()).collect();
    let outcome = reported(left_out.is_empty(), || {
        onboard::not_adopted_summary(&left_out, adopted.len(), args.dry_run)
    });
    if args.json {
        let mut document = json!({"format": "projections.adopt", "version": 0});
        document
            .as_object_mut()
            .unwrap()
            .extend(result.as_object().cloned().unwrap_or_default());
        document["notes"] = json!(notes);
        output(&document, None, 32 * 1024 * 1024)?;
        return outcome;
    }
    let text = onboard::adopted_text(&result, &notes, &not_adopted, !adopted.is_empty(), args.dry_run);
    io::stdout().lock().write_all(text.as_bytes())?;
    outcome
}

/// `--remote` on `explore --sweep` and `adopt`: on, else the configuration's.
fn remote(flag: bool) -> crate::network::Remote {
    if flag {
        crate::network::Remote::On
    } else {
        crate::network::Remote::Unset
    }
}

/// `explore --sweep`: each projection across recent changes, in the terminal.
fn explore_sweep(root: &Path, args: Explore, candidates: Vec<Value>, not_proposed: Vec<Value>) -> Result<()> {
    use crate::sweep;
    // Its extractions go to the persistent cache, as other commands' do, for `adopt` and the next sweep.
    let runner = Runner::new(root.to_path_buf(), args.trust);
    let network = runner.configured_network(remote(args.remote), false);
    let runner = runner
        .with_network(network)
        .with_trials(crate::explore::trials(&candidates))?
        .with_cache_if_possible();
    install_cancellation(&runner)?;
    let requested = !args.projections.is_empty();
    // With the candidates as trials, these are every definition the sweep can try.
    let (definitions, invalid) = runner.discover_all("working-tree")?;
    if requested {
        let defaults = crate::extractors::default_definitions();
        let known: Vec<&Value> = definitions.iter().chain(&invalid).chain(&defaults).collect();
        crate::explore::unknown::require_known(&args.projections, &known)?;
    }
    let projections = if requested {
        args.projections
    } else {
        sweep::projections(&runner, &candidates)?
    };
    let last = usize::from(args.last);
    // Resolved once, here: adopt reads the same window, and these very changes, however much later it runs.
    let window = args
        .since
        .as_deref()
        .map(|since| sweep::Window::resolve(&runner, root, since))
        .transpose()?;
    // Each projection samples its changes from those of the window that touch what it reads.
    let pool = sweep::sample::pool(&runner, root, last, window.as_ref())?;
    // A shallow clone's missing history, then how sparsely a window was swept.
    let mut notes: Vec<String> = match &window {
        None => sweep::shallow_note(&runner, pool.commits.len(), last),
        Some(_) => sweep::shallow_window_note(&runner),
    }
    .into_iter()
    .collect();
    if pool.commits.is_empty() {
        bail!(
            "{}",
            notes.pop().unwrap_or_else(|| match &args.since {
                Some(since) => format!("No changes since {since} to sweep: try a longer --since"),
                None => "This repository has no changes to sweep yet: it needs at least two commits".to_owned(),
            })
        );
    }
    // A partial clone's missing files are fetched as the sweep reads each commit: said before any time is spent.
    notes.extend(sweep::partial_note(&runner));
    // A candidate explore already knows can't run yet isn't extracted, unless named; nor does it take a capped place.
    let (swept, unmet) = if requested {
        (projections, Vec::new())
    } else {
        sweep::needs::split(&candidates, projections)
    };
    let mut projections = swept;
    let runnable: Vec<Value> = candidates
        .iter()
        .filter(|candidate| !unmet.iter().any(|row| row["projection"] == candidate["id"]))
        .cloned()
        .collect();
    // Of each extractor's per-project candidates, those the window's changes touched most, ranked by Git alone.
    let capped = if requested || args.all {
        crate::explore::cap::Capped::default()
    } else {
        crate::explore::cap::select(&runnable, &pool.project_files())
    };
    projections.retain(|id| !capped.ids().contains(&id.as_str()));
    // Prepared before sampling, so a projection the sweep skips (it needs --trust, or failed to prepare) samples no
    // change: the changes swept, and the bots' share of them, are those a projection it runs sampled.
    let prepared_rows = std::sync::Mutex::new(Vec::new());
    let prepared = sweep::prepare(&runner, &projections, &|row| prepared_rows.lock().unwrap().push(row));
    let projections: Vec<String> = prepared.iter().map(|(id, _)| id.clone()).collect();
    let touched = sweep::sample::touching(&pool, &projections, &candidates, &definitions);
    let sampling = sweep::sample::Sampling::new(&pool, &touched, last);
    let changes = sweep::sample::changes(&runner, root, &pool, &sampling)?;
    notes.extend(sweep::history_note(&changes));
    notes.extend(window.as_ref().map(|window| sweep::window_note(window, &pool, last)));
    notes.extend(capped.note(pool.commits.len()));
    for note in &notes {
        eprintln!("projections: note: {note}");
    }
    // Recorded once the sweep concludes, so `adopt` never looks across the range of one that was stopped or failed.
    let range = sweep::Range::new(last, window.clone(), runner.resolve(root, "HEAD").ok(), &changes, Some(&sampling));
    let cache = sweep::Cache::for_one_sweep();
    let progress = SweepProgress::new(&changes, Some(&sampling));
    let bot_changes = changes.iter().filter(|change| change.bot).count();
    let lines = sweep::Lines::start(
        args.json_lines,
        json!({"changes": changes.iter().map(sweep::Change::json).collect::<Vec<_>>(), "window": sampling.window,
            "botChanges": bot_changes, "notSwept": capped.not_swept, "notProposed": not_proposed, "notes": notes}),
        capped.touched.clone(),
        runner.cancel.clone(),
    );
    let rows = std::sync::Mutex::new(Vec::new());
    let cells = std::sync::Mutex::new(Vec::new());
    // Online, a network need explore reported isn't why its extractions failed ([`sweep::needs::applying`]).
    let offline = crate::network::declared::offline(&runner);
    for row in unmet {
        lines.row(&row);
        sweep::keep_row(&rows, row);
    }
    let on_row = |row: Value| {
        let row = sweep::needs::annotate(&candidates, sampling.annotate(row), offline);
        // A row a shutdown request stopped preparing failed for that, not for anything about the projection.
        if crate::signals::received_code().is_none() {
            lines.row(&row);
        }
        sweep::keep_row(&rows, row);
    };
    for row in prepared_rows.into_inner().unwrap() {
        on_row(row);
    }
    let swept = sweep::run_prepared(
        &runner,
        prepared,
        sweep::Request {
            projections,
            changes: changes.clone(),
            cache: &cache,
            concurrency: usize::from(args.concurrency),
            reuse: None,
            stop_early: sweep::StopEarly::OnRepeatedFailuresOrTimeouts,
            sampling: Some(&sampling),
        },
        &on_row,
        &|cell| {
            // A cell finished by stopping its extractor says nothing about the change.
            if runner.cancel.load(Ordering::SeqCst) {
                return;
            }
            let mut cells = cells.lock().unwrap();
            progress.report(&rows.lock().unwrap(), &cell);
            cells.push(cell.value);
            lines.cell(&rows.lock().unwrap(), &cells);
        },
    );
    progress.finish();
    // Stopped partway by a shutdown request (not a reader that went away, which the lines report), it concludes
    // nothing: no signals, advice or kept results, only the lines already written.
    if crate::signals::received_code().is_some() {
        // A reader that went away first is told so, as the summary would have.
        lines.written()?;
        return Err(progress.interrupted(&rows.lock().unwrap(), "so the sweep concludes nothing").into());
    }
    let swept = swept?;
    // A reader that went away stopped the sweep too: it records nothing for `adopt`.
    lines.written()?;
    // Nor does one that ran no projection: a range sampling none would stand for every projection.
    if !sampling.samples.is_empty()
        && let Err(error) = sweep::record(&runner, &range)
    {
        eprintln!("projections: warning: {error:#}");
    }
    let (rows, cells) = (rows.into_inner().unwrap(), cells.into_inner().unwrap());
    sweep::warn_timed_out(&rows);
    for note in &swept.notes {
        eprintln!("projections: note: {note}");
    }
    notes.extend(swept.notes.iter().cloned());
    // For `adopt`, which reuses the cells that still match rather than sweeping them again: beside the earlier sweeps'
    // results for the projections this one didn't sweep.
    let kept = sweep::Results::new(&swept.digests, &cells, offline);
    let kept = sweep::results::latest(&runner).map_or(kept.clone(), |results| results.with(kept));
    if let Err(error) = sweep::results::keep(&runner, &kept) {
        eprintln!("projections: warning: {error:#}");
    }
    let json_output = args.json || args.json_lines;
    if json_output {
        // Rows best signal first, each ready one with its signal.
        let rows: Vec<Value> = sweep::signal::ranked(&rows, &cells.iter().collect::<Vec<_>>(), Some(sampling.window))
            .into_iter()
            .map(|(row, tally)| sweep::signalled(row, tally, &capped.touched, &cells))
            .collect();
        let document = json!({"format": "projections.sweep", "version": 0,
            "changes": changes.iter().map(sweep::Change::json).collect::<Vec<_>>(), "window": sampling.window,
            "botChanges": bot_changes,
            "projections": rows, "notSwept": capped.not_swept, "notProposed": not_proposed, "cells": cells, "notes": notes});
        if args.json_lines {
            lines.summary(document)?;
        } else {
            output(&document, None, 32 * 1024 * 1024)?;
        }
    } else {
        io::stdout()
            .lock()
            .write_all(sweep::text(&changes, &rows, &cells, Some(sampling.window)).as_bytes())?;
        io::stdout().lock().write_all(capped.text(sampling.window).as_bytes())?;
        io::stdout()
            .lock()
            .write_all(crate::explore::not_proposed::text(&not_proposed).as_bytes())?;
        println!("\nSee and tune them on these changes: projections explore. Keep the useful ones: projections adopt <id>...");
    }
    // The text already said why; JSON output says it on stderr.
    reported(!sweep::every_cell_failed(&cells), || {
        sweep::failures(&cells).filter(|_| json_output).unwrap_or_default()
    })
}
