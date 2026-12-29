"""The Python a project requires (`requires`), the interpreter that may parse it (`interpreter`) and the TOML its manifest
is: the rules `python-api/src/requires.rs` and `interpreter.rs` test in Rust."""

import os
import tempfile
import unittest

from projections_python._toml import TomlError, loads
from projections_python.api.interpreter import InterpreterError, _absolute, _checkouts, _config_value, _split_path, resolve
from projections_python.api.requires import Requirement, declared, oldest, unmet


class RequiresTest(unittest.TestCase):
    def test_the_oldest_python_a_specifier_accepts_is_its_highest_lower_bound(self):
        self.assertEqual(oldest(">=3.14,<4.0"), (3, 14))
        self.assertEqual(oldest(">= 3.10, != 3.11.*"), (3, 10))
        self.assertEqual(oldest("~=3.12.1"), (3, 12))
        self.assertEqual(oldest("==3.11.*"), (3, 11))
        self.assertEqual(oldest(">3.9,>=3.10"), (3, 10))
        self.assertEqual(oldest(">=3.13.0rc1"), (3, 13))
        # Poetry's caret and alternatives.
        self.assertEqual(oldest("^3.11"), (3, 11))
        self.assertEqual(oldest(">=3.8,<3.9 || >=3.10"), (3, 8))
        self.assertEqual(oldest("3.14"), (3, 14))
        self.assertEqual(oldest("3.14.*"), (3, 14))
        # A component past the largest Rust reads, however many digits, has no bound; leading zeros don't count.
        self.assertIsNone(oldest(">=3." + "9" * 5000))
        self.assertIsNone(oldest(">=3.18446744073709551616"))
        self.assertEqual(oldest(">=3." + "0" * 5000 + "12"), (3, 12))
        # Only upper bounds or exclusions: any older Python is accepted.
        for specifier in ("<3.13", "!=3.10.*", "*", "<3.8 || >=3.10"):
            self.assertIsNone(oldest(specifier), specifier)

    def test_an_interpreter_older_than_the_requirement_is_unmet_naming_the_input(self):
        requirement = Requirement("backend/pyproject.toml", ">=3.14,<4.0")
        message = unmet(requirement, "python3", "Python 3.12.3\n")
        self.assertTrue(
            message.startswith("backend/pyproject.toml requires Python >=3.14,<4.0, but python3 is Python 3.12"), message
        )
        self.assertIn("install Python 3.14 or newer and set inputs.python", message)
        self.assertIsNone(unmet(requirement, "python3", "Python 3.14.0"))
        # Newer than the upper bound still parses; the micro version doesn't change syntax.
        self.assertIsNone(unmet(requirement, "python3", "Python 4.0.1"))
        micro = Requirement(requirement.file, ">=3.12.4")
        self.assertIsNone(unmet(micro, "python3", "Python 3.12.3"))
        self.assertIsNone(unmet(micro, "python3", "not a version"))

    def test_the_requirement_is_read_from_pyproject_then_setup_cfg_then_setup_py(self):
        def none(file):
            return None

        pep621 = {"project": {"requires-python": ">=3.14"}}
        self.assertEqual(declared(pep621, "backend", none), Requirement("backend/pyproject.toml", ">=3.14"))
        poetry = {"tool": {"poetry": {"dependencies": {"python": "^3.11"}}}}
        self.assertEqual(declared(poetry, "", none).specifier, "^3.11")
        unset = {"project": {"name": "acme"}}
        sources = {
            "setup.cfg": "[metadata]\nname = acme\n\n[options]\npackages = find:\npython_requires = >=3.10\n",
            "lib/setup.py": "setup(\n    name='acme',\n    python_requires = '>=3.9',\n)\n",
        }
        self.assertEqual(declared(unset, "", sources.get), Requirement("setup.cfg", ">=3.10"))
        self.assertEqual(declared(unset, "lib", sources.get), Requirement("lib/setup.py", ">=3.9"))
        self.assertIsNone(declared(unset, "", none))
        self.assertIsNone(declared(None, "", lambda file: "setup(python_requires=MINIMUM)\n"))

    def test_setup_files_are_read_past_continuation_lines_and_comments(self):
        continued = "[options]\npython_requires =\n    >=3.14\n    # not yet 4\n    ,<4\npackages = find:\n"
        self.assertEqual(declared(None, "", {"setup.cfg": continued}.get).specifier, ">=3.14 ,<4")
        commented = (
            "# python_requires='>=3.14' once we drop 3.9\n# see python_requires below\nsetup(\n"
            "    tests_python_requires='>=3.13',\n    python_requires='>=3.9',  # python_requires='>=3.12'\n)\n"
        )
        self.assertEqual(declared(None, "", {"setup.py": commented}.get).specifier, ">=3.9")


class TomlTest(unittest.TestCase):
    def test_a_manifest_that_isnt_toml_fails_at_its_line_and_column(self):
        self.assertEqual(loads('[project]\nname = "acme"\n'), {"project": {"name": "acme"}})
        with self.assertRaises(TomlError) as raised:
            loads('[project]\nname = "acme\n')
        self.assertEqual((raised.exception.line, raised.exception.column), (2, 13))
        self.assertNotIn("(at line", raised.exception.message)


