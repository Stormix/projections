"""The examined revision read from Git's object store, with nothing on disk (`repository.mode` `git-objects`): its tree
listed with `git ls-tree` and its blobs read, on demand, with one `git cat-file --batch`, as the Rust SDK reads them
(packages/extractors/sdk/src/source.rs)."""

import os
import subprocess
import sys
import threading
import weakref

# The tree entries that are files: regular files, executables and symbolic links. A submodule's gitlink, or any other
# special entry, isn't one.
_FILE_MODES = ("100644", "100755", "120000")
# A symbolic link's mode: listed, as Git lists it, but never read.
_SYMLINK = "120000"
# The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more).
_OBJECT_ID_DIGITS = 40
# The file Git reads as an empty configuration on this platform.
_NO_CONFIGURATION = "NUL" if os.name == "nt" else "/dev/null"
# How much of a blob too large to read is dropped at a time.
_SKIP_CHUNK_BYTES = 64 * 1024
# The characters Windows doesn't allow in a file's name; with a trailing dot or space and the reserved device names, the
# runner skips such paths there, and so does reading a Git tree.
_WINDOWS_FORBIDDEN = frozenset('<>:"|?*\\')
_WINDOWS_RESERVED = ("CON", "PRN", "AUX", "NUL")
_WINDOWS_NUMBERED = ("COM", "LPT")
_WINDOWS_PORTS = ("1", "2", "3", "4", "5", "6", "7", "8", "9", "\u00b9", "\u00b2", "\u00b3")
# Held while a request opens its reader, so threads asking at once share one.
_OBJECTS_LOCK = threading.Lock()


def _git(directory, arguments):
    """Git's command line and environment, configured as the runner configures it: no system or global configuration,
    hooks, pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of missing objects."""
    argv = ["git", "--git-dir", directory, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
    environment = {
        **os.environ,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": _NO_CONFIGURATION,
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_NO_LAZY_FETCH": "1",
    }
    return [*argv, *arguments], environment


def _windows_reason(name):
    """Whether Windows can't create the file `name`: a character it doesn't allow, a trailing dot or space, or a reserved
    device name in one of its segments."""
    for segment in name.split("/"):
        if any(character in _WINDOWS_FORBIDDEN or ord(character) < 32 for character in segment):
            return True
        if segment.endswith((".", " ")):
            return True
        stem = segment.split(".")[0].rstrip(" ").upper()
        numbered = stem[:3] in _WINDOWS_NUMBERED and stem[3:] in _WINDOWS_PORTS
        if stem in _WINDOWS_RESERVED or numbered:
            return True
    return False


class GitObjects:
    """A commit's tree in the Git directory `directory`: each file's mode and blob, listed when opened, and blobs read
    on demand."""

    def __init__(self, directory, tree):
        if not isinstance(tree, str) or len(tree) < _OBJECT_ID_DIGITS or any(c not in "0123456789abcdefABCDEF" for c in tree):
            raise ValueError("repository.git.tree must be a Git object ID")
        if not isinstance(directory, str) or not directory:
            raise ValueError("A git-objects request names no repository.git.directory")
        self.directory = directory
        self.tree = tree
        self.entries = self._listed()
        self._batch = None
        # Held across a whole read (starting the batch, the request, its header and its body), so reads from several
        # threads never interleave on the one stream.
        self._lock = threading.Lock()

    def _listed(self):
        """Each file of the tree, by its repository-relative path: its mode and blob."""
        argv, environment = _git(self.directory, ["ls-tree", "-r", "-z", "--full-tree", self.tree])
        try:
            done = subprocess.run(argv, env=environment, stdin=subprocess.DEVNULL, capture_output=True, check=False)
        except OSError as error:
            raise RuntimeError("Could not start git, which reading the revision needs") from error
        if done.returncode != 0:
            # What Git wrote is the run's log, never the failure the extractor reports.
            sys.stderr.write(done.stderr.decode("utf-8", "replace"))
            raise RuntimeError(f"git exited with exit code {done.returncode}")
        try:
            listing = done.stdout.decode("utf-8")
        except UnicodeDecodeError:
            raise RuntimeError("Git tree paths are not UTF-8") from None
        entries = {}
        for line in listing.split("\0"):
            if not line:
                continue
            record, separator, name = line.partition("\t")
            parts = record.split()
            if not separator or len(parts) != 3:
                raise RuntimeError("Invalid Git tree entry")
            mode, kind, blob = parts
            if kind != "blob" or mode not in _FILE_MODES or (os.name == "nt" and _windows_reason(name)):
                continue
            entries[name] = (mode, blob)
        return entries

    def files(self):
        """The tree's files, repository-relative, in byte order."""
        return sorted(self.entries, key=lambda name: name.encode("utf-8", "surrogateescape"))

    def read(self, relative, max_bytes):
        """The bytes of the regular file `relative` (repository-relative), at most `max_bytes`; a symbolic link is
        refused, as reads never follow one."""
        entry = self.entries.get(relative)
        if entry is None:
            raise OSError(f"Cannot open extractor input {relative}")
        mode, blob = entry
        if mode == _SYMLINK:
            raise OSError(f"Not a regular file: {relative}")
        try:
            return self._blob(blob, max_bytes)
        except OSError as error:
            raise OSError(f"Cannot read extractor input {relative}: {error}") from error

    def _blob(self, blob, max_bytes):
        """The blob `blob`, from the `git cat-file --batch` this reader keeps running, one read at a time."""
        with self._lock:
            return self._locked_blob(blob, max_bytes)

    def _locked_blob(self, blob, max_bytes):
        """`_blob`, with the lock held."""
        batch = self._started()
        batch.stdin.write(f"{blob}\n".encode("ascii"))
        batch.stdin.flush()
        header = batch.stdout.readline().decode("utf-8", "replace").split()
        if len(header) != 3 or header[0] != blob or header[1] != "blob":
            raise OSError(f"Git object {blob} is missing from the tree {self.tree}")
        size = int(header[2])
        if size > max_bytes:
            # Consumed, so the next read stays in step.
            self._skip(batch, size + 1)
            raise OSError(f"exceeds {max_bytes} bytes")
        data = batch.stdout.read(size + 1)
        if len(data) != size + 1 or not data.endswith(b"\n"):
            raise OSError(f"Truncated Git object {blob}")
        return data[:-1]

    @staticmethod
    def _skip(batch, count):
        """Reads and drops `count` bytes of the batch's output."""
        while count > 0:
            chunk = batch.stdout.read(min(count, _SKIP_CHUNK_BYTES))
            if not chunk:
                return
            count -= len(chunk)

    def _started(self):
        """The `git cat-file --batch` that reads blob IDs from its standard input, started when first needed."""
        if self._batch is None:
            argv, environment = _git(self.directory, ["cat-file", "--batch"])
            try:
                self._batch = subprocess.Popen(
                    argv, env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
                )
            except OSError as error:
                raise OSError("Could not start git, which reading the revision needs") from error
            # Ended when the reader goes, or at exit, so readers of many revisions don't keep their processes.
            weakref.finalize(self, _stop, self._batch)
        return self._batch


def _stop(batch):
    """Ends a `git cat-file --batch`."""
    try:
        batch.kill()
        batch.wait()
    except OSError:
        pass
