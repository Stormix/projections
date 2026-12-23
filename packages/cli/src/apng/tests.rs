use png::{BlendOp, ColorType, Compression, DisposeOp, FrameControl};

use super::{FOREVER, Frame, delays, encode, pieces};

const WIDTH: u32 = 8;
const HEIGHT: u32 = 6;

/// An RGBA image whose pixels `paint` chooses; the background is a gradient, so no two pixels of a row look alike.
fn image(paint: impl Fn(u32, u32) -> Option<[u8; 4]>) -> Vec<u8> {
    (0..HEIGHT)
        .flat_map(|y| (0..WIDTH).map(move |x| (x, y)))
        .flat_map(|(x, y)| paint(x, y).unwrap_or([x as u8 * 30, y as u8 * 40, 200, 255]))
        .collect()
}

fn png_of(rgba: &[u8], color: ColorType, compression: Compression) -> Vec<u8> {
    let data: Vec<u8> = match color {
        ColorType::Rgb => rgba.as_chunks::<4>().0.iter().flat_map(|&[r, g, b, _]| [r, g, b]).collect(),
        _ => rgba.to_vec(),
    };
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, WIDTH, HEIGHT);
    encoder.set_color(color);
    encoder.set_compression(compression);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&data).unwrap();
    writer.finish().unwrap();
    bytes
}

fn png(rgba: &[u8]) -> Vec<u8> {
    png_of(rgba, ColorType::Rgba, Compression::Default)
}

/// An animated PNG read back: its play count, each frame's control chunk, and the image each frame leaves on the
/// canvas, composed as a browser does.
struct Played {
    plays: u32,
    controls: Vec<FrameControl>,
    shown: Vec<Vec<u8>>,
}

fn play(bytes: &[u8]) -> Played {
    let mut reader = png::Decoder::new(bytes).read_info().unwrap();
    let animation = reader.info().animation_control.expect("an animated PNG");
    let mut canvas = vec![0; (WIDTH * HEIGHT * 4) as usize];
    let mut controls = Vec::new();
    let mut shown = Vec::new();
    let mut buffer = vec![0; reader.output_buffer_size()];
    for _ in 0..animation.num_frames {
        let output = reader.next_frame(&mut buffer).unwrap();
        let control = reader.info().frame_control.expect("a frame control chunk");
        assert_eq!((output.width, output.height), (control.width, control.height));
        assert_eq!(control.dispose_op, DisposeOp::None);
        for row in 0..control.height {
            for column in 0..control.width {
                let from = ((row * control.width + column) * 4) as usize;
                let to = (((control.y_offset + row) * WIDTH + control.x_offset + column) * 4) as usize;
                let pixel = &buffer[from..from + 4];
                match (control.blend_op, pixel[3]) {
                    (BlendOp::Source, _) | (BlendOp::Over, 255) => canvas[to..to + 4].copy_from_slice(pixel),
                    (BlendOp::Over, 0) => {}
                    (BlendOp::Over, alpha) => panic!("a blended pixel is translucent ({alpha})"),
                }
            }
        }
        controls.push(control);
        shown.push(canvas.clone());
    }
    Played {
        plays: animation.num_plays,
        controls,
        shown,
    }
}

fn frames(pngs: &[(Vec<u8>, f64)]) -> Vec<Frame<'_>> {
    pngs.iter()
        .map(|(png, duration_ms)| Frame {
            png,
            duration_ms: *duration_ms,
        })
        .collect()
}

#[test]
fn frames_keep_their_durations_and_repeats_and_slivers_join_the_frame_before() {
    let [a, b, c, d, e] = [10, 20, 30, 40, 50].map(|shade| image(|x, y| (x == 2 && y == 3).then_some([shade, 0, 0, 255])));
    let input = [
        (png(&a), 500.0),
        (png_of(&a, ColorType::Rgb, Compression::Fast), 1000.0 / 12.0),
        (png(&b), 1000.0 / 12.0),
        (png(&c), 1000.0 / 12.0),
        (png(&d), 4.0),
        (png(&e), 600.0),
    ];
    let animation = encode(&frames(&input), FOREVER).unwrap();
    assert_eq!(animation.frames, 4);
    let played = play(&animation.bytes);
    assert_eq!(played.plays, 0, "it loops forever");
    let delays: Vec<_> = played
        .controls
        .iter()
        .map(|control| (control.delay_num, control.delay_den))
        .collect();
    // Each frame ends on the millisecond nearest its end: 583.3, 666.7, 754 (the 4 ms sliver joined) and 1354.
    assert_eq!(delays, [(583, 1000), (84, 1000), (87, 1000), (600, 1000)]);
    assert_eq!(played.shown, [a, b, c, e]);
    assert_eq!(play(&encode(&frames(&input), 3).unwrap().bytes).plays, 3);
}

