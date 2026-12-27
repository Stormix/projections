//! Reading a symbolic link's or junction's target relative to the directory holding it, as `std::fs::read_link` reads it.

use std::ffi::OsString;
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};

use windows_sys::Wdk::Storage::FileSystem::FILE_OPEN_REPARSE_POINT;
use windows_sys::Win32::Foundation::{HANDLE, OBJ_CASE_INSENSITIVE};
use windows_sys::Win32::Storage::FileSystem::{FILE_READ_ATTRIBUTES, GetFullPathNameW, SYNCHRONIZE};
use windows_sys::Win32::System::IO::DeviceIoControl;

use super::{FILE_SHARE, Link, error, relative};

/// `IO_REPARSE_TAG_SYMLINK`: a symbolic link's reparse point.
const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;

/// `IO_REPARSE_TAG_MOUNT_POINT`: a junction's reparse point.
const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;

/// `FSCTL_GET_REPARSE_POINT`.
const GET_REPARSE_POINT: u32 = 0x0009_00A8;

/// `MAXIMUM_REPARSE_DATA_BUFFER_SIZE`: the most a reparse point's data holds.
const REPARSE_BYTES: usize = 16 * 1024;

/// `SYMLINK_FLAG_RELATIVE`: a symbolic link whose target is relative to its directory.
const RELATIVE: u32 = 1;

/// `\??\`, the namespace prefix of an absolute target, as UTF-16.
const NT_PREFIX: [u16; 4] = [b'\\' as u16, b'?' as u16, b'?' as u16, b'\\' as u16];

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// The target a reparse point's data (`REPARSE_DATA_BUFFER`) names, as [`std::fs::read_link`] reads it: a
/// symbolic link's or junction's substitute name, an absolute one's `\??\` prefix made `\\?\` and then a plain path
/// where Windows reads that as the same path ([`user_path`]).
fn reparse_target(data: &[u8]) -> io::Result<Option<PathBuf>> {
    let Some((name, relative)) = substitute_name(data) else {
        return Ok(None);
    };
    if !relative && name.starts_with(&NT_PREFIX) {
        let mut verbatim = name;
        verbatim[1] = u16::from(b'\\');
        Ok(Some(PathBuf::from(OsString::from_wide(&user_path(verbatim)?))))
    } else {
        Ok(Some(PathBuf::from(OsString::from_wide(&name))))
    }
}

/// A symbolic link's or junction's substitute name in its reparse data, and whether it is relative to the link.
fn substitute_name(data: &[u8]) -> Option<(Vec<u16>, bool)> {
    let (names, relative) = match u32_at(data, 0)? {
        IO_REPARSE_TAG_SYMLINK => (20, u32_at(data, 16)? & RELATIVE != 0),
        IO_REPARSE_TAG_MOUNT_POINT => (16, false),
        _ => return None,
    };
    let (offset, length) = (usize::from(u16_at(data, 8)?), usize::from(u16_at(data, 10)?));
    let start = names + offset;
    let name = data
        .get(start..start + length)?
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    Some((name, relative))
}

/// The most UTF-16 units, its terminating NUL included, of a verbatim path the standard library makes plain
/// (`LEGACY_MAX_PATH`); a longer one stays verbatim.
const LEGACY_MAX_PATH: usize = 260;

/// The units of the UNC verbatim prefix `\\?\UNC\` before the `\\` its plain spelling starts with.
const UNC_PLAIN_START: usize = 6;

/// The units of the verbatim prefix `\\?\`.
const VERBATIM_PREFIX: usize = 4;

/// The units of path `GetFullPathNameW` is first given room for; a longer one is asked for again with the room it
/// needs.
const FULL_PATH_UNITS: usize = 512;

