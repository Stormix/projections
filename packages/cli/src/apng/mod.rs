//! `--apng`: recorded playback written as one animated PNG, which browsers and GitHub play and which a viewer without
//! animated PNG support shows as its first frame. Each frame keeps its duration (a hold is one long frame), frames
//! that look the same as the one before join it, and after the first, each frame holds only the region that changed,
//! whichever of two ways compresses smaller: the region's new pixels, or its changed pixels alone drawn over the last.

mod constants;
#[cfg(test)]
mod tests;

use anyhow::{Context, Result, bail, ensure};
use png::{AdaptiveFilterType, BitDepth, BlendOp, ColorType, Compression, DisposeOp, Encoder};

pub use constants::FOREVER;
use constants::{DELAY_DENOMINATOR, RGBA, SHORTEST_FRAME_MS};

/// One frame to animate: a PNG image and how long it shows.
pub struct Frame<'a> {
    pub png: &'a [u8],
    pub duration_ms: f64,
}

/// What [`encode`] wrote: the animated PNG and how many frames it holds.
pub struct Animation {
    pub bytes: Vec<u8>,
    pub frames: usize,
}

/// Encodes `frames`, all the same size, as an animated PNG that plays `plays` times ([`FOREVER`] loops it). The bytes
/// depend only on the frames' pixels and durations, not on how their PNGs were compressed.
pub fn encode(frames: &[Frame], plays: u32) -> Result<Animation> {
    let shown = plan(frames)?;
    let delays = delays(&shown.iter().map(|frame| frame.duration_ms).collect::<Vec<_>>());
    let written: usize = delays.iter().map(Vec::len).sum();
    let first = decode(frames[shown[0].source].png)?;
    let mut bytes = Vec::new();
    let mut encoder = Encoder::new(&mut bytes, first.width, first.height);
    configure(&mut encoder);
    encoder.set_animated(u32::try_from(written)?, plays)?;
    let mut writer = encoder.write_header()?;
    let mut previous: Option<Canvas> = None;
    for (frame, pieces) in shown.iter().zip(delays) {
        let canvas = decode(frames[frame.source].png)?;
        let patch = match &previous {
            Some(previous) => Patch::between(previous, &canvas)?,
            None => Patch::whole(&canvas),
        };
        write(&mut writer, &patch, pieces[0])?;
        // A hold too long for one delay goes on as frames that change nothing.
        for &delay in &pieces[1..] {
            write(&mut writer, &Patch::unchanged(&canvas), delay)?;
        }
        previous = Some(canvas);
    }
    writer.finish()?;
    Ok(Animation { bytes, frames: written })
}

/// Writes `patch` as the next frame, shown for `delay_ms`.
fn write<W: std::io::Write>(writer: &mut png::Writer<W>, patch: &Patch, delay_ms: u16) -> Result<()> {
    // The position is reset first because the encoder checks a new size against the current position.
    writer.reset_frame_position()?;
    writer.set_frame_dimension(patch.width, patch.height)?;
    writer.set_frame_position(patch.x, patch.y)?;
    writer.set_blend_op(patch.blend)?;
    writer.set_dispose_op(DisposeOp::None)?;
    writer.set_frame_delay(delay_ms, DELAY_DENOMINATOR)?;
    writer.write_image_data(&patch.rgba)?;
    Ok(())
}

/// A frame the animation shows: the index of its image in the input and how long it shows, with the frames joined
/// into it.
struct Shown {
    source: usize,
    duration_ms: f64,
}

/// The frames to show: each frame that looks different from the one before and isn't too short for browsers to show
/// for its duration ([`SHORTEST_FRAME_MS`]); a frame that is joins the one before, or the one after when it is first.
fn plan(frames: &[Frame]) -> Result<Vec<Shown>> {
    ensure!(!frames.is_empty(), "There are no frames to animate");
    let mut shown: Vec<Shown> = Vec::new();
    let mut last: Option<Canvas> = None;
    for (index, frame) in frames.iter().enumerate() {
        ensure!(
            frame.duration_ms.is_finite() && frame.duration_ms > 0.0,
            "Frame {index} has no duration"
        );
        let canvas = decode(frame.png).with_context(|| format!("Cannot read frame {index}"))?;
        if let Some(last) = &last {
            ensure!(
                (canvas.width, canvas.height) == (last.width, last.height),
                "Frame {index} is {}×{} pixels, not {}×{} like the frames before it",
                canvas.width,
                canvas.height,
                last.width,
                last.height
            );
        }
        let joins = frame.duration_ms < SHORTEST_FRAME_MS || last.as_ref().is_some_and(|last| last.rgba == canvas.rgba);
        match shown.last_mut() {
            Some(previous) if joins => previous.duration_ms += frame.duration_ms,
            _ => {
                shown.push(Shown {
                    source: index,
                    duration_ms: frame.duration_ms,
                });
                last = Some(canvas);
            }
        }
    }
    if shown.len() > 1 && shown[0].duration_ms < SHORTEST_FRAME_MS {
        let first = shown.remove(0);
        shown[0].duration_ms += first.duration_ms;
    }
    Ok(shown)
}

/// Each frame's delays in milliseconds. Frames end on the millisecond nearest where their durations add up to, so
/// rounding never drifts the loop's timing; a frame longer than one delay can say (65.535 s) is split into equal
/// delays that add up to it exactly.
fn delays(durations_ms: &[f64]) -> Vec<Vec<u16>> {
    let mut elapsed = 0.0;
    let mut written = 0;
    durations_ms
        .iter()
        .map(|duration| {
            elapsed += duration;
            let end = f64::round(elapsed) as u64;
            let delay = end - written;
            written = end;
            pieces(delay)
        })
        .collect()
}

