"""Tests of the `projections` module's repository paths: python3 -m unittest discover -s packages/cli/python/tests."""

import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from projections import ExtractorInputError, Request  # noqa: E402
from projections import _paths  # noqa: E402


def request_for(root, project="", scope=None):
    """A request for the materialized revision at `root`, its definition in `project`, scoped to `scope` if given."""
    repository = {"root": root, "project": project, "mode": "materialized"}
    if scope is not None:
        repository["scope"] = scope
    return Request({"protocolVersion": 0, "projection": {"id": "paths", "definition": {"id": "paths"}}, "repository": repository})


def can_link():
    directory = tempfile.mkdtemp()
    try:
        os.symlink(directory, os.path.join(directory, "link"))
        return True
    except (OSError, NotImplementedError):
        return False
    finally:
        shutil.rmtree(directory)


class PathsTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        os.makedirs(os.path.join(self.root, "api", "src"))
        os.makedirs(os.path.join(self.root, "web"))
        for name, data in [("api/src/app.py", b"print('hi')\n"), ("web/index.html", b"<p>"), ("api/bin.dat", b"\xff\xfe")]:
            with open(os.path.join(self.root, *name.split("/")), "wb") as file:
                file.write(data)

    def test_a_project_path_may_leave_the_project_but_never_the_repository(self):
        request = request_for(self.root, "api")
        self.assertEqual(request.repository_path("./src//app.py"), "api/src/app.py")
        self.assertEqual(request.repository_path("../web/index.html"), "web/index.html")
        self.assertEqual(request.repository_path("."), "api")
        for outside in ["../../etc/passwd", "/etc/passwd", "a\0b"]:
            with self.assertRaisesRegex(ExtractorInputError, "Path must stay within the repository") as raised:
                request.repository_path(outside)
            self.assertEqual(raised.exception.path, outside)
        with self.assertRaises(ExtractorInputError):
            _paths.normalize("a/../b")

    def test_reads_the_revisions_own_files_within_the_scope(self):
        request = request_for(self.root, "api", scope=["api"])
        self.assertEqual(request.read_text("src/app.py"), "print('hi')\n")
        self.assertEqual(request.resolve_path("src"), os.path.join(self.root, "api", "src"))
        self.assertEqual(request.resolve_path("src/new.py", allow_missing=True), os.path.join(self.root, "api", "src", "new.py"))
        with self.assertRaisesRegex(ExtractorInputError, r"outside its declared scope \(api\)"):
            request.read_bytes("../web/index.html")
        with self.assertRaisesRegex(ExtractorInputError, "Cannot access extractor input api/src/gone.py"):
            request.read_bytes("src/gone.py")
        with self.assertRaisesRegex(OSError, "exceeds 3 bytes"):
            request.read_bytes("src/app.py", max_bytes=3)
        with self.assertRaisesRegex(OSError, "Cannot read UTF-8 extractor input bin.dat"):
            request.read_text("bin.dat")
        with self.assertRaisesRegex(ExtractorInputError, "parent must be a directory"):
            request.resolve_path("bin.dat/x")

    def test_a_file_of_the_tree_that_the_revision_lacks_is_refused(self):
        listing = os.path.join(self.root, "listing.json")
        with open(listing, "w", encoding="utf-8") as file:
            file.write('["api/src/app.py"]')
        request = request_for(self.root)
        request["repository"]["files"] = {"file": listing}
        self.assertEqual(request.read_bytes("api/src/app.py"), b"print('hi')\n")
        with self.assertRaisesRegex(ExtractorInputError, "web/index.html is not a file of the examined revision"):
            request.read_bytes("web/index.html")

    def test_a_refusal_names_the_path_as_the_extractor_gave_it(self):
        request = request_for(self.root, "api")
        with self.assertRaises(ExtractorInputError) as raised:
            request.resolve_path("./src/../gone.py")
        self.assertEqual((str(raised.exception), raised.exception.path), ("Cannot access extractor input api/gone.py", "./src/../gone.py"))

    def test_the_repository_root_must_exist_too(self):
        gone = os.path.join(self.root, "gone")
        with self.assertRaisesRegex(ExtractorInputError, "Cannot access extractor input"):
            request_for(gone).resolve_path(".")
        self.assertEqual(request_for(gone).resolve_path(".", allow_missing=True), gone)
        self.assertEqual(request_for(self.root).resolve_path("."), self.root)

    def test_a_scope_changed_in_place_is_read_again(self):
        request = request_for(self.root, scope=["web"])
        with self.assertRaisesRegex(ExtractorInputError, "outside its declared scope"):
            request.read_bytes("api/src/app.py")
        request["repository"]["scope"].append("api/src")
        self.assertEqual(request.read_bytes("api/src/app.py"), b"print('hi')\n")

    def test_a_directory_in_a_files_place_is_no_file_to_read(self):
        descriptors = len(os.listdir("/dev/fd")) if os.path.isdir("/dev/fd") else None
        with self.assertRaisesRegex(OSError, "Not a regular file"):
            _paths.read_beneath(self.root, "api/src")
        if descriptors is not None:
            self.assertEqual(len(os.listdir("/dev/fd")), descriptors, "the descriptor it opened is closed")

    @unittest.skipUnless(os.name == "nt", "a drive is a path's start only on Windows")
    def test_a_drive_anywhere_in_a_path_leaves_the_repository_on_windows(self):
        for outside in ["src/C:/Windows", "C:x", "file.txt:stream"]:
            with self.assertRaisesRegex(ExtractorInputError, "Path must stay within the repository"):
                request_for(self.root).resolve_path(outside)

    @unittest.skipUnless(can_link(), "this platform can't make symlinks here")
    def test_a_symlink_is_never_followed(self):
        outside = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, outside)
        with open(os.path.join(outside, "secret"), "w", encoding="utf-8") as file:
            file.write("s3cr3t")
        os.symlink(outside, os.path.join(self.root, "api", "linked"))
        os.symlink(os.path.join(outside, "secret"), os.path.join(self.root, "api", "secret"))
        request = request_for(self.root, "api")
        for path in ["linked/secret", "secret"]:
            with self.assertRaisesRegex(ExtractorInputError, "may not traverse symlinks"):
                request.read_bytes(path)
        # A directory swapped for a symlink after it was checked isn't read through either.
        os.rename(os.path.join(self.root, "api", "src"), os.path.join(self.root, "api", "moved"))
        os.symlink(outside, os.path.join(self.root, "api", "src"))
        with open(os.path.join(outside, "app.py"), "w", encoding="utf-8") as file:
            file.write("s3cr3t")
        with self.assertRaises(OSError):
            _paths.read_beneath(self.root, "api/src/app.py")