/// `verbatim`, a `\\?\` path, as the standard library's `from_wide_to_user_path` gives it to `read_link`: a drive path
/// (`\\?\C:\...`) without its prefix, or a UNC path (`\\?\UNC\server\...`) as `\\server\...`, when it is at most
/// [`LEGACY_MAX_PATH`] units with its NUL and `GetFullPathNameW` reads the plain spelling as the very same path;
/// otherwise unchanged.
fn user_path(verbatim: Vec<u16>) -> io::Result<Vec<u16>> {
    let unit = |character: u8| u16::from(character);
    let (separator, query, colon) = (unit(b'\\'), unit(b'?'), unit(b':'));
    if verbatim.len() + 1 > LEGACY_MAX_PATH {
        return Ok(verbatim);
    }
    let plain = match verbatim.as_slice() {
        [a, b, c, d, _, e, f, ..] if [*a, *b, *c, *d, *e, *f] == [separator, separator, query, separator, colon, separator] => {
            verbatim[VERBATIM_PREFIX..].to_vec()
        }
        [a, b, c, d, u, n, c2, e, ..]
            if [*a, *b, *c, *d, *u, *n, *c2, *e]
                == [
                    separator,
                    separator,
                    query,
                    separator,
                    unit(b'U'),
                    unit(b'N'),
                    unit(b'C'),
                    separator,
                ] =>
        {
            let mut plain = verbatim[UNC_PLAIN_START..].to_vec();
            plain[0] = separator;
            plain
        }
        _ => return Ok(verbatim),
    };
    if full_path(&plain)? == plain { Ok(plain) } else { Ok(verbatim) }
}

/// `GetFullPathNameW` of `path`.
fn full_path(path: &[u16]) -> io::Result<Vec<u16>> {
    let name: Vec<u16> = path.iter().copied().chain([0]).collect();
    let mut room = FULL_PATH_UNITS;
    loop {
        let mut buffer = vec![0u16; room];
        // SAFETY: `name` is NUL-terminated, `buffer` holds `room` units, and the file part isn't asked for.
        let needed = unsafe {
            GetFullPathNameW(
                name.as_ptr(),
                u32::try_from(room).unwrap_or(u32::MAX),
                buffer.as_mut_ptr(),
                std::ptr::null_mut(),
            )
        };
        let needed = usize::try_from(needed).unwrap_or(usize::MAX);
        if needed == 0 {
            return Err(io::Error::last_os_error());
        } else if needed < room {
            buffer.truncate(needed);
            return Ok(buffer);
        }
        room = needed;
    }
}

pub(in crate::beneath) fn link(parent: &File, name: &str, path: &Path) -> io::Result<Link> {
    let cannot_read = |error: io::Error| io::Error::new(error.kind(), format!("Cannot read the link {}: {error}", path.display()));
    // The link itself, by its name in the held directory, whether it names a file or a directory.
    let link = relative(
        parent,
        name,
        FILE_READ_ATTRIBUTES | SYNCHRONIZE,
        FILE_SHARE,
        FILE_OPEN_REPARSE_POINT,
        OBJ_CASE_INSENSITIVE,
    )
    .map_err(|status| cannot_read(error(status)))?;
    let mut data = vec![0u8; REPARSE_BYTES];
    let mut returned = 0u32;
    // SAFETY: `data` holds `REPARSE_BYTES` bytes, and the handle is open for as long as `link` is.
    let read = unsafe {
        DeviceIoControl(
            link.as_raw_handle() as HANDLE,
            GET_REPARSE_POINT,
            std::ptr::null(),
            0,
            data.as_mut_ptr().cast(),
            u32::try_from(REPARSE_BYTES).expect("the reparse data size fits"),
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if read == 0 {
        return Err(cannot_read(io::Error::last_os_error()));
    }
    data.truncate(usize::try_from(returned).unwrap_or(0));
    let target = reparse_target(&data).map_err(cannot_read)?.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("Not a symbolic link or junction: {}", path.display()),
        )
    })?;
    Ok(Link { target, identity: None })
}
