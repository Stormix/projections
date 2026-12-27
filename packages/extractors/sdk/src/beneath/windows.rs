//! [`super::open_beneath`] on Windows: `NtCreateFile` relative to each held directory.

use std::ffi::OsStr;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::Path;

use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
use windows_sys::Wdk::Storage::FileSystem::{
    FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
};
use windows_sys::Win32::Foundation::{
    HANDLE, NTSTATUS, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, OBJECT_ATTRIBUTE_FLAGS, RtlNtStatusToDosError, STATUS_FILE_IS_A_DIRECTORY,
    STATUS_NOT_A_DIRECTORY, STATUS_OBJECT_NAME_INVALID, STATUS_REPARSE_POINT_ENCOUNTERED, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ACCESS_RIGHTS, FILE_ATTRIBUTE_DEVICE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_GENERIC_READ, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_MODE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_TYPE_DISK, FileAttributeTagInfo, FileIdInfo, GetFileInformationByHandleEx, GetFileType,
    SYNCHRONIZE,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

use super::{Link, cannot_open, not_a_directory, not_regular};

mod link;
pub(super) use link::link;

/// What a directory held open needs: to open names in it and read its attributes, not to list it, so a directory
/// one may traverse but not list is walked as a lookup by path walks it.
const DIRECTORY_ACCESS: FILE_ACCESS_RIGHTS = FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE;

/// A directory held open may be read and written by others, but not renamed or deleted while the walk holds it.
const DIRECTORY_SHARE: FILE_SHARE_MODE = FILE_SHARE_READ | FILE_SHARE_WRITE;

/// How a component on the way is opened: case-insensitively, as Windows' own path opens are, and failing rather
/// than following a reparse point.
const OPENING: OBJECT_ATTRIBUTE_FLAGS = OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE;

/// The file at the end is shared as the standard library shares the files it opens.
const FILE_SHARE: FILE_SHARE_MODE = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

pub(super) fn root(root: &Path) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(DIRECTORY_ACCESS)
        .share_mode(DIRECTORY_SHARE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(root)
}

/// Opens `name`, one component, relative to the directory `parent` has open, with the open options `kind`: with
/// `FILE_OPEN_REPARSE_POINT` among them a reparse point is opened as itself, never followed; with `OBJ_DONT_REPARSE`
/// among `flags`, an open that would follow one fails with `STATUS_REPARSE_POINT_ENCOUNTERED`.
fn relative(
    parent: &File,
    name: &str,
    access: FILE_ACCESS_RIGHTS,
    share: FILE_SHARE_MODE,
    kind: u32,
    flags: OBJECT_ATTRIBUTE_FLAGS,
) -> Result<File, NTSTATUS> {
    let wide: Vec<u16> = OsStr::new(name).encode_wide().collect();
    let Ok(bytes) = u16::try_from(wide.len() * 2) else {
        return Err(STATUS_OBJECT_NAME_INVALID);
    };
    let unicode = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: wide.as_ptr().cast_mut(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: u32::try_from(size_of::<OBJECT_ATTRIBUTES>()).expect("OBJECT_ATTRIBUTES is small"),
        RootDirectory: parent.as_raw_handle() as HANDLE,
        ObjectName: &unicode,
        Attributes: flags,
        SecurityDescriptor: std::ptr::null(),
        SecurityQualityOfService: std::ptr::null(),
    };
    let mut status_block = IO_STATUS_BLOCK::default();
    let mut handle: HANDLE = std::ptr::null_mut();
    // SAFETY: every pointer names a live, initialized value for the duration of the call, and `parent` is open.
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            access,
            &attributes,
            &mut status_block,
            std::ptr::null(),
            0,
            share,
            FILE_OPEN,
            kind | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null(),
            0,
        )
    };
    if status >= 0 {
        // SAFETY: the handle was just opened and nothing else owns it.
        Ok(unsafe { File::from_raw_handle(handle.cast()) })
    } else {
        Err(status)
    }
}

/// `status`, a failed open's, as the Windows error it stands for.
fn error(status: NTSTATUS) -> io::Error {
    // SAFETY: a pure conversion between status codes.
    let code = unsafe { RtlNtStatusToDosError(status) };
    io::Error::from_raw_os_error(i32::try_from(code).unwrap_or(i32::MAX))
}

fn attributes(file: &File) -> io::Result<u32> {
    Ok(file.metadata()?.file_attributes())
}

/// The tag bit (`IsReparseTagNameSurrogate`) of a reparse point that names another file or directory: a symbolic
/// link or a junction, as the standard library's `is_symlink` tells them, rather than data a file system filter
/// presents in place (a compressed or deduplicated file, or a cloud placeholder).
const NAME_SURROGATE: u32 = 0x2000_0000;

/// Whether a reparse point with `tag` names another file or directory.
pub(super) fn surrogate(tag: u32) -> bool {
    tag & NAME_SURROGATE != 0
}

/// What a component opened as itself is.
#[derive(PartialEq)]
enum Kind {
    /// Neither a link nor a reparse point.
    Plain,
    /// A symbolic link or a junction.
    Link,
    /// A reparse point whose file system filter presents its data in place.
    Data,
}

fn kind(file: &File) -> io::Result<Kind> {
    let mut info = FILE_ATTRIBUTE_TAG_INFO::default();
    // SAFETY: `info` has room for the class asked for, and the handle is open for as long as `file` is.
    let read = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileAttributeTagInfo,
            (&raw mut info).cast(),
            u32::try_from(size_of::<FILE_ATTRIBUTE_TAG_INFO>()).expect("the tag information is small"),
        )
    };
    if read == 0 {
        Err(io::Error::last_os_error())
    } else if info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        Ok(Kind::Plain)
    } else if surrogate(info.ReparseTag) {
        Ok(Kind::Link)
    } else {
        Ok(Kind::Data)
    }
}

