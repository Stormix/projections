use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;

use super::{AFTER_DIRECTORY_CHECKED, open_beneath, read_link_beneath};

fn read(root: &Path, relative: &str) -> std::io::Result<String> {
    let mut text = String::new();
    open_beneath(root, relative)?.read_to_string(&mut text)?;
    Ok(text)
}

/// Runs `body` with `hook` called after each directory the walk opens and checks.
fn with_hook<T>(hook: impl Fn(&Path) + 'static, body: impl FnOnce() -> T) -> T {
    AFTER_DIRECTORY_CHECKED.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
    let result = body();
    AFTER_DIRECTORY_CHECKED.with(|slot| *slot.borrow_mut() = None);
    result
}

#[test]
fn opens_regular_files_below_the_root_only() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("a/b")).unwrap();
    fs::write(root.path().join("a/b/file.txt"), "inside").unwrap();
    assert_eq!(read(root.path(), "a/b/file.txt").unwrap(), "inside");
    assert_eq!(read(root.path(), "./a//b/file.txt").unwrap(), "inside");
    for invalid in ["", ".", "../a/b/file.txt", "a/../a/b/file.txt", "/a/b/file.txt", "a\0b"] {
        assert_eq!(
            read(root.path(), invalid).unwrap_err().kind(),
            ErrorKind::InvalidInput,
            "{invalid:?}"
        );
    }
    assert_eq!(read(root.path(), "a/missing.txt").unwrap_err().kind(), ErrorKind::NotFound);
    assert_eq!(read(root.path(), "missing/file.txt").unwrap_err().kind(), ErrorKind::NotFound);
    let directory = read(root.path(), "a/b").unwrap_err();
    assert!(directory.to_string().starts_with("Not a regular file:"), "{directory}");
    let through_file = read(root.path(), "a/b/file.txt/more").unwrap_err();
    assert!(
        through_file.to_string().contains("file.txt is a symlink or not a directory"),
        "{through_file}"
    );
}

