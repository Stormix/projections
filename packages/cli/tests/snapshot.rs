//! `projections show --png` and `compare --png` against a locally installed Chrome, Chromium or Edge.
//! Without one these tests are skipped with a message, except in CI (`CI` set),
//! where GitHub-hosted runners have Chrome and a missing browser is a failure.

mod support;

use projections_cli::{
    browser::{self, Transport},
    runtime::DefinitionSource,
    snapshot,
};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::{Arc, atomic::AtomicBool},
    time::Duration,
};

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args([
            "-c",
            "core.hooksPath=",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=Snapshot fixture",
            "-c",
            "user.email=snapshot@example.invalid",
        ])
        .args(args)
        .current_dir(root)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?} exited with {}: {}{}",
        output.status,
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

/// The built Inspector client, which the snapshot page is part of.
fn assets() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../host/inspector/dist/client")
}

/// The browser and Inspector assets, or `None` (with a message) to skip.
fn prerequisites(test: &str) -> Option<PathBuf> {
    let required = std::env::var_os("CI").is_some();
    if !assets().join("renderers/index.json").is_file() {
        assert!(!required, "{test}: build the Inspector client first (npm run build)");
        eprintln!("skipping {test}: the Inspector client is not built (npm run build -w @githubnext/projections-inspector)");
        return None;
    }
    match browser::find(None) {
        Ok(path) => Some(path),
        Err(error) if !required => {
            eprintln!("skipping {test}: {error}");
            None
        }
        Err(error) => panic!("{test}: {error}"),
    }
}

/// A repository whose `files` projection maps its files, at two commits.
fn repository() -> (tempfile::TempDir, String, String) {
    let root = tempfile::tempdir().unwrap();
    let path = root.path();
    git(path, &["init", "--quiet", "--template="]);
    fs::create_dir_all(path.join(".projections")).unwrap();
    fs::write(
        definition_file(path.join(".projections/files/projection.json")),
        serde_json::to_vec(&json!({"id": "files", "title": "Files", "extractor": "repository-map", "renderer": "file-packing"})).unwrap(),
    )
    .unwrap();
    // An API presented by the API renderer, which has no animated mode. The renderer
    // accepts only `api/v0`, so the extraction is one: a committed file the command prints,
    // with Node so that it runs on Windows too.
    fs::write(
        definition_file(path.join(".projections/api/projection.json")),
        serde_json::to_vec(&json!({"id": "api", "renderer": "api",
            "extractor": {"command": ["node", "-e", "process.stdout.write(require('fs').readFileSync('api.extraction.json'))"],
                "sources": ["api.extraction.json"]}}))
        .unwrap(),
    )
    .unwrap();
    let api = |signature: &str| {
        serde_json::to_vec(&json!({"protocolVersion": 0, "schema": "api/v0", "entities": [
            {"id": "function:route", "kind": "function", "label": "route", "data": {"signature": signature}},
        ], "relationships": []}))
        .unwrap()
    };
    fs::write(path.join("api.extraction.json"), api("route(): void")).unwrap();
    fs::create_dir_all(path.join("src/api")).unwrap();
    fs::write(path.join("README.md"), "# Snapshot\n").unwrap();
    fs::write(path.join("src/api/routes.ts"), "export {}\n").unwrap();
    fs::write(path.join("src/legacy.ts"), "export {}\n").unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "base"]);
    let base = git(path, &["rev-parse", "HEAD"]);
    fs::create_dir_all(path.join("src/web")).unwrap();
    fs::write(path.join("src/web/page.ts"), "export {}\n").unwrap();
    fs::write(path.join("api.extraction.json"), api("route(path: string): void")).unwrap();
    fs::remove_file(path.join("src/legacy.ts")).unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "head"]);
    let head = git(path, &["rev-parse", "HEAD"]);
    (root, base, head)
}

/// Runs the CLI with a private temporary directory, which must stay empty:
/// the browser profile is removed on every exit path.
fn cli(repo: &Path, browser: &Path, args: &[&str]) -> Output {
    cli_with(repo, browser, args, &[])
}

/// [`cli`] with more environment variables.
fn cli_with(repo: &Path, browser: &Path, args: &[&str], environment: &[(&str, &Path)]) -> Output {
    let temporary = tempfile::tempdir().unwrap();
    let output = crate::support::projections()
        .envs(environment.iter().copied())
        .arg("-C")
        .arg(repo)
        .args(args)
        .current_dir(repo)
        .env("PROJECTIONS_INSPECTOR_ASSETS", assets())
        .env("PROJECTIONS_BROWSER", browser)
        .env("TMPDIR", temporary.path())
        .env("TMP", temporary.path())
        .env("TEMP", temporary.path())
        .output()
        .unwrap();
    let left: Vec<_> = fs::read_dir(temporary.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .filter(|name| name.to_string_lossy().starts_with("projections-browser-"))
        .collect();
    assert!(left.is_empty(), "browser profiles were left behind: {left:?}");
    output
}

fn succeeded(output: &Output) {
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

/// The PNG's pixel dimensions, from its IHDR chunk.
fn dimensions(png: &[u8]) -> (u32, u32) {
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n") && &png[12..16] == b"IHDR");
    (
        u32::from_be_bytes(png[16..20].try_into().unwrap()),
        u32::from_be_bytes(png[20..24].try_into().unwrap()),
    )
}

/// Decoded 8-bit pixels: (width, height, channels, bytes).
fn pixels(png: &[u8]) -> (u32, u32, usize, Vec<u8>) {
    let mut decoder = png::Decoder::new(png);
    decoder.set_transformations(png::Transformations::EXPAND);
    let mut reader = decoder.read_info().unwrap();
    let mut buffer = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buffer).unwrap();
    assert_eq!(frame.bit_depth, png::BitDepth::Eight);
    buffer.truncate(frame.buffer_size());
    (frame.width, frame.height, frame.color_type.samples(), buffer)
}

/// The largest per-channel difference rasterization noise causes.
const NOISE: u8 = 4;

/// Whether two images show the same content. Chrome's rasterizer isn't
/// byte-identical across launches: anti-aliased edges (rounded corners, text)
/// can differ by a few levels in a few pixels (two on macOS runners). So the
/// dimensions must match, every channel within `NOISE` levels, and at most one
/// pixel in 2000 may differ at all.
fn same_image(first: &[u8], second: &[u8]) -> Result<(), String> {
    let (width, height, channels, a) = pixels(first);
    let (other_width, other_height, other_channels, b) = pixels(second);
    if (width, height, channels) != (other_width, other_height, other_channels) {
        return Err(format!(
            "{width}x{height}x{channels} differs from {other_width}x{other_height}x{other_channels}"
        ));
    }
    let mut differing = 0;
    for (index, (x, y)) in a.chunks(channels).zip(b.chunks(channels)).enumerate() {
        if x == y {
            continue;
        }
        differing += 1;
        if x.iter().zip(y).any(|(x, y)| x.abs_diff(*y) > NOISE) {
            return Err(format!(
                "pixel ({}, {}) differs by more than {NOISE} levels: {x:?} and {y:?}",
                index as u32 % width,
                index as u32 / width
            ));
        }
    }
    let budget = (width as usize * height as usize / 2000).max(16);
    if differing > budget {
        return Err(format!("{differing} pixels differ slightly, more than {budget}"));
    }
    Ok(())
}

#[test]
fn same_image_tolerates_only_rounding_in_a_few_pixels() {
    let encode = |pixels: &[u8]| {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 100, 100);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().unwrap().write_image_data(pixels).unwrap();
        bytes
    };
    let base = vec![200u8; 100 * 100 * 4];
    let original = encode(&base);
    let mut rounded = base.clone();
    for pixel in 0..8 {
        rounded[pixel * 4] += 1;
    }
    rounded[8 * 4 + 2] += NOISE;
    assert!(same_image(&original, &encode(&rounded)).is_ok());
    let mut changed = base.clone();
    changed[0] = 100;
    assert!(same_image(&original, &encode(&changed)).is_err());
    let mut noisy = base;
    for pixel in 0..100 {
        noisy[pixel * 4] += 1;
    }
    assert!(same_image(&original, &encode(&noisy)).is_err());
}

#[test]
fn snapshots_of_one_revision_are_identical_and_follow_size_scale_and_theme() {
    let Some(browser) = prerequisites("snapshot determinism") else {
        return;
    };
    let (repo, _, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let size = ["--width", "480", "--height", "320"];
    for name in ["first.png", "second.png"] {
        succeeded(&cli(
            repo.path(),
            &browser,
            &[&["show", &head, "-p", "files", "--png", &file(name)], &size[..]].concat(),
        ));
    }
    let first = fs::read(file("first.png")).unwrap();
    assert_eq!(dimensions(&first), (480, 320));
    if let Err(difference) = same_image(&first, &fs::read(file("second.png")).unwrap()) {
        panic!("two snapshots of the same input differ: {difference}");
    }
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            &["show", &head, "-p", "files", "--color-mode", "dark", "--scale", "2"],
            &size[..],
            &["--png", &file("dark.png")],
        ]
        .concat(),
    ));
    let dark = fs::read(file("dark.png")).unwrap();
    assert_eq!(dimensions(&dark), (960, 640));
    // An existing file is never replaced.
    let refused = cli(repo.path(), &browser, &["show", &head, "-p", "files", "--png", &file("first.png")]);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("already exists"));
    assert_eq!(fs::read(file("first.png")).unwrap(), first);
}

/// `--color-mode light,dark` lays the image out once and draws it in both color modes, beside `--png`'s name: each image is the one
/// drawn in its theme alone, the same size, for one revision, a comparison, and a workflow wider than the image, whose
/// card is captured, measured and captured again wider (each capture drawn in the other theme and switched back before
/// the page is measured again). Fitted to its content in dark alone, that workflow comes out a
/// few pixels larger than in light, as the fit measures the drawn pixels; from one layout its dark image has the light
/// one's size, and is the one drawn in dark at that size. With `--max-width`, the same holds of the image drawn smaller
/// to fit the cap.
#[test]
fn both_themes_from_one_layout_are_each_the_image_drawn_alone() {
    let Some(browser) = prerequisites("snapshot in both themes") else {
        return;
    };
    let (repo, base, head) = repository();
    jobs_projection(repo.path());
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let (before, after) = (file("before.json"), file("after.json"));
    fs::write(&before, serde_json::to_vec(&workflow(60, 1)).unwrap()).unwrap();
    fs::write(&after, serde_json::to_vec(&workflow(60, 2)).unwrap()).unwrap();
    let range = format!("{base}..{head}");
    let wide = [
        "compare",
        "--before-extraction",
        &before,
        "--after-extraction",
        &after,
        "-p",
        "jobs",
        "--focus",
        "all",
    ];
    for (name, args, sized) in [
        ("revision", &["show", &head, "-p", "files"][..], false),
        ("comparison", &["compare", &range, "-p", "files"][..], false),
        ("wide", &wide[..], true),
    ] {
        let both = cli(
            repo.path(),
            &browser,
            &[args, &["--color-mode", "light,dark", "--png", &file(&format!("{name}.png"))]].concat(),
        );
        succeeded(&both);
        assert!(!Path::new(&file(&format!("{name}.png"))).exists());
        let read = |theme: &str| fs::read(file(&format!("{name}.{theme}.png"))).unwrap();
        let (width, height) = dimensions(&read("light"));
        assert_eq!(dimensions(&read("dark")), (width, height), "{name}");
        let size = [width.to_string(), height.to_string()];
        for theme in ["light", "dark"] {
            let alone = file(&format!("{name}-{theme}-alone.png"));
            let mut drawn = [args, &["--color-mode", theme, "--png", &alone]].concat();
            if sized && theme == "dark" {
                drawn.extend(["--width", &size[0], "--height", &size[1]]);
            }
            succeeded(&cli(repo.path(), &browser, &drawn));
            if let Err(difference) = same_image(&read(theme), &fs::read(&alone).unwrap()) {
                panic!("{name} in {theme} from one layout differs from it drawn alone: {difference}");
            }
        }
        assert!(
            same_image(&read("light"), &read("dark")).is_err(),
            "{name}: the two themes are drawn alike"
        );
        assert_eq!(width > 1280, sized, "{name} is {width} px wide");
    }
    // Capped narrower than its content, one size decision covers both themes: the workflow drawn smaller to fit 900 px,
    // its dark image the light one's size, and the one drawn in dark alone at that size.
    let capped = file("capped.png");
    succeeded(&cli(
        repo.path(),
        &browser,
        &[&wide[..], &["--max-width", "900", "--color-mode", "light,dark", "--png", &capped]].concat(),
    ));
    let read = |theme: &str| fs::read(file(&format!("capped.{theme}.png"))).unwrap();
    let (width, height) = dimensions(&read("light"));
    assert!(width <= 900 && dimensions(&read("dark")) == (width, height), "{width}x{height}");
    let alone = file("capped-dark-alone.png");
    let size = [width.to_string(), height.to_string()];
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            &wide[..],
            &["--color-mode", "dark", "--width", &size[0], "--height", &size[1], "--png", &alone],
        ]
        .concat(),
    ));
    if let Err(difference) = same_image(&read("dark"), &fs::read(&alone).unwrap()) {
        panic!("capped in dark from one layout differs from it drawn alone at its size: {difference}");
    }
}

/// Waiting for a launch slot, while other processes start their browsers, doesn't spend the render's --timeout.
#[test]
fn waiting_for_a_launch_slot_leaves_the_render_its_whole_timeout() {
    let Some(browser) = prerequisites("launch slot wait") else {
        return;
    };
    let (repo, _, head) = repository();
    let cache = tempfile::tempdir().unwrap();
    let slots = cache.path().join("browser-launches");
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700)
        .create(&slots)
        .unwrap();
    #[cfg(not(unix))]
    fs::create_dir(&slots).unwrap();
    let held: Vec<_> = (0..2)
        .map(|slot| {
            let file = fs::File::create(slots.join(format!("slot-{slot}.lock"))).unwrap();
            file.lock().unwrap();
            file
        })
        .collect();
    let released = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        drop(held);
    });
    let output = tempfile::tempdir().unwrap();
    let png = output.path().join("waited.png");
    let shown = cli_with(
        repo.path(),
        &browser,
        &["show", &head, "-p", "files", "--timeout", "8", "--png", &png.to_string_lossy()],
        &[("PROJECTIONS_CACHE_DIR", cache.path())],
    );
    released.join().unwrap();
    succeeded(&shown);
    assert!(png.is_file());
}

/// How steep the image's edges are: of the differences in luminance between horizontally adjacent pixels that are
/// edges at all (more than 16 levels), the mean of the largest quarter. Text drawn at the image's density has edges a
/// pixel or two wide; text drawn at a lower density and scaled up has edges as wide as the scale, so at twice the
/// density they are about half as steep. Only edges count, so sparse text measures the same at any density.
fn steepness(png: &[u8]) -> f64 {
    let (width, height, channels, bytes) = pixels(png);
    let luminance = |x: u32, y: u32| {
        let at = ((y * width + x) as usize) * channels;
        let alpha = if channels == 4 { f64::from(bytes[at + 3]) / 255.0 } else { 1.0 };
        let color = 0.299 * f64::from(bytes[at]) + 0.587 * f64::from(bytes[at + 1]) + 0.114 * f64::from(bytes[at + 2]);
        color * alpha + 255.0 * (1.0 - alpha)
    };
    let mut edges: Vec<f64> = (0..height)
        .flat_map(|y| (1..width).map(move |x| (x, y)))
        .map(|(x, y)| (luminance(x, y) - luminance(x - 1, y)).abs())
        .filter(|difference| *difference > 16.0)
        .collect();
    assert!(!edges.is_empty(), "the image has no edges");
    edges.sort_by(f64::total_cmp);
    let top = &edges[edges.len() - (edges.len() / 4).max(1)..];
    top.iter().sum::<f64>() / top.len() as f64
}