class InterpreterTest(unittest.TestCase):
    def test_an_interpreter_inside_the_repository_is_refused_however_it_is_named(self):
        with tempfile.TemporaryDirectory() as scratch:
            scratch = os.path.realpath(scratch)
            repository = os.path.join(scratch, "repository")
            tools = os.path.join(scratch, "tools")
            os.makedirs(os.path.join(repository, "bin"))
            os.makedirs(tools)
            for directory in (os.path.join(repository, "bin"), tools):
                with open(os.path.join(directory, "python3"), "w", encoding="utf-8") as file:
                    file.write("#!/bin/sh\n")
            repositories = [repository]
            path = os.pathsep.join([os.path.join(repository, "bin"), tools])
            # On PATH, one in the repository is passed over; named by its absolute path or a relative one, it is refused.
            self.assertEqual(resolve("python3", path, repositories), os.path.join(tools, "python3"))
            with self.assertRaises(InterpreterError):
                resolve("python3", os.path.join(repository, "bin"), repositories)
            with self.assertRaises(InterpreterError):
                resolve(os.path.join(repository, "bin", "python3"), None, repositories)
            with self.assertRaises(InterpreterError):
                resolve("bin/python3", path, repositories)
            # Outside it, it is found.
            self.assertEqual(resolve("python3", tools, repositories), os.path.join(tools, "python3"))
            with self.assertRaises(InterpreterError):
                resolve("python9", tools, repositories)
            # A link outside the repository to an interpreter inside it is refused too.
            if hasattr(os, "symlink") and os.name != "nt":
                os.symlink(os.path.join(repository, "bin", "python3"), os.path.join(tools, "python"))
                with self.assertRaises(InterpreterError):
                    resolve("python", tools, repositories)
                # So is a virtual environment's interpreter, a link out to the machine's, in a checkout reached through
                # a link to it.
                os.makedirs(os.path.join(repository, ".venv", "bin"))
                os.symlink(os.path.join(tools, "python3"), os.path.join(repository, ".venv", "bin", "python3"))
                os.symlink(repository, os.path.join(scratch, "alias"))
                with self.assertRaises(InterpreterError):
                    resolve("python3", os.path.join(scratch, "alias", ".venv", "bin"), repositories)

    def test_a_git_directorys_checkouts_are_its_superprojects_its_core_worktree_and_its_linked_worktrees(self):
        with tempfile.TemporaryDirectory() as scratch:
            parent = os.path.join(scratch, "parent")
            # A submodule's Git directory, in its superproject's .git, names its own checkout as core.worktree.
            module = os.path.join(parent, ".git", "modules", "child")
            os.makedirs(os.path.join(module, "worktrees", "linked"))
            with open(os.path.join(module, "config"), "wb") as file:
                file.write(b"[core] # checkout settings\n\tbare = false\n\tworktree = ../../../child\n")
            # A linked worktree, whose path Git writes as it is, any bytes on Unix.
            name = b"else\xffwhere" if os.name != "nt" else b"elsewhere"
            elsewhere = os.path.join(os.fsencode(scratch), name)
            with open(os.path.join(module, "worktrees", "linked", "gitdir"), "wb") as file:
                file.write(os.path.join(elsewhere, b".git") + b"\n")
            self.assertEqual(
                _checkouts(module), [parent, os.path.join(module, "../../../child"), os.fsdecode(elsewhere)]
            )

    def test_a_config_value_is_read_as_git_reads_it(self):
        for raw, read in [
            (b"../../../child", b"../../../child"),
            (b'"../project #one"', b"../project #one"),
            (b'../a\\"b\\\\c ; comment', b'../a"b\\c'),
            (b'  "../spaced  " # comment', b"../spaced  "),
            (b"../tab\\there", b"../tab\there"),
        ]:
            with self.subTest(raw=raw):
                self.assertEqual(_config_value(raw), read)

    def test_a_windows_search_path_drops_its_quotes_as_rust_does(self):
        self.assertEqual(
            _split_path('C:\\Windows;"C:\\Program Files\\Python";"D:\\a;b";', True),
            ["C:\\Windows", "C:\\Program Files\\Python", "D:\\a;b", ""],
        )
        self.assertEqual(_split_path('/usr/bin:"/opt/x"', False), ["/usr/bin", '"/opt/x"'])

    def test_an_absolute_directory_is_one_rust_takes_for_absolute(self):
        self.assertTrue(_absolute("C:\\Tools", True))
        self.assertTrue(_absolute("\\\\server\\share\\Tools", True))
        # Relative to the current drive, or to the drive's current directory: not absolute.
        self.assertFalse(_absolute("\\Tools", True))
        self.assertFalse(_absolute("C:Tools", True))
        self.assertFalse(_absolute("tools", True))
        self.assertTrue(_absolute("/usr/bin", False))
        self.assertFalse(_absolute("bin", False))

    def test_a_relative_path_entry_is_passed_over_and_an_absolute_one_after_it_found(self):
        with tempfile.TemporaryDirectory() as scratch:
            scratch = os.path.realpath(scratch)
            for directory in ("tools", "machine"):
                os.makedirs(os.path.join(scratch, directory))
                with open(os.path.join(scratch, directory, "python3"), "w", encoding="utf-8") as file:
                    file.write("#!/bin/sh\n")
            machine = os.path.join(scratch, "machine")
            caller = os.getcwd()
            os.chdir(scratch)
            # Back out before the directory goes: Windows won't remove the working directory.
            try:
                found = resolve("python3", os.pathsep.join(["tools", machine]), [])
                with self.assertRaises(InterpreterError):
                    resolve("python3", "tools", [])
            finally:
                os.chdir(caller)
            self.assertEqual(found, os.path.join(machine, "python3"))

if __name__ == "__main__":
    unittest.main()
