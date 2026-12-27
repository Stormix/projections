//! Reading a supervised process's output: stdout bounded, counting past the
//! bound to say how much was written, and stderr of any length, its end kept
//! and all of it written to a log.

use std::{
    fs,
    io::{Read, Write},
    path::PathBuf,
    sync::mpsc,
    thread,
};

/// What a stdout reader kept: at most its `maximum` first bytes, and, when it was given room for them, the last bytes
/// past those; why it failed, if it did; on overflow, the bytes written if it counted them all; and how many it read.
pub(super) struct Bounded {
    pub(super) kept: Vec<u8>,
    pub(super) failure: Option<String>,
    pub(super) overflow: Option<Option<u64>>,
    pub(super) tail: Vec<u8>,
    pub(super) written: u64,
}

/// The most of a process's stderr its log keeps.
const LOG_LIMIT: u64 = 256 * 1024 * 1024;

/// Reads `pipe` to its end on a thread, keeping at most `maximum` bytes, and of the rest its last `tail` bytes. Past
/// `maximum` it counts on up to `drain` bytes, so the failure can say how much was written; past those, or on a read
/// failure, it stops and tells `sender`, so the process is stopped.
pub(super) fn read_bounded(
    mut pipe: Box<dyn Read + Send>,
    maximum: usize,
    drain: usize,
    tail: usize,
    sender: mpsc::Sender<&'static str>,
) -> thread::JoinHandle<Bounded> {
    thread::spawn(move || {
        let mut read = Bounded {
            kept: Vec::new(),
            failure: None,
            overflow: None,
            tail: Vec::new(),
            written: 0,
        };
        let mut ring = std::collections::VecDeque::<u8>::new();
        let mut buffer = [0; 8192];
        loop {
            let count = match pipe.read(&mut buffer) {
                Ok(count) => count,
                Err(error) => {
                    let _ = sender.send("Process output reader failed");
                    read.failure = Some(error.to_string());
                    read.tail = ring.into();
                    return read;
                }
            };
            if count == 0 {
                if read.written > maximum as u64 {
                    read.failure = Some(format!("Process output exceeded {maximum} bytes"));
                    read.overflow = Some(Some(read.written));
                }
                read.tail = ring.into();
                return read;
            }
            read.written += count as u64;
            if read.written > drain as u64 {
                let _ = sender.send("Process output exceeded its byte limit");
                read.failure = Some(format!("Process output exceeded {maximum} bytes"));
                read.overflow = Some(None);
                read.tail = ring.into();
                return read;
            }
            let room = maximum.saturating_sub(read.kept.len()).min(count);
            read.kept.extend_from_slice(&buffer[..room]);
            if tail > 0 {
                ring.extend(&buffer[room..count]);
                if ring.len() > tail {
                    ring.drain(..ring.len() - tail);
                }
            }
        }
    })
}

/// What a process wrote to stdout as log, beside a result it published in a file: all that `read` kept, saying how
/// many bytes it left out between its start and its end, for the run's log; and of that, its start and end in at most
/// about `keep` bytes, each cut at a line (or, without one, a word) so a URL's credentials are never cut from the `@host`
/// that marks them, saying how many bytes were left out, to show.
pub(super) fn as_log(read: &Bounded, keep: usize, log: Option<&std::path::Path>) -> (Vec<u8>, Vec<u8>) {
    let omitted = |count: u64| format!("[{count} bytes omitted]\n").into_bytes();
    let between = read.written - read.kept.len() as u64 - read.tail.len() as u64;
    let mut whole = read.kept.clone();
    if between > 0 {
        whole.extend(b"\n");
        whole.extend(omitted(between));
    }
    whole.extend_from_slice(&read.tail);
    if whole.len() <= keep {
        return (whole.clone(), whole);
    }
    let half = keep / 2;
    let start = to_a_boundary(&read.kept[..read.kept.len().min(half)]);
    let stream_end: Vec<u8> = if between > 0 {
        read.tail.clone()
    } else {
        [read.kept.as_slice(), read.tail.as_slice()].concat()
    };
    let cut_at = stream_end.len() - stream_end.len().min(half);
    let at_line_start = cut_at > 0 && stream_end[cut_at - 1] == b'\n';
    let end = from_a_boundary(&stream_end[cut_at..], at_line_start);
    let mut shown = start.to_vec();
    if !shown.is_empty() && !shown.ends_with(b"\n") {
        shown.push(b'\n');
    }
    let left_out = read.written - start.len() as u64 - end.len() as u64;
    // As stderr's end does, it says where the run's log holds what was left out.
    match log {
        Some(log) => shown.extend(format!("[{left_out} bytes omitted; the run's log, {}, has more]\n", log.display()).into_bytes()),
        None => shown.extend(omitted(left_out)),
    }
    shown.extend_from_slice(end);
    (whole, shown)
}