#[test]
fn the_renderer_frame_is_drawn_at_the_image_density() {
    let Some(browser) = prerequisites("snapshot density") else {
        return;
    };
    let (repo, _, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    // The renderer's content alone, which a sandboxed frame draws: the host's own text would be sharp either way.
    for (name, scale) in [("one.png", "1"), ("two.png", "2")] {
        succeeded(&cli(
            repo.path(),
            &browser,
            &[
                "show",
                &head,
                "-p",
                "api",
                "--trust",
                "--frame",
                "none",
                "--width",
                "480",
                "--height",
                "240",
                "--scale",
                scale,
                "--png",
                &file(name),
            ],
        ));
    }
    let (one, two) = (
        steepness(&fs::read(file("one.png")).unwrap()),
        steepness(&fs::read(file("two.png")).unwrap()),
    );
    // Drawn at density 1 and scaled up, the text's edges were less than half as steep.
    assert!(
        two > 0.75 * one,
        "text at --scale 2 is blurred: edges {two:.1} against {one:.1} at --scale 1"
    );
}

#[test]
fn frames_record_the_playback_loop_back_and_forth() {
    let Some(browser) = prerequisites("snapshot frames") else {
        return;
    };
    let (repo, base, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let directory = output.path().join("loop");
    let animation = output.path().join("loop.png");
    let range = format!("{base}..{head}");
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            "compare",
            &range,
            "-p",
            "files",
            "--width",
            "320",
            "--height",
            "240",
            "--fps",
            "4",
            "--frames",
            &directory.to_string_lossy(),
            "--apng",
            &animation.to_string_lossy(),
        ],
    ));
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(directory.join("frames.json")).unwrap()).unwrap();
    let frames = manifest["frames"].as_array().unwrap();
    let progress = |frame: &serde_json::Value| frame["progress"].as_f64().unwrap();
    // From the hold at the before end, forward to the after end, then backward.
    assert_eq!(progress(&frames[0]), 0.0);
    let after = frames.iter().position(|frame| progress(frame) == 1.0).expect("the after end");
    assert!(frames[1..after].iter().all(|frame| frame["direction"] == 1));
    assert!(
        frames[after + 1..]
            .iter()
            .all(|frame| frame["direction"] == -1 && progress(frame) > 0.0)
    );
    assert!(frames.len() > after + 1, "the loop comes back");
    // The endpoints hold for the viewer's endpoint hold: half of it at each end of each turn.
    assert!(frames[0]["durationMs"].as_f64().unwrap() >= 600.0);
    assert!(frames[after]["durationMs"].as_f64().unwrap() >= 600.0);
    for frame in frames {
        assert_eq!(
            dimensions(&fs::read(directory.join(frame["file"].as_str().unwrap())).unwrap()),
            (320, 240)
        );
    }
    // The same playback as one animated PNG: it loops forever, opens on the first frame, and takes as long as the
    // frames do (to the millisecond), with frames that look alike joined.
    let animated = fs::read(&animation).unwrap();
    let mut reader = png::Decoder::new(animated.as_slice()).read_info().unwrap();
    let control = reader.info().animation_control.expect("an animated PNG");
    assert_eq!(control.num_plays, 0);
    assert!(control.num_frames >= 2 && control.num_frames as usize <= frames.len());
    let mut buffer = vec![0; reader.output_buffer_size()];
    let mut total_ms = 0.0;
    for index in 0..control.num_frames {
        reader.next_frame(&mut buffer).unwrap();
        let frame = reader.info().frame_control.unwrap();
        if index == 0 {
            assert_eq!((frame.width, frame.height), (320, 240));
        }
        total_ms += f64::from(frame.delay_num) * 1000.0 / f64::from(frame.delay_den);
    }
    let recorded_ms: f64 = frames.iter().map(|frame| frame["durationMs"].as_f64().unwrap()).sum();
    assert!((total_ms - recorded_ms).abs() <= 1.0, "{total_ms} ms against {recorded_ms} ms");
    let first = fs::read(directory.join(frames[0]["file"].as_str().unwrap())).unwrap();
    let (_, _, channels, expected) = pixels(&first);
    let (_, _, apng_channels, shown) = pixels(&animated);
    let rgba = |bytes: Vec<u8>, channels: usize| -> Vec<u8> {
        bytes
            .chunks_exact(channels)
            .flat_map(|pixel| [pixel[0], pixel[1], pixel[2], pixel.get(3).copied().unwrap_or(255)])
            .collect()
    };
    assert!(
        rgba(shown, apng_channels) == rgba(expected, channels),
        "the animated PNG opens on the first frame"
    );
    // Both themes from one recording, each beside FILE with its theme before the extension, the first as recorded alone.
    let themed = output.path().join("themed.png");
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            "compare",
            &range,
            "-p",
            "files",
            "--width",
            "320",
            "--height",
            "240",
            "--fps",
            "4",
            "--color-mode",
            "light,dark",
            "--apng",
            &themed.to_string_lossy(),
        ],
    ));
    assert!(!themed.exists());
    let light = fs::read(output.path().join("themed.light.png")).unwrap();
    let dark = fs::read(output.path().join("themed.dark.png")).unwrap();
    assert!(light == animated, "the light recording is the one recorded alone");
    assert!(dark != light, "the dark recording is drawn in its theme");
    // Only an animated comparison has playback.
    let still = cli(
        repo.path(),
        &browser,
        &[
            "show",
            &head,
            "-p",
            "files",
            "--frames",
            &output.path().join("still").to_string_lossy(),
        ],
    );
    assert!(!still.status.success());
    assert!(String::from_utf8_lossy(&still.stderr).contains("--frames"));
}

/// An empty picture has nothing to shrink: at a phone's width its renderer's empty state is drawn at its own size,
/// the image that wide, with no warning that it is too small to read, one revision and a comparison alike.
#[test]
fn an_empty_picture_is_drawn_at_its_size() {
    let Some(browser) = prerequisites("an empty snapshot") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/layout/projection.json")),
        serde_json::to_vec(&json!({"id": "layout", "title": "Layout", "renderer": "graph", "extractor": {"command": ["node", "-e", "0"]}}))
            .unwrap(),
    )
    .unwrap();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    fs::write(
        file("empty.json"),
        serde_json::to_vec(&json!({"protocolVersion": 0, "schema": "graph/v0", "entities": [], "relationships": []})).unwrap(),
    )
    .unwrap();
    let size = ["--width", "390", "--height", "700"];
    let empty = file("empty.json");
    for (name, command) in [
        ("show", vec!["show", "--from", &empty, "-p", "layout"]),
        (
            "compare",
            vec![
                "compare",
                "--before-extraction",
                &empty,
                "--after-extraction",
                &empty,
                "-p",
                "layout",
            ],
        ),
    ] {
        let png = file(&format!("{name}.png"));
        let drawn = cli(repo.path(), &browser, &[&command[..], &size, &["--png", &png]].concat());
        succeeded(&drawn);
        let notes = String::from_utf8_lossy(&drawn.stderr);
        assert!(!notes.contains("% of its size"), "{name}: {notes}");
        assert_eq!(dimensions(&fs::read(&png).unwrap()).0, 390, "{name}: {notes}");
    }
}

/// An animation sized to its content is one size for every frame, covering the largest of them, so its card never
/// moves: a pipeline that grows from three stages to six records every frame as wide as the six-stage image, wider
/// than the three-stage one.
#[test]
fn an_animation_that_hugs_is_one_size_that_covers_every_frame() {
    let Some(browser) = prerequisites("snapshot frames that hug") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/stages/projection.json")),
        serde_json::to_vec(&json!({"id": "stages", "title": "Stages", "renderer": "graph-horizontal",
            "extractor": {"command": ["node", "-e", "0"]}}))
        .unwrap(),
    )
    .unwrap();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    for (name, count) in [("before.json", 3), ("after.json", 6)] {
        let entities: Vec<_> = (0..count)
            .map(|index| json!({"id": format!("s{index}"), "kind": "job", "label": format!("stage-{index:02}")}))
            .collect();
        let relationships: Vec<_> = (1..count)
            .map(|index| json!({"id": format!("s{}->s{index}", index - 1), "kind": "needs", "from": format!("s{}", index - 1), "to": format!("s{index}")}))
            .collect();
        let extraction = json!({"protocolVersion": 0, "schema": "dag/v0", "entities": entities, "relationships": relationships});
        fs::write(file(name), serde_json::to_vec(&extraction).unwrap()).unwrap();
    }
    let (before_file, after_file) = (file("before.json"), file("after.json"));
    let compare = |extra: &[&str]| {
        let args = [
            &[
                "compare",
                "--before-extraction",
                &before_file,
                "--after-extraction",
                &after_file,
                "-p",
                "stages",
            ][..],
            extra,
        ];
        let drawn = cli(repo.path(), &browser, &args.concat());
        succeeded(&drawn);
        String::from_utf8_lossy(&drawn.stderr).into_owned()
    };
    let side = |name: &str| {
        compare(&["--side", name, "--png", &file(&format!("{name}.png"))]);
        dimensions(&fs::read(file(&format!("{name}.png"))).unwrap())
    };
    let before = side("before");
    compare(&["--progress", "1", "--png", &file("after.png")]);
    let after = dimensions(&fs::read(file("after.png")).unwrap());
    assert!(after.0 > before.0, "six stages are wider than three: {before:?}, {after:?}");
    compare(&["--fps", "4", "--frames", &file("loop")]);
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(output.path().join("loop/frames.json")).unwrap()).unwrap();
    let sizes: Vec<_> = manifest["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|frame| dimensions(&fs::read(output.path().join("loop").join(frame["file"].as_str().unwrap())).unwrap()))
        .collect();
    assert!(sizes.windows(2).all(|pair| pair[0] == pair[1]), "every frame one size: {sizes:?}");
    assert!(
        sizes[0].0.abs_diff(after.0) <= 2 && sizes[0].1 >= after.1,
        "as large as the largest frame: {:?}, the after end {after:?}",
        sizes[0]
    );
    // Capped far narrower than the content, the frames draw it smaller, and say when that is too small to read.
    let notes = compare(&["--fps", "2", "--max-width", "160", "--frames", &file("narrow")]);
    assert!(
        notes.contains("too small to read") && notes.contains("to fit 160 px of width"),
        "{notes}"
    );
}

#[test]
fn comparisons_render_at_a_progress_and_side_by_side() {
    let Some(browser) = prerequisites("snapshot comparisons") else {
        return;
    };
    let (repo, base, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let range = format!("{base}..{head}");
    let size = ["--width", "640", "--height", "400"];
    for (name, extra) in [
        ("before.png", &["--progress", "0"][..]),
        ("after.png", &["--progress", "1"][..]),
        ("default.png", &[][..]),
        ("side-by-side.png", &["--mode", "side-by-side"][..]),
    ] {
        succeeded(&cli(
            repo.path(),
            &browser,
            &[&["compare", &range, "-p", "files", "--png", &file(name)], &size[..], extra].concat(),
        ));
    }
    let read = |name: &str| fs::read(file(name)).unwrap();
    // Content, not bytes: the rasterizer can round a few edge pixels differently per launch.
    assert!(same_image(&read("before.png"), &read("after.png")).is_err());
    assert!(same_image(&read("side-by-side.png"), &read("after.png")).is_err());
    assert_eq!(dimensions(&read("side-by-side.png")), (640, 400));
    // The file-packing renderer also draws its own static comparison.
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            &["compare", &range, "-p", "files", "--mode", "diff", "--png", &file("diff.png")][..],
            &size[..],
        ]
        .concat(),
    ));
    assert!(same_image(&read("diff.png"), &read("after.png")).is_err());
    // Without --mode, an image opens where the Inspector does: the renderer's diff.
    if let Err(difference) = same_image(&read("diff.png"), &read("default.png")) {
        panic!("the diff and the default differ: {difference}");
    }
    // A mode the renderer doesn't offer fails clearly, before writing anything.
    let unsupported = cli(
        repo.path(),
        &browser,
        &[
            "compare",
            &range,
            "-p",
            "api",
            "--trust",
            "--mode",
            "animated",
            "--png",
            &file("api.png"),
        ],
    );
    assert!(!unsupported.status.success());
    assert!(
        String::from_utf8_lossy(&unsupported.stderr).contains("has no animated mode"),
        "{}",
        String::from_utf8_lossy(&unsupported.stderr)
    );
    assert!(!Path::new(&file("api.png")).exists());
}

#[test]
fn a_saved_document_renders_without_running_extractors_and_failures_are_reported() {
    let Some(browser) = prerequisites("snapshot of a saved document") else {
        return;
    };
    let (repo, _, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let document = crate::support::runner(repo.path().to_owned(), false)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .show("files", &head, None)
        .unwrap();
    let saved = output.path().join("files.json");
    fs::write(&saved, serde_json::to_vec(&document).unwrap()).unwrap();
    let png = output.path().join("saved.png");
    succeeded(&cli(
        repo.path(),
        &browser,
        &["show", "--from", &saved.to_string_lossy(), "--png", &png.to_string_lossy()],
    ));
    assert!(fs::read(&png).unwrap().starts_with(b"\x89PNG"));
    // A renderer that doesn't exist: the page reports failure instead of an image.
    fs::write(
        definition_file(repo.path().join(".projections/files/projection.json")),
        serde_json::to_vec(&json!({"id": "files", "extractor": "repository-map", "renderer": "missing"})).unwrap(),
    )
    .unwrap();
    let missing = output.path().join("missing.png");
    let failed = cli(repo.path(), &browser, &["show", "-p", "files", "--png", &missing.to_string_lossy()]);
    assert!(!failed.status.success());
    assert!(
        String::from_utf8_lossy(&failed.stderr).contains("renderer \"missing\" is not available"),
        "{}",
        String::from_utf8_lossy(&failed.stderr)
    );
    assert!(!missing.exists());
}

/// A card whose content is taller than the viewport grows to fit it without `--height`, and content taller than the
/// tallest image is drawn smaller to fit it; past the tallest page a snapshot lays out it is cut off, and the image says
/// so, suggesting `--focus changes` only where it opens on something else. `--height` is the image's height, and
/// `--max-height` the most it is.
#[test]
fn a_tall_card_grows_to_its_content_unless_the_height_is_given() {
    let Some(browser) = prerequisites("snapshot of tall content") else {
        return;
    };
    let (repo, _, _) = repository();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let draw = |count: usize, extra: &[&str]| {
        for (name, parameter) in [("before.json", ""), ("after.json", "x: number")] {
            let entities: Vec<_> = (0..count)
                .map(|index| {
                    json!({"id": format!("function:f{index}"), "kind": "function", "label": format!("f{index}"),
                    "data": {"signature": format!("f{index}({}): void", if index % 2 == 0 { parameter } else { "" })}})
                })
                .collect();
            let extraction = json!({"protocolVersion": 0, "schema": "api/v0", "entities": entities, "relationships": []});
            fs::write(file(name), serde_json::to_vec(&extraction).unwrap()).unwrap();
        }
        let (before, after, png) = (file("before.json"), file("after.json"), file("drawn.png"));
        let _ = fs::remove_file(&png);
        let args = [
            &["compare", "--before-extraction", &before, "--after-extraction", &after, "-p", "api"][..],
            &["--max-width", "640", "--png", &png],
            extra,
        ];
        let drawn = cli(repo.path(), &browser, &args.concat());
        succeeded(&drawn);
        (
            dimensions(&fs::read(&png).unwrap()).1,
            String::from_utf8_lossy(&drawn.stderr).into_owned(),
        )
    };
    let (grown, notes) = draw(30, &[]);
    assert!(grown > 800 && !notes.contains("note:"), "{grown} px: {notes}");
    // An `--entity` the renderer draws nothing of leaves the card as it is without one: grown to its content.
    let (unfound, notes) = draw(30, &["--entity", "does-not-exist"]);
    assert!(
        unfound == grown && notes.contains("--entity does-not-exist names nothing"),
        "{unfound} px: {notes}"
    );
    // Side by side grows to what both panes need in their arrangement, with nothing cut off.
    let (paired, notes) = draw(12, &["--mode", "side-by-side"]);
    assert!(paired > 800 && !notes.contains("note:"), "{paired} px: {notes}");
    // An exact height is the image's, a capped one the most it is: content taller than either is drawn smaller to fit.
    let (kept, notes) = draw(30, &["--height", "400"]);
    assert!(kept == 400 && !notes.contains("note:"), "{kept} px: {notes}");
    let (capped, notes) = draw(30, &["--max-height", "400"]);
    assert!(capped == 400 && !notes.contains("note:"), "{capped} px: {notes}");
    let (short, notes) = draw(2, &["--max-height", "800"]);
    assert!(
        short < 400 && !notes.contains("note:"),
        "a short card hugs its content under the cap: {short} px: {notes}"
    );
    // Taller than the tallest image: drawn smaller to fit it, never cut off.
    let (tallest, notes) = draw(60, &[]);
    assert!(tallest <= 4096 && !notes.contains("note:"), "{tallest} px: {notes}");
    // Taller than even the tallest page a snapshot lays out: cut off there, and said so.
    // What the notice says, not the warning that the content is drawn small, which names both ways to narrow it.
    let noted = |notes: &str| notes.lines().filter(|line| line.contains("note:")).collect::<Vec<_>>().join("\n");
    let (_, notes) = draw(300, &[]);
    assert!(notes.contains("more than the tallest page a snapshot lays out"), "{notes}");
    // A diff opens at its start, so `--focus changes` opens on less of it too.
    assert!(
        noted(&notes).contains("--focus changes or --entity ID opens on less of it"),
        "{notes}"
    );
    let (_, notes) = draw(300, &["--mode", "side-by-side"]);
    assert!(notes.contains("--focus changes or --entity ID opens on less of it"), "{notes}");
    // Opened on one item, the image keeps the viewport's height, framed on that item, and says nothing of the rest.
    let (framed, notes) = draw(300, &["--mode", "side-by-side", "--entity", "function:f150"]);
    assert!(
        framed <= 800 && noted(&notes).is_empty() && !notes.contains("--entity"),
        "{framed} px: {notes}"
    );
    // Asked for already, it isn't suggested again, nor with `--fit`, which asks for all of it.
    for focused in [&["--focus", "changes"][..], &["--fit"]] {
        let (_, notes) = draw(300, &[&["--mode", "side-by-side"][..], focused].concat());
        assert!(
            notes.contains("more than the tallest page a snapshot lays out") && !noted(&notes).contains("--focus"),
            "{focused:?}: {notes}"
        );
    }
}

/// Without `--width`, a card is as wide as the content its renderer reports it takes at its own size, and drawn again
/// as wide as content its renderer still cuts off; content wider than the widest image is scaled down to fit it, with
/// a warning that names the projection, and content wider than the widest page fitted to it by its renderer. With
/// `--width`, the image keeps that width, and with `--max-width` hugs the content up to it, wider content scaled down.
#[test]
fn a_wide_card_widens_to_its_content_unless_the_width_is_given() {
    let Some(browser) = prerequisites("snapshot of wide content") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/stages/projection.json")),
        serde_json::to_vec(&json!({"id": "stages", "title": "Stages", "renderer": "graph-horizontal",
            "extractor": {"command": ["node", "-e", "0"]}}))
        .unwrap(),
    )
    .unwrap();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    // A pipeline of `count` stages, each after the one before: one row, left to right.
    let draw = |count: usize, extra: &[&str]| {
        let entities: Vec<_> = (0..count)
            .map(|index| json!({"id": format!("s{index}"), "kind": "job", "label": format!("stage-{index:02}")}))
            .collect();
        let relationships: Vec<_> = (1..count)
            .map(|index| json!({"id": format!("s{}->s{index}", index - 1), "kind": "needs", "from": format!("s{}", index - 1), "to": format!("s{index}")}))
            .collect();
        let extraction = json!({"protocolVersion": 0, "schema": "dag/v0", "entities": entities, "relationships": relationships});
        let (document, png) = (file("stages.json"), file("drawn.png"));
        fs::write(&document, serde_json::to_vec(&extraction).unwrap()).unwrap();
        let _ = fs::remove_file(&png);
        let args = [
            &[
                "compare",
                "--before-extraction",
                &document,
                "--after-extraction",
                &document,
                "-p",
                "stages",
            ][..],
            &["--side", "after", "--png", &png],
            extra,
        ];
        let drawn = cli(repo.path(), &browser, &args.concat());
        succeeded(&drawn);
        (
            dimensions(&fs::read(&png).unwrap()).0,
            String::from_utf8_lossy(&drawn.stderr).into_owned(),
        )
    };
    // As wide as the content at its own size, which the graph renderer reports: narrower or wider than 1280 px.
    let (short, notes) = draw(3, &[]);
    assert!(short < 1000 && !notes.contains("warning:"), "{short} px: {notes}");
    let (fitting, notes) = draw(8, &[]);
    assert!(
        (1280..1600).contains(&fitting) && !notes.contains("warning:"),
        "{fitting} px: {notes}"
    );
    let (widened, notes) = draw(14, &[]);
    assert!(
        (1600..4000).contains(&widened) && !notes.contains("warning:"),
        "{widened} px: {notes}"
    );
    // An exact width is the image's, and a capped one the most it is: wider content is drawn smaller to fit, not cut off.
    for sized in [&["--width", "1280"][..], &["--max-width", "1280"]] {
        let (kept, notes) = draw(14, sized);
        assert!(kept == 1280 && !notes.contains("cuts off"), "{sized:?}: {kept} px: {notes}");
    }
    let (capped, notes) = draw(3, &["--max-width", "1280"]);
    assert!(
        capped == short && !notes.contains("warning:"),
        "under its cap, it hugs: {capped} px: {notes}"
    );
    let (exact, notes) = draw(3, &["--width", "1280"]);
    assert!(
        exact == 1280 && !notes.contains("warning:"),
        "an exact width is kept: {exact} px: {notes}"
    );
    // A box far longer than the content's shape keeps its exact size within the largest page a snapshot lays out.
    draw(14, &["--width", "1200", "--height", "64"]);
    assert_eq!(dimensions(&fs::read(file("drawn.png")).unwrap()), (1200, 64));
    // Opened on a stage, it is framed on it and says nothing of the rest. An ID that names nothing (a typo) frames
    // nothing, and the image says the ID names nothing it draws.
    let (_, notes) = draw(14, &["--width", "1280", "--entity", "s7"]);
    assert!(!notes.contains("warning:"), "{notes}");
    let (_, notes) = draw(14, &["--width", "1280", "--entity", "does-not-exist"]);
    assert!(
        notes.contains("warning: --entity does-not-exist names nothing the Stages projection (stages) draws"),
        "{notes}"
    );
    // Wider than the widest image: scaled down to fit it, too small to read.
    let (scaled, notes) = draw(60, &[]);
    assert!(
        scaled == 4000
            && notes.contains("warning: The image draws the Stages projection (stages) at")
            && notes.contains("too small to read; --entity ID or --focus changes"),
        "{scaled} px: {notes}"
    );
    // Wider than the widest page even at its smallest readable text: its renderer is asked to fit it to that page.
    let (fitted, notes) = draw(200, &[]);
    assert!(
        fitted == 4000 && notes.contains("% of its size or less to fit 4000 px of width"),
        "{fitted} px: {notes}"
    );
    // Opened on one stage of it, the image is framed on that stage and its neighbours at a readable size, the rest
    // cut off on purpose: neither widened to the whole pipeline nor warned about, and `--entity` never suggested again.
    let (framed, notes) = draw(200, &["--entity", "s100"]);
    let drawn = cards(&fs::read(file("drawn.png")).unwrap());
    assert!(
        framed == 1280 && !notes.contains("warning:") && !notes.contains("--entity"),
        "{framed} px: {notes}"
    );
    // Its stages' cards (the summary bar and the notice below them are as wide as the image), a few, at a readable
    // size, one of them the stage it opens on, at the image's middle, and none cut off at its edges: a card the frame
    // would cut isn't drawn, nor the line to it.
    let stages: Vec<_> = drawn
        .iter()
        .map(|(bounds, _)| *bounds)
        .filter(|[left, right, top, bottom]| bottom - top >= 30 && right - left < framed / 2)
        .collect();
    assert!(
        (3..=12).contains(&stages.len()) && stages.iter().any(|[left, right, _, _]| (*left..=*right).contains(&(framed / 2))),
        "a few stages at a readable size, one in the middle: {drawn:?}"
    );
    assert!(
        stages.iter().all(|[left, right, _, _]| *left > 1 && *right < framed - 2),
        "no stage cut off at the image's edges: {stages:?}"
    );
    // At `--scale 2` the largest page is barely wider than the image: what its renderer fits the content into still
    // draws it too small to read.
    let (_, notes) = draw(200, &["--scale", "2"]);
    assert!(notes.contains("% of its size or less to fit 4000 px of width"), "{notes}");
}

