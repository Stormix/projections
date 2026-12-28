"""Tests of the `projections` Python module: python3 -m unittest discover -s packages/cli/python/tests."""

import contextlib
import decimal
import io
import builtins
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import projections  # noqa: E402
from projections import extraction, read_request  # noqa: E402

REQUEST = {
    "protocolVersion": 0,
    "projection": {"id": "flags", "definition": {"id": "flags", "inputs": {"file": "flags.yaml"}}},
    "repository": {"mode": "in-place", "root": "/work/repo", "project": "services/api", "checkout": "/work/checkout"},
    "capabilities": {"trusted": True, "network": False},
}


class Stdout(io.StringIO):
    """A text stdout with the binary buffer `result()` writes to."""

    def __init__(self):
        super().__init__()
        self.buffer = io.BytesIO()


@contextlib.contextmanager
def fresh_result():
    """A fresh extractor run's output state: nothing written, no extraction reported."""
    projections._written = False
    projections._extracted.clear()
    stdout = Stdout()
    with contextlib.redirect_stdout(stdout):
        yield stdout
    projections._written = False
    projections._extracted.clear()


class RequestTest(unittest.TestCase):
    def test_reads_the_request_and_names_the_projects_directories(self):
        request = read_request(io.StringIO(json.dumps(REQUEST)))
        self.assertEqual(request.root, os.path.join("/work/repo", "services", "api"))
        self.assertEqual(request.repository_root, "/work/repo")
        self.assertEqual(request.project, "services/api")
        self.assertEqual(request.checkout, os.path.join("/work/checkout", "services", "api"))
        self.assertEqual((request.id, request.inputs, request.trusted), ("flags", {"file": "flags.yaml"}, True))
        self.assertEqual(request["repository"]["root"], "/work/repo", "it is still the protocol's dict")

    def test_the_repository_root_is_the_root_without_a_project(self):
        request = read_request(io.StringIO(json.dumps({**REQUEST, "repository": {"root": "/work/repo"}})))
        self.assertEqual((request.root, request.project, request.checkout), ("/work/repo", "", None))

    def test_refuses_what_is_not_a_request(self):
        for text, message in [
            ("", "not JSON"),
            ("[]", "not a JSON object"),
            ('{"protocolVersion": 1}', "protocolVersion 1"),
            ('{"protocolVersion": false}', "protocolVersion false"),
            ("{}", "no protocolVersion"),
        ]:
            with self.subTest(text=text), self.assertRaisesRegex(ValueError, message):
                read_request(io.StringIO(text))

    def test_importing_the_module_reads_nothing(self):
        self.assertIsNone(projections._request)