#[cfg(unix)]
mod unix {
    use super::super::{LinkIdentity, link_beneath};
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn refuses_a_symlink_at_any_component() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("a")).unwrap();
        fs::write(root.path().join("a/file.txt"), "inside").unwrap();
        symlink(outside.path(), root.path().join("linked")).unwrap();
        symlink(outside.path(), root.path().join("a/nested")).unwrap();
        symlink(root.path().join("a"), root.path().join("alias")).unwrap();
        symlink(outside.path().join("secret.txt"), root.path().join("secret.txt")).unwrap();
        for relative in ["linked/secret.txt", "a/nested/secret.txt", "alias/file.txt"] {
            let error = read(root.path(), relative).unwrap_err();
            assert!(error.to_string().contains("is a symlink or not a directory"), "{relative}: {error}");
        }
        let error = read(root.path(), "secret.txt").unwrap_err();
        assert!(error.to_string().starts_with("Cannot open"), "{error}");
        // The root itself is opened as given, following a link it may be.
        symlink(root.path(), outside.path().join("root")).unwrap();
        assert_eq!(read(&outside.path().join("root"), "a/file.txt").unwrap(), "inside");
    }

    #[test]
    fn a_directory_swapped_for_a_symlink_after_the_check_is_refused() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("a")).unwrap();
        fs::write(root.path().join("a/secret.txt"), "inside").unwrap();
        // The check passes; then, before the read, `a` becomes a link out of the root.
        crate::path(root.path(), "a/secret.txt", false, false).unwrap();
        fs::rename(root.path().join("a"), root.path().join("moved")).unwrap();
        symlink(outside.path(), root.path().join("a")).unwrap();
        let error = crate::read_beneath(root.path(), "a/secret.txt", 1024).unwrap_err();
        assert!(format!("{error:#}").contains("is a symlink or not a directory"), "{error:#}");
    }

    #[test]
    fn a_directory_swapped_while_the_walk_holds_it_is_still_the_one_read() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("held")).unwrap();
        fs::write(root.path().join("held/secret.txt"), "inside").unwrap();
        let (held, moved, target) = (root.path().join("held"), root.path().join("moved"), outside.path().to_path_buf());
        let swapped = std::rc::Rc::new(std::cell::Cell::new(false));
        let done = swapped.clone();
        let text = with_hook(
            move |directory| {
                if directory == held && !done.get() {
                    fs::rename(&held, &moved).unwrap();
                    symlink(&target, &held).unwrap();
                    done.set(true);
                }
            },
            || read(root.path(), "held/secret.txt"),
        );
        assert!(swapped.get());
        // Opened by its path from the root, the file would be the outside one; relative to the held handle it is not.
        assert_eq!(text.unwrap(), "inside");
    }

    #[test]
    fn reads_a_link_target_without_following_a_parent_link() {
        let outside = tempfile::tempdir().unwrap();
        symlink("target", outside.path().join("link")).unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("a")).unwrap();
        symlink("../elsewhere/file", root.path().join("a/link")).unwrap();
        symlink(outside.path(), root.path().join("linked")).unwrap();
        fs::write(root.path().join("a/file"), "").unwrap();
        assert_eq!(read_link_beneath(root.path(), "a/link").unwrap(), Path::new("../elsewhere/file"));
        let long = "x".repeat(1000);
        symlink(&long, root.path().join("a/long")).unwrap();
        assert_eq!(read_link_beneath(root.path(), "a/long").unwrap(), Path::new(&long));
        let error = read_link_beneath(root.path(), "linked/link").unwrap_err();
        assert!(error.to_string().contains("is a symlink or not a directory"), "{error}");
        assert!(
            read_link_beneath(root.path(), "a/file")
                .unwrap_err()
                .to_string()
                .starts_with("Cannot read the link")
        );
    }

    #[test]
    fn a_link_read_says_which_link_it_was() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("a")).unwrap();
        let path = root.path().join("a").join("link");
        symlink("target", &path).unwrap();
        let before = fs::symlink_metadata(&path).unwrap();
        let link = link_beneath(root.path(), "a/link").unwrap();
        assert_eq!(link.target, Path::new("target"));
        assert_eq!(link.identity, Some(LinkIdentity::from(&before)));
        // Another link with the same target in its place is a different link.
        fs::remove_file(&path).unwrap();
        symlink("target", &path).unwrap();
        assert_ne!(
            link_beneath(root.path(), "a/link").unwrap().identity,
            Some(LinkIdentity::from(&before))
        );
    }

    #[test]
    fn search_only_directories_are_walked_as_a_lookup_by_path_walks_them() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path, mode| fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        let root = tempfile::tempdir().unwrap();
        let inner = root.path().join("parent").join("root");
        fs::create_dir_all(inner.join("a").join("b")).unwrap();
        fs::write(inner.join("a").join("b").join("file.txt"), "inside").unwrap();
        symlink(&inner, root.path().join("linked")).unwrap();
        symlink(root.path(), inner.join("a").join("b").join("up")).unwrap();
        // The root and a directory below it may be searched but not read, as a lookup by path allows.
        mode(&inner, 0o111);
        mode(&inner.join("a"), 0o111);
        let read_through = |base: &Path| read(base, "a/b/file.txt");
        let (direct, linked) = (read_through(&inner), read_through(&root.path().join("linked")));
        let refused = read(&inner, "a/b/up/linked/a/b/file.txt").unwrap_err();
        mode(&inner.join("a"), 0o755);
        mode(&inner, 0o755);
        assert_eq!(direct.unwrap(), "inside");
        assert_eq!(linked.unwrap(), "inside");
        // A link below a search-only directory is still refused.
        assert!(refused.to_string().contains("up is a symlink or not a directory"), "{refused}");
    }

    #[test]
    fn a_fifo_is_refused_without_blocking() {
        let root = tempfile::tempdir().unwrap();
        let fifo = std::ffi::CString::new(root.path().join("pipe").to_str().unwrap()).unwrap();
        // SAFETY: `fifo` is NUL-terminated and outlives the call.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        // With no writer, opening the FIFO to read would block unless it is opened without blocking.
        let error = read(root.path(), "pipe").unwrap_err();
        assert!(error.to_string().starts_with("Not a regular file:"), "{error}");
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{GENERIC_WRITE, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE,
    };
    use windows_sys::Win32::System::IO::DeviceIoControl;

    /// `FSCTL_SET_REPARSE_POINT`.
    const SET_REPARSE_POINT: u32 = 0x0009_00A4;

    /// `IO_REPARSE_TAG_MOUNT_POINT`.
    const MOUNT_POINT_TAG: u32 = 0xA000_0003;

    /// Makes a new junction `directory` leading to `target` with `mklink /J`.
    fn junction(directory: &Path, target: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(directory)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    }

    /// Makes the existing, empty directory `directory` a mount point leading to `target` in place, as another process
    /// could while a reader holds it open; `mklink /J` only makes a new one.
    fn mount_point(directory: &Path, target: &Path) {
        let wide = |text: &str| text.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<u8>>();
        let full = target.to_str().unwrap();
        let (substitute, print) = (wide(&format!(r"\??\{full}")), wide(full));
        let length = |bytes: usize| u16::try_from(bytes).unwrap().to_le_bytes();
        let mut buffer = MOUNT_POINT_TAG.to_le_bytes().to_vec();
        buffer.extend(length(8 + substitute.len() + 2 + print.len() + 2));
        buffer.extend([0, 0]);
        buffer.extend(length(0));
        buffer.extend(length(substitute.len()));
        buffer.extend(length(substitute.len() + 2));
        buffer.extend(length(print.len()));
        buffer.extend(&substitute);
        buffer.extend([0, 0]);
        buffer.extend(&print);
        buffer.extend([0, 0]);
        let handle = fs::OpenOptions::new()
            .access_mode(GENERIC_WRITE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(directory)
            .unwrap();
        let mut returned = 0;
        // SAFETY: `buffer` holds the bytes given for the call, and the handle is open.
        let set = unsafe {
            DeviceIoControl(
                handle.as_raw_handle() as HANDLE,
                SET_REPARSE_POINT,
                buffer.as_ptr().cast(),
                u32::try_from(buffer.len()).unwrap(),
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(
            set,
            0,
            "Cannot make {} a mount point: {}",
            directory.display(),
            std::io::Error::last_os_error()
        );
    }

    #[test]
    fn refuses_a_junction_at_any_component() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("a")).unwrap();
        junction(&root.path().join("linked"), outside.path());
        junction(&root.path().join("a").join("nested"), outside.path());
        for relative in ["linked/secret.txt", "a/nested/secret.txt", "a\\nested\\secret.txt"] {
            let error = read(root.path(), relative).unwrap_err();
            assert!(error.to_string().contains("is a symlink or not a directory"), "{relative}: {error}");
        }
        fs::remove_dir(root.path().join("linked")).unwrap();
        fs::remove_dir(root.path().join("a").join("nested")).unwrap();
    }

    #[test]
    fn only_reparse_points_that_name_another_file_are_links() {
        use super::super::platform::surrogate;
        // A symbolic link and a junction name another file or directory.
        assert!(surrogate(0xA000_000C));
        assert!(surrogate(0xA000_0003));
        // Compressed (WOF), deduplicated, cloud and AF_UNIX reparse points are data their filter presents in place.
        for tag in [0x8000_0017, 0x8000_0013, 0x9000_001A, 0x9000_601A, 0x8000_0023] {
            assert!(!surrogate(tag), "{tag:#x}");
        }
    }

    #[test]
    fn a_compressed_file_reads_as_its_contents() {
        use std::os::windows::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a");
        fs::create_dir(&a).unwrap();
        let text = "compressible text ".repeat(4096);
        fs::write(a.join("file.txt"), &text).unwrap();
        // WOF compression makes the file a reparse point its filter decompresses in place.
        let compacted = std::process::Command::new("compact")
            .args(["/c", "/exe:xpress4k"])
            .arg(a.join("file.txt"))
            .output()
            .unwrap();
        assert!(compacted.status.success(), "{}", String::from_utf8_lossy(&compacted.stdout));
        assert_eq!(read(root.path(), "a/file.txt").unwrap(), text);
        // Where the filter shows its reparse point to an open of the file as itself, the file takes the reopen path.
        let attributes = fs::symlink_metadata(a.join("file.txt")).unwrap().file_attributes();
        if attributes & 0x400 == 0 {
            eprintln!(
                "skipped the reopen: the file shows no reparse point ({attributes:#x}); compact said: {}",
                String::from_utf8_lossy(&compacted.stdout)
            );
            return;
        }
        // Between its two opens, the file is replaced by a link out of the checkout: the reopen never follows it.
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let (file, secret) = (a.join("file.txt"), outside.path().join("secret.txt"));
        let swapped = std::rc::Rc::new(std::cell::Cell::new(false));
        let done = swapped.clone();
        super::super::windows::AFTER_OPENED_AS_ITSELF.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move |_: &str| {
                if fs::remove_file(&file).is_ok() && std::os::windows::fs::symlink_file(&secret, &file).is_ok() {
                    done.set(true);
                }
            }));
        });
        let result = read(root.path(), "a/file.txt");
        super::super::windows::AFTER_OPENED_AS_ITSELF.with(|slot| *slot.borrow_mut() = None);
        assert!(swapped.get(), "the file couldn't be replaced while it was open");
        assert!(result.is_err(), "{result:?}");
    }

    /// [`read`] with ordinary files and directories taken for a filter's reparse points, and `between` called between
    /// the two opens of the file `relative` names.
    fn reopened(root: &Path, relative: &str, between: impl Fn() + 'static) -> std::io::Result<String> {
        use super::super::windows::{AFTER_OPENED_AS_ITSELF, PLAIN_AS_DATA};
        PLAIN_AS_DATA.set(true);
        // Directories on the way are reopened too; only the file's own two opens are split.
        let file = relative.rsplit('/').next().unwrap_or(relative).to_owned();
        AFTER_OPENED_AS_ITSELF.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move |name: &str| {
                if name == file {
                    between();
                }
            }));
        });
        let result = read(root, relative);
        AFTER_OPENED_AS_ITSELF.with(|slot| *slot.borrow_mut() = None);
        PLAIN_AS_DATA.set(false);
        result
    }

    #[test]
    fn a_reopened_reparse_point_must_still_be_the_file_opened_as_itself() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a");
        fs::create_dir(&a).unwrap();
        let file = a.join("file.txt");
        fs::write(&file, "inside").unwrap();
        // Unchanged between its two opens, it is the same file, and reads.
        assert_eq!(reopened(root.path(), "a/file.txt", || {}).unwrap(), "inside");
        // Replaced by a link out of the checkout: the reopen never follows it.
        let (swapped, secret) = (file.clone(), outside.path().join("secret.txt"));
        let result = reopened(root.path(), "a/file.txt", move || {
            fs::remove_file(&swapped).unwrap();
            std::os::windows::fs::symlink_file(&secret, &swapped).unwrap();
        });
        assert!(result.is_err(), "{result:?}");
        assert!(fs::symlink_metadata(&file).unwrap().file_type().is_symlink());
        fs::remove_file(&file).unwrap();
        fs::write(&file, "inside").unwrap();
        // Replaced by another regular file: its identity differs, so it isn't read.
        let swapped = file.clone();
        let result = reopened(root.path(), "a/file.txt", move || {
            fs::remove_file(&swapped).unwrap();
            fs::write(&swapped, "other").unwrap();
        });
        assert!(result.is_err(), "{result:?}");
        assert_eq!(fs::read_to_string(&file).unwrap(), "other");
    }

    #[test]
    fn a_file_is_shared_as_the_standard_library_shares_it() {
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a");
        fs::create_dir(&a).unwrap();
        fs::write(a.join("file.txt"), "inside").unwrap();
        // Another handle holds the file for deletion, sharing it with readers and other deleters.
        let other = fs::OpenOptions::new()
            .access_mode(DELETE | FILE_GENERIC_READ)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .open(a.join("file.txt"))
            .unwrap();
        let mut opened = open_beneath(root.path(), "a/file.txt").unwrap();
        // The handle returned doesn't keep the file from being renamed.
        fs::rename(a.join("file.txt"), a.join("moved.txt")).unwrap();
        let mut text = String::new();
        opened.read_to_string(&mut text).unwrap();
        assert_eq!(text, "inside");
        drop(other);
    }

    #[test]
    fn reads_link_targets_as_the_standard_library_does() {
        use std::os::windows::fs::symlink_file;
        let outside = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a");
        fs::create_dir(&a).unwrap();
        fs::write(a.join("file.txt"), "inside").unwrap();
        symlink_file(Path::new("file.txt"), a.join("relative")).unwrap();
        symlink_file(a.join("file.txt"), a.join("absolute")).unwrap();
        junction(&a.join("junction"), outside.path());
        for name in ["relative", "absolute", "junction"] {
            assert_eq!(
                read_link_beneath(root.path(), &format!("a/{name}")).unwrap(),
                fs::read_link(a.join(name)).unwrap(),
                "{name}"
            );
        }
        let error = read_link_beneath(root.path(), "a/file.txt").unwrap_err();
        assert!(error.to_string().contains("file.txt"), "{error}");
        junction(&root.path().join("linked"), &a);
        let error = read_link_beneath(root.path(), "linked/relative").unwrap_err();
        assert!(error.to_string().contains("is a symlink or not a directory"), "{error}");
        fs::remove_dir(a.join("junction")).unwrap();
        fs::remove_dir(root.path().join("linked")).unwrap();
    }

    #[test]
    fn absolute_targets_near_the_legacy_path_limit_read_as_the_standard_library_reads_them() {
        use std::os::windows::fs::symlink_file;
        let root = tempfile::tempdir().unwrap();
        let drive: String = root.path().to_str().unwrap().chars().take(3).collect();
        let mut targets = Vec::new();
        // The verbatim spelling `\\?\` + target, with its NUL, is 259 to 262 UTF-16 units: either side of 260.
        for units in 254..=257 {
            for filler in ["a", "é", "𝄞"] {
                let mut name = String::new();
                while drive.encode_utf16().count() + name.encode_utf16().count() + filler.encode_utf16().count() <= units {
                    name.push_str(filler);
                }
                while drive.encode_utf16().count() + name.encode_utf16().count() < units {
                    name.push('b');
                }
                targets.push(format!("{drive}{name}"));
            }
        }
        // A spelling Windows normalizes (a trailing dot) stays verbatim.
        targets.push(format!("{drive}trailing."));
        for (index, target) in targets.iter().enumerate() {
            let name = format!("link{index}");
            symlink_file(target, root.path().join(&name)).unwrap();
            assert_eq!(
                read_link_beneath(root.path(), &name).unwrap(),
                fs::read_link(root.path().join(&name)).unwrap(),
                "{target}"
            );
        }
    }

    #[test]
    fn a_directory_turned_into_a_mount_point_while_the_walk_holds_it_is_never_followed() {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "outside").unwrap();
        let root = tempfile::tempdir().unwrap();
        let held = root.path().join("held");
        fs::create_dir(&held).unwrap();
        fs::write(held.join("secret.txt"), "inside").unwrap();
        let swapped = std::rc::Rc::new(std::cell::Cell::new(false));
        let (done, directory, target) = (swapped.clone(), held.clone(), outside.path().to_path_buf());
        let result = with_hook(
            move |checked| {
                if checked == directory && !done.get() {
                    // The walk holds `held` without delete sharing, so it can't be renamed or removed: another process
                    // empties it and makes it a mount point in place, after the walk checked it.
                    fs::remove_file(directory.join("secret.txt")).unwrap();
                    mount_point(&directory, &target);
                    done.set(true);
                }
            },
            || read(root.path(), "held/secret.txt"),
        );
        assert!(swapped.get());
        // A walk that opened the file by its path from the root would follow `held` out of the root and read "outside";
        // opened relative to the handle it holds, `held` is still the empty directory it checked.
        assert!(result.is_err(), "{result:?}");
        assert_eq!(fs::read_to_string(held.join("secret.txt")).unwrap(), "outside");
        fs::remove_dir(&held).unwrap();
    }
}