/// A data table wider than its card scrolls sideways inside the renderer's frame, which a static image can't scroll: at a
/// given `--width` too narrow for it, the image draws the whole table smaller to fit, and says when that may be too
/// small to read; without one, the table fills the default width and nothing is said.
#[test]
fn a_table_that_scrolls_sideways_is_drawn_smaller_to_fit_a_narrow_width() {
    let Some(browser) = prerequisites("snapshot of a scrolling table") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/languages/projection.json")),
        serde_json::to_vec(&json!({"id": "languages", "title": "Languages", "renderer": "code-statistics",
            "extractor": {"command": ["node", "-e", "0"]}, "presentation": {"rendererOptions": {"chart": "table"}}}))
        .unwrap(),
    )
    .unwrap();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../renderers/code-statistics/test/fixtures");
    let fixture = |name: &str| fixtures.join(name).to_string_lossy().into_owned();
    let (before, after) = (fixture("gateway-before.json"), fixture("gateway-after.json"));
    let output = tempfile::tempdir().unwrap();
    let png = output.path().join("table.png").to_string_lossy().into_owned();
    let draw = |extra: &[&str]| {
        let _ = fs::remove_file(&png);
        let args = [
            &[
                "compare",
                "--before-extraction",
                &before,
                "--after-extraction",
                &after,
                "-p",
                "languages",
                "--png",
                &png,
            ][..],
            extra,
        ];
        let drawn = cli(repo.path(), &browser, &args.concat());
        succeeded(&drawn);
        (
            dimensions(&fs::read(&png).unwrap()).0,
            String::from_utf8_lossy(&drawn.stderr).into_owned(),
        )
    };
    let (narrow, notes) = draw(&["--width", "390"]);
    assert!(
        narrow == 390
            && !notes.contains("cuts off")
            && notes.contains("warning: The image draws the Languages projection (languages) at")
            && notes.contains("to fit 390 px of width"),
        "{narrow} px: {notes}"
    );
    let (fitted, notes) = draw(&[]);
    assert!(fitted == 1280 && !notes.contains("warning:"), "{fitted} px: {notes}");
}

/// A NestJS-shaped dependency-injection container of `count` providers in modules of 45, each class injecting the
/// next two providers of its module: the size of a real application's container whose image once came out blank.
fn container(count: usize) -> serde_json::Value {
    let (mut entities, mut relationships) = (Vec::new(), Vec::new());
    let module_of = |index: usize| format!("Feature{:02}Module", index / 45);
    let name_of = |index: usize| format!("Feature{:02}Service{:03}", index / 45, index % 45);
    let service_of = |index: usize| format!("service:{}:class:{}", module_of(index), name_of(index));
    for index in 0..count {
        let (module, name, service) = (module_of(index), name_of(index), service_of(index));
        let registration = format!("{service}:registration");
        let implementation = format!("implementation:{module}:class:{name}");
        entities.push(json!({"id": service, "kind": "service", "label": name,
            "data": {"token": format!("class:{name}"), "tokenKind": "class", "module": module, "exported": false}}));
        entities.push(
            json!({"id": registration, "kind": "registration", "label": format!("{name} ({module})"),
            "data": {"lifetime": "singleton", "scope": "DEFAULT", "ordinal": 0, "registrationKind": "class", "module": module,
                "exported": false, "role": "provider", "origin": "application", "implementation": name}}),
        );
        entities.push(json!({"id": implementation, "kind": "implementation", "label": name, "data": {"type": name}}));
        relationships.push(json!({"id": format!("{registration}:binds"), "kind": "registration", "from": service, "to": registration}));
        relationships
            .push(json!({"id": format!("{registration}:implements"), "kind": "implements", "from": registration, "to": implementation}));
        for (position, next) in [index + 1, index + 2].into_iter().enumerate() {
            if next >= count || next / 45 != index / 45 {
                continue;
            }
            relationships.push(
                json!({"id": format!("{implementation}:dependsOn:constructor:{position}"), "kind": "dependsOn",
                "from": implementation, "to": service_of(next), "label": name_of(next), "confidence": "authoritative",
                "data": {"injection": "constructor", "optional": false, "collection": false, "parameter": name_of(next),
                    "position": position, "token": format!("class:{}", name_of(next))}}),
            );
        }
    }
    json!({"protocolVersion": 0, "schema": "architecture/v0", "vocabularies": ["dependency-injection/v0"],
        "entities": entities, "relationships": relationships})
}

/// How many levels a channel differs from the image's background for `drawn_rows` to count it as drawn: more than the
/// stage's dot grid, less than a card's border or text.
const DRAWN: u8 = 24;

/// The share of the image's rows, from a twentieth of its height down to a tenth from its foot (clear of the legend and
/// summary), that draw something other than its background (the colour most of its opaque pixels have).
fn drawn_rows(png: &[u8]) -> f64 {
    let (width, height, channels, bytes) = pixels(png);
    drawn_share(width, height, channels, &bytes)
}

/// `drawn_rows` of a decoded image.
fn drawn_share(width: u32, height: u32, channels: usize, bytes: &[u8]) -> f64 {
    let at = |x: u32, y: u32| &bytes[(y * width + x) as usize * channels..][..channels];
    let opaque = |pixel: &[u8]| channels < 4 || pixel[3] == 255;
    let mut counts = std::collections::HashMap::<[u8; 3], usize>::new();
    for y in (0..height).step_by(7) {
        for x in (0..width).step_by(7) {
            let pixel = at(x, y);
            if opaque(pixel) {
                *counts.entry([pixel[0], pixel[1], pixel[2]]).or_default() += 1;
            }
        }
    }
    let background = counts.into_iter().max_by_key(|(_, count)| *count).unwrap().0;
    let body = height / 20..height - height / 10;
    let rows = body.clone().len();
    let drawn = body
        .filter(|&y| {
            (0..width).any(|x| {
                let pixel = at(x, y);
                opaque(pixel) && pixel.iter().zip(background).any(|(a, b)| a.abs_diff(b) > DRAWN)
            })
        })
        .count();
    drawn as f64 / rows as f64
}

/// A container too tall for the tallest snapshot draws its cards in the image's body, not only the card's edge and
/// footer: Chrome showed a large renderer's frame only once it had rasterized all of it, which took seconds after the
/// renderer acknowledged painting, and two captures of the empty stage in a row were saved.
#[test]
fn a_tall_container_draws_its_cards() {
    let Some(browser) = prerequisites("snapshot of a tall container") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/container/projection.json")),
        serde_json::to_vec(&json!({"id": "container", "title": "Container", "renderer": "dependency-injection",
            "extractor": {"command": ["node", "-e", "0"]}}))
        .unwrap(),
    )
    .unwrap();
    let output = tempfile::tempdir().unwrap();
    let (document, png) = (output.path().join("container.json"), output.path().join("container.png"));
    fs::write(&document, serde_json::to_vec(&container(270)).unwrap()).unwrap();
    let (document, png) = (document.to_string_lossy(), png.to_string_lossy());
    let drawn = cli(
        repo.path(),
        &browser,
        &["show", "--from", &document, "-p", "container", "--png", &png],
    );
    succeeded(&drawn);
    let image = fs::read(&*png).unwrap();
    let (_, height) = dimensions(&image);
    assert!(height > 2000, "{height} px tall");
    let share = drawn_rows(&image);
    assert!(share > 0.5, "only {:.0}% of the image's rows draw anything", share * 100.0);
}

/// A GitHub Actions workflow whose jobs all run on a runner whose name, `runner` characters long, widens their cards: a
/// trigger that starts five checks and a build, which a package job needs, which a deploy job needs, running `steps`
/// steps. Its three stages of needs line up left to right, which its renderer keeps: top to bottom, the six jobs the
/// trigger starts would stand side by side in one row, about twice as wide.
fn workflow(runner: usize, steps: u32) -> serde_json::Value {
    let runs_on = format!("runner-{}", "x".repeat(runner - 7));
    let job = |name: &str, run: u32| {
        json!({"id": format!("job:{name}"), "kind": "job", "label": name,
            "data": {"runsOn": [runs_on], "steps": {"actions": [], "run": run, "total": run}}})
    };
    let link = |kind: &str, from: &str, to: &str| json!({"id": format!("{from}->{to}"), "kind": kind, "from": from, "to": to});
    let mut entities = vec![json!({"id": "trigger:on", "kind": "trigger", "label": "push",
        "data": {"workflow": "Chain", "events": [{"event": "push", "filters": []}]}})];
    let mut relationships = vec![];
    for index in 0..5 {
        let name = format!("check-{index}");
        entities.push(job(&name, 1));
        relationships.push(link("triggers", "trigger:on", &format!("job:{name}")));
    }
    let mut previous = "trigger:on".to_owned();
    for name in ["build", "package", "deploy"] {
        entities.push(job(name, if name == "deploy" { steps } else { 1 }));
        let kind = if name == "build" { "triggers" } else { "precedes" };
        relationships.push(link(kind, &previous, &format!("job:{name}")));
        previous = format!("job:{name}");
    }
    json!({"protocolVersion": 0, "schema": "dag/v0", "entities": entities, "relationships": relationships})
}

/// The fewest pixels a card's fill spans on each side, across and down: the smallest card any of these images draws is
/// tens of pixels on each side. A region of the fill's colour thinner than that is a blend at an edge, not a card: a wide
/// capture scaled down to 4000 px blends the image frame's light foot with its bottom border into one row, which at
/// some scales comes out the cards' fill exactly, across the whole image, and was counted as a card cut off (#722).
const CARD_FILL_SIDE: u32 = 16;

/// The cards a GitHub Actions image draws for its trigger and jobs, by the fill they share (the commonest colour a
/// little off the stage's background), each at least `CARD_FILL_SIDE` on a side: each one's fill box,
/// `[left, right, top, bottom]` in pixels, and whether the card is whole across: just beyond its fill on both sides its
/// border, which ends above the card, then the stage's background. A card cut off at the image's edge lacks the background, and one cut off at side by side's rule between
/// panes meets the rule, which runs on above it.
fn cards(png: &[u8]) -> Vec<([u32; 4], bool)> {
    let (width, height, channels, bytes) = pixels(png);
    let at = |x: u32, y: u32| {
        let index = (y * width + x) as usize * channels;
        [bytes[index], bytes[index + 1], bytes[index + 2]]
    };
    let mut counts = std::collections::HashMap::<[u8; 3], usize>::new();
    for y in 0..height {
        for x in 0..width {
            *counts.entry(at(x, y)).or_default() += 1;
        }
    }
    let mut ranked: Vec<_> = counts.into_iter().collect();
    ranked.sort_by_key(|(colour, count)| (std::cmp::Reverse(*count), *colour));
    let background = ranked[0].0;
    let off = |colour: [u8; 3]| colour.iter().zip(background).map(|(a, b)| a.abs_diff(b)).max().unwrap();
    let fill = ranked
        .iter()
        .map(|(colour, _)| *colour)
        .find(|colour| (3..=24).contains(&off(*colour)))
        .expect("no card fill");
    let mut seen = vec![false; (width * height) as usize];
    let mut found = vec![];
    for start in 0..width * height {
        let (x, y) = (start % width, start / width);
        if seen[start as usize] || at(x, y) != fill {
            continue;
        }
        seen[start as usize] = true;
        let (mut stack, mut area, mut bounds) = (vec![(x, y)], 0, [x, x, y, y]);
        while let Some((x, y)) = stack.pop() {
            area += 1;
            bounds = [bounds[0].min(x), bounds[1].max(x), bounds[2].min(y), bounds[3].max(y)];
            for (x, y) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
                if x < width && y < height && !seen[(y * width + x) as usize] && at(x, y) == fill {
                    seen[(y * width + x) as usize] = true;
                    stack.push((x, y));
                }
            }
        }
        if area < 500 || bounds[1] - bounds[0] + 1 < CARD_FILL_SIDE || bounds[3] - bounds[2] + 1 < CARD_FILL_SIDE {
            continue;
        }
        // A quarter of the way down, clear of the arrows that meet a card halfway.
        let row = bounds[2] + (bounds[3] - bounds[2]) / 4;
        let side = |edge: u32, step: i64| {
            let beyond = |distance: i64| {
                let x = i64::from(edge) + step * distance;
                (0..i64::from(width)).contains(&x).then_some(x as u32)
            };
            let border = (1..=3).filter_map(beyond).find(|x| ![fill, background].contains(&at(*x, row)));
            border.is_some_and(|x| bounds[2] >= 4 && at(x, bounds[2] - 4) == background)
                && (1..=6).filter_map(beyond).any(|x| at(x, row) == background)
        };
        found.push((bounds, side(bounds[0], -1) && side(bounds[1], 1)));
    }
    found
}

