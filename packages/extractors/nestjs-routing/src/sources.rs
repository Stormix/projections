//! The TypeScript files an extraction reads: those `inputs.sources` selects (files, folders or globs), or every
//! TypeScript file outside tests, dependencies and build output.

use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, fail};

/// The files read without `inputs.sources`, as globs, outside [`IGNORED`] folders and test files.
pub const DISCOVERED: [&str; 3] = ["**/*.ts", "**/*.mts", "**/*.cts"];

/// Folders whose controllers describe no application of the repository's: dependencies, build output, tests, fixtures
/// and examples.
pub const IGNORED: [&str; 14] = [
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "test",
    "tests",
    "__tests__",
    "__mocks__",
    "e2e",
    "fixtures",
    "examples",
    "vendor",
    "tmp",
];

/// The extensions of controllers the scanner doesn't read: JSX, and JavaScript, which is often build output. A file
/// named as a controller with one of them is reported rather than skipped silently.
pub const UNSUPPORTED: [&str; 5] = [".tsx", ".jsx", ".js", ".mjs", ".cjs"];

/// Whether `path` is named as a controller (`orders.controller.tsx`) with an extension the scanner doesn't read.
pub fn unsupported(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    UNSUPPORTED
        .iter()
        .any(|extension| name.strip_suffix(extension).is_some_and(|stem| stem.ends_with(".controller")))
}

/// Whether `path` is TypeScript source: `.ts`, `.mts` or `.cts`, not a declaration file.
pub fn source_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".ts", ".mts", ".cts"].iter().any(|extension| name.ends_with(extension))
        && ![".d.ts", ".d.mts", ".d.cts"].iter().any(|extension| name.ends_with(extension))
}

/// Why a `.ts` file that is a video segment isn't read, as `metadata.skipped` lists it.
pub const VIDEO_SEGMENT: &str = "an MPEG transport stream (video), not TypeScript";

/// Why another file named as TypeScript that isn't UTF-8 isn't read, as `metadata.skipped` lists it.
pub const NOT_UTF8: &str = "not UTF-8 text, so not TypeScript source";

/// Why a file named as TypeScript whose `bytes` aren't UTF-8 isn't TypeScript source: [`VIDEO_SEGMENT`] or
/// [`NOT_UTF8`].
pub fn not_typescript(bytes: &[u8]) -> &'static str {
    if video_segment(bytes) { VIDEO_SEGMENT } else { NOT_UTF8 }
}

/// Whether `bytes` are an MPEG transport stream, which shares TypeScript's `.ts` extension: it holds at least one whole
/// packet, and each of its first [`MPEG_TS_PACKETS_CHECKED`] whole packets (or all of them, when there are fewer)
/// starts with the sync byte. A shorter file starting with `G` (`0x47`) is text, not a video.
fn video_segment(bytes: &[u8]) -> bool {
    use crate::constants::{MPEG_TS_PACKET_BYTES, MPEG_TS_PACKETS_CHECKED, MPEG_TS_SYNC_BYTE};

    bytes.len() >= MPEG_TS_PACKET_BYTES
        && bytes
            .as_chunks::<MPEG_TS_PACKET_BYTES>()
            .0
            .iter()
            .take(MPEG_TS_PACKETS_CHECKED)
            .all(|packet| packet[0] == MPEG_TS_SYNC_BYTE)
}

/// Whether `path` is a test file: `*.spec.ts`, `*.test.ts`, `*.e2e-spec.ts`.
pub fn test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".spec.", ".test.", ".e2e-spec."].iter().any(|kind| name.contains(kind))
}

/// Whether `path` is under a folder [`IGNORED`] names.
pub fn ignored(path: &str) -> bool {
    path.split('/').rev().skip(1).any(|folder| IGNORED.contains(&folder))
}

/// Whether discovery reads `path`: TypeScript source outside tests and ignored folders.
pub fn discovered(path: &str) -> bool {
    source_file(path) && !test_file(path) && !ignored(path)
}

fn glob(selection: &str) -> bool {
    selection.contains(['*', '?'])
}