/// `start`, the beginning of a longer output, up to its last line break or, without one, its last whitespace, so it
/// never ends inside a word whose end was cut off.
fn to_a_boundary(start: &[u8]) -> &[u8] {
    let end = start
        .iter()
        .rposition(|byte| *byte == b'\n')
        .or_else(|| start.iter().rposition(u8::is_ascii_whitespace))
        .map_or(0, |at| at + 1);
    &start[..end]
}

/// Adds `printed`, what a process wrote to stdout as log, to the end of the run's `log`, which may not exist yet.
pub(super) fn append_to_log(log: &std::path::Path, printed: &[u8]) {
    if printed.is_empty() {
        return;
    }
    let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(log) else {
        return;
    };
    let _ = file.write_all(b"\n[stdout]\n");
    let _ = file.write_all(&printed[..printed.len().min(LOG_LIMIT as usize)]);
}

/// Reads `pipe` to its end on a thread, however much it writes, keeping its
/// last `keep` bytes. Once it has written more, everything it writes goes to
/// `log` (up to [`LOG_LIMIT`]) too, and what's kept starts by saying where.
pub(super) fn read_tail(mut pipe: Box<dyn Read + Send>, keep: usize, log: Option<PathBuf>) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut kept = std::collections::VecDeque::<u8>::new();
        let mut file: Option<(fs::File, u64)> = None;
        // The last byte cut off, once anything is.
        let mut cut: Option<u8> = None;
        let mut buffer = [0; 8192];
        while let Ok(count) = pipe.read(&mut buffer) {
            if count == 0 {
                break;
            }
            kept.extend(&buffer[..count]);
            if kept.len() > keep {
                if cut.is_none() {
                    file = log.as_deref().and_then(|path| fs::File::create(path).ok()).map(|file| (file, 0));
                }
                let excess: Vec<u8> = kept.drain(..kept.len() - keep).collect();
                cut = excess.last().copied().or(cut);
                spill(&excess, &mut file);
            }
        }
        let kept: Vec<u8> = kept.into();
        let Some(last) = cut else {
            return kept;
        };
        spill(&kept, &mut file);
        let marker = match (&file, &log) {
            (Some(_), Some(path)) => format!("[earlier output omitted; all of it is in {}]\n", path.display()),
            _ => "[earlier output omitted]\n".to_owned(),
        };
        let mut marked = marker.into_bytes();
        marked.extend_from_slice(from_a_boundary(&kept, last == b'\n'));
        marked
    })
}

/// `kept`, the end of a longer output: whole when it begins a line (`at_line_start`), else from the line after the
/// first newline in it or, when none follows, after its first whitespace, so it never begins inside a word whose start
/// was cut off, such as a URL's userinfo without the `scheme://` that marks it as one. With nothing after either (no
/// whitespace, or only a final newline), none of it is kept: all of it is that word.
fn from_a_boundary(kept: &[u8], at_line_start: bool) -> &[u8] {
    if at_line_start {
        return kept;
    }
    let after = |at: Option<usize>| at.filter(|at| at + 1 < kept.len()).map(|at| at + 1);
    let start = after(kept.iter().position(|byte| *byte == b'\n'))
        .or_else(|| after(kept.iter().position(u8::is_ascii_whitespace)))
        .unwrap_or(kept.len());
    &kept[start..]
}