/// A strip of the card fill's colour one pixel tall along the image's bottom edge, as the card frame's anti-aliased
/// bottom row can come out scaled down, is no card: the image's two cards are found, whole, and nothing else.
#[test]
fn a_strip_of_the_fill_colour_along_the_image_edge_is_no_card() {
    let (width, height) = (700u32, 100u32);
    let (background, fill, border) = ([240u8, 240, 240], [250u8, 250, 250], [100u8, 100, 100]);
    let mut pixels = vec![0u8; (width * height * 4) as usize];
    let mut paint = |x: u32, y: u32, colour: [u8; 3]| {
        let at = ((y * width + x) * 4) as usize;
        pixels[at..at + 3].copy_from_slice(&colour);
        pixels[at + 3] = 255;
    };
    for y in 0..height {
        for x in 0..width {
            paint(x, y, background);
        }
    }
    for left in [20, 200] {
        for y in 19..=60 {
            for x in left - 1..=left + 80 {
                let inside = (left..left + 80).contains(&x) && (20..60).contains(&y);
                paint(x, y, if inside { fill } else { border });
            }
        }
    }
    for x in 2..width - 2 {
        paint(x, height - 1, fill);
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
    every_card_whole(&png, 2, "two cards over an edge strip");
}

/// Asserts the image draws `count` cards (`cards`), each one whole.
fn every_card_whole(png: &[u8], count: usize, context: &str) {
    let cards = cards(png);
    assert!(
        cards.len() == count && cards.iter().all(|(_, whole)| *whole),
        "{context}: {count} whole cards expected, found {cards:?}"
    );
}

/// The `jobs` projection, a GitHub Actions workflow's jobs, in `repo`.
fn jobs_projection(repo: &Path) {
    fs::write(
        definition_file(repo.join(".projections/jobs/projection.json")),
        serde_json::to_vec(&json!({"id": "jobs", "title": "Jobs", "renderer": "github-actions",
            "extractor": {"command": ["node", "-e", "0"]}}))
        .unwrap(),
    )
    .unwrap();
}

/// Without `--width`, a workflow a little wider than 1280 px at its renderer's smallest readable text whichever way it
/// runs, which opens on it there and cuts off its last job at the right (or, opening a diff on the change at its end,
/// its trigger at the left), is drawn again wide enough for every card, in one revision, a diff and side by side; with
/// `--width`, the image keeps it and draws every card smaller to fit.
#[test]
fn a_workflow_wider_than_the_image_widens_to_show_every_job() {
    let Some(browser) = prerequisites("snapshot of a wide workflow") else {
        return;
    };
    let (repo, _, _) = repository();
    jobs_projection(repo.path());
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let (before, after) = (file("before.json"), file("after.json"));
    fs::write(&before, serde_json::to_vec(&workflow(60, 1)).unwrap()).unwrap();
    fs::write(&after, serde_json::to_vec(&workflow(60, 2)).unwrap()).unwrap();
    let draw = |args: &[&str]| {
        let png = file("drawn.png");
        let _ = fs::remove_file(&png);
        let drawn = cli(repo.path(), &browser, &[args, &["--png", &png]].concat());
        succeeded(&drawn);
        let png = fs::read(&png).unwrap();
        (dimensions(&png).0, png, String::from_utf8_lossy(&drawn.stderr).into_owned())
    };
    // Everything, not the Changes scope, which lays out only the changed job and what its changes connect.
    let compare = [
        "compare",
        "--before-extraction",
        &before,
        "--after-extraction",
        &after,
        "-p",
        "jobs",
        "--focus",
        "all",
    ];
    let side_by_side = [&compare[..], &["--mode", "side-by-side"]].concat();
    for (args, count) in [
        (&["show", "--from", &after, "-p", "jobs"][..], 9),
        (&compare[..], 9),
        (&side_by_side[..], 18),
    ] {
        let (width, png, notes) = draw(args);
        assert!(width > 1280 && !notes.contains("warning:"), "{args:?}: {width} px: {notes}");
        every_card_whole(&png, count, &format!("{args:?} at {width} px"));
    }
    // At an exact width, every card is still whole, drawn smaller to fit.
    let (kept, png, notes) = draw(&["show", "--from", &after, "-p", "jobs", "--width", "1280"]);
    assert!(kept == 1280 && !notes.contains("cuts off"), "{kept} px: {notes}");
    every_card_whole(&png, 9, "at --width 1280");
}

/// Either side of what was the borderline: a workflow that fit 1280 px at its renderer's smallest readable text, and one
/// that reached past it by about 1% (within the 2% the check once allowed, and widened or not from run to run as its
/// measures raced the renderer), are each as wide as the content at its own size, the same width every time, every card
/// whole.
#[test]
fn a_workflow_on_the_borderline_of_the_image_width_is_never_cut() {
    let Some(browser) = prerequisites("snapshot of a borderline workflow") else {
        return;
    };
    let (repo, _, _) = repository();
    jobs_projection(repo.path());
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let draw = |runner: usize| {
        let (document, png) = (file("workflow.json"), file("drawn.png"));
        fs::write(&document, serde_json::to_vec(&workflow(runner, 1)).unwrap()).unwrap();
        let _ = fs::remove_file(&png);
        let drawn = cli(repo.path(), &browser, &["show", "--from", &document, "-p", "jobs", "--png", &png]);
        succeeded(&drawn);
        let notes = String::from_utf8_lossy(&drawn.stderr).into_owned();
        assert!(!notes.contains("warning:"), "{notes}");
        let png = fs::read(&png).unwrap();
        every_card_whole(&png, 9, &format!("a runner {runner} characters long"));
        dimensions(&png).0
    };
    let narrower = draw(46);
    let widened = draw(55);
    assert!(widened > narrower, "{narrower} px, then {widened} px");
    assert_eq!(draw(55), widened);
}

/// The renderer's `fanout` scenario: triggers that start a dozen jobs, one of which collects three others' coverage in a
/// second column, wider than 1280 px at its renderer's smallest readable text and taller than its frame there. Without
/// `--width`, the image widens to show every card whole, with no warning, measuring the content's own width on a page
/// as tall as its renderer asks for (a shorter one draws it smaller, so it measured narrower, and the image cut it off
/// while warning that it needed as many pixels as it had). With `--width`, every card is drawn smaller to fit it.
#[test]
fn a_workflow_taller_than_its_frame_widens_to_its_own_width() {
    let Some(browser) = prerequisites("snapshot of a tall, wide workflow") else {
        return;
    };
    let (repo, _, _) = repository();
    jobs_projection(repo.path());
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors/github-actions-jobs/tests/fixtures/fanout");
    let side = |name: &str| fixtures.join(format!("{name}.expected.json")).to_string_lossy().into_owned();
    let output = tempfile::tempdir().unwrap();
    let draw = |extra: &[&str]| {
        let png = output.path().join("drawn.png").to_string_lossy().into_owned();
        let _ = fs::remove_file(&png);
        let compare = [
            "compare",
            "--before-extraction",
            &side("before"),
            "--after-extraction",
            &side("after"),
            "-p",
            "jobs",
            // Every job, not the Changes scope's few.
            "--focus",
            "all",
            "--png",
            &png,
        ];
        let drawn = cli(repo.path(), &browser, &[&compare[..], extra].concat());
        succeeded(&drawn);
        (fs::read(&png).unwrap(), String::from_utf8_lossy(&drawn.stderr).into_owned())
    };
    let (png, notes) = draw(&[]);
    let width = dimensions(&png).0;
    assert!(width > 1280 && !notes.contains("warning:"), "{width} px: {notes}");
    // Clear of the image's edges, every card is whole across: one cut off there fills up to the edge. (Whether its
    // border and the stage lie beyond it, which `cards` reads a quarter of the way down, an arrow can meet there.)
    let drawn = cards(&png);
    assert!(
        drawn.len() >= 10 && drawn.iter().all(|([left, right, ..], _)| *left > 8 && *right + 8 < width),
        "{width} px: every card clear of the edges expected, found {drawn:?}"
    );
    // At an exact width narrower than the content, every card is still clear of the edges, drawn smaller to fit.
    let (png, notes) = draw(&["--width", "1400"]);
    let scaled = cards(&png);
    assert!(dimensions(&png).0 == 1400 && !notes.contains("cuts off"), "{notes}");
    assert!(
        scaled.iter().all(|([left, right, ..], _)| *left > 8 && *right + 8 < 1400),
        "every card clear of the 1400 px image's edges expected, found {scaled:?}"
    );
}

/// A playback long enough to have run the renderer frame out of memory records whole: the release pipeline's three steps
/// at the default 12 frames a second, drawn by the graph renderer. When each frame was a navigation, the garbage of the
/// earlier frames' documents piled up in the renderer frame's process faster than it was collected, until the frame ran
/// out of memory partway through and never painted; frames are now steps of one page, which must hold up as long.
#[test]
fn a_long_playback_records_every_frame_at_the_default_rate() {
    let Some(browser) = prerequisites("snapshot of a long playback") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/dag/projection.json")),
        serde_json::to_vec(&json!({"id": "dag", "title": "Jobs", "renderer": "dag", "extractor": {"command": ["node", "-e", "0"]}}))
            .unwrap(),
    )
    .unwrap();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../extractors/github-actions-jobs/tests/fixtures/pipeline");
    let side = |name: &str| fixtures.join(format!("{name}.expected.json")).to_string_lossy().into_owned();
    let output = tempfile::tempdir().unwrap();
    let directory = output.path().join("loop");
    let recorded = cli(
        repo.path(),
        &browser,
        &[
            "compare",
            "--before-extraction",
            &side("before"),
            "--after-extraction",
            &side("after"),
            "-p",
            "dag",
            "--width",
            "480",
            "--height",
            "360",
            "--frames",
            &directory.to_string_lossy(),
        ],
    );
    succeeded(&recorded);
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(directory.join("frames.json")).unwrap()).unwrap();
    let frames = manifest["frames"].as_array().unwrap();
    assert!(
        frames.len() > 100,
        "a three-step loop at 12 frames a second, found {} frames",
        frames.len()
    );
}

/// The `deps` projection, drawn by the dependencies renderer, in `repo`, and in `output` a long path of 16 workspace
/// members before and after a package is added at its end: `before.json` and `after.json`.
fn added_at_the_end_of_a_path(repo: &Path, output: &Path) {
    fs::write(
        definition_file(repo.join(".projections/deps/projection.json")),
        serde_json::to_vec(&json!({"id": "deps", "renderer": "dependencies",
            "extractor": {"command": ["node", "-e", "process.stdout.write('{}')"]}}))
        .unwrap(),
    )
    .unwrap();
    let package = |name: &str| json!({"id": name, "kind": "package", "label": name, "data": {"version": "0.1.0", "source": "local", "workspaceMember": true}});
    let depends = |from: &str, to: &str| json!({"id": format!("{from}>{to}"), "kind": "depends-on", "from": from, "to": to});
    let path: Vec<String> = (0..16).map(|index| format!("crate-{index:02}")).collect();
    for (name, added) in [("before.json", false), ("after.json", true)] {
        let mut entities: Vec<_> = path.iter().map(|name| package(name)).collect();
        let mut relationships: Vec<_> = path.windows(2).map(|pair| depends(&pair[0], &pair[1])).collect();
        if added {
            entities.push(package("added"));
            relationships.push(depends(path.last().unwrap(), "added"));
        }
        let extraction = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships});
        fs::write(output.join(name), serde_json::to_vec(&extraction).unwrap()).unwrap();
    }
}

/// Without `--width`, a diff whose renderer opens on a change at the end of a path wider than the image (as a NuGet
/// graph opens on an upgraded package) is drawn again wide enough for the whole path: the page's estimate of the width
/// is only the change's, and the frame cuts the start of the path off at its left edge.
#[test]
fn a_diff_opened_on_a_change_widens_to_show_what_its_edge_cuts_off() {
    let Some(browser) = prerequisites("snapshot of a diff opened on a change") else {
        return;
    };
    let (repo, _, _) = repository();
    let output = tempfile::tempdir().unwrap();
    added_at_the_end_of_a_path(repo.path(), output.path());
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let png = file("diff.png");
    let drawn = cli(
        repo.path(),
        &browser,
        &[
            "compare",
            "--before-extraction",
            &file("before.json"),
            "--after-extraction",
            &file("after.json"),
            "-p",
            "deps",
            "--png",
            &png,
        ],
    );
    succeeded(&drawn);
    let notes = String::from_utf8_lossy(&drawn.stderr);
    let png = fs::read(&png).unwrap();
    let width = dimensions(&png).0;
    assert!(width > 1280 && !notes.contains("warning:"), "{width} px: {notes}");
    // The 16 unchanged members, each whole; the added package is filled green, and the summary bar is no card.
    let cards: Vec<_> = cards(&png)
        .into_iter()
        .filter(|([left, right, ..], _)| right - left < width / 2)
        .collect();
    assert!(
        cards.len() == 16 && cards.iter().all(|(_, whole)| *whole),
        "the diff at {width} px: 16 whole cards expected, found {cards:?}"
    );
}

/// The `refs` projection, drawn by the dependencies renderer, in `repo`, and in `output` a NuGet project before and after
/// a package is upgraded in each of its three target frameworks, at the end of a chain of project references (one
/// referencing the next, as a host's references its commands and they the core library), below the project's card:
/// `before.json` and `after.json`.
fn upgraded_behind_project_references(repo: &Path, output: &Path) {
    fs::write(
        definition_file(repo.join(".projections/refs/projection.json")),
        serde_json::to_vec(&json!({"id": "refs", "renderer": "dependencies",
            "extractor": {"command": ["node", "-e", "process.stdout.write('{}')"]}}))
        .unwrap(),
    )
    .unwrap();
    let references = [
        "Host",
        "Commands.Management",
        "Commands.Utility",
        "Commands.Diagnostics",
        "Security",
        "Core",
    ];
    let chain = [
        ("Host", "Commands.Management"),
        ("Host", "Commands.Utility"),
        ("Host", "Commands.Diagnostics"),
        ("Host", "Security"),
        ("Host", "Core"),
        ("Commands.Management", "Security"),
        ("Commands.Management", "Core"),
        ("Commands.Utility", "Core"),
        ("Commands.Diagnostics", "Core"),
        ("Security", "Core"),
        ("Core", "Native"),
    ];
    for (name, version) in [("before.json", "1.0.0"), ("after.json", "1.0.1")] {
        let project = "project:App";
        let mut entities = vec![json!({"id": project, "kind": "project", "label": "App"})];
        let mut relationships = vec![];
        let mut relate = |kind: &str, from: &str, to: &str| {
            relationships.push(json!({"id": format!("{kind}:{from}>{to}"), "kind": kind, "from": from, "to": to}));
        };
        for framework in ["net9.0", "net9.0/linux-x64", "net9.0/osx-x64"] {
            let target = format!("target:{framework}");
            entities.push(json!({"id": target, "kind": "target-framework", "label": framework, "data": {"framework": framework}}));
            relate("targets", project, &target);
            let id = |name: &str| format!("library:{framework}:{name}");
            let library = |name: &str, kind: &str, version: &str| {
                json!({"id": id(name), "kind": kind, "label": format!("Contoso.Shell.{name}"),
                    "data": {"version": version, "target": framework, "type": if kind == "package" { "package" } else { "project" }}})
            };
            entities.extend(references.iter().map(|name| library(name, "project-reference", "7.7.0")));
            entities.push(library("Native", "package", version));
            for direct in ["Json", "Logging"] {
                entities.push(library(direct, "package", "8.0.0"));
                relate("direct-dependency", &target, &id(direct));
            }
            for name in references.iter().chain(&["Native", "Json", "Logging"]) {
                relate("resolved", &target, &id(name));
            }
            for (from, to) in chain {
                relate("depends-on", &id(from), &id(to));
            }
        }
        let extraction = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships});
        fs::write(output.join(name), serde_json::to_vec(&extraction).unwrap()).unwrap();
    }
}

/// Whether each card (`cards`) in an image is whole from top to bottom: just beyond its fill, above and below, its
/// border, or a band of its own (a status footer), at a quarter, half or three quarters across. A card cut off at its
/// renderer's view meets the stage's background there instead, and one cut off at the image's top the frame's border.
fn cards_whole_down(png: &[u8]) -> Vec<([u32; 4], bool)> {
    let (width, height, channels, bytes) = pixels(png);
    let at = |x: u32, y: u32| {
        let index = (y * width + x) as usize * channels;
        [bytes[index], bytes[index + 1], bytes[index + 2]]
    };
    let mut counts = std::collections::HashMap::<[u8; 3], usize>::new();
    for y in 0..height {
        for x in 0..width {
            *counts.entry(at(x, y)).or_default() += 1;
        }
    }
    let background = counts
        .into_iter()
        .max_by_key(|(colour, count)| (*count, std::cmp::Reverse(*colour)))
        .unwrap()
        .0;
    cards(png)
        .into_iter()
        .map(|(bounds @ [left, right, top, bottom], _)| {
            let fill = at(left, top);
            let closed = |edge: u32, step: i64| {
                [1, 2, 3].into_iter().any(|quarter| {
                    let x = left + (right - left) * quarter / 4;
                    (1..=3).any(|distance| {
                        let y = i64::from(edge) + step * distance;
                        (0..i64::from(height)).contains(&y) && ![fill, background].contains(&at(x, y as u32))
                    })
                })
            };
            // Filled up to the image's top edge, it is cut off at the card frame's border there.
            (bounds, top > 3 && closed(top, -1) && closed(bottom, 1))
        })
        .collect()
}

