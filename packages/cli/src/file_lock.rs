//! File locks that end when this process lets go of them, whatever it forked meanwhile.
//!
//! [`File::lock`] and its kin lock the open file, not the descriptor: `flock` on Unix, `LockFileEx` on Windows. On
//! Unix, a process forked from this one shares every open file until it runs its program, when its copies close (the
//! standard library opens files close-on-exec). So while a child another thread spawns sits between fork and exec,
//! it holds every lock this process holds, and closing this process's descriptor would leave the lock with the child,
//! for as long as it takes to exec. A [`Held`] lock unlocks the open file before closing it, so it ends with its
//! owner. That takes nothing from anyone entitled to it: a program this process runs never has the descriptor once it
//! runs, so whatever has to outlive the owner is tracked another way (a renderer build's process group, say). On
//! Windows handles aren't inherited, and unlocking first changes nothing.

use std::fs::{File, TryLockError};

/// A file this process locked, unlocked when dropped.
#[derive(Debug)]
pub(crate) struct Held(File);

impl Held {
    /// Waits for the exclusive lock on `file`.
    pub(crate) fn exclusive(file: File) -> std::io::Result<Self> {
        file.lock()?;
        Ok(Self(file))
    }

    /// Waits for a shared lock on `file`.
    pub(crate) fn shared(file: File) -> std::io::Result<Self> {
        file.lock_shared()?;
        Ok(Self(file))
    }

    /// The exclusive lock on `file`, if nothing else holds it.
    pub(crate) fn try_exclusive(file: File) -> Result<Self, TryLockError> {
        file.try_lock()?;
        Ok(Self(file))
    }

    /// The locked file.
    pub(crate) fn file(&self) -> &File {
        &self.0
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        // A lock that can't be released closes with the file, as it would have anyway.
        let _ = self.0.unlock();
    }
}

/// A child forked from another thread and held between fork and exec, as a thread's spawn can be: until it execs, it
/// holds a copy of every descriptor this process had open when it forked, and so their open files' locks.
#[cfg(all(test, unix))]
pub(crate) struct ForkedChild {
    release: std::io::PipeWriter,
    thread: std::thread::JoinHandle<()>,
}

#[cfg(all(test, unix))]
impl ForkedChild {
    /// Returns once the child has forked; it waits in `pre_exec` until [`ForkedChild::exec`].
    pub(crate) fn spawn() -> ForkedChild {
        use std::io::Read;
        use std::os::fd::AsRawFd;
        use std::os::unix::process::CommandExt;
        let (mut ready, ready_writer) = std::io::pipe().unwrap();
        let (release_reader, release) = std::io::pipe().unwrap();
        let (signal, wait) = (ready_writer.as_raw_fd(), release_reader.as_raw_fd());
        let thread = std::thread::spawn(move || {
            let mut command = std::process::Command::new("true");
            // SAFETY: the child only writes to and reads from pipes it inherited, which is async-signal-safe.
            unsafe {
                command.pre_exec(move || {
                    let mut byte = [1u8];
                    libc::write(signal, byte.as_ptr().cast(), 1);
                    libc::read(wait, byte.as_mut_ptr().cast(), 1);
                    Ok(())
                });
            }
            command.status().unwrap();
            drop((ready_writer, release_reader));
        });
        ready.read_exact(&mut [0u8]).unwrap();
        ForkedChild { release, thread }
    }

    /// Lets the child exec, closing its copies of the descriptors, and waits for it.
    pub(crate) fn exec(self) {
        use std::io::Write;
        let ForkedChild { mut release, thread } = self;
        release.write_all(&[1]).unwrap();
        thread.join().unwrap();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn open(path: &std::path::Path) -> File {
        File::options().create(true).truncate(false).write(true).open(path).unwrap()
    }

    #[test]
    fn a_lock_ends_when_dropped_while_a_forked_child_holds_its_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("a.lock");
        let exclusive = Held::exclusive(open(&path)).unwrap();
        let child = ForkedChild::spawn();
        drop(exclusive);
        let again = Held::try_exclusive(open(&path));
        child.exec();
        assert!(again.is_ok(), "the child's copy kept the lock");
    }

    #[test]
    fn dropping_a_shared_lock_leaves_another_holder_s() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("a.lock");
        let (first, second) = (Held::shared(open(&path)).unwrap(), Held::shared(open(&path)).unwrap());
        let child = ForkedChild::spawn();
        drop(first);
        let while_second = Held::try_exclusive(open(&path)).is_err();
        drop(second);
        let after = Held::try_exclusive(open(&path)).is_ok();
        child.exec();
        assert_eq!((while_second, after), (true, true));
    }
}