/// The files one selection names (a glob's matches, a folder's TypeScript files, or a file), and the controllers among
/// them in a language the scanner doesn't read.
fn selected(cx: &Context, files: &[String], selection: &str) -> Result<(Vec<String>, Vec<String>)> {
    let trimmed = selection.trim_start_matches("./").trim_end_matches('/');
    if glob(trimmed) {
        if !cx.subject_matches(trimmed, files)? {
            return Ok((Vec::new(), Vec::new()));
        }
        let pattern = projections_extractor_sdk::glob(trimmed)?;
        let matched = |keep: fn(&str) -> bool| files.iter().filter(|f| keep(f) && pattern.is_match(f)).cloned().collect();
        return Ok((matched(source_file), matched(unsupported)));
    }
    // A revision without the file or folder (one before it was added) has nothing there.
    if !cx.subject_exists(trimmed)? {
        return Ok((Vec::new(), Vec::new()));
    }
    if cx.is_dir(trimmed)? {
        let prefix = if trimmed == "." { String::new() } else { format!("{trimmed}/") };
        let within = |f: &&String| f.starts_with(&prefix) && !test_file(f) && !ignored(&f[prefix.len()..]);
        let read = files.iter().filter(within).filter(|f| source_file(f)).cloned().collect();
        let skipped = files.iter().filter(within).filter(|f| unsupported(f)).cloned().collect();
        return Ok((read, skipped));
    }
    if !source_file(trimmed) {
        return Err(fail(
            "inputs.sources names a file that isn't TypeScript: name TypeScript files (.ts, .mts or .cts), their folders or globs",
            Some(Diagnostic::new("It is not a TypeScript file (.ts, .mts or .cts)").at(trimmed, None)),
        ));
    }
    Ok((vec![trimmed.to_owned()], Vec::new()))
}

/// The files to read, sorted, and the controllers in a language the scanner doesn't read, to report: those the
/// selections `sources` name ([`crate::Options::sources`], checked as `inputs.sources` is), else those discovery finds.
pub fn select(cx: &Context, sources: Option<&[String]>) -> Result<(Vec<String>, Vec<String>)> {
    if let Some(sources) = sources {
        crate::options::check_sources(sources)?;
    }
    let files = cx.files()?;
    let mut skipped = Vec::new();
    let mut chosen = match sources {
        None => {
            let outside = |f: &&String| !test_file(f) && !ignored(f);
            skipped = files.iter().filter(outside).filter(|f| unsupported(f)).cloned().collect();
            files.iter().filter(|f| discovered(f)).cloned().collect()
        }
        Some(selections) => {
            let mut chosen = Vec::new();
            for selection in selections {
                let (read, unread) = selected(cx, files, selection).map_err(|error| {
                    crate::failure::failing(
                        "A source inputs.sources names can't be read: name a file, folder or glob within the project",
                        None,
                        error,
                    )
                })?;
                chosen.extend(read);
                skipped.extend(unread);
            }
            chosen
        }
    };
    chosen.sort();
    chosen.dedup();
    skipped.sort();
    skipped.dedup();
    Ok((chosen, skipped))
}

#[cfg(test)]
mod tests {
    use super::{NOT_UTF8, VIDEO_SEGMENT, discovered, not_typescript, unsupported};
    use crate::constants::{MPEG_TS_PACKET_BYTES, MPEG_TS_SYNC_BYTE};

    #[test]
    fn discovery_reads_application_source_only() {
        assert!(discovered("src/orders/orders.controller.ts"));
        assert!(discovered("apps/api/src/main.mts"));
        assert!(!discovered("src/orders/orders.controller.spec.ts"));
        assert!(!discovered("test/app.e2e-spec.ts"));
        assert!(!discovered("node_modules/@nestjs/common/index.d.ts"));
        assert!(!discovered("dist/orders/orders.controller.js"));
        assert!(!discovered("src/types.d.ts"));
        assert!(!discovered("src/__tests__/orders.ts"));
    }

    #[test]
    fn controllers_in_other_languages_are_named_to_report() {
        assert!(unsupported("src/views/page.controller.tsx"));
        assert!(unsupported("src/orders/orders.controller.js"));
        assert!(!unsupported("src/orders/orders.controller.ts"));
        assert!(!unsupported("src/orders/orders.controller.mts"));
        assert!(!unsupported("src/app.tsx"));
    }

    #[test]
    fn a_file_whose_packets_start_with_the_sync_byte_is_a_video_segment() {
        let mut packet = vec![0xff_u8; MPEG_TS_PACKET_BYTES];
        packet[0] = MPEG_TS_SYNC_BYTE;
        assert_eq!(not_typescript(&packet), VIDEO_SEGMENT);
        assert_eq!(not_typescript(&packet.repeat(8)), VIDEO_SEGMENT);
        let mut shifted = packet.repeat(2);
        shifted.insert(0, b' ');
        assert_eq!(not_typescript(&shifted), NOT_UTF8);
        assert_eq!(not_typescript(b"export const caf\xe9 = 1;"), NOT_UTF8);
        assert_eq!(not_typescript(&[]), NOT_UTF8);
        // Text shorter than a packet that starts with the sync byte's `G` isn't a video.
        assert_eq!(not_typescript(b"Get('/caf\xe9');"), NOT_UTF8);
    }
}