/// A NuGet diff that opens on its upgraded packages at the end of chains of project references, wider than the image
/// at its smallest readable text: with `--width`, the renderer asks for the height its content takes fitted to that
/// width but draws the changes larger, which cut the cards below them off at the frame's foot. The image keeps the width
/// it is given, the content drawn smaller to fit it, and grows to the content's height there, every card whole from top
/// to bottom; with `--height` too, it keeps that height, the content drawn smaller still, never cut off.
#[test]
fn a_diff_drawn_taller_than_its_renderer_asks_grows_to_show_its_top_and_bottom() {
    let Some(browser) = prerequisites("snapshot of a diff drawn taller than it asks") else {
        return;
    };
    let (repo, _, _) = repository();
    let output = tempfile::tempdir().unwrap();
    upgraded_behind_project_references(repo.path(), output.path());
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let (before, after) = (file("before.json"), file("after.json"));
    let draw = |name: &str, size: &[&str]| {
        let png = file(name);
        let compare = [
            "compare",
            "--before-extraction",
            &before,
            "--after-extraction",
            &after,
            "-p",
            "refs",
            "--png",
            &png,
        ];
        let drawn = cli(repo.path(), &browser, &[&compare[..], size].concat());
        succeeded(&drawn);
        (fs::read(&png).unwrap(), String::from_utf8_lossy(&drawn.stderr).into_owned())
    };
    for (name, size) in [
        ("grown.png", &["--width", "1280"][..]),
        ("kept.png", &["--width", "1280", "--height", "900"]),
    ] {
        let (png, notes) = draw(name, size);
        let (width, height) = dimensions(&png);
        assert!(
            width == 1280 && !notes.contains("cuts off"),
            "{size:?}: {width}x{height} px: {notes}"
        );
        assert!(name == "grown.png" || height == 900, "an exact height is kept: {height} px");
        let cards = cards_whole_down(&png);
        assert!(
            cards.len() > 12 && cards.iter().all(|(_, whole)| *whole),
            "{size:?}: {width}x{height} px: every card whole from top to bottom expected, found {cards:?}"
        );
    }
}

/// Custom renderers whose card runs nearly the frame's whole width, closer to its sides than the band the cut check
/// leaves out there, so its rows read as a band right across the frame (a renderer's toolbar): a faint fill a few levels
/// off the frame's background, bordered, with a strip of the background's own colour inside it (a bar's empty track, or
/// the anti-aliased edge of its title's text). Whole, with a status footer fixed across the frame's foot, the fill gives
/// way to its border and then the background above and below the strip, so the image says nothing of cutting it off;
/// fixed past the frame's top or bottom, the fill runs to that edge, and the image says it cuts it off.
#[test]
fn a_wide_card_is_cut_off_only_where_its_fill_runs_to_the_edge() {
    let Some(browser) = prerequisites("snapshot of a wide card") else {
        return;
    };
    let (repo, _, _) = repository();
    let path = repo.path();
    let (ground, fill, border) = ("rgb(239, 238, 233)", "rgb(243, 242, 239)", "rgb(176, 116, 21)");
    let card = |place: &str, strip: &str, position: &str| {
        format!(
            "body::before {{ content: ''; position: {position}; z-index: 10; {place}; left: 12px; right: 12px; height: 160px; \
               box-sizing: border-box; border: 1px solid {border}; border-radius: 4px; background: {fill}; }} \
             body::after {{ content: ''; position: {position}; z-index: 11; {strip}; left: 200px; width: 40px; height: 2px; \
               background: {ground}; }}"
        )
    };
    let footer = format!(
        "html::after {{ content: ''; position: fixed; z-index: 12; left: 0; right: 0; bottom: 0; height: 32px; \
           border-top: 1px solid {border}; background: {fill}; }}"
    );
    let variants = [
        ("whole", format!("{} {footer}", card("top: 12px", "top: 60px", "absolute")), false),
        ("top", card("top: -40px", "top: 20px", "fixed"), true),
        ("bottom", card("bottom: -40px", "bottom: 20px", "fixed"), true),
    ];
    let html = fs::read_to_string(assets().join("renderers/file-packing/index.html")).unwrap();
    for (id, css, _) in &variants {
        let bundle = path.join(format!(".projections/{id}/ui"));
        fs::create_dir_all(&bundle).unwrap();
        let style = format!(
            "<style>html, body {{ background: {ground} !important; }} body > * {{ visibility: hidden !important; }} {css}</style></head>"
        );
        fs::write(bundle.join("index.html"), html.replacen("</head>", &style, 1)).unwrap();
        fs::copy(assets().join("renderers/file-packing/renderer.json"), bundle.join("renderer.json")).unwrap();
        fs::write(
            definition_file(path.join(format!(".projections/{id}/projection.json"))),
            serde_json::to_vec(&json!({"id": id, "extractor": "repository-map", "renderer": {"bundle": format!(".projections/{id}/ui")}}))
                .unwrap(),
        )
        .unwrap();
    }
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "wide card renderers"]);
    let output = tempfile::tempdir().unwrap();
    for (id, _, cut) in variants {
        let png = output.path().join(format!("{id}.png")).to_string_lossy().into_owned();
        let drawn = cli(path, &browser, &["show", "-p", id, "--trust", "--png", &png]);
        succeeded(&drawn);
        let notes = String::from_utf8_lossy(&drawn.stderr);
        assert_eq!(notes.contains("cuts off"), cut, "{id}: {notes}");
    }
}

/// A two-card cycle, shown and compared with the graph that lacks its back edge: the back edge runs along a row below
/// the cards, whose anti-aliased edges share a colour either side of its core, and is no fill cut off there. The image
/// hugs the two cards, as it did before back edges were drawn, and says nothing of cutting them off.
#[test]
fn a_back_edge_below_its_cards_is_not_content_cut_off() {
    let Some(browser) = prerequisites("snapshot of a two-card cycle") else {
        return;
    };
    let (repo, _, _) = repository();
    fs::write(
        definition_file(repo.path().join(".projections/cycle/projection.json")),
        serde_json::to_vec(&json!({"id": "cycle", "renderer": "graph",
            "extractor": {"command": ["node", "-e", "process.stdout.write('{}')"]}}))
        .unwrap(),
    )
    .unwrap();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let graph = |back: bool| {
        let relate = |kind: &str, from: &str, to: &str| json!({"id": format!("{kind}:{from}->{to}"), "kind": kind, "from": from, "to": to});
        let mut relationships = vec![relate("registers", "namespace:a", "module:a.b")];
        if back {
            relationships.push(relate("loads", "module:a.b", "namespace:a"));
        }
        json!({"protocolVersion": 0, "schema": "graph/v0", "relationships": relationships, "entities": [
            {"id": "namespace:a", "kind": "namespace", "label": "a"},
            {"id": "module:a.b", "kind": "module", "label": "a.b"}]})
    };
    let (before, after) = (file("before.json"), file("after.json"));
    fs::write(&before, serde_json::to_vec(&graph(false)).unwrap()).unwrap();
    fs::write(&after, serde_json::to_vec(&graph(true)).unwrap()).unwrap();
    let (shown, compared) = (file("shown.png"), file("compared.png"));
    let runs = [
        (&shown, vec!["show", "-p", "cycle", "--from", &after, "--png", &shown]),
        (
            &compared,
            vec![
                "compare",
                "--before-extraction",
                &before,
                "--after-extraction",
                &after,
                "-p",
                "cycle",
                "--png",
                &compared,
            ],
        ),
    ];
    for (png, args) in runs {
        let drawn = cli(repo.path(), &browser, &args);
        succeeded(&drawn);
        let notes = String::from_utf8_lossy(&drawn.stderr);
        let (width, height) = dimensions(&fs::read(png).unwrap());
        assert!(
            height < 600 && !notes.contains("cuts off"),
            "{}: {width}x{height} px: {notes}",
            args[0]
        );
    }
}

/// A script that stalls a renderer's frame for a few seconds whenever it grows by more than 200 px, as a renderer on a
/// busy machine lays a grown frame out late: nothing in the frame runs, paints or acknowledges a paint meanwhile.
const SLOW_REDRAW: &str = "(() => { let last = innerHeight; addEventListener('resize', () => { \
     if (innerHeight > last + 200) { const end = performance.now() + 3000; while (performance.now() < end); } \
     last = innerHeight }) })();";

/// A script that delivers a renderer's frame its resizes late, three seconds after its frame first grows by more than 200 px,
/// as a busy machine does a sandboxed frame's rendering: until then, its `resize` listeners and resize observers hear
/// nothing and the frame shows only what it drew at its old size, above a blank stage, while the page around it stays
/// responsive. Unlike `SLOW_REDRAW`, nothing is blocked. The page lays a reopened card's frame out short for a moment
/// before it grows it again, so the renderer has drawn at the short height when its frame grows. As in a browser, a
/// late resize reaches only the listeners still added and the observers still observing its target when it arrives:
/// one delivered to an observer disconnected meanwhile, by a component that has unmounted, would measure a detached
/// element and hold the renderer's paint acknowledgement with nothing left to release it.
const LATE_RESIZE: &str = "(() => { let seen = innerHeight, until = 0, late = false; \
     const root = document.documentElement; \
     const defer = run => { const now = performance.now(); \
       if (!late && innerHeight > seen + 200) { \
         late = true; until = now + 3000; root.style.clipPath = 'inset(0 0 ' + (innerHeight - seen) + 'px 0)'; \
         setTimeout(() => { root.style.clipPath = '' }, 3000) } \
       const deliver = () => { seen = innerHeight; run() }; \
       if (until > now) setTimeout(deliver, until - now); else deliver() }; \
     const wrapped = new WeakMap(), added = new WeakSet(); \
     const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window); \
     window.addEventListener = (type, listener, options) => { \
       if (type !== 'resize' || typeof listener !== 'function') return add(type, listener, options); \
       const deferred = event => defer(() => { if (added.has(deferred)) listener.call(window, event) }); \
       added.add(deferred); wrapped.set(listener, deferred); add(type, deferred, options) }; \
     window.removeEventListener = (type, listener, options) => { \
       const deferred = type === 'resize' ? wrapped.get(listener) : undefined; \
       if (deferred) added.delete(deferred); remove(type, deferred ?? listener, options) }; \
     const Observer = window.ResizeObserver; \
     window.ResizeObserver = class extends Observer { \
       constructor(callback) { super((entries, self) => defer(() => { \
         const observed = entries.filter(entry => self.targets.has(entry.target)); \
         if (observed.length) callback(observed, self) })); this.targets = new Set() } \
       observe(target, options) { this.targets.add(target); super.observe(target, options) } \
       unobserve(target) { this.targets.delete(target); super.unobserve(target) } \
       disconnect() { this.targets.clear(); super.disconnect() } } })();";

/// `compare --png` of a no-change comparison of a 40-step chain, taller than the tallest snapshot, drawn by the
/// built-in graph renderer with `scripts` run before it, and `options` added: the image's width, height and pixels,
/// and what the CLI noted.
fn slow_graph_comparison(scripts: &[&str], options: &[&str]) -> (u32, u32, usize, Vec<u8>, String, std::process::ExitStatus) {
    let browser = prerequisites("snapshot of a slowly redrawn graph").expect("checked by the caller");
    let (repo, _, _) = repository();
    let path = repo.path();
    let injected = scripts
        .iter()
        .map(|script| format!("<script>{script}</script>"))
        .collect::<String>();
    let html = fs::read_to_string(assets().join("renderers/graph/index.html")).unwrap();
    let bundle = path.join(".projections/chain/ui");
    fs::create_dir_all(&bundle).unwrap();
    fs::write(bundle.join("index.html"), html.replacen("<head>", &format!("<head>{injected}"), 1)).unwrap();
    fs::copy(assets().join("renderers/graph/renderer.json"), bundle.join("renderer.json")).unwrap();
    fs::write(
        definition_file(path.join(".projections/chain/projection.json")),
        // The chain compared with itself: All, since the Changes scope of a comparison without changes draws no chain.
        serde_json::to_vec(&json!({"id": "chain", "renderer": {"bundle": ".projections/chain/ui"},
            "extractor": {"command": ["node", "-e", "process.stdout.write('{}')"]},
            "presentation": {"changesOnly": false}}))
        .unwrap(),
    )
    .unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "slow graph renderer"]);
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let steps = 40;
    let entities: Vec<_> = (0..steps)
        .map(|index| json!({"id": format!("step:{index}"), "kind": "step", "label": format!("step {index}")}))
        .collect();
    let relationships: Vec<_> = (1..steps)
        .map(|index| json!({"id": format!("next:{index}"), "kind": "next", "from": format!("step:{}", index - 1), "to": format!("step:{index}")}))
        .collect();
    let extraction = file("chain.json");
    fs::write(
        &extraction,
        serde_json::to_vec(&json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": relationships}))
            .unwrap(),
    )
    .unwrap();
    let png = file("compared.png");
    let arguments = [
        "compare",
        "--before-extraction",
        &extraction,
        "--after-extraction",
        &extraction,
        "-p",
        "chain",
        "--trust",
        "--png",
        &png,
    ];
    let drawn = cli(path, &browser, &[&arguments[..], options].concat());
    let notes = String::from_utf8_lossy(&drawn.stderr).into_owned();
    let summary = String::from_utf8_lossy(&drawn.stdout);
    assert!(summary.contains("No changes"), "{summary}{notes}");
    // With both themes, the first theme's image.
    let first = if Path::new(&png).exists() {
        png
    } else {
        file("compared.light.png")
    };
    // Keeps the image for a person to look at, as a pull request showing the fix does.
    if let Ok(kept) = std::env::var("PROJECTIONS_TEST_KEEP_PNG") {
        fs::copy(&first, kept).unwrap();
    }
    let (width, height, channels, data) = pixels(&fs::read(&first).unwrap());
    (width, height, channels, data, notes, drawn.status)
}

/// How far down the image the graph's canvas reaches: the last row showing its background, the colour near the
/// card's top left. The legend and the summary bar below it take a few dozen pixels.
fn canvas_reach(width: u32, height: u32, channels: usize, data: &[u8]) -> u32 {
    let pixel = |x: u32, y: u32| {
        let index = (y * width + x) as usize * channels;
        &data[index..index + 3]
    };
    let canvas = pixel(40, 10);
    (10..height).rev().find(|&y| (0..width).any(|x| pixel(x, y) == canvas)).unwrap()
}

/// A no-change comparison of a graph taller than the tallest snapshot, drawn by the built-in graph renderer stalled for
/// a few seconds whenever its frame grows, as a renderer on a busy machine lays a grown frame out late. The page grows
/// to the height the renderer asks for after it painted; captured then, the image showed the drawing it had at the
/// height the page opened at, above a stage left blank. Opened again at its new height, the drawing fills the card.
#[test]
fn a_card_grown_after_its_renderer_painted_shows_the_drawing_at_its_height() {
    if prerequisites("snapshot of a slowly redrawn graph").is_none() {
        return;
    }
    let (width, height, channels, data, notes, status) = slow_graph_comparison(&[SLOW_REDRAW], &[]);
    assert!(status.success(), "{notes}");
    assert_eq!(height, 4096, "{notes}");
    let reach = canvas_reach(width, height, channels, &data);
    assert!(
        reach > height - 80,
        "the drawing ends {reach} px down a {width}x{height} image: {notes}"
    );
}

/// A renderer that opens WebRTC connections, as one sending data out would: through a STUN server on loopback (UDP),
/// and a TURN server over TCP at an address other than `127.0.0.1`, the one host the browser reaches: IPv6's loopback,
/// where the machine has it. The CLI's browser sends neither, though no content security policy directive governs
/// WebRTC.
#[test]
fn a_renderer_s_webrtc_reaches_nothing_from_the_cli_s_browser() {
    if prerequisites("snapshot of a renderer using WebRTC").is_none() {
        return;
    }
    let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let stun = udp.local_addr().unwrap().port();
    // Loopback only, so the test never listens on the network.
    let tcp = std::net::TcpListener::bind("[::1]:0");
    let turn = tcp
        .as_ref()
        .ok()
        .and_then(|tcp| tcp.local_addr().ok())
        .map(|address| format!("{{urls: 'turn:{address}?transport=tcp', username: 'u', credential: 'p'}}, "));
    let script = format!(
        "(() => {{ const connection = new RTCPeerConnection({{iceServers: [{}{{urls: 'stun:127.0.0.1:{stun}'}}]}}); \
         connection.createDataChannel('out'); connection.createOffer().then(offer => connection.setLocalDescription(offer)); \
         window.kept = connection }})();",
        turn.unwrap_or_default()
    );
    let (.., notes, status) = slow_graph_comparison(&[&script], &[]);
    assert!(status.success(), "{notes}");
    udp.set_nonblocking(true).unwrap();
    let mut buffer = [0u8; 1500];
    let received = std::iter::from_fn(|| udp.recv(&mut buffer).ok()).count();
    assert_eq!(received, 0, "the renderer's STUN requests reached the network: {notes}");
    match tcp {
        Ok(tcp) => {
            tcp.set_nonblocking(true).unwrap();
            assert!(
                tcp.accept().is_err(),
                "the renderer's TURN connection over TCP reached the network: {notes}"
            );
        }
        Err(error) => eprintln!("not checking WebRTC over TCP: no IPv6 loopback to listen on ({error})"),
    }
}

/// As above, but the renderer's frame hears of its resizes late (`LATE_RESIZE`), as on a busy machine: it acknowledges a
/// paint at the frame's first height, and the page grows the frame only then, which the renderer lays out and draws
/// again seconds later. However often the page is opened again, each opening's renderer painted at the old height
/// first: the capture waits for a paint at the frame's new size (the capture readiness rule), not a quiet moment after
/// the page grew it.
#[test]
fn a_card_waits_for_a_paint_at_its_grown_height_after_one_at_the_height_before() {
    if prerequisites("snapshot of a slowly redrawn graph").is_none() {
        return;
    }
    let (width, height, channels, data, notes, status) = slow_graph_comparison(&[LATE_RESIZE], &[]);
    assert!(status.success(), "{notes}");
    let reach = canvas_reach(width, height, channels, &data);
    assert!(
        reach > height - 80,
        "the drawing ends {reach} px down a {width}x{height} image: {notes}"
    );
}