/// `ms` as the fewest delays that each fit a `u16` and differ by at most a millisecond.
fn pieces(ms: u64) -> Vec<u16> {
    let longest = u64::from(u16::MAX);
    let count = ms.div_ceil(longest).max(1);
    (0..count)
        .map(|index| (ms / count + u64::from(index < ms % count)) as u16)
        .collect()
}

/// The encoder settings every frame and every size estimate ([`compressed_size`]) use.
fn configure<W: std::io::Write>(encoder: &mut Encoder<W>) {
    encoder.set_color(ColorType::Rgba);
    encoder.set_depth(BitDepth::Eight);
    encoder.set_compression(Compression::Best);
    encoder.set_adaptive_filter(AdaptiveFilterType::Adaptive);
}

/// A decoded frame: 8-bit RGBA rows.
struct Canvas {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

impl Canvas {
    fn pixel(&self, x: u32, y: u32) -> &[u8] {
        let start = (y as usize * self.width as usize + x as usize) * RGBA;
        &self.rgba[start..start + RGBA]
    }
}

/// Decodes a PNG to 8-bit RGBA, whatever its colour type and depth.
fn decode(png: &[u8]) -> Result<Canvas> {
    let mut decoder = png::Decoder::new(png);
    decoder.set_transformations(png::Transformations::normalize_to_color8() | png::Transformations::ALPHA);
    let mut reader = decoder.read_info()?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buffer)?;
    buffer.truncate(info.buffer_size());
    let rgba = match info.color_type {
        ColorType::Rgba => buffer,
        ColorType::GrayscaleAlpha => buffer
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&[gray, alpha]| [gray, gray, gray, alpha])
            .collect(),
        other => bail!("A frame decoded as {other:?}, not RGBA"),
    };
    Ok(Canvas {
        width: info.width,
        height: info.height,
        rgba,
    })
}

/// The part of a frame written to the animation: a rectangle of RGBA pixels and how it is drawn over the last frame.
struct Patch {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    blend: BlendOp,
    rgba: Vec<u8>,
}

impl Patch {
    /// One pixel of `canvas`, drawn as it is: a frame that changes nothing.
    fn unchanged(canvas: &Canvas) -> Patch {
        Patch {
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            blend: BlendOp::Source,
            rgba: canvas.pixel(0, 0).to_vec(),
        }
    }

    /// All of `canvas`.
    fn whole(canvas: &Canvas) -> Patch {
        Patch {
            x: 0,
            y: 0,
            width: canvas.width,
            height: canvas.height,
            blend: BlendOp::Source,
            rgba: canvas.rgba.clone(),
        }
    }

    /// What turns `previous` into `next`: the smallest rectangle holding every pixel that changed, as its new pixels
    /// (`Source`), or, when every changed pixel is opaque, as those pixels alone with the rest transparent (`Over`),
    /// whichever compresses smaller. Frames that are the same (which [`plan`] joins) are a pixel, unchanged.
    fn between(previous: &Canvas, next: &Canvas) -> Result<Patch> {
        let Some((left, top, right, bottom)) = changed(previous, next) else {
            return Ok(Patch::unchanged(next));
        };
        let (width, height) = (right - left + 1, bottom - top + 1);
        let mut source = Vec::with_capacity(width as usize * height as usize * RGBA);
        let mut over = Vec::with_capacity(source.capacity());
        let mut opaque = true;
        for y in top..=bottom {
            for x in left..=right {
                let pixel = next.pixel(x, y);
                source.extend_from_slice(pixel);
                if pixel == previous.pixel(x, y) {
                    over.extend_from_slice(&[0; RGBA]);
                } else {
                    opaque &= pixel[RGBA - 1] == u8::MAX;
                    over.extend_from_slice(pixel);
                }
            }
        }
        let over_is_smaller = opaque && compressed_size(width, height, &over)? < compressed_size(width, height, &source)?;
        let (blend, rgba) = if over_is_smaller {
            (BlendOp::Over, over)
        } else {
            (BlendOp::Source, source)
        };
        Ok(Patch {
            x: left,
            y: top,
            width,
            height,
            blend,
            rgba,
        })
    }
}

/// The rectangle (left, top, right, bottom, inclusive) holding every pixel that differs between two frames of the
/// same size, or nothing when none do.
fn changed(previous: &Canvas, next: &Canvas) -> Option<(u32, u32, u32, u32)> {
    let row = next.width as usize * RGBA;
    let mut bounds: Option<(u32, u32, u32, u32)> = None;
    for (y, (before, after)) in previous.rgba.chunks_exact(row).zip(next.rgba.chunks_exact(row)).enumerate() {
        if before == after {
            continue;
        }
        let differs = |x: &usize| before[x * RGBA..][..RGBA] != after[x * RGBA..][..RGBA];
        let width = next.width as usize;
        let (Some(left), Some(right)) = ((0..width).find(differs), (0..width).rev().find(differs)) else {
            continue;
        };
        let (left, right, y) = (left as u32, right as u32, y as u32);
        bounds = Some(match bounds {
            Some((l, t, r, _)) => (l.min(left), t, r.max(right), y),
            None => (left, y, right, y),
        });
    }
    bounds
}

/// The bytes `rgba` compresses to as a PNG with the animation's settings, to compare two ways of writing a region.
fn compressed_size(width: u32, height: u32, rgba: &[u8]) -> Result<usize> {
    let mut bytes = Vec::new();
    let mut encoder = Encoder::new(&mut bytes, width, height);
    configure(&mut encoder);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(rgba)?;
    writer.finish()?;
    Ok(bytes.len())
}
