"""Tests of reading a commit from Git objects (`repository.mode` `git-objects`), with nothing on disk:
python3 -m unittest discover -s packages/cli/python/tests."""

import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from projections import ExtractorInputError, Request  # noqa: E402
from projections import _subject  # noqa: E402

# A blob's ID that no repository holds, for a submodule's gitlink.
GITLINK = "0123456789abcdef0123456789abcdef01234567"


def git(root, *arguments):
    environment = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
    done = subprocess.run(["git", *arguments], cwd=root, env=environment, capture_output=True, check=True)
    return done.stdout.decode("utf-8").strip()


def remove(directory):
    """Removes `directory`, its Git objects included: Git writes them read-only, which Windows won't delete."""
    for parent, _, names in os.walk(directory):
        for name in names:
            os.chmod(os.path.join(parent, name), stat.S_IREAD | stat.S_IWRITE)
    shutil.rmtree(directory)


def can_link():
    directory = tempfile.mkdtemp()
    try:
        os.symlink("target", os.path.join(directory, "link"))
        return True
    except (OSError, NotImplementedError):
        return False
    finally:
        shutil.rmtree(directory)


class GitObjectsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(remove, self.root)
        git(self.root, "init", "-q")
        for name, data in [("a.txt", b"alpha"), ("src/b.json", b'{"b": 1}'), ("src/c/d.py", b"x = 1\n"), ("big.bin", b"0123456789")]:
            path = os.path.join(self.root, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as file:
                file.write(data)
        self.linked = can_link()
        if self.linked:
            os.symlink("a.txt", os.path.join(self.root, "link"))
        git(self.root, "add", "-A")
        # A submodule's gitlink is no file of the revision.
        git(self.root, "update-index", "--add", "--cacheinfo", f"160000,{GITLINK},sub")
        self.tree = git(self.root, "write-tree")
        # Nothing on disk is read: the working tree goes.
        for name in os.listdir(self.root):
            if name != ".git":
                path = os.path.join(self.root, name)
                if os.path.isdir(path) and not os.path.islink(path):
                    shutil.rmtree(path)
                else:
                    os.remove(path)

    def request(self, project="", scope=None, tree=None):
        repository = {
            "mode": "git-objects",
            "git": {"directory": os.path.join(self.root, ".git"), "tree": tree or self.tree},
            "project": project,
        }
        if scope is not None:
            repository["scope"] = scope
        definition = {"id": "objects"}
        return Request({"protocolVersion": 0, "projection": {"id": "objects", "definition": definition}, "repository": repository})

    def test_the_tree_is_listed_and_its_files_read(self):
        request = self.request()
        listed = ["a.txt", "big.bin", *(["link"] if self.linked else []), "src/b.json", "src/c/d.py"]
        self.assertEqual(request.files(), listed)
        self.assertEqual(request.read_text("src/b.json"), '{"b": 1}')
        self.assertEqual(request.read_bytes("./src/c/../c/d.py"), b"x = 1\n")
        with self.assertRaises(ExtractorInputError) as raised:
            request.read_text("sub")
        self.assertEqual(str(raised.exception), "sub is not a file of the examined revision (it doesn't exist, or Git ignores it)")

    def test_a_symlink_is_listed_but_never_read(self):
        if not self.linked:
            self.skipTest("this platform can't create a symbolic link")
        with self.assertRaises(OSError) as raised:
            self.request().read_bytes("link")
        self.assertEqual(str(raised.exception), "Not a regular file: link")

    def test_a_file_over_the_bound_is_refused_and_the_next_read_stays_in_step(self):
        request = self.request()
        with self.assertRaises(OSError) as raised:
            request.read_bytes("big.bin", max_bytes=4)
        self.assertEqual(str(raised.exception), "Cannot read extractor input big.bin: exceeds 4 bytes")
        self.assertEqual(request.read_text("a.txt"), "alpha")
        self.assertEqual(request.read_bytes("big.bin", max_bytes=10), b"0123456789")

    def test_a_scope_narrows_the_files_and_refuses_reads_outside_it(self):
        request = self.request(scope=["src"])
        self.assertEqual(request.files(), ["src/b.json", "src/c/d.py"])
        with self.assertRaises(ExtractorInputError) as raised:
            request.read_text("a.txt")
        self.assertIn("outside its declared scope", str(raised.exception))

    def test_a_nested_project_reads_its_files_relative_to_it(self):
        request = self.request(project="src")
        self.assertEqual(request.files(), ["b.json", "c/d.py"])
        self.assertEqual(request.read_text("b.json"), '{"b": 1}')
        self.assertEqual(request.read_text("../a.txt"), "alpha")

    def test_the_subject_is_checked_against_the_tree(self):
        saved = dict(_subject._subject, missing=set(_subject._subject["missing"]))
        self.addCleanup(lambda: (_subject._subject.clear(), _subject._subject.update(saved)))
        request = self.request()
        self.assertTrue(request.subject_exists("src"))
        self.assertFalse(request.subject_exists("gone.txt"))
        self.assertTrue(request.subject_matches("**/*.py"))
        self.assertTrue(request.subject_matches_any(["*.md", "src/*.json"]))

    def test_there_is_no_directory_on_disk(self):
        request = self.request()
        for read in (lambda: request.root, lambda: request.resolve_path("a.txt")):
            with self.assertRaises(RuntimeError) as raised:
                read()
            self.assertEqual(
                str(raised.exception), "This request has no repository.root, so the extractor can't read the examined revision"
            )
        self.assertIsNone(request.checkout)

    def test_a_readers_git_process_ends_with_the_reader(self):
        import gc

        from projections._objects import GitObjects

        reader = GitObjects(os.path.join(self.root, ".git"), self.tree)
        name = next(name for name, (mode, _) in reader.entries.items() if mode.startswith("100"))
        reader.read(name, 1 << 20)
        batch = reader._batch
        self.assertIsNone(batch.poll())
        del reader
        gc.collect()
        self.assertIsNotNone(batch.poll())

    def test_a_tree_that_is_not_an_object_id_is_refused(self):
        with self.assertRaises(ValueError) as raised:
            self.request(tree="HEAD").files()
        self.assertEqual(str(raised.exception), "repository.git.tree must be a Git object ID")


if __name__ == "__main__":
    unittest.main()


class ConcurrentReadsTest(unittest.TestCase):
    def test_reads_from_several_threads_each_get_their_own_files_bytes(self):
        import random
        import threading

        root = tempfile.mkdtemp()
        self.addCleanup(remove, root)
        git(root, "init", "-q")
        # Sizes past a pipe's buffer, so interleaved requests would split one file's bytes across another's read.
        expected = {f"f{index}.bin": bytes([index % 251]) * (1 + index * 3001) for index in range(48)}
        for name, data in expected.items():
            with open(os.path.join(root, name), "wb") as file:
                file.write(data)
        git(root, "add", "-A")
        tree = git(root, "write-tree")
        repository = {"mode": "git-objects", "git": {"directory": os.path.join(root, ".git"), "tree": tree}, "project": ""}
        request = Request({"protocolVersion": 0, "projection": {"id": "objects", "definition": {"id": "objects"}}, "repository": repository})
        wrong, readers = [], []

        def read_all(seed):
            names = list(expected) * 4
            random.Random(seed).shuffle(names)
            readers.append(request._objects())
            for name in names:
                try:
                    if request.read_bytes(name) != expected[name]:
                        wrong.append(name)
                except OSError as error:
                    wrong.append(f"{name}: {error}")

        # Threads switch as often as the interpreter allows, so an unguarded exchange would interleave.
        interval = sys.getswitchinterval()
        sys.setswitchinterval(1e-6)
        self.addCleanup(sys.setswitchinterval, interval)
        threads = [threading.Thread(target=read_all, args=(seed,)) for seed in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(wrong, [])
        # Every thread shares the one reader the first opened.
        self.assertEqual(len({id(reader) for reader in readers}), 1)