/// A script that blocks a renderer's frame for a minute once it grows past 1000 px, as a renderer laying a large graph
/// out at its new size does for longer than the capture's `--timeout`: it never paints at that size, and its frame
/// keeps showing what it drew at the height the page opened at.
const STALLED_ONCE_GROWN: &str = "(() => { addEventListener('resize', () => { \
     if (innerHeight > 1000) { const end = performance.now() + 60000; while (performance.now() < end); } }) })();";

/// A renderer that hasn't painted at the page's size when `--timeout` runs out: the image shows what it had drawn by
/// then, rather than nothing, and the CLI warns that it does, marks it incomplete and fails.
#[test]
fn a_capture_out_of_time_saves_what_the_renderer_had_drawn() {
    if prerequisites("snapshot of a slowly redrawn graph").is_none() {
        return;
    }
    let (width, height, channels, data, notes, status) = slow_graph_comparison(&[STALLED_ONCE_GROWN], &["--timeout", "10"]);
    assert!(
        notes.contains("warning: The renderer did not finish painting within 10 s (--timeout)")
            && notes.contains("so the image shows only what it had drawn by then"),
        "{notes}"
    );
    // Saved, but never as a complete capture: it says so where it says it wrote the image, and the command fails.
    assert_eq!(status.code(), Some(1), "{notes}");
    assert!(
        notes.contains("compared.png (incomplete)")
            && notes.contains("compared.png is not a complete capture: the renderer did not finish painting in time"),
        "{notes}"
    );
    // The chain's first cards, as the renderer drew them before its frame grew: the page grew to the chain's height, more
    // than the tallest image, and is drawn smaller to fit it.
    assert!(height <= 4096, "{width}x{height}: {notes}");
    let drawn = drawn_share(width, height, channels, &data);
    assert!(
        drawn > 0.05,
        "{drawn:.2} of a {width}x{height} image's rows draw something: {notes}"
    );
    // In both themes, both are saved as the page stands, each incomplete.
    let (.., notes, status) = slow_graph_comparison(&[STALLED_ONCE_GROWN], &["--timeout", "10", "--color-mode", "light,dark"]);
    assert_eq!(status.code(), Some(1), "{notes}");
    assert!(
        notes.contains("compared.light.png (incomplete)") && notes.contains("compared.dark.png (incomplete)"),
        "{notes}"
    );
}

/// A package added at the end of a long path of workspace members: the Changes scope shows the whole path, wider than
/// the image, and `--focus changes` frames the added package and its neighbour, so the hugging card shows it.
#[test]
fn focus_changes_frames_a_change_at_the_end_of_a_wide_scope() {
    let Some(browser) = prerequisites("snapshot of focused changes") else {
        return;
    };
    let (repo, _, _) = repository();
    let output = tempfile::tempdir().unwrap();
    added_at_the_end_of_a_path(repo.path(), output.path());
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let png = file("focused.png");
    succeeded(&cli(
        repo.path(),
        &browser,
        &[
            "compare",
            "--before-extraction",
            &file("before.json"),
            "--after-extraction",
            &file("after.json"),
            "-p",
            "deps",
            "--focus",
            "changes",
            "--png",
            &png,
        ],
    ));
    // The added card is filled and outlined green; the summary bar below the graph counts it in green too, so only the
    // graph's rows are read.
    let (width, height, channels, bytes) = pixels(&fs::read(&png).unwrap());
    // The focus frames part of the path on purpose: what it leaves at the edges doesn't widen the image.
    assert_eq!(width, 1280);
    let green = (0..height * 3 / 5)
        .flat_map(|y| (0..width).map(move |x| (y * width + x) as usize * channels))
        .filter(|&at| {
            let [red, green, blue] = [bytes[at], bytes[at + 1], bytes[at + 2]].map(i32::from);
            green > red + 24 && green > blue + 12
        })
        .count();
    assert!(green > 500, "the added package is not in the image ({green} green pixels)");
}

/// `--focus all` draws everything, not the Changes scope: a canvas renderer (`scope.layout` `subset`) lays out only what
/// the scope shows, so a comparison that adds one service among twenty unchanged ones draws one card by default and all
/// twenty-one with `--focus all`.
#[test]
fn focus_all_draws_what_the_changes_scope_hides() {
    let Some(browser) = prerequisites("snapshot of everything") else {
        return;
    };
    let (repo, _, _) = repository();
    let output = tempfile::tempdir().unwrap();
    fs::write(
        definition_file(repo.path().join(".projections/services/projection.json")),
        serde_json::to_vec(&json!({"id": "services", "renderer": "graph",
            "extractor": {"command": ["node", "-e", "process.stdout.write('{}')"]}}))
        .unwrap(),
    )
    .unwrap();
    for (name, added) in [("before.json", false), ("after.json", true)] {
        let mut entities: Vec<_> = (0..20)
            .map(|index| json!({"id": format!("svc-{index:02}"), "kind": "service", "label": format!("svc-{index:02}")}))
            .collect();
        if added {
            entities.push(json!({"id": "added", "kind": "service", "label": "added"}));
        }
        let extraction = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": entities, "relationships": []});
        fs::write(output.path().join(name), serde_json::to_vec(&extraction).unwrap()).unwrap();
    }
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let draw = |name: &str, extra: &[&str]| {
        let (before, after, png) = (file("before.json"), file("after.json"), file(name));
        let args = [
            &[
                "compare",
                "--before-extraction",
                &before,
                "--after-extraction",
                &after,
                "-p",
                "services",
            ][..],
            extra,
            &["--png", &png],
        ];
        succeeded(&cli(repo.path(), &browser, &args.concat()));
        fs::read(&png).unwrap()
    };
    let scoped = dimensions(&draw("scoped.png", &[])).1;
    let everything = dimensions(&draw("everything.png", &["--focus", "all"])).1;
    // One row of cards, then five.
    assert!(
        everything > scoped * 2,
        "--focus all drew {everything} px tall, the Changes scope {scoped} px"
    );
}

/// The default frame is one rounded card, transparent outside its corners; a matte fills them, and `--frame none`
/// draws the renderer's content alone, edge to edge.
#[test]
fn the_card_frame_is_transparent_outside_its_corners_unless_matted() {
    let Some(browser) = prerequisites("snapshot frames") else {
        return;
    };
    let (repo, _, head) = repository();
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let draw = |name: &str, extra: &[&str]| {
        let args = [
            &["show", &head, "-p", "files", "--width", "400", "--height", "300"][..],
            extra,
            &["--png", &file(name)],
        ];
        succeeded(&cli(repo.path(), &browser, &args.concat()));
        let (width, _, channels, bytes) = pixels(&fs::read(file(name)).unwrap());
        move |x: u32, y: u32| bytes[(y * width + x) as usize * channels..][..channels].to_vec()
    };
    let card = draw("card.png", &[]);
    assert_eq!(card(0, 0)[3], 0, "the corner is transparent");
    assert_eq!(card(200, 0)[3], 0, "a pixel of room surrounds the card");
    assert_eq!(card(200, 1)[3], 255, "the card's edge is opaque");
    assert_eq!(card(200, 150)[3], 255);
    let matted = draw("matted.png", &["--color-mode", "dark", "--matte", "#0D1117"]);
    assert_eq!(matted(0, 0)[..3], [13, 17, 23]);
    assert!(matted(0, 0).get(3).is_none_or(|alpha| *alpha == 255));
    let bare = draw("bare.png", &["--frame", "none"]);
    assert!(bare(0, 0).get(3).is_none_or(|alpha| *alpha == 255), "--frame none fills the image");
}

/// A definition's custom renderer is served from its definition revision, under
/// the same trust rule as `inspect`: every custom renderer needs --trust, the
/// default branch's included.
#[test]
fn custom_renderers_run_from_their_revision_and_others_need_trust() {
    let Some(browser) = prerequisites("snapshot custom renderers") else {
        return;
    };
    let (repo, _, _) = repository();
    let path = repo.path();
    // The built-in file-packing renderer as a custom bundle, drawing in another color.
    let bundle = |color: &str| {
        let html = fs::read_to_string(assets().join("renderers/file-packing/index.html")).unwrap();
        fs::create_dir_all(path.join("ui")).unwrap();
        fs::write(
            path.join("ui/index.html"),
            html.replacen(
                "</head>",
                &format!("<style>* {{ color: {color} !important; fill: {color} !important; }}</style></head>"),
                1,
            ),
        )
        .unwrap();
        fs::copy(assets().join("renderers/file-packing/renderer.json"), path.join("ui/renderer.json")).unwrap();
    };
    bundle("#d00000");
    fs::write(
        definition_file(path.join(".projections/files/projection.json")),
        serde_json::to_vec(&json!({"id": "files", "extractor": "repository-map", "renderer": {"bundle": "ui"}})).unwrap(),
    )
    .unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "custom renderer"]);
    let custom = git(path, &["rev-parse", "HEAD"]);
    git(path, &["update-ref", "refs/remotes/origin/main", &custom]);
    git(path, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    // A pull request's head whose renderer differs from the default branch's.
    git(path, &["checkout", "--quiet", "-b", "side"]);
    bundle("#0000d0");
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "changed renderer"]);
    let side = git(path, &["rev-parse", "HEAD"]);
    git(path, &["checkout", "--quiet", &custom]);
    // The same files without the custom renderer, for reference.
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let size = ["--width", "400", "--height", "300"];
    let run = |name: &str, extra: &[&str]| {
        let result = cli(path, &browser, &[extra, &size[..], &["--png", &file(name)]].concat());
        succeeded(&result);
        (fs::read(file(name)).unwrap(), String::from_utf8_lossy(&result.stderr).into_owned())
    };
    // The default branch's own renderer is repository code too.
    let (_, notes) = run("merged-withheld.png", &["show", &custom, "-p", "files"]);
    assert!(notes.contains("needs --trust"), "{notes}");
    let (own, notes) = run("custom.png", &["show", &custom, "-p", "files", "--trust"]);
    assert!(!notes.contains("note:"), "{notes}");
    let (withheld, notes) = run("withheld.png", &["show", &side, "-p", "files"]);
    assert!(notes.contains("needs --trust"), "{notes}");
    let (trusted, notes) = run("trusted.png", &["show", &side, "-p", "files", "--trust"]);
    assert!(!notes.contains("note:"), "{notes}");
    assert_ne!(own, withheld, "the custom renderer did not run");
    assert_ne!(trusted, withheld, "the trusted renderer did not run");
    assert_ne!(trusted, own);
    // Checked out, the pull request's head is HEAD and the working tree; its renderer still needs trust.
    git(path, &["checkout", "--quiet", &side]);
    let (_, notes) = run("checked-out.png", &["show", "-p", "files"]);
    assert!(notes.contains("needs --trust"), "{notes}");
    // A saved document draws with the custom renderer only with --trust.
    let saved = output.path().join("saved.json");
    let extraction = cli(path, &browser, &["show", "-p", "files", "--json"]);
    succeeded(&extraction);
    fs::write(&saved, &extraction.stdout).unwrap();
    let saved = saved.to_string_lossy().into_owned();
    let (saved_withheld, notes) = run("saved.png", &["show", "--from", &saved]);
    assert!(notes.contains("needs --trust"), "{notes}");
    let (saved_trusted, notes) = run("saved-trusted.png", &["show", "--from", &saved, "--trust"]);
    assert!(!notes.contains("note:"), "{notes}");
    assert_ne!(
        saved_trusted, saved_withheld,
        "the trusted renderer did not draw the saved document"
    );
}

/// The data an exported page holds, as the CLI wrote it.
fn export_data(page: &Path) -> serde_json::Value {
    let html = fs::read_to_string(page).unwrap();
    let data = html
        .split(r#"<script type="application/json" id="projections-export">"#)
        .nth(1)
        .and_then(|rest| rest.split("</script>").next())
        .expect("the page holds its data");
    serde_json::from_str(data).unwrap()
}

/// The custom renderer an exported page holds (its document, inflated), and the built-in renderers it offers.
fn exported(page: &Path) -> (Option<String>, Vec<String>) {
    use std::io::Read;
    let data = export_data(page);
    let custom = data["custom"].as_str().map(|packed| {
        let mut text = String::new();
        flate2::read::GzDecoder::new(&browser::base64_decode(packed).unwrap()[..])
            .read_to_string(&mut text)
            .unwrap();
        text
    });
    let names = data["renderers"]["catalog"]["renderers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|manifest| manifest["name"].as_str().unwrap().to_owned())
        .collect();
    (custom, names)
}

/// `--html` holds a custom renderer under the same trust rule as `--png`: without --trust it is left out, with a note,
/// for the built-in renderer of its schema, the default branch's included, and held with it; and
/// `--definition-revision` picks the renderer of the definition that applied. Writing a page runs no browser.
#[test]
fn html_pages_hold_custom_renderers_under_the_trust_rule() {
    if !assets().join("renderers/index.json").is_file() {
        assert!(std::env::var_os("CI").is_none(), "build the Inspector client first (npm run build)");
        eprintln!("skipping html pages: the Inspector client is not built (npm run build -w @githubnext/projections-inspector)");
        return;
    }
    let (repo, _, _) = repository();
    let path = repo.path();
    // The built-in file-packing renderer as a custom bundle, marked with its version.
    let bundle = |version: &str| {
        let html = fs::read_to_string(assets().join("renderers/file-packing/index.html")).unwrap();
        fs::create_dir_all(path.join("ui")).unwrap();
        let marked = html.replacen("</head>", &format!("<meta name=\"test-renderer\" content=\"{version}\"></head>"), 1);
        fs::write(path.join("ui/index.html"), marked).unwrap();
        fs::copy(assets().join("renderers/file-packing/renderer.json"), path.join("ui/renderer.json")).unwrap();
    };
    bundle("merged");
    fs::write(
        definition_file(path.join(".projections/files/projection.json")),
        serde_json::to_vec(&json!({"id": "files", "extractor": "repository-map", "renderer": {"bundle": "ui"}})).unwrap(),
    )
    .unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "custom renderer"]);
    let merged = git(path, &["rev-parse", "HEAD"]);
    git(path, &["update-ref", "refs/remotes/origin/main", &merged]);
    git(path, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    git(path, &["checkout", "--quiet", "-b", "side"]);
    bundle("changed");
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "changed renderer"]);
    let changed = git(path, &["rev-parse", "HEAD"]);
    git(path, &["checkout", "--quiet", &merged]);
    let output = tempfile::tempdir().unwrap();
    let export = |name: &str, args: &[&str]| {
        let page = output.path().join(name);
        let result = cli(
            path,
            Path::new("no-browser"),
            &[args, &["--html", &page.to_string_lossy()]].concat(),
        );
        succeeded(&result);
        let stderr = String::from_utf8_lossy(&result.stderr).into_owned();
        assert!(stderr.contains(&format!("Wrote {} (", page.display())), "{stderr}");
        (exported(&page), stderr)
    };
    let marked = |custom: &Option<String>, version: &str| {
        custom
            .as_deref()
            .is_some_and(|html| html.contains(&format!("content=\"{version}\"")))
    };
    let ((custom, _), notes) = export("merged.html", &["show", &merged, "-p", "files"]);
    assert!(notes.contains("needs --trust"), "{notes}");
    assert!(custom.is_none(), "the default branch's renderer needs --trust too");
    let ((custom, _), notes) = export("merged-trusted.html", &["show", &merged, "-p", "files", "--trust"]);
    assert!(!notes.contains("note:"), "{notes}");
    assert!(marked(&custom, "merged"));
    let ((custom, builtins), notes) = export("withheld.html", &["show", &changed, "-p", "files"]);
    assert!(notes.contains("needs --trust"), "{notes}");
    assert!(custom.is_none(), "a changed renderer is left out without --trust");
    assert_eq!(builtins, ["graph"], "the built-in renderer for its schema (graph/v0) draws instead");
    let ((custom, builtins), notes) = export("trusted.html", &["show", &changed, "-p", "files", "--trust"]);
    assert!(!notes.contains("note:"), "{notes}");
    assert!(marked(&custom, "changed"));
    // A custom renderer may present any built-in one, so the page holds them all.
    assert!(builtins.len() > 1, "{builtins:?}");
    let ((custom, _), _) = export(
        "definition.html",
        &["show", &merged, "-p", "files", "--definition-revision", &changed, "--trust"],
    );
    assert!(marked(&custom, "changed"), "the renderer of the definition that applied");
}

/// `--pr-artifact` writes a page that draws in the reader's browser and holds no picture of its own: it opens on its
/// loading indicator, for a projection with a custom renderer too, with --trust or without, and it runs no browser to
/// make it.
#[test]
fn a_pr_artifact_of_a_custom_renderer_opens_on_its_loading_indicator_without_a_browser() {
    if prerequisites("pull request artifact of a custom renderer").is_none() {
        return;
    }
    let (repo, _, _) = repository();
    let path = repo.path();
    fs::create_dir_all(path.join("ui")).unwrap();
    fs::copy(assets().join("renderers/file-packing/index.html"), path.join("ui/index.html")).unwrap();
    fs::copy(assets().join("renderers/file-packing/renderer.json"), path.join("ui/renderer.json")).unwrap();
    fs::write(
        definition_file(path.join(".projections/files/projection.json")),
        serde_json::to_vec(&json!({"id": "files", "extractor": "repository-map", "renderer": {"sources": ["ui"], "bundle": "ui"}}))
            .unwrap(),
    )
    .unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "custom renderer"]);
    fs::write(path.join("src/added.ts"), "export {}\n").unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "a file"]);
    let output = tempfile::tempdir().unwrap();
    let browser = output.path().join("no-browser");
    for (name, trust) in [("untrusted.html", &[][..]), ("trusted.html", &["--trust"][..])] {
        let page = output.path().join(name);
        let result = cli(
            path,
            &browser,
            &[
                &["compare", "HEAD~1..HEAD", "-p", "files", "--pr-artifact", &page.to_string_lossy()],
                trust,
            ]
            .concat(),
        );
        succeeded(&result);
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(!stderr.contains("warning"), "{stderr}");
        let html = fs::read_to_string(&page).unwrap();
        assert_eq!(html.matches("data:image/png;base64,").count(), 0, "{name} holds no still");
        assert!(html.contains("Loading projection…"), "{name} opens on its loading indicator");
    }
}