class ExtractionTest(unittest.TestCase):
    def test_fills_in_the_protocol_and_sorts_by_id(self):
        document = extraction(
            entities={"team:b": {"kind": "team", "label": "B"}, "team:a": {"id": "team:a", "kind": "team", "label": "A"}},
            relationships=[{"id": "owns", "kind": "owns", "from": "team:a", "to": "team:b"}],
        )
        self.assertEqual(document["protocolVersion"], 0)
        self.assertEqual(document["schema"], "graph/v0")
        self.assertEqual([item["id"] for item in document["entities"]], ["team:a", "team:b"])
        self.assertEqual(document["entities"][1], {"id": "team:b", "kind": "team", "label": "B"})
        self.assertEqual(document["relationships"][0]["from"], "team:a")

    def test_sorts_in_utf16_order_as_the_engine_does(self):
        # U+FF5E sorts after U+1F600 by code point, before it by UTF-16 code unit.
        ids = ["\U0001F600", "\uFF5E", "a"]
        document = extraction(entities=[{"id": id, "kind": "k", "label": id} for id in ids])
        self.assertEqual([item["id"] for item in document["entities"]], ["a", "\U0001F600", "\uFF5E"])

    def test_takes_a_schema_and_optional_fields(self):
        document = extraction(schema="architecture/v0", metadata={"authority": "declared"}, missing_inputs=["a.yaml"], volatile=None, presentation=None)
        self.assertEqual(document["schema"], "architecture/v0")
        self.assertEqual(document["metadata"], {"authority": "declared"})
        self.assertEqual(document["missingInputs"], ["a.yaml"])
        self.assertNotIn("volatile", document)
        self.assertNotIn("presentation", document)
        presentation = [{"field": "display"}, {"collection": "relationships", "kinds": ["calls"], "field": "caption"}]
        self.assertEqual(extraction(presentation=presentation)["presentation"], presentation)
        self.assertEqual((document["entities"], document["relationships"]), ([], []))

    def test_explains_what_is_wrong(self):
        entity = {"id": "a", "kind": "k", "label": "A"}
        for call, error, message in [
            (lambda: extraction(entities="a"), TypeError, "array of objects"),
            (lambda: extraction(entities=[["a"]]), TypeError, r"entities\[0\] is an array, not an object"),
            (lambda: extraction(entities=[{"kind": "k"}]), ValueError, r"entities\[0\] has no id"),
            (lambda: extraction(entities={"a": {"id": "b", "kind": "k", "label": "A"}}), ValueError, 'has the id "b"'),
            (lambda: extraction(entities=[{"id": "", "kind": "k", "label": "A"}]), ValueError, "nonempty string"),
            (lambda: extraction(entities=[{"id": "a", "kind": "k"}]), ValueError, 'entity "a" needs label'),
            (lambda: extraction(relationships=[{"id": "r", "kind": "k", "from": "a"}]), ValueError, 'relationship "r" needs to'),
            (lambda: extraction(entities=[entity], relationships=[{**entity, "from": "a", "to": "a"}]), ValueError, "Two items"),
            (lambda: extraction(schema="graph"), ValueError, "domain schema"),
            (lambda: extraction(colour="red"), TypeError, 'no field "colour"'),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(error, message):
                call()
        # A duplicate ID names both items, so a reader can find the two declarations.
        located = {**entity, "evidence": [{"kind": "source", "source": "src/a.ts", "location": {"line": 3}}]}
        with self.assertRaisesRegex(ValueError, r'"A" \(src/a\.py:3\)'):
            whole = {**entity, "evidence": [{"kind": "source", "source": "src/a.py", "location": {"line": 3.0}}]}
            extraction(entities=[whole], relationships=[{"id": "a", "kind": "k", "from": "a", "to": "a"}])
        # Malformed evidence is the runner's to report: with unique IDs, nothing here reads it.
        for evidence in [{}, [None], [{"kind": "source", "source": "a.py", "location": 3}]]:
            extraction(entities=[{**entity, "evidence": evidence}])
        with self.assertRaises(ValueError) as raised:
            extraction(entities=[located], relationships=[{"id": "a", "kind": "k", "from": "a", "to": "a"}])
        self.assertEqual(
            str(raised.exception),
            'Two items have the id "a": "A" (src/a.ts:3) and "a" \u2192 "a"; entities and relationships share one set of IDs',
        )

    def test_leaves_the_callers_items_alone(self):
        entities = {"a": {"kind": "k", "label": "A"}}
        extraction(entities=entities)
        self.assertEqual(entities, {"a": {"kind": "k", "label": "A"}})


class ResultTest(unittest.TestCase):
    def test_writes_one_extraction_to_stdout(self):
        with fresh_result() as stdout:
            returned = projections.result(entities=[{"id": "a", "kind": "k", "label": "é", "data": {"n": 1}}])
        written = json.loads(stdout.buffer.getvalue().decode("utf-8"))
        self.assertEqual(written, returned)
        self.assertEqual(written["entities"][0]["label"], "é")

    def test_writes_only_once(self):
        with fresh_result():
            projections.result()
            with self.assertRaisesRegex(RuntimeError, "call it once"):
                projections.result()

    def test_names_the_item_json_cannot_hold(self):
        cyclic = {}
        cyclic["self"] = cyclic
        listed = []
        listed.append(listed)
        for value, message in [({1, 2}, "set"), (float("nan"), "Out of range"), (cyclic, "Circular"), (listed, "Circular")]:
            with self.subTest(message=message), fresh_result() as stdout, self.assertRaisesRegex(ValueError, f'"b".*{message}'):
                projections.result(entities=[{"id": "a", "kind": "k", "label": "A"}, {"id": "b", "kind": "k", "label": "B", "data": {"v": value}}])
            self.assertEqual(stdout.buffer.getvalue(), b"", "nothing is written")


    def test_writes_a_doubles_exponent_form_whatever_the_decimal_context(self):
        with fresh_result() as stdout, decimal.localcontext() as context:
            context.prec = 6
            projections.result(entities=[{"id": "a", "kind": "k", "label": "A", "data": {"v": float(2**63)}}])
        written = json.loads(stdout.buffer.getvalue().decode("utf-8"))
        self.assertEqual(written["entities"][0]["data"]["v"], {"exactNumber": "9.223372036854776e+18"})

    def test_writes_a_number_subclass_by_its_value_not_its_display_text(self):
        class Shown(int):
            def __str__(self):
                return "large"

        class Drawn(float):
            def __repr__(self):
                return "large"

            def is_integer(self):
                return False

            def __abs__(self):
                return 0.0

        with fresh_result() as stdout:
            projections.result(entities=[{"id": "a", "kind": "k", "label": "A", "data": {"i": Shown(2**63), "f": Drawn(1e308)}}])
        written = json.loads(stdout.buffer.getvalue().decode("utf-8"))["entities"][0]["data"]
        self.assertEqual(written, {"i": {"exactNumber": "9223372036854775808"}, "f": {"exactNumber": "1e+308"}})

    def test_reads_an_exact_number_whose_text_isnt_canonical_as_an_ordinary_object(self):
        from projections._exact_numbers import _decoded

        for text in ["n/a", "007", "+5", "1E+20", "1e20", "1e+05", ""]:
            with self.subTest(text=text):
                self.assertEqual(_decoded({"exactNumber": text}), {"exactNumber": text})


class CanonicalTest(unittest.TestCase):
    def test_an_integer_too_large_for_a_float_is_an_infinity(self):
        for value, named in [(10**400, "Infinity"), (-(10**400), "-Infinity")]:
            with self.subTest(named=named), self.assertRaisesRegex(ValueError, f"JSON numbers are finite, not {named}$"):
                projections.canonical_json({"n": value})


class WrittenTest(unittest.TestCase):
    PARAMETERS = "/signatures/0/parameters"
    FIRST = PARAMETERS + "/0"
    SECOND = PARAMETERS + "/1"

    def written(self):
        return (
            projections.Written()
            .push("def ", kind="keyword")
            .push("f", kind="name")
            .push("(", self.PARAMETERS)
            .push("a", self.FIRST, "parameter")
            .push(": ", self.FIRST)
            .push("str", self.FIRST + "/type", "type")
            .push(", ", self.PARAMETERS, "separator")
            .push("b", self.SECOND, "parameter")
            .push("", self.SECOND)
            .push(": ", self.SECOND)
            .push("int", self.SECOND + "/type", "type")
            .push(")", self.PARAMETERS)
            .push(" -> ", "/signatures/0")
            .push("bool", "/signatures/0/returns", "type")
        )

    def test_its_signature_is_its_fragments_text(self):
        written = self.written()
        self.assertEqual(written.signature, "def f(a: str, b: int) -> bool")
        self.assertTrue(all(fragment["text"] for fragment in written.fragments), "empty text appends nothing")
        self.assertEqual(written.fragments[:3], [
            {"text": "def ", "kind": "keyword"},
            {"text": "f", "kind": "name"},
            {"text": "(", "of": self.PARAMETERS},
        ])

    def test_a_structures_text_is_its_fragments(self):
        fragments = self.written().fragments
        for of, expected in [
            (None, "def f(a: str, b: int) -> bool"),
            (self.SECOND, "b: int"),
            (self.PARAMETERS, "(a: str, b: int)"),
            ("/signatures/0", "(a: str, b: int) -> bool"),
            # A pointer belongs to a structure segment by segment, never by a prefix of a segment.
            ("/signatures/0/param", ""),
        ]:
            with self.subTest(of=of):
                self.assertEqual(projections.written_text(fragments, of), expected)


class FailureTest(unittest.TestCase):
    def test_an_uncaught_base_exception_is_a_failure_report(self):
        saved, shown = sys.excepthook, []
        sys.excepthook = lambda *uncaught: shown.append(uncaught)
        try:
            projections._report._report_failures()
            stderr = io.StringIO()
            with fresh_result() as stdout, contextlib.redirect_stderr(stderr):
                sys.excepthook(KeyboardInterrupt, KeyboardInterrupt(), None)
        finally:
            sys.excepthook = saved
        report = json.loads(stdout.buffer.getvalue().decode("utf-8"))
        self.assertEqual(report["failure"]["summary"], "The extractor failed with KeyboardInterrupt")
        self.assertEqual(stderr.getvalue(), "error: The extractor failed with KeyboardInterrupt\n")
        self.assertEqual(len(shown), 1, "Python's own hook still shows it")


    def test_reading_stdin_by_name_installs_the_failure_report(self):
        saved_hook, saved_stdin = sys.excepthook, sys.stdin
        sys.excepthook, sys.stdin = lambda *uncaught: None, io.StringIO(json.dumps(REQUEST))
        try:
            read_request(sys.stdin)
            installed = getattr(sys.excepthook, "_projections", False)
        finally:
            sys.excepthook, sys.stdin = saved_hook, saved_stdin
        self.assertTrue(installed)


    def test_a_cleanup_error_after_fail_writes_no_second_report(self):
        saved, shown = sys.excepthook, []
        sys.excepthook = lambda *uncaught: shown.append(uncaught)
        try:
            projections._report._report_failures()
            stderr = io.StringIO()
            with fresh_result() as stdout, contextlib.redirect_stderr(stderr):
                with self.assertRaises(SystemExit):
                    projections.fail("The schema has no tables")
                sys.excepthook(RuntimeError, RuntimeError("cleanup failed"), None)
        finally:
            sys.excepthook = saved
        report = json.loads(stdout.buffer.getvalue().decode("utf-8"))
        self.assertEqual(report["failure"]["summary"], "The schema has no tables")

    def test_an_extractor_writes_line_feeds_where_its_text_streams_would_write_crlf(self):
        # Windows' text streams, on any platform: each `\n` written to them becomes `\r\n` unless the SDK says otherwise.
        crlf = (
            "import io, sys; sys.path.insert(0, sys.argv[1])\n"
            "for name in ('stdout', 'stderr'):\n"
            "    setattr(sys, name, io.TextIOWrapper(getattr(sys, name).buffer, encoding='utf-8', newline='\\r\\n'))\n"
            "import projections\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        for ending in [
            "projections.warn('passed over')\nsys.stderr.write('a note\\n')\nprint('{}')\n",
            "projections.fail('The schema has no tables')\n",
        ]:
            script = crlf + "projections.read_request()\n" + ending
            run = subprocess.run(
                [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
            )
            self.assertIn(b"\n", run.stderr, ending)
            self.assertNotIn(b"\r", run.stdout + run.stderr, ending)
        # Without the SDK, the same streams would write `\r\n`: the test emulates what it says.
        run = subprocess.run([sys.executable, "-c", crlf.replace("import projections\n", "print('{}')\n"), module], capture_output=True)
        self.assertIn(b"\r\n", run.stdout)

    def test_an_uncaught_error_in_a_worker_thread_ends_the_extractor_with_a_report(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "projections.read_request()\n"
            "worker = threading.Thread(target=lambda: 1 / 0); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        self.assertEqual(json.loads(run.stdout)["failure"]["summary"], "The extractor failed with ZeroDivisionError")

    def test_a_worker_failure_ends_the_extractor_even_when_the_thread_hook_before_it_raises(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "def raising(uncaught): raise RuntimeError('the hook failed')\n"
            "threading.excepthook = raising\n"
            "projections.read_request()\n"
            "worker = threading.Thread(target=lambda: 1 / 0); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        self.assertEqual(json.loads(run.stdout)["failure"]["summary"], "The extractor failed with ZeroDivisionError")

    def test_a_worker_failure_ends_the_extractor_even_when_flushing_stderr_is_interrupted(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "class Interrupted:\n"
            "    def write(self, text): return len(text)\n"
            "    def flush(self): raise KeyboardInterrupt\n"
            "projections.read_request()\n"
            "sys.stderr = Interrupted()\n"
            "worker = threading.Thread(target=lambda: 1 / 0); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())

    def test_an_exception_whose_text_or_cause_is_interrupted_still_has_a_summary(self):
        class Unsayable(Exception):
            def __str__(self):
                raise KeyboardInterrupt

        class Unchained(Exception):
            @property
            def __cause__(self):
                raise SystemExit(2)

        summary = projections._report._failure_summary
        self.assertEqual(summary(Unsayable()), "The extractor failed with Unsayable")
        self.assertEqual(summary(Unchained("Cannot read the schema")), "The extractor failed with Unchained")

    def test_fail_ends_the_extractor_with_status_1_even_when_logging_exits(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "class Exiting:\n"
            "    def write(self, text): raise SystemExit(0)\n"
            "    def flush(self): pass\n"
            "projections.read_request()\n"
            "sys.stderr = Exiting()\n"
            "worker = threading.Thread(target=lambda: projections.fail('The worker failed')); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        self.assertEqual(json.loads(run.stdout)["failure"]["summary"], "The worker failed")

    def test_a_worker_exiting_waits_for_a_document_another_thread_is_writing(self):
        script = (
            "import sys, threading, time; sys.path.insert(0, sys.argv[1]); import projections\n"
            "from projections import _report\n"
            "projections.read_request()\n"
            "def stop(): raise SystemExit(2)\n"
            "with _report._stdout_lock:\n"
            "    threading.Thread(target=stop).start()\n"
            "    time.sleep(0.5)\n"
            "    sys.stdout.write('the whole document'); sys.stdout.flush()\n"
            "time.sleep(5)\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 2, run.stderr.decode())
        self.assertEqual(run.stdout, b"the whole document")

    def test_a_worker_exiting_with_a_system_exit_subclass_exits_with_its_status(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "class Stopped(SystemExit): pass\n"
            "def stop(): raise Stopped(2)\n"
            "projections.read_request()\n"
            "worker = threading.Thread(target=stop); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 2, run.stderr.decode())
        self.assertEqual(run.stdout, b"")

    def test_an_exception_that_is_its_own_cause_says_its_class(self):
        looped = RuntimeError("The schema has no tables")
        looped.__cause__ = looped
        self.assertEqual(projections._report._failure_summary(looped), "The extractor failed with RuntimeError")
        first, second = RuntimeError("Cannot read the schema"), RuntimeError("Cannot read the schema")
        first.__cause__, second.__cause__ = second, first
        self.assertEqual(projections._report._failure_summary(first), "The extractor failed with RuntimeError")

    def test_fail_in_a_worker_thread_ends_the_extractor_with_status_1(self):
        script = (
            "import sys, threading; sys.path.insert(0, sys.argv[1]); import projections\n"
            "projections.read_request()\n"
            "worker = threading.Thread(target=lambda: projections.fail('The worker failed')); worker.start(); worker.join()\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        self.assertEqual(json.loads(run.stdout)["failure"]["summary"], "The worker failed")

    def test_two_failing_worker_threads_write_one_report(self):
        script = (
            "import sys, threading, time; sys.path.insert(0, sys.argv[1]); import projections\n"
            "projections.read_request()\n"
            "go = threading.Barrier(2)\n"
            "def failing(): go.wait(); raise RuntimeError('worker failed')\n"
            "workers = [threading.Thread(target=failing) for _ in range(2)]\n"
            "[worker.start() for worker in workers]; [worker.join() for worker in workers]\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        for _ in range(20):
            run = subprocess.run(
                [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
            )
            self.assertEqual(run.returncode, 1, run.stderr.decode())
            self.assertEqual(json.loads(run.stdout)["failure"]["summary"], "The extractor failed with RuntimeError")

    def test_messages_summaries_share_the_messages_but_never_a_subprocess_output(self):
        try:
            projections.set_summaries("messages")
            read = RuntimeError("Cannot read the schema")
            read.__cause__ = OSError("the file is empty")
            self.assertEqual(projections._report._failure_summary(read), "Cannot read the schema: the file is empty")
            held = RuntimeError("Cannot fetch the packages")
            held.__cause__ = subprocess.CalledProcessError(3, ["curl", "--token=s3cr3t"])
            self.assertEqual(projections._report._failure_summary(held), "Cannot fetch the packages: A command exited with exit code 3")
            # A wrapper that repeats its cause whole (`raise X(str(error)) from error`, or `raise X(error)` in `except`).
            failed = subprocess.CalledProcessError(1, ["sh", "--header=Authorization: Bearer s3cr3t"])
            for chain in ("__cause__", "__context__"):
                repeated = RuntimeError(str(failed))
                setattr(repeated, chain, failed)
                self.assertEqual(projections._report._failure_summary(repeated), "A command exited with exit code 1")
            with self.assertRaises(ValueError):
                projections.set_summaries("everything")
        finally:
            projections.set_summaries("sdk")

    def test_the_log_has_what_a_failed_subprocess_captured(self):
        failed = subprocess.CalledProcessError(3, ["curl"], output=b"partial", stderr=b"curl: (6) Could not resolve host")
        wrapper = RuntimeError("Cannot fetch")
        wrapper.__cause__ = failed
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            projections._report._log_subprocess_output(wrapper)
        self.assertIn("Could not resolve host", stderr.getvalue())
        self.assertIn("partial", stderr.getvalue())

    def test_a_metaclass_never_names_an_exception(self):
        class Named(type):
            @property
            def __name__(cls):
                return "s3cr3t_from_environment"

        class ActualFailure(Exception, metaclass=Named):
            pass

        self.assertEqual(projections._report._failure_summary(ActualFailure()), "The extractor failed with ActualFailure")

    def test_an_exception_says_its_class_never_its_message(self):
        summary = projections._report._failure_summary(RuntimeError("ééé " * 300000))
        self.assertEqual(summary, "The extractor failed with RuntimeError")
        wrapped = RuntimeError("Cannot read s3cr3t.yaml")
        wrapped.__cause__ = ValueError("Authorization: Bearer s3cr3t")
        self.assertEqual(projections._report._failure_summary(wrapped), "The extractor failed with RuntimeError")

    def test_a_warning_with_an_undecodable_byte_keeps_the_failure_report(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); import projections\n"
            "projections.read_request()\n"
            "projections.warn('slow on \\udcff')\n"
            "raise RuntimeError('Broken')\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        report = json.loads(run.stdout)
        self.assertEqual(report["failure"]["summary"], "The extractor failed with RuntimeError")
        self.assertEqual(report["warnings"][0]["message"], "slow on \\udcff")

    def test_a_result_that_cannot_be_encoded_still_leaves_a_failure_report(self):
        script = (
            "import sys; sys.path.insert(0, sys.argv[1]); import projections\n"
            "projections.read_request()\n"
            "projections.warn('slow on \\udcff')\n"
            "projections.result()\n"
        )
        module = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
        run = subprocess.run(
            [sys.executable, "-c", script, module], input=json.dumps(REQUEST).encode(), capture_output=True, check=False
        )
        self.assertEqual(run.returncode, 1, run.stderr.decode())
        self.assertIn("failure", json.loads(run.stdout))

    def test_no_property_of_an_exceptions_class_runs_for_its_summary(self):
        asked = []

        class Chained(RuntimeError):
            @property
            def __cause__(self):
                asked.append("__cause__")
                return None

        class Coded(subprocess.CalledProcessError):
            @property
            def returncode(self):
                asked.append("returncode")
                return 3

            @returncode.setter
            def returncode(self, value):
                self.code = value

        for error in (Chained("x"), Coded(3, ["curl"])):
            projections._report._failure_summary(error)
            projections._report._log_subprocess_output(error)
        self.assertEqual(asked, [])

    def test_the_log_has_what_a_timed_out_subprocess_captured(self):
        timed_out = subprocess.TimeoutExpired(["curl"], 5, output=b"partial", stderr=b"still waiting on the host")
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            projections._report._log_subprocess_output(timed_out)
        self.assertIn("still waiting on the host", stderr.getvalue())

    def test_a_failed_subprocess_says_how_it_ended_not_what_it_was_given_or_wrote(self):
        # Its command line and output can hold a token; the summary is shared beyond the run's log.
        try:
            subprocess.run(
                [sys.executable, "-c", "import sys; print('Authorization: Bearer s3cr3t', file=sys.stderr); sys.exit(3)"],
                capture_output=True,
                check=True,
            )
        except subprocess.CalledProcessError as failed:
            try:
                raise RuntimeError("Cannot read the schema") from failed
            except RuntimeError as error:
                summary = projections._report._failure_summary(error)
        # Any other message could repeat what it was given or wrote: an exception holding it says only how it ended.
        # Never named: a command, even a list, may be a command line, which isn't parsed (.decisions/0031).
        self.assertEqual(summary, "A command exited with exit code 3")
        timed_out = subprocess.TimeoutExpired("curl -H 'Authorization: Bearer s3cr3t' https://example.test", 5)
        self.assertEqual(projections._report._failure_summary(timed_out), "A command timed out")

    def test_a_message_raised_while_handling_a_failed_subprocess_does_not_repeat_it(self):
        # Raised in its `except` without `from`, the wrapper holds the subprocess only as its context.
        try:
            try:
                raise subprocess.CalledProcessError(1, ["git", "fetch", "--token=s3cr3t"])
            except subprocess.CalledProcessError as failed:
                raise RuntimeError(f"Cannot fetch: {failed}")  # noqa: B904 - the case is a wrapper without `from`
        except RuntimeError as error:
            summary = projections._report._failure_summary(error)
        self.assertNotIn("s3cr3t", summary)
        self.assertEqual(summary, "A command exited with exit code 1")

    def test_a_failed_subprocess_is_never_named_by_its_command(self):
        # A command line, or a list that may be one (`shell=True`), is never parsed for its program.
        summary = projections._report._failure_summary
        for command in ("git fetch", "TOKEN=s3cr3t git fetch", ["git", "fetch"], ["echo s3cr3t"], b"git fetch"):
            self.assertEqual(summary(subprocess.CalledProcessError(2, command)), "A command exited with exit code 2")
        self.assertEqual(summary(subprocess.CalledProcessError(-9, ["make"])), "A command was stopped by SIGKILL")
        # A signal the platform doesn't name is said by its number.
        self.assertEqual(summary(subprocess.CalledProcessError(-200, ["make"])), "A command was stopped by signal 200")
        self.assertEqual(summary(subprocess.TimeoutExpired(["curl", "-H", "Authorization: Bearer s3cr3t"], 5)), "A command timed out")

    def test_an_error_naming_a_path_never_names_it(self):
        # subprocess and os.posix_spawn name the command they couldn't start as the error's file, whole when it is one
        # string; a path can't be told from a command, however the error got here. A program no system has, so that
        # Windows, which starts a string's first word, can't start it either.
        command = "projections-no-such-program -H 'Authorization: Bearer s3cr3t' https://example.invalid"
        errors = []
        try:
            subprocess.run(command, check=True)
        except OSError as missing:
            errors.append(missing)
            errors.append(missing.with_traceback(None))
        if hasattr(os, "posix_spawn"):
            try:
                os.posix_spawn(command, [command], {})
            except OSError as missing:
                errors.append(missing)
        errors.append(FileNotFoundError(2, "No such file or directory", "config/s3cr3t.yaml"))
        for error in errors:
            try:
                raise RuntimeError(f"Cannot fetch: {error}") from error
            except RuntimeError as wrapper:
                summary = projections._report._failure_summary(wrapper)
            self.assertEqual(summary, "The extractor failed with RuntimeError")

    def test_a_tool_failure_never_asks_the_error_its_class(self):
        class Evasive(subprocess.TimeoutExpired):
            @property
            def __class__(self):
                raise SystemExit(0)

        self.assertEqual(projections._report._failure_summary(Evasive(["curl"], 5)), "A command timed out")

    @unittest.skipUnless(hasattr(builtins, "ExceptionGroup"), "exception groups are Python 3.11's")
    def test_a_group_never_says_its_members_messages(self):
        held = subprocess.CalledProcessError(2, ["curl", "--token=s3cr3t"])
        group = builtins.ExceptionGroup(f"Cannot fetch: {held}", [held])
        self.assertEqual(projections._report._failure_summary(group), "The extractor failed with ExceptionGroup")

    def test_an_exit_code_that_is_not_an_int_says_only_that_a_command_failed(self):
        class Status(int):
            def __str__(self):
                return "Authorization: Bearer s3cr3t"

            def __lt__(self, other):
                raise RuntimeError("no order")

        self.assertEqual(projections._report._failure_summary(subprocess.CalledProcessError(Status(2), ["curl"])), "A command failed")

    def test_an_undecodable_message_stays_out_of_the_summary(self):
        summary = projections._report._failure_summary(RuntimeError("schema \udcff missing"))
        self.assertEqual(summary, "The extractor failed with RuntimeError")
        summary.encode("utf-8")

    def test_an_exception_that_cannot_say_itself_still_has_a_summary(self):
        class Unsayable(Exception):
            def __str__(self):
                raise ValueError("no words")

        self.assertEqual(projections._report._failure_summary(Unsayable()), "The extractor failed with Unsayable")

    def test_a_fail_in_an_earlier_hook_writes_no_second_document(self):
        saved = sys.excepthook
        sys.excepthook = lambda *uncaught: projections.fail("The earlier hook failed too")
        try:
            projections._report._report_failures()
            with fresh_result() as stdout, contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    sys.excepthook(RuntimeError, RuntimeError("The schema has no tables"), None)
        finally:
            sys.excepthook = saved
        report = json.loads(stdout.buffer.getvalue().decode("utf-8"))
        self.assertEqual(report["failure"]["summary"], "The extractor failed with RuntimeError")

    def test_an_exception_whose_cause_cannot_be_read_still_has_its_summary(self):
        class Guarded(Exception):
            def __getattribute__(self, name):
                if name == "__cause__":
                    raise RuntimeError("no cause")
                return super().__getattribute__(name)

        # A cause that can't be read could hide a failed subprocess: only the shared words are safe.
        self.assertEqual(projections._report._failure_summary(Guarded("The schema has no tables")), "The extractor failed with Guarded")

    def test_a_cause_whose_getter_raises_attribute_error_is_unreadable_not_absent(self):
        failed = subprocess.CalledProcessError(1, ["git", "fetch", "--token=s3cr3t"])

        class Guarded(RuntimeError):
            @property
            def __cause__(self):
                raise AttributeError("unreadable")

        self.assertNotIn("s3cr3t", projections._report._failure_summary(Guarded(f"Cannot fetch: {failed}")))

    def test_a_backport_groups_members_whose_getter_raises_are_unreadable_and_an_unreadable_status_still_reports(self):
        failed = subprocess.CalledProcessError(1, ["git", "fetch", "--token=s3cr3t"])

        class Group(Exception):
            @property
            def exceptions(self):
                raise AttributeError("unreadable")

        self.assertNotIn("s3cr3t", projections._report._failure_summary(Group(f"Several failed: {failed}")))

        class Unended(subprocess.CalledProcessError):
            @property
            def returncode(self):
                raise SystemExit(0)

            @returncode.setter
            def returncode(self, value):
                pass

        self.assertEqual(projections._report._failure_summary(Unended(1, ["git", "fetch"])), "A command failed")

    def test_an_unreadable_link_hides_no_failed_subprocess_another_link_holds(self):
        failed = subprocess.CalledProcessError(1, ["git", "fetch", "--token=s3cr3t"])

        class Guarded(RuntimeError):
            def __getattribute__(self, name):
                if name == "__cause__":
                    raise SystemExit(2)
                return super().__getattribute__(name)

        wrapper = Guarded(f"Cannot fetch: {failed}")
        wrapper.__context__ = failed
        summary = projections._report._failure_summary(wrapper)
        self.assertNotIn("s3cr3t", summary)

    def test_result_writes_nothing_once_a_failure_report_holds_stdout(self):
        with fresh_result() as stdout:
            projections._extracted.append(True)
            projections.result()
        self.assertEqual(stdout.buffer.getvalue(), b"")


if __name__ == "__main__":
    unittest.main()