if __name__ == "__main__":
    unittest.main()


class SubjectMatchesAnyTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root)
        os.makedirs(os.path.join(self.root, "src", "shop"))
        with open(os.path.join(self.root, "src", "shop", "other.py"), "w") as file:
            file.write("")

    def matched(self, request, patterns):
        """Whether `patterns` match, and the extraction's missing inputs and presence."""
        import projections
        from projections.testing import isolated

        def check():
            found = request.subject_matches_any(patterns)
            written = projections.extraction()
            return found, written.get("missingInputs"), written.get("presence")

        return isolated(check)

    def test_an_alternative_outside_the_scope_is_left_out_unless_every_one_is(self):
        alternatives = ["src/shop/settings.py", "src/shop/settings/__init__.py"]
        # The scope lists one alternative's file: the other isn't checked, and the subject is absent, not an error.
        scoped = request_for(self.root, scope=["src/shop/settings.py", "src/shop/other.py"])
        self.assertEqual(self.matched(scoped, alternatives), (False, ["src/shop/settings.py"], "absent"))
        # Without a scope, each alternative the revision lacks is missing.
        self.assertEqual(
            self.matched(request_for(self.root), alternatives), (False, sorted(alternatives), "absent")
        )
        # Only a matching alternative is an anchor.
        self.assertEqual(
            self.matched(request_for(self.root), ["src/shop/other.py", "src/shop/missing.py"]), (True, None, "present")
        )
        with self.assertRaisesRegex(ValueError, "is outside the declared scope"):
            self.matched(request_for(self.root, scope=["web"]), alternatives)