/// A saved document's custom renderer draws where the document's commit (or its definition there) is missing, as when
/// a trial's documents are replayed: from the working tree's definition, from a projections folder beside the
/// documents, or from one --projections names. It never waits out the renderer frame's timeout.
#[test]
fn a_saved_document_draws_its_custom_renderer_without_its_revision() {
    let Some(browser) = prerequisites("saved document custom renderer") else {
        return;
    };
    let (repo, _, _) = repository();
    let path = repo.path();
    let html = fs::read_to_string(assets().join("renderers/file-packing/index.html")).unwrap();
    let html = html.replacen(
        "</head>",
        "<style>* { color: #d00000 !important; fill: #d00000 !important; }</style></head>",
        1,
    );
    let bundle = |directory: &Path| {
        fs::create_dir_all(directory).unwrap();
        fs::write(directory.join("index.html"), &html).unwrap();
        fs::copy(
            assets().join("renderers/file-packing/renderer.json"),
            directory.join("renderer.json"),
        )
        .unwrap();
    };
    bundle(&path.join(".projections/files/ui"));
    let definition = json!({"id": "files", "extractor": "repository-map", "renderer": {"bundle": ".projections/files/ui"}});
    fs::write(
        definition_file(path.join(".projections/files/projection.json")),
        serde_json::to_vec(&definition).unwrap(),
    )
    .unwrap();
    git(path, &["add", "--all"]);
    git(path, &["commit", "--quiet", "-m", "custom renderer"]);
    let output = tempfile::tempdir().unwrap();
    let saved = output.path().join("saved.json");
    let extraction = cli(path, &browser, &["show", "-p", "files", "--json"]);
    succeeded(&extraction);
    fs::write(&saved, &extraction.stdout).unwrap();
    let saved = saved.to_string_lossy().into_owned();
    let size = ["--width", "400", "--height", "300", "--timeout", "30"];
    let draw = |directory: &Path, name: &str, extra: &[&str]| {
        let file = output.path().join(name).to_string_lossy().into_owned();
        let result = cli(
            directory,
            &browser,
            &[&["show", "--from", &saved][..], extra, &size[..], &["--png", &file]].concat(),
        );
        (result, fs::read(&file).ok())
    };
    let (result, own) = draw(path, "own.png", &["--trust"]);
    succeeded(&result);
    let own = own.unwrap();

    // Another repository without that commit, whose working tree has the projections (the trial's replay).
    let replay = tempfile::tempdir().unwrap();
    git(replay.path(), &["init", "--quiet", "--template="]);
    git(replay.path(), &["commit", "--quiet", "--allow-empty", "-m", "start"]);
    bundle(&replay.path().join(".projections/files/ui"));
    fs::write(
        definition_file(replay.path().join(".projections/files/projection.json")),
        serde_json::to_vec(&definition).unwrap(),
    )
    .unwrap();
    let (result, replayed) = draw(replay.path(), "replayed.png", &["--trust"]);
    succeeded(&result);
    assert!(
        !String::from_utf8_lossy(&result.stderr).contains("note:"),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    if let Err(difference) = same_image(&own, &replayed.unwrap()) {
        panic!("the replay didn't draw with the custom renderer: {difference}");
    }

    // No repository at all: the bundle in a projections folder, named or beside the documents.
    let run = tempfile::tempdir().unwrap();
    bundle(&run.path().join("projections/files/ui"));
    let (result, named) = draw(
        run.path(),
        "named.png",
        &["--projections", &run.path().join("projections").to_string_lossy()],
    );
    succeeded(&result);
    if let Err(difference) = same_image(&own, &named.unwrap()) {
        panic!("--projections didn't draw with the custom renderer: {difference}");
    }
    fs::create_dir_all(run.path().join("documents")).unwrap();
    fs::copy(&saved, run.path().join("documents/files.json")).unwrap();
    let beside = run.path().join("documents/files.json").to_string_lossy().into_owned();
    let file = output.path().join("beside.png").to_string_lossy().into_owned();
    let result = cli(
        run.path(),
        &browser,
        &[&["show", "--from", &beside][..], &size[..], &["--png", &file]].concat(),
    );
    succeeded(&result);
    if let Err(difference) = same_image(&own, &fs::read(&file).unwrap()) {
        panic!("the projections folder beside the documents didn't draw: {difference}");
    }

    // Nowhere to be found: with --trust it says so at once; without, the built-in renderer draws and says why.
    let empty = tempfile::tempdir().unwrap();
    let started = std::time::Instant::now();
    let (result, _) = draw(empty.path(), "missing.png", &["--trust"]);
    assert!(!result.status.success());
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(error.contains("--projections DIR"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(10), "it waited for the renderer frame");
    let (result, _) = draw(empty.path(), "withheld.png", &[]);
    succeeded(&result);
    assert!(String::from_utf8_lossy(&result.stderr).contains("built-in renderer"));
}

/// The WebSocket transport Windows uses also works on Unix, and both give the same image.
#[tokio::test(flavor = "multi_thread")]
async fn the_port_and_pipe_transports_render_the_same_image() {
    let Some(browser) = prerequisites("snapshot transports") else {
        return;
    };
    let (repo, base, head) = repository();
    let runner = crate::support::runner(repo.path().to_owned(), false).with_executable(env!("CARGO_BIN_EXE_projections"));
    let document = runner.compare_with("files", &base, &head, DefinitionSource::Base).unwrap().document;
    let request = |transport| snapshot::Request {
        document: document.clone(),
        repo: repo.path().to_owned(),
        trust: false,
        definition: DefinitionSource::Base,
        definition_revision: None,
        renderer_bundle: None,
        custom_renderer: snapshot::CustomRenderer::Defined,
        assets: assets(),
        mode: Some(snapshot::Mode::SideBySide),
        progress: None,
        focus: snapshot::Focus::default(),
        theme: snapshot::Theme::Light,
        look: snapshot::Look::Projections,
        fitted: true,
        frame: snapshot::Frame::Card,
        matte: None,
        size: snapshot::Size::exact(400, 300),
        scale: 1.0,
        browser: browser.clone(),
        transport,
        sandbox: browser::Sandbox::On,
        timeout: Duration::from_secs(60),
        cancel: Arc::new(AtomicBool::new(false)),
    };
    let port = snapshot::render(request(Transport::Port)).await.unwrap();
    assert_eq!(dimensions(&port.png), (400, 300));
    if cfg!(unix) {
        let pipe = snapshot::render(request(Transport::Pipe)).await.unwrap();
        if let Err(difference) = same_image(&port.png, &pipe.png) {
            panic!("the transports rendered different images: {difference}");
        }
    }
}

/// Renders that share a browser draw what a fresh browser draws: each page's context leaves nothing to the next.
#[tokio::test(flavor = "multi_thread")]
async fn renders_sharing_a_browser_match_a_fresh_one() {
    let Some(browser) = prerequisites("shared browser") else {
        return;
    };
    let (repo, base, head) = repository();
    let runner = crate::support::runner(repo.path().to_owned(), false).with_executable(env!("CARGO_BIN_EXE_projections"));
    let document = runner.compare_with("files", &base, &head, DefinitionSource::Base).unwrap().document;
    let request = |theme| snapshot::Request {
        document: document.clone(),
        repo: repo.path().to_owned(),
        trust: false,
        definition: DefinitionSource::Base,
        definition_revision: None,
        renderer_bundle: None,
        custom_renderer: snapshot::CustomRenderer::Defined,
        assets: assets(),
        mode: Some(snapshot::Mode::SideBySide),
        progress: None,
        focus: snapshot::Focus::default(),
        theme,
        look: snapshot::Look::Projections,
        fitted: true,
        frame: snapshot::Frame::Card,
        matte: None,
        size: snapshot::Size::exact(400, 300),
        scale: 1.0,
        browser: browser.clone(),
        transport: Transport::default(),
        sandbox: browser::Sandbox::On,
        timeout: Duration::from_secs(60),
        cancel: Arc::new(AtomicBool::new(false)),
    };
    let fresh = snapshot::render(request(snapshot::Theme::Light)).await.unwrap();
    let browsers = browser::Pool::new();
    let first = snapshot::render_with(request(snapshot::Theme::Light), &browsers).await.unwrap();
    let dark = snapshot::render_with(request(snapshot::Theme::Dark), &browsers).await.unwrap();
    let again = snapshot::render_with(request(snapshot::Theme::Light), &browsers).await.unwrap();
    tokio::task::spawn_blocking(move || browsers.close()).await.unwrap();
    for (name, png) in [("first", &first.png), ("again", &again.png)] {
        if let Err(difference) = same_image(&fresh.png, png) {
            panic!("the {name} shared render differs from a fresh browser's: {difference}");
        }
    }
    assert!(same_image(&first.png, &dark.png).is_err(), "the dark render drew the light theme");
}

#[test]
fn arguments_are_checked_before_any_work() {
    let repo = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        let output = crate::support::projections().args(args).current_dir(repo.path()).output().unwrap();
        assert!(!output.status.success());
        String::from_utf8_lossy(&output.stderr).into_owned()
    };
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--progress", "2"]).contains("between 0 and 1"));
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--width", "10"]).contains("--width"));
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--max-height", "5000"]).contains("--max-height"));
    // An axis is sized exactly or capped, never both.
    for axis in ["width", "height"] {
        let both = run(&[
            "show",
            "-p",
            "files",
            "--png",
            "x.png",
            &format!("--{axis}"),
            "600",
            &format!("--max-{axis}"),
            "800",
        ]);
        assert!(
            both.contains(&format!("--{axis} sets the image's {axis} and --max-{axis} caps it")),
            "{both}"
        );
    }
    assert!(run(&["show", "HEAD", "-p", "files", "--mode", "diff", "--png", "x.png"]).contains("apply to comparisons"));
    assert!(
        run(&["show", "HEAD", "-p", "files", "--focus", "changes", "--png", "x.png"]).contains("--focus changes applies to comparisons")
    );
    assert!(run(&["show", "HEAD", "-p", "files", "--focus", "middle", "--png", "x.png"]).contains("changes, all"));
    assert!(run(&["show", "HEAD", "-p", "files", "--fit"]).contains("--png"));
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--matte", "white"]).contains("#rgb or #rrggbb"));
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--frame", "none", "--matte", "#fff"]).contains("--frame card"));
    assert!(run(&["show", "-p", "files", "--png", "x.png", "--color-mode", "light,light"]).contains("both once each"));
    assert!(
        run(&[
            "compare",
            "HEAD~1..HEAD",
            "-p",
            "files",
            "--frames",
            "x",
            "--color-mode",
            "light,light"
        ])
        .contains("both once each")
    );
    // --theme light|dark is --color-mode's former name: it still works, saying once that it's deprecated.
    let former = run(&["show", "-p", "files", "--png", "x.png", "--theme", "light,light"]);
    assert!(former.contains("both once each"), "{former}");
    assert_eq!(
        former.matches("--theme light, dark or light,dark is deprecated").count(),
        1,
        "{former}"
    );
    assert!(former.contains("use --color-mode"), "{former}");
    assert!(
        run(&["show", "-p", "files", "--png", "x.png", "--theme", "dark", "--color-mode", "light"]).contains("give --color-mode alone")
    );
    assert!(run(&["view", "screenshot", "--out", "x.png", "--theme", "dark", "--color-mode", "light"]).contains("cannot be used with"));
    assert!(
        run(&[
            "show",
            "-p",
            "files",
            "--png",
            "x.png",
            "--browser",
            &repo.path().join("no-browser").to_string_lossy()
        ])
        .contains("--browser")
    );
    let settings = snapshot::validate_settings(snapshot::Size::exact(400, 300), 2.0, None, Duration::from_secs(5));
    assert!(settings.is_ok());
    assert!(
        snapshot::validate_settings(snapshot::Size::exact(4096, 300), 4.0, None, Duration::from_secs(5))
            .unwrap_err()
            .to_string()
            .contains("pixels on a side")
    );
    assert!(!repo.path().join("x.png").exists());
}

#[test]
fn large_extractions_get_longer_to_paint_by_default() {
    let entities = |count: usize| json!({"entities": (0..count).map(|index| json!({"id": index})).collect::<Vec<_>>()});
    let small = json!({"format": "projections.extraction", "extraction": entities(10)});
    assert_eq!(snapshot::paint_timeout(&small), Duration::from_secs(62));
    let large =
        json!({"format": "projections.comparison", "before": {"extraction": entities(250)}, "after": {"extraction": entities(260)}});
    assert_eq!(snapshot::paint_timeout(&large), Duration::from_secs(162));
}

#[test]
fn a_side_keeps_the_definition_revision_that_explained_the_comparison() {
    let side =
        |kind: &str, commit: &str| json!({"format":"projections.extraction","provenance":{"revision":{"kind":kind,"commit":commit}}});
    let base = "a".repeat(40);
    let head = "b".repeat(40);
    let comparison = json!({"format":"projections.comparison","before":side("commit", &base),"after":side("commit", &head)});
    let (after, revision) = snapshot::side(&comparison, true, DefinitionSource::Base).unwrap();
    assert_eq!(after["provenance"]["revision"]["commit"], head.as_str());
    assert_eq!(
        revision.as_deref(),
        Some(base.as_str()),
        "the after side is drawn by the base renderer"
    );
    let (_, revision) = snapshot::side(&comparison, false, DefinitionSource::Head).unwrap();
    assert_eq!(revision.as_deref(), Some(head.as_str()));
    assert!(snapshot::side(&side("commit", &base), true, DefinitionSource::Base).is_err());
}

/// Inspector assets that pass validation, for a browser that exits before it would load them.
fn placeholder_assets() -> tempfile::TempDir {
    let assets = tempfile::tempdir().unwrap();
    fs::create_dir_all(assets.path().join("engine/constants")).unwrap();
    for name in [
        "mount.js",
        "mount.css",
        "engine/worker-entry.js",
        "engine/wasm-transport.js",
        "engine/transport.js",
        "engine/constants/worker.js",
    ] {
        fs::write(assets.path().join(name), "export {};").unwrap();
    }
    fs::write(assets.path().join("engine/engine.wasm"), b"\0asm\x01\0\0\0").unwrap();
    assets
}

/// With `--json`, an image that fails to draw leaves one JSON document on stdout, its `projections.error`, rather
/// than the document and then the error.
#[cfg(unix)]
#[test]
fn a_failed_image_leaves_one_json_document_on_stdout() {
    use std::os::unix::fs::PermissionsExt;
    let (repo, base, head) = repository();
    let directory = tempfile::tempdir().unwrap();
    let fake = directory.path().join("browser");
    fs::write(&fake, "#!/bin/sh\necho 'the browser failed to start' >&2\nexit 1\n").unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
    let assets = placeholder_assets();
    let range = format!("{base}..{head}");
    for command in [["compare", range.as_str(), "-p", "files"], ["show", head.as_str(), "-p", "files"]] {
        let image = directory.path().join(format!("{}.png", command[0]));
        let output = crate::support::projections()
            .arg("-C")
            .arg(repo.path())
            .args(command)
            .args(["--json", "--browser-no-sandbox", "--png"])
            .arg(&image)
            .arg("--browser")
            .arg(&fake)
            .current_dir(repo.path())
            .env("PROJECTIONS_INSPECTOR_ASSETS", assets.path())
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{command:?}: {stderr}");
        let documents = serde_json::Deserializer::from_slice(&output.stdout)
            .into_iter::<serde_json::Value>()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        let formats: Vec<_> = documents.iter().map(|document| document["format"].clone()).collect();
        assert_eq!(formats, [json!("projections.error")], "{command:?}: {stderr}");
        assert!(!image.exists());
    }
}

/// `--browser-no-sandbox` and `PROJECTIONS_BROWSER_NO_SANDBOX=1` each start the browser with `--no-sandbox` and warn
/// once; without either the browser keeps its sandbox, nothing warns and, as root, the failure says how to opt in.
#[cfg(unix)]
#[test]
fn the_browser_sandbox_is_off_only_when_asked() {
    use std::os::unix::fs::PermissionsExt;
    let (repo, _, head) = repository();
    let directory = tempfile::tempdir().unwrap();
    let (fake, switches) = (directory.path().join("browser"), directory.path().join("switches"));
    // Records its switches, then exits as Chrome does when it runs as root with its sandbox.
    fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\necho 'Running as root without --no-sandbox is not supported' >&2\nexit 1\n",
            switches.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
    let assets = placeholder_assets();
    let run = |flag: bool, variable: Option<&str>| {
        let _ = fs::remove_file(&switches);
        let mut command = crate::support::projections();
        command
            .arg("-C")
            .arg(repo.path())
            .args(["show", &head, "-p", "files", "--png"])
            .arg(directory.path().join("image.png"))
            .arg("--browser")
            .arg(&fake)
            .args(flag.then_some("--browser-no-sandbox"))
            .current_dir(repo.path())
            .env("PROJECTIONS_INSPECTOR_ASSETS", assets.path())
            .env_remove(browser::NO_SANDBOX_VARIABLE);
        if let Some(value) = variable {
            command.env(browser::NO_SANDBOX_VARIABLE, value);
        }
        let output = command.output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        assert!(!output.status.success(), "{stderr}");
        let switches = fs::read_to_string(&switches).unwrap_or_else(|_| panic!("the browser was not started: {stderr}"));
        (switches.lines().any(|switch| switch == "--no-sandbox"), stderr)
    };
    for (flag, variable) in [(true, None), (false, Some("1"))] {
        let (no_sandbox, stderr) = run(flag, variable);
        assert!(no_sandbox, "{flag} {variable:?}: {stderr}");
        assert_eq!(stderr.matches(browser::NO_SANDBOX_WARNING).count(), 1, "{stderr}");
        assert!(!stderr.contains(browser::NO_SANDBOX_OPT_IN), "{stderr}");
    }
    for variable in [None, Some("0")] {
        let (no_sandbox, stderr) = run(false, variable);
        assert!(!no_sandbox, "{variable:?}: {stderr}");
        assert!(!stderr.contains(browser::NO_SANDBOX_WARNING), "{stderr}");
        if browser::as_root() {
            assert!(stderr.contains(browser::NO_SANDBOX_OPT_IN), "{stderr}");
        }
    }
}

/// A command printing the `deps.extraction.json` of the revision its request names.
const READ_REVISION_EXTRACTION: &str = "const fs = require('fs'), path = require('path'); const request = JSON.parse(fs.readFileSync(0, 'utf8')); process.stdout.write(fs.readFileSync(path.join(request.repository.root, 'deps.extraction.json')))";

/// A repository whose `deps` projection is a dependency graph (`dependencies`) at two commits: a bundler migration that
/// removes and adds about 150 transitive packages, from the graph renderer's own fixtures.
fn dependency_repository() -> (tempfile::TempDir, String, String) {
    let root = tempfile::tempdir().unwrap();
    let path = root.path();
    git(path, &["init", "--quiet", "--template="]);
    fs::create_dir_all(path.join(".projections")).unwrap();
    fs::write(
        definition_file(path.join(".projections/deps/projection.json")),
        serde_json::to_vec(&json!({"id": "deps", "renderer": "dependencies",
            // The extraction is data each revision has, not the extractor's own code, so it isn't in `sources`.
            "extractor": {"command": ["node", "-e", READ_REVISION_EXTRACTION]}}))
        .unwrap(),
    )
    .unwrap();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../renderers/graph/fixtures");
    let commit = |fixture: &str| {
        fs::copy(fixtures.join(fixture), path.join("deps.extraction.json")).unwrap();
        git(path, &["add", "--all"]);
        git(path, &["commit", "--quiet", "-m", fixture]);
        git(path, &["rev-parse", "HEAD"])
    };
    let base = commit("npm-bundler-webpack.json");
    let head = commit("npm-bundler-rspack.json");
    (root, base, head)
}

/// What a lockfile change's dependency graph draws is what adopt judges it by: the graph folds the transitive packages
/// that leave or arrive into the cards of the direct dependencies they come with, and says it draws far fewer changes
/// than the comparison holds, so a change too large by its changed items is bookmarked.
#[test]
fn a_dependency_graph_is_judged_by_the_changes_it_draws() {
    use projections_cli::onboard::{bookmarks, drawing::Drawing, legibility};
    let Some(_browser) = prerequisites("drawn size of a dependency graph") else {
        return;
    };
    let (repo, base, head) = dependency_repository();
    // Its extractor is a command, which runs repository code.
    let comparison = crate::support::runner(repo.path().to_owned(), true)
        .with_executable(env!("CARGO_BIN_EXE_projections"))
        .compare("deps", &base, &head)
        .unwrap();
    let changed = comparison["comparison"]["changes"].as_array().unwrap().len() as u64;
    assert!(changed > legibility::MAX_READABLE_CHANGES, "the fixture changes {changed} items");
    let drawing = Drawing::with(
        repo.path(),
        false,
        assets(),
        browser::Pool::single_use(),
        Arc::new(AtomicBool::new(false)),
    );
    let measure = drawing.measure("deps", &comparison);
    let legibility::Measure::Drawn(drawn) = measure else {
        panic!("the dependency graph says what it draws: {measure:?}, {:?}", drawing.notes());
    };
    assert!(drawn.changes > 0 && drawn.changes <= drawn.items, "{drawn:?}");
    assert!(
        drawn.changes <= legibility::MAX_READABLE_CHANGES,
        "{drawn:?} of {changed} changed items"
    );

    // Adopt bookmarks it, where judged by its changed items it was skipped.
    let change = projections_cli::sweep::Change {
        before: base.clone(),
        after: head.clone(),
        title: "Move to Rspack".to_owned(),
        number: None,
        kind: "merge",
        date: String::new(),
        author: None,
        bot: false,
    };
    let cell = json!({"projection": "deps", "before": base, "after": head, "status": "changed", "changes": changed,
        "steps": comparison["comparison"]["steps"].as_array().map_or(0, Vec::len), "items": 0});
    let changes = [change];
    let cells = [cell];
    let unmeasured = bookmarks::highlights("deps", &changes, &cells, 1, &mut bookmarks::unmeasured);
    assert!(unmeasured.found.is_empty());
    let measured = bookmarks::highlights("deps", &changes, &cells, 1, &mut |_| measure);
    assert_eq!(measured.found.len(), 1);
    assert_eq!(measured.found[0].drawn, Some(drawn));
}

/// Merges `branch`, holding `schema` as `prisma/schema.prisma`, as pull request `number`.
fn merge_schema(root: &Path, branch: &str, number: u32, title: &str, schema: &str) {
    git(root, &["checkout", "--quiet", "-b", branch]);
    fs::write(root.join("prisma/schema.prisma"), schema).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", title]);
    git(root, &["checkout", "--quiet", "-"]);
    let subject = format!("Merge pull request #{number} from acme/{branch}");
    git(root, &["merge", "--quiet", "--no-ff", branch, "-m", &subject, "-m", title]);
}

/// A Prisma schema of `tables`, each with `columns`.
fn prisma_schema(tables: &[String], columns: &str) -> String {
    tables.iter().map(|table| format!("model {table} {{\n{columns}}}\n")).collect()
}

/// Adopt judges a change by what its picture draws: a generated schema's 250 added tables are drawn folded into one
/// card, so the change is bookmarked though it changes over 200 items, while a column added to every table draws each
/// table changed, so that change is passed over.
#[test]
fn adopt_judges_a_schema_change_by_what_its_picture_draws() {
    let Some(browser) = prerequisites("adopt judging a schema by its drawn size") else {
        return;
    };
    let repo = tempfile::tempdir().unwrap();
    let root = repo.path();
    git(root, &["init", "--template=", "--quiet"]);
    fs::create_dir_all(root.join("prisma")).unwrap();
    let id = "  id Int @id\n";
    let stamped = "  id Int @id\n  stamp Int\n";
    let named = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
    fs::write(root.join("prisma/schema.prisma"), prisma_schema(&named(&["User"]), id)).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "Start"]);
    let posts = named(&["User", "Post"]);
    merge_schema(root, "posts", 7, "Add posts", &prisma_schema(&posts, id));
    let generated: Vec<String> = posts.iter().cloned().chain((0..250).map(|index| format!("Table{index}"))).collect();
    merge_schema(root, "generated", 8, "Generate tables", &prisma_schema(&generated, id));
    merge_schema(root, "stamped", 9, "Stamp every table", &prisma_schema(&generated, stamped));

    let output = cli(root, &browser, &["adopt", "prisma-schema", "--bookmarks", "3", "--json"]);
    succeeded(&output);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let adopted: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let bookmarked = adopted["bookmarked"].as_array().unwrap();
    let ids: Vec<&str> = bookmarked.iter().filter_map(|bookmark| bookmark["id"].as_str()).collect();
    assert_eq!(ids, ["prisma-schema-pr-8", "prisma-schema-pr-7"], "{adopted}");
    assert!(bookmarked[0]["drawn"]["changes"].as_u64().unwrap() <= 200, "{adopted}");
    let skipped = &adopted["skipped"][0];
    assert_eq!(
        (skipped["change"]["number"].as_u64(), skipped["reason"].as_str()),
        (Some(9), Some("changes")),
        "{adopted}"
    );
    assert!(skipped["drawn"]["changes"].as_u64().unwrap() > 200, "{adopted}");
    assert!(stderr.contains("skipped #9 for prisma-schema: its picture draws "), "{stderr}");
}