/// Which file `file` is: its volume's serial number and its 128-bit file ID, which is unique on ReFS as well as NTFS
/// (the 64-bit index `GetFileInformationByHandle` gives isn't on ReFS). Fails when it can't be read, so a file whose
/// identity is unknown is never taken for another.
fn identity(file: &File) -> io::Result<(u64, [u8; 16])> {
    let mut info = FILE_ID_INFO::default();
    // SAFETY: `info` has room for the class asked for, and the handle is open for as long as `file` is.
    let read = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileIdInfo,
            (&raw mut info).cast(),
            u32::try_from(size_of::<FILE_ID_INFO>()).expect("the file ID information is small"),
        )
    };
    if read == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok((info.VolumeSerialNumber, info.FileId.Identifier))
    }
}

/// Why opening a component failed.
enum Failed {
    Status(NTSTATUS),
    Io(io::Error),
}

/// A test's hook, called with a component's name.
#[cfg(test)]
type NameHook = Box<dyn Fn(&str)>;

#[cfg(test)]
thread_local! {
    /// For tests: called with a component's name once it's open as itself and is a reparse point that isn't a link,
    /// before it's opened again as its filter presents it.
    pub(super) static AFTER_OPENED_AS_ITSELF: std::cell::RefCell<Option<NameHook>> = const { std::cell::RefCell::new(None) };

    /// For tests: whether an ordinary file is taken for a reparse point that isn't a link, so the reopen it gets can be
    /// tested on any volume, where no filter's reparse point is at hand.
    pub(super) static PLAIN_AS_DATA: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
fn after_opened_as_itself(name: &str) {
    AFTER_OPENED_AS_ITSELF.with(|hook| {
        if let Some(hook) = hook.borrow().as_ref() {
            hook(name);
        }
    });
}

#[cfg(not(test))]
fn after_opened_as_itself(_: &str) {}

/// What `file`, opened as itself, is ([`kind`]); in tests, an ordinary file may be taken for a filter's data.
#[cfg(test)]
fn classified(file: &File) -> io::Result<Kind> {
    match kind(file)? {
        Kind::Plain if PLAIN_AS_DATA.get() => Ok(Kind::Data),
        other => Ok(other),
    }
}

#[cfg(not(test))]
fn classified(file: &File) -> io::Result<Kind> {
    kind(file)
}

/// `name` in `parent`, opened as itself, or `None` when it's a symbolic link or a junction. A reparse point that
/// isn't one (a compressed, deduplicated or cloud file) is opened again, by its name in the same held directory, as
/// its file system filter presents it, never following a link (`OBJ_DONT_REPARSE`: a name that became a link fails
/// to open), and must still be the same file. Every handle returned shares as `share` says.
fn component(parent: &File, name: &str, access: FILE_ACCESS_RIGHTS, share: FILE_SHARE_MODE, kind: u32) -> Result<Option<File>, Failed> {
    let itself = relative(parent, name, access, share, kind | FILE_OPEN_REPARSE_POINT, OBJ_CASE_INSENSITIVE).map_err(Failed::Status)?;
    match classified(&itself).map_err(Failed::Io)? {
        Kind::Plain => return Ok(Some(itself)),
        Kind::Link => return Ok(None),
        Kind::Data => {}
    }
    after_opened_as_itself(name);
    let presented = relative(parent, name, access, share, kind, OPENING).map_err(Failed::Status)?;
    let same = identity(&presented).map_err(Failed::Io)? == identity(&itself).map_err(Failed::Io)?;
    if same && self::kind(&presented).map_err(Failed::Io)? != Kind::Link {
        Ok(Some(presented))
    } else {
        Ok(None)
    }
}

pub(super) fn directory(parent: &File, name: &str, path: &Path, component: &Path) -> io::Result<File> {
    match self::component(parent, name, DIRECTORY_ACCESS, DIRECTORY_SHARE, FILE_DIRECTORY_FILE) {
        Ok(Some(directory)) if attributes(&directory)? & FILE_ATTRIBUTE_DIRECTORY != 0 => Ok(directory),
        Ok(_) => Err(not_a_directory(path, component, io::ErrorKind::InvalidInput)),
        Err(Failed::Status(status)) if status == STATUS_REPARSE_POINT_ENCOUNTERED || status == STATUS_NOT_A_DIRECTORY => {
            Err(not_a_directory(path, component, error(status).kind()))
        }
        Err(Failed::Status(status)) => Err(cannot_open(path, error(status))),
        Err(Failed::Io(failure)) => Err(cannot_open(path, failure)),
    }
}

pub(super) fn file(parent: &File, name: &str, path: &Path) -> io::Result<File> {
    let file = match component(parent, name, FILE_GENERIC_READ, FILE_SHARE, FILE_NON_DIRECTORY_FILE) {
        Ok(Some(file)) => file,
        Ok(None) => return Err(not_regular(path)),
        Err(Failed::Status(status)) if status == STATUS_REPARSE_POINT_ENCOUNTERED || status == STATUS_FILE_IS_A_DIRECTORY => {
            return Err(not_regular(path));
        }
        Err(Failed::Status(status)) => return Err(cannot_open(path, error(status))),
        Err(Failed::Io(failure)) => return Err(cannot_open(path, failure)),
    };
    // SAFETY: the handle is open for as long as `file` is.
    let disk = unsafe { GetFileType(file.as_raw_handle() as HANDLE) } == FILE_TYPE_DISK;
    if disk && attributes(&file)? & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_DEVICE) == 0 {
        Ok(file)
    } else {
        Err(not_regular(path))
    }
}