#[test]
fn frames_after_the_first_hold_only_the_region_that_changed() {
    let first = image(|_, _| None);
    let moved = image(|x, y| ((3..=4).contains(&x) && (1..=3).contains(&y)).then_some([255, 255, 0, 255]));
    // A translucent change can't be drawn over the last frame, so its region is written whole.
    let faded = image(|x, y| (x == 6 && y == 5).then_some([0, 0, 0, 128]));
    let input = [(png(&first), 600.0), (png(&moved), 100.0), (png(&faded), 600.0)];
    let played = play(&encode(&frames(&input), FOREVER).unwrap().bytes);
    let regions: Vec<_> = played
        .controls
        .iter()
        .map(|control| (control.x_offset, control.y_offset, control.width, control.height))
        .collect();
    // The third frame changes the yellow block back as well as the faded pixel.
    assert_eq!(regions, [(0, 0, WIDTH, HEIGHT), (3, 1, 2, 3), (3, 1, 4, 5)]);
    assert_eq!(played.controls[2].blend_op, BlendOp::Source);
    assert_eq!(played.shown, [first, moved, faded]);
}

#[test]
fn a_viewer_without_animation_shows_the_first_frame() {
    let first = image(|_, _| None);
    let second = image(|x, _| (x == 0).then_some([0, 0, 0, 255]));
    let bytes = encode(&frames(&[(png(&first), 600.0), (png(&second), 600.0)]), FOREVER)
        .unwrap()
        .bytes;
    // What a PNG decoder that doesn't know animation reads: every chunk but acTL, fcTL and fdAT.
    let mut still = bytes[..8].to_vec();
    let mut at = 8;
    while at < bytes.len() {
        let length = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let chunk = &bytes[at..at + 12 + length];
        if !matches!(&chunk[4..8], b"acTL" | b"fcTL" | b"fdAT") {
            still.extend_from_slice(chunk);
        }
        at += 12 + length;
    }
    let mut reader = png::Decoder::new(still.as_slice()).read_info().unwrap();
    assert!(reader.info().animation_control.is_none());
    let mut buffer = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut buffer).unwrap();
    assert_eq!(buffer, first);
}

#[test]
fn the_bytes_depend_only_on_the_pixels_and_durations() {
    let first = image(|_, _| None);
    let second = image(|x, y| (x == y).then_some([255, 0, 0, 255]));
    let encoded = |color, compression| {
        let input = [
            (png_of(&first, color, compression), 600.0),
            (png_of(&second, color, compression), 250.0),
        ];
        encode(&frames(&input), FOREVER).unwrap().bytes
    };
    let bytes = encoded(ColorType::Rgba, Compression::Default);
    assert_eq!(bytes, encoded(ColorType::Rgba, Compression::Default));
    assert_eq!(bytes, encoded(ColorType::Rgba, Compression::Fast));
    assert_eq!(bytes, encoded(ColorType::Rgb, Compression::Best));
}

#[test]
fn a_hold_longer_than_one_delay_is_split_into_exact_milliseconds() {
    assert_eq!(pieces(65_535), [65_535]);
    assert_eq!(pieces(65_536), [32_768, 32_768]);
    assert_eq!(pieces(200_001), [50_001, 50_000, 50_000, 50_000]);
    // Ten long, non-round holds keep the loop's timing to the millisecond.
    let durations = [65_536.7; 10];
    let total: u64 = delays(&durations).iter().flatten().map(|&delay| u64::from(delay)).sum();
    assert_eq!(total, 655_367);

    let [first, second] = [None, Some([0, 0, 0, 255])].map(|paint| image(|x, _| (x == 0).then_some(paint).flatten()));
    let input = [(png(&first), 70_000.4), (png(&second), 100.0)];
    let animation = encode(&frames(&input), FOREVER).unwrap();
    assert_eq!(animation.frames, 3);
    let played = play(&animation.bytes);
    let delays: Vec<_> = played.controls.iter().map(|control| control.delay_num).collect();
    assert_eq!(delays, [35_000, 35_000, 100]);
    let hold = &played.controls[1];
    assert_eq!((hold.width, hold.height), (1, 1));
    assert_eq!(played.shown, [first.clone(), first, second]);
}

#[test]
fn frames_must_be_the_same_size() {
    let small = {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
        encoder.set_color(ColorType::Rgba);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0, 0, 0, 255]).unwrap();
        writer.finish().unwrap();
        bytes
    };
    let input = [(png(&image(|_, _| None)), 600.0), (small, 600.0)];
    let error = encode(&frames(&input), FOREVER).err().expect("frames of two sizes fail");
    assert!(format!("{error:#}").contains("not 8×6"), "{error:#}");
}