/// Writes `bytes` to the log `file`, if any, up to [`LOG_LIMIT`] in all.
fn spill(bytes: &[u8], file: &mut Option<(fs::File, u64)>) {
    let Some((log, written)) = file else { return };
    let room = LOG_LIMIT.saturating_sub(*written) as usize;
    let _ = log.write_all(&bytes[..bytes.len().min(room)]);
    if bytes.len() > room && room > 0 {
        let _ = log.write_all(b"\n[log truncated]\n");
    }
    *written += bytes.len() as u64;
}

#[cfg(test)]
mod tests {
    #[test]
    fn stdout_as_log_keeps_its_start_and_end_and_says_how_much_was_left_out() {
        let read = |written: &str, maximum: usize, tail: usize| {
            let pipe = Box::new(std::io::Cursor::new(written.as_bytes().to_vec()));
            let (sender, _receiver) = std::sync::mpsc::channel();
            super::read_bounded(pipe, maximum, usize::MAX, tail, sender).join().unwrap()
        };
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        // Short, it is all there is.
        let (whole, shown) = super::as_log(&read("one\ntwo\n", 100, 100), 64, None);
        assert_eq!((text(whole), text(shown)), ("one\ntwo\n".to_owned(), "one\ntwo\n".to_owned()));
        // Past what the reader kept, the log says how much it left out between its start and its end.
        let long = format!("first\n{}\nlast\n", "x".repeat(1000));
        let read_long = read(&long, 10, 20);
        assert_eq!(read_long.written, long.len() as u64);
        let (whole, shown) = super::as_log(&read_long, 32, None);
        assert_eq!(
            text(whole),
            format!("first\nxxxx\n[{} bytes omitted]\n{}\nlast\n", long.len() - 30, "x".repeat(14))
        );
        // What is shown is cut at lines, never inside a word.
        assert_eq!(text(shown), format!("first\n[{} bytes omitted]\nlast\n", long.len() - 11));
        // With a log, it says where to find more.
        let (_, shown) = super::as_log(&read_long, 32, Some(std::path::Path::new("/logs/run.log")));
        assert_eq!(
            text(shown),
            format!(
                "first\n[{} bytes omitted; the run's log, /logs/run.log, has more]\nlast\n",
                long.len() - 11
            )
        );
    }

    /// What [`super::read_tail`] keeps of `written`, at most `keep` bytes of it, with no log.
    fn kept(written: &str, keep: usize) -> String {
        let pipe = Box::new(std::io::Cursor::new(written.as_bytes().to_vec()));
        String::from_utf8(super::read_tail(pipe, keep, None).join().unwrap()).unwrap()
    }

    #[test]
    fn a_long_stderr_cut_inside_a_url_s_userinfo_keeps_none_of_it() {
        // One line longer than what is kept, whose cut falls inside a URL's password: kept from there, it would begin
        // with the end of the password and no `https://` to mark it as one.
        let keep = 4096;
        let url = "https://user:pj-canary-0123456789-pj-canary@example.test/x";
        let line = format!("{url}{} the end\n", "y".repeat(keep - url.len() + 20));
        assert_eq!(kept(&line, keep), "[earlier output omitted]\nthe end\n");
        // With no whitespace after the cut, or only a final newline, all that is kept is the end of that word: none of it.
        let ys = "y".repeat(keep - url.len() + 20);
        assert_eq!(kept(&format!("{url}{ys}"), keep), "[earlier output omitted]\n");
        assert_eq!(kept(&format!("{url}{}\n", &ys[1..]), keep), "[earlier output omitted]\n");
        // Cut inside a line, it is kept from the next line; cut where one begins, from that line.
        assert_eq!(
            kept(&format!("{}\nlast\n", "a".repeat(keep)), keep),
            "[earlier output omitted]\nlast\n"
        );
        let lines = format!("{}\n{}\n", "a".repeat(10), "b".repeat(keep - 1));
        assert_eq!(kept(&lines, keep), format!("[earlier output omitted]\n{}\n", "b".repeat(keep - 1)));
        assert_eq!(kept("short\n", keep), "short\n");
    }
}