/// A definition file's path, its projection's folder created.
fn definition_file(path: std::path::PathBuf) -> std::path::PathBuf {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    path
}

/// `--pr-artifact` is refused before anything is extracted or written: beside `--all`, which writes no page, and at a
/// path another output (the image or `--html`) also writes, or that already exists. Its own options need it.
#[test]
fn a_pr_artifact_path_is_checked_before_anything_is_written() {
    let (repo, base, head) = repository();
    let range = format!("{base}..{head}");
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let refused = |args: &[&str], words: &str| {
        let result = cli(repo.path(), Path::new("no-browser"), args);
        assert!(!result.status.success(), "{args:?}");
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(stderr.contains(words), "{args:?}: {stderr}");
    };
    refused(&["show", &head, "--all", "--pr-artifact", &file("all.html")], "cannot be used with");
    refused(
        &["compare", &range, "--all", "--pr-artifact", &file("all.html")],
        "cannot be used with",
    );
    // The page's options need the page.
    for command in [["show", head.as_str(), "-p", "files"], ["compare", range.as_str(), "-p", "files"]] {
        refused(&[&command[..], &["--no-pr-artifact-art"]].concat(), "--pr-artifact <FILE>");
    }
    let page = file("page.html");
    refused(
        &["show", &head, "-p", "files", "--png", &page, "--pr-artifact", &page],
        "--pr-artifact and the image need different paths",
    );
    refused(
        &["show", &head, "-p", "files", "--html", &page, "--pr-artifact", &page],
        "--html and --pr-artifact need different paths",
    );
    assert!(fs::read_dir(output.path()).unwrap().next().is_none(), "nothing was written");
    fs::write(&page, "kept").unwrap();
    refused(
        &["show", &head, "-p", "files", "--pr-artifact", &page],
        "--pr-artifact never overwrites files",
    );
    // The stills' browser options apply to it alone.
    refused(
        &[
            "show",
            &head,
            "-p",
            "files",
            "--pr-artifact",
            &page,
            "--timeout",
            "5",
            "--browser-no-sandbox",
            "--no-pr-artifact-art",
        ],
        "--pr-artifact never overwrites files",
    );
    assert_eq!(fs::read_to_string(&page).unwrap(), "kept");
}

/// `--theme` takes a theme for the `--html` page, as `view --theme` does: a built-in theme's name or a seed, checked and
/// trimmed, which the page holds; a `--pr-artifact` page written beside it is drawn in `github`. A theme beside an image
/// or without the page, `--theme light|dark` (`--color-mode`'s former name) beside a theme or without an image, and a
/// theme the page would refuse are refused before anything is written. Writing a page runs no browser.
#[test]
fn a_theme_colors_the_html_page_alone() {
    if !assets().join("renderers/index.json").is_file() {
        assert!(std::env::var_os("CI").is_none(), "build the Inspector client first (npm run build)");
        eprintln!("skipping theme seeds: the Inspector client is not built (npm run build -w @githubnext/projections-inspector)");
        return;
    }
    let (repo, base, head) = repository();
    let range = format!("{base}..{head}");
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let run = |args: &[&str]| {
        cli(
            repo.path(),
            Path::new("no-browser"),
            &[&["compare", range.as_str(), "-p", "files"][..], args].concat(),
        )
    };
    let refused = |args: &[&str], words: &str| {
        let result = run(args);
        assert!(!result.status.success(), "{args:?}");
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(stderr.contains(words), "{args:?}: {stderr}");
    };
    let page = file("page.html");
    refused(
        &["--html", &page, "--png", &file("page.png"), "--theme", "claude"],
        "write the image in another run",
    );
    refused(
        &["--pr-artifact", &page, "--theme", "claude"],
        "the --pr-artifact page is drawn in GitHub's theme",
    );
    refused(&["--theme", "claude"], "needs --html FILE");
    refused(&["--html", &page, "--theme", "dark"], "needs --png, --apng or --frames");
    refused(
        &["--html", &page, "--png", &file("page.png"), "--theme", "claude", "--theme", "dark"],
        "--theme takes one theme",
    );
    refused(
        &["--png", &file("page.png"), "--theme", "dark", "--color-mode", "light"],
        "give --color-mode alone",
    );
    refused(&["--html", &page, "--theme", "sepia"], "neither a built-in theme");
    refused(
        &["--html", &page, "--theme", r#"{"dark": {"background": "var(--surface)"}}"#],
        "theme.dark.background isn't a color",
    );
    assert!(fs::read_dir(output.path()).unwrap().next().is_none(), "nothing was written");

    let artifact = file("page.artifact.html");
    succeeded(&run(&[
        "--html",
        &page,
        "--pr-artifact",
        &artifact,
        "--theme",
        r##"{"dark": {"background": " #1f1e1c ", "sans": "Inter, sans-serif"}}"##,
    ]));
    assert_eq!(
        export_data(Path::new(&page))["theme"],
        json!({"seed": {"dark": {"background": "#1f1e1c", "sans": "Inter, sans-serif"}}})
    );
    assert_eq!(export_data(Path::new(&artifact))["theme"], json!({"name": "github"}));
    // A built-in theme by its name, which the page resolves, and a page without one holds none.
    let named = file("named.html");
    succeeded(&run(&["--html", &named, "--theme", "t3code"]));
    assert_eq!(export_data(Path::new(&named))["theme"], json!({"name": "t3code"}));
    let plain = file("plain.html");
    succeeded(&run(&["--html", &plain]));
    assert!(export_data(Path::new(&plain)).get("theme").is_none());
    // A seed file's path is the -C directory's, wherever the command runs.
    fs::write(repo.path().join("site.json"), r##"{"light": {"background": "#eef6ff"}}"##).unwrap();
    let elsewhere = file("elsewhere.html");
    let from_elsewhere = crate::support::projections()
        .arg("-C")
        .arg(repo.path())
        .args([
            "compare",
            range.as_str(),
            "-p",
            "files",
            "--html",
            &elsewhere,
            "--theme",
            "site.json",
        ])
        .current_dir(output.path())
        .env("PROJECTIONS_INSPECTOR_ASSETS", assets())
        .output()
        .unwrap();
    succeeded(&from_elsewhere);
    assert_eq!(
        export_data(Path::new(&elsewhere))["theme"],
        json!({"seed": {"light": {"background": "#eef6ff"}}})
    );
}

/// A bare frame drawn unfitted (a pull request artifact's still) is the stage at exactly its size, as a viewer opens it:
/// content larger than it isn't drawn smaller to fit, as a fitted capture of the same size draws it. Only a bare frame
/// of an exact size is drawn unfitted.
#[tokio::test(flavor = "multi_thread")]
async fn an_unfitted_bare_frame_is_the_stage_at_its_size() {
    let Some(browser) = prerequisites("unfitted bare frame") else {
        return;
    };
    // A workflow of sixty jobs, wider and taller than the frame: its renderer asks for more room than it has.
    let (repo, _, _) = repository();
    jobs_projection(repo.path());
    let output = tempfile::tempdir().unwrap();
    let file = |name: &str| output.path().join(name).to_string_lossy().into_owned();
    let (before, after) = (file("before.json"), file("after.json"));
    fs::write(&before, serde_json::to_vec(&workflow(60, 1)).unwrap()).unwrap();
    fs::write(&after, serde_json::to_vec(&workflow(60, 2)).unwrap()).unwrap();
    let compared = cli(
        repo.path(),
        &browser,
        &[
            "compare",
            "--before-extraction",
            &before,
            "--after-extraction",
            &after,
            "-p",
            "jobs",
            "--json",
        ],
    );
    succeeded(&compared);
    let document: serde_json::Value = serde_json::from_slice(&compared.stdout).unwrap();
    let request = |fitted, frame| snapshot::Request {
        document: document.clone(),
        repo: repo.path().to_owned(),
        trust: false,
        definition: DefinitionSource::Base,
        definition_revision: None,
        renderer_bundle: None,
        custom_renderer: snapshot::CustomRenderer::Defined,
        assets: assets(),
        mode: None,
        progress: None,
        focus: snapshot::Focus::default(),
        theme: snapshot::Theme::Light,
        look: snapshot::Look::Github,
        fitted,
        frame,
        matte: None,
        size: snapshot::Size::exact(240, 160),
        scale: 1.0,
        browser: browser.clone(),
        transport: Transport::default(),
        sandbox: browser::Sandbox::On,
        timeout: Duration::from_secs(60),
        cancel: Arc::new(AtomicBool::new(false)),
    };
    let smaller = |snapshot: &snapshot::Snapshot| {
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("% of its size") || warning.contains("draws it smaller"))
    };
    let fitted = snapshot::render(request(true, snapshot::Frame::None)).await.unwrap();
    assert!(
        smaller(&fitted),
        "the fitted capture draws the content smaller: {:?}",
        fitted.warnings
    );
    let unfitted = snapshot::render(request(false, snapshot::Frame::None)).await.unwrap();
    assert_eq!(dimensions(&unfitted.png), (240, 160));
    assert!(!smaller(&unfitted), "{:?}", unfitted.warnings);
    assert!(unfitted.incomplete.is_none());
    let card = snapshot::render(request(false, snapshot::Frame::Card)).await;
    assert!(card.is_err_and(|error| error.to_string().contains("Only a bare frame of an exact size is drawn unfitted")));
}
