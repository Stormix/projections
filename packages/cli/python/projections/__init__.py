"""Write a Projections extractor in Python without handling its protocol.

    from projections import request, result

    entities = {}
    for name in sorted(os.listdir(request.root)):
        entities[f"directory:{name}"] = {"kind": "directory", "label": name}
    result(entities=entities)

`request` is the extractor request, read from stdin the first time it is used,
with accessors for what extractors usually read. `result()` writes the
extraction to stdout: entities and relationships, as lists or as dicts keyed by
ID, in order of ID, with the protocol's fields filled in. `warn()` reports
something about the revision without failing, and `fail()` ends the extractor
with why it failed, so Projections names that rather than a line of stderr.

Projections puts this module on PYTHONPATH when it runs a custom extractor, so
there is nothing to install; `projections __python-path` prints its directory,
to run an extractor by hand. Underneath, an extractor reads one JSON request on
stdin and writes one JSON extraction on stdout, which any language can do
without it (docs/contracts/extractors.md). Python 3.9 or later; standard library
only.
"""

import json
import os
import sys

from ._canonical import canonical_json
from ._contract import DEFAULT_SCHEMA, MAX_BASIS_PART_BYTES, MAX_BASIS_PARTS, MAX_WARNINGS, PROTOCOL_VERSION
from ._exact_numbers import _with_exact_numbers
from ._extraction import extraction
from ._files import _listed, _listed_before, _walk
from ._generations import Generations, basis, basis_digest, generations, sha256
from . import _paths
from ._messages import _quoted, _say
from ._objects import _OBJECTS_LOCK
from ._objects import GitObjects as _GitObjects
from ._paths import MAX_READ_BYTES, ExtractorInputError
from ._pipeline import Context, Entry, Graph, Namespace, Pipeline, Stage, StageFailedError, relationship_id, stage_names
from ._publish import _over_bound, _publish, _publish_to
from ._report import _extracted, _report_failures, _stdout_lock, _warnings, fail, log, set_summaries, warn
from ._streams import _lf_output
from ._subject import _anchor, _anchor_name, _glob, _matches_any, _require_in_scope
from ._tokens import TOKEN_ESTIMATORS, estimate_tokens
from ._tools import (
    ToolError,
    ToolFailedError,
    ToolNotStartedError,
    ToolOutput,
    ToolOutputTooLargeError,
    _granted,
    _max_tool_output,
    _run_tool,
    _tool_environment,
)
from ._written_form import Written, written_text

__all__ = [
    "DEFAULT_SCHEMA",
    "MAX_BASIS_PARTS",
    "MAX_READ_BYTES",
    "MAX_BASIS_PART_BYTES",
    "MAX_WARNINGS",
    "PROTOCOL_VERSION",
    "TOKEN_ESTIMATORS",
    "Context",
    "Entry",
    "ExtractorInputError",
    "Generations",
    "Graph",
    "Namespace",
    "Pipeline",
    "Request",
    "Stage",
    "StageFailedError",
    "ToolError",
    "ToolFailedError",
    "ToolNotStartedError",
    "ToolOutput",
    "ToolOutputTooLargeError",
    "Written",
    "basis",
    "basis_digest",
    "canonical_json",
    "estimate_tokens",
    "extraction",
    "fail",
    "generations",
    "log",
    "read_request",
    "relationship_id",
    "request",
    "result",
    "set_summaries",
    "sha256",
    "stage_names",
    "warn",
    "written_text",
]

# The mode in which the runner gives the revision as Git objects, with nothing on disk.
_GIT_OBJECTS = "git-objects"


class Request(dict):
    """The extractor request: the protocol's JSON object, as a dict, with accessors.

    `request["repository"]["root"]` and the rest of the protocol still work.
    """

    @property
    def repository(self):
        """`repository`: where the examined revision is and what it is."""
        return self.get("repository") or {}

    @property
    def project(self):
        """The definition's project, relative to the repository's root and `/`-separated; `""` for the root."""
        return self.repository.get("project") or ""

    @property
    def repository_root(self):
        """The examined revision's root directory (`repository.root`)."""
        root = self.repository.get("root")
        if not isinstance(root, str) or not root:
            raise RuntimeError(_say("no_root"))
        return root

    @property
    def root(self):
        """The project's directory in the examined revision: read its files here, and give evidence relative to it."""
        return _within(self.repository_root, self.project)

    def files(self):
        """The project's files in the examined revision, project-relative, `/`-separated and in byte order.

        Only those in `repository.scope` when it declares one. They are the revision's own files, what Git lists for it
        (a commit's tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output
        the definition declares (`repository.buildOutputs`), even where Git ignores it. The runner lists them before
        any prepare step runs (`repository.files`), so they are the same in every workspace mode, and installed
        dependencies and generated files are never among them, though they stay on disk to read by path. List the
        revision's files with this rather than walking `root` or running `git ls-files` yourself, which fails in a copy.
        A commit the runner gives as Git objects (`repository.mode` `git-objects`), with no `root`, is listed from its
        tree, and `read_bytes()` and `read_text()` read its files from the same objects.
        """
        # Listed from the repository's root, so a revision from before a nested project existed has no files in it.
        names = self._revision_names()
        scope = self.repository.get("scope")
        prefix = f"{self.project}/" if self.project else ""

        def in_scope(path):
            return scope is None or any(path == entry or path.startswith(entry + "/") for entry in scope)

        files = {path[len(prefix) :] for path in names if path.startswith(prefix) and in_scope(path)}
        return sorted(files, key=lambda name: name.encode("utf-8", "surrogateescape"))

    def _revision_names(self):
        """The revision's own files, repository-relative, with the build outputs the definition declares: what `files()`
        lists, before it narrows them to the project and the scope."""
        listing = (self.repository.get("files") or {}).get("file")
        if listing:
            names = _listed_before(listing)
        elif self.repository.get("mode") == _GIT_OBJECTS:
            names = self._objects().files()
        elif self.repository.get("mode") == "materialized":
            names = _walk(self.repository_root)
        else:
            names = _listed(self.repository_root)
        return [*names, *(self.repository.get("buildOutputs") or [])]

    def repository_path(self, relative):
        """`relative`, a path in the project, as a repository-relative `/`-separated path: `..` may leave the project,
        but never the repository, which raises `ExtractorInputError`."""
        return _paths.join(self.project, relative)

    def resolve_path(self, relative, *, allow_missing=False):
        """Where `relative`, a path in the project, is on disk: in the revision's directory, reached through directories
        alone, never a symlink, and existing unless `allow_missing`; else `ExtractorInputError` says why. Use it for a
        directory to run a tool in; read files with `read_bytes()` or `read_text()`."""
        normalized = self.repository_path(relative)
        return _paths.resolve(self.repository_root, normalized, allow_missing=allow_missing, given=relative)

    def read_bytes(self, relative, max_bytes=MAX_READ_BYTES):
        """The bytes of `relative`, a file of the revision (a path in the project), at most `max_bytes`. It is never
        read through a symlink, and only when it is one of the revision's own files: within the declared scope, and
        among its files (a file Git ignores in a checkout isn't one). A path refused raises `ExtractorInputError`,
        saying why; a file that can't be read, or holds more than `max_bytes`, raises `OSError`."""
        normalized = self.repository_path(relative)
        scope = self.repository.get("scope")
        if scope is not None:
            # A scope's globs can list thousands of paths: indexed once for the scope as it is, each read checks the
            # path and its parents. The runner writes each repository-relative and `/`-separated.
            key = tuple(scope)
            cached = getattr(self, "_scope_index", None)
            if cached is None or cached[0] != key:
                cached = (key, {"/".join(part for part in entry.split("/") if part not in ("", ".")) for entry in key})
                self._scope_index = cached
            parts = normalized.split("/")
            if not any("/".join(parts[:end]) in cached[1] for end in range(1, len(parts) + 1)):
                raise _paths.ExtractorInputError(
                    f"The extractor read {normalized}, outside its declared scope ({', '.join(key)}); "
                    "declare it in the definition's scope",
                    relative,
                )
        objects = self.repository.get("mode") == _GIT_OBJECTS
        # A symlink is refused before the listing is read, so the refusal says why; Git objects refuse one when read.
        if not objects:
            _paths.resolve(self.repository_root, normalized, given=relative)
        if not hasattr(self, "_revision"):
            self._revision = {_paths.normalize(name) for name in self._revision_names()}
        if normalized not in self._revision:
            raise _paths.ExtractorInputError(
                f"{normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)", relative
            )
        if objects:
            return self._objects().read(normalized, max_bytes)
        return _paths.read_beneath(self.repository_root, normalized, max_bytes)

    def _objects(self):
        """The examined commit's Git objects, in `git-objects` mode (`repository.git`), opened once, whichever thread
        asks first."""
        with _OBJECTS_LOCK:
            if not hasattr(self, "_git_objects"):
                git = self.repository.get("git") or {}
                self._git_objects = _GitObjects(git.get("directory"), git.get("tree"))
        return self._git_objects

    def read_text(self, relative):
        """`relative`, a UTF-8 file of the revision (a path in the project, at most `MAX_READ_BYTES`), read as
        `read_bytes()` reads it. A leading byte order mark is kept; a file that isn't UTF-8 raises `OSError`."""
        data = self.read_bytes(relative)
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError as error:
            raise OSError(f"Cannot read UTF-8 extractor input {relative}") from error

    def subject_exists(self, path):
        """Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema
        file), is one of the project's `files()` or a folder holding some.

        `result()` reports the subject's `presence`: `absent` when no anchor checked exists (the extraction must then
        have no items, and names those anchors in `missingInputs`), else `present`, when anchors checked beside one that
        exists, such as a fallback location, aren't missing. Don't check inputs whose absence leaves the subject in
        place this way.
        """
        name = _anchor_name(path)
        _require_in_scope(name, self.project, self.repository)
        files = self._listing()
        exists = not name or any(file == name or file.startswith(name + "/") for file in files)
        _anchor(name, exists)
        return exists

    def subject_matches(self, pattern):
        """`subject_exists()` for a glob anchor: whether `pattern` (`*` within a folder, `**` across folders, `?` one
        character) matches one of the project's `files()`. One that matches none is a missing input when no anchor
        exists. Like a path anchor, a pattern without a wildcard outside a declared scope is an error; one with a
        wildcard is matched within the scope."""
        name = _anchor_name(pattern, glob=True)
        _require_in_scope(name, self.project, self.repository, glob=True)
        expression = _glob(name)
        matches = any(expression.match(file) for file in self._listing())
        _anchor(name, matches)
        return matches

    def subject_matches_any(self, patterns):
        """`subject_matches()` for alternative globs an extractor discovers its subject with when its inputs don't name
        it, such as `**/*.csproj` and `**/*.fsproj`: whether any matches one of the project's `files()`. Those that
        match are the anchors, so an alternative the revision doesn't use isn't recorded as missing; when none matches,
        every one is. An alternative without a wildcard outside a declared scope isn't one this extractor can check, so
        it is left out, and it is an error only when every one is."""
        return _matches_any(self, patterns)

    def _listing(self):
        if not hasattr(self, "_files"):
            self._files = self.files()
        return self._files

    @property
    def checkout(self):
        """The project's directory where its dependencies (a virtualenv, node_modules) are installed, or None."""
        checkout = self.repository.get("checkout")
        return _within(checkout, self.project) if isinstance(checkout, str) and checkout else None

    @property
    def cache_directory(self):
        """The custom extractor's own cache directory for its projection (also PROJECTIONS_EXTRACTOR_CACHE), or None:
        kept across runs and revisions for what it builds and downloads, never its extractions."""
        directory = (self.get("cache") or {}).get("directory")
        return directory if isinstance(directory, str) and directory else None

    @property
    def id(self):
        """The projection's ID."""
        return (self.get("projection") or {}).get("id")

    @property
    def definition(self):
        """The projection's definition."""
        return (self.get("projection") or {}).get("definition") or {}

    @property
    def inputs(self):
        """The definition's `inputs`, or `{}`."""
        return self.definition.get("inputs") or {}

    @property
    def trusted(self):
        """Whether the run is trusted (`--trust`)."""
        return (self.get("capabilities") or {}).get("trusted") is True

    def require_trust(self):
        """Fails unless the run is trusted (`--trust`): call it immediately before running ecosystem tools or repository
        code. `run()` calls it unless told the tool runs no repository code."""
        if not self.trusted:
            raise PermissionError(
                f"{self.definition.get('id') or 'Extractor'} executes ecosystem tools or repository code; review it "
                "and pass --trust."
            )

    @property
    def max_tool_output(self):
        """The most a tool may write to stdout: what the extractor itself may write, the definition's
        `execution.maxOutputBytes` (`DEFAULT_STDOUT` unless it says otherwise, never more than `MAX_STDOUT`)."""
        return _max_tool_output(self.definition)

    @property
    def granted_variables(self):
        """The names of the environment variables the definition grants its tools (`execution.environment`)."""
        return _granted(self.definition)

    def tool_environment(self, names=None):
        """The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`, the temporary
        directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and user
        folder stand-ins) plus each of `names` (by default the definition's grants) this process has, all with this
        process's values."""
        return _tool_environment(self.granted_variables if names is None else names)

    def run(
        self,
        tool,
        arguments=(),
        *,
        purpose=None,
        cwd=None,
        stdin=None,
        environment=None,
        max_stdout=None,
        require_trust=True,
    ):
        """Runs `tool` (a path, or a name found on `PATH`) with `arguments`, each passed as it is, never through a
        shell, and waits for it; returns a `ToolOutput`.

        It checks trust first (unless `require_trust` is false, for a tool that runs no repository code), and runs in
        the project's directory unless `cwd` names another, with `tool_environment()` and `environment` over it, its
        stdout bounded by `max_tool_output` (and `max_stdout`, never more), reading `stdin` (a str as UTF-8, or bytes).
        When it fails it raises a `ToolError` (`ToolNotStartedError`, `ToolFailedError`, `ToolOutputTooLargeError`),
        which a failure's summary says only in the SDK's words, led by `purpose`: what the extractor was doing, in your
        words (`purpose="Building the application"` gives `Building the application failed: npm exited with exit code
        1`), in either summaries mode. The summary is shared beyond the run's log: you are responsible for `purpose`
        holding no tool output and no secret. A blank one is none."""
        if require_trust:
            self.require_trust()
        extraction = self.max_tool_output
        # The run's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        capped = max_stdout is not None and max_stdout < extraction
        limit = max_stdout if capped else extraction
        settings = {**self.tool_environment(), **(environment or {})}
        cwd = cwd or self.root
        return _run_tool(tool, list(arguments), cwd, stdin, settings, limit, purpose, extraction if capped else None)

    def estimate_tokens(self, text, family=None):
        """Estimates how many tokens a language model counts in `text`, with the estimator version and family the
        definition's `tokens` names (`family` overrides its family). A definition without `tokens` is an error: the
        version is never implicit, so an extraction's estimates are the same in every release."""
        settings = self.definition.get("tokens")
        if not settings:
            raise ValueError(_say("tokens_need_estimator", function="estimate_tokens"))
        return estimate_tokens(text, estimator=settings["estimator"], family=family or settings.get("family"))


def _within(directory, project):
    return os.path.join(directory, *project.split("/")) if project else directory


def read_request(stream=None):
    """Reads the extractor request from `stream` (default: stdin) and returns it as a `Request`."""
    if stream is None:
        stream = sys.stdin
    if stream is sys.stdin:
        # An extractor reads its request from stdin; from there on, an exception it doesn't catch is its failure report,
        # and what it writes ends each line with `\n` on every platform.
        _report_failures()
        _lf_output()
    if stream.isatty():
        raise RuntimeError(_say("no_request"))
    data = stream.buffer.read() if hasattr(stream, "buffer") else stream.read()
    if isinstance(data, bytes):
        data = data.decode("utf-8")
    try:
        value = json.loads(data)
    except ValueError as error:
        raise ValueError(_say("request_not_json", error=error)) from None
    if not isinstance(value, dict):
        raise ValueError(_say("request_not_object"))
    version = value.get("protocolVersion")
    if isinstance(version, bool) or version != PROTOCOL_VERSION:
        if "protocolVersion" not in value:
            raise ValueError(_say("request_no_protocol_version", protocolVersion=PROTOCOL_VERSION))
        raise ValueError(_say("request_protocol_version", version=_quoted(version), protocolVersion=PROTOCOL_VERSION))
    _publish_to(value.get("result"))
    return Request(value)


_request = None


def __getattr__(name):
    # `from projections import request` reads stdin then, not when the module is imported.
    global _request
    if name == "request":
        if _request is None:
            _request = read_request()
        return _request
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


_written = False


def result(entities=(), relationships=(), *, schema=None, **fields):
    """Publishes the extraction, to the file the request names in `result` or else to stdout, with the warnings `warn()`
    reported beside it, and returns it as written. Call it once, with everything; see `extraction()`. It is the
    extraction's writer: in its items' `data` and its `metadata`, a number past JavaScript's safe-integer range (an
    `int`, or an integer-valued `float`) is an exact number, `{"exactNumber": "<text>"}`, and a real object that looks
    like one is escaped with `~` ("Exact numbers" in the extractions contract)."""
    global _written
    if _written:
        raise RuntimeError(_say("result_written_twice", function="result()"))
    document = _with_exact_numbers(extraction(entities, relationships, schema=schema, **fields))
    # The warnings travel beside the extraction; Projections takes them off before reading it.
    text = _json(dict(document, warnings=_warnings) if _warnings else document)
    with _stdout_lock:
        if _extracted:
            # A failure report holds stdout: the extractor is ending with it, and stdout takes one document.
            return document
        # Encoded, so a failure to encode leaves stdout to the failure report; then claimed before it's written, so an
        # interrupt part-way through doesn't let one follow it.
        encoded = text.encode("utf-8")
        bound = _over_bound(encoded)
        if bound is not None:
            # More than the runner reads: the extractor fails saying so instead, in the shared words.
            fail(_say("result_too_large", bytes=len(encoded), maxBytes=bound))
        _written = True
        _extracted.append(True)
        _publish(encoded)
    return document


def _json(document):
    def encode(value):
        return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))

    advice = "use dicts, lists, strings, finite numbers, booleans and None"
    try:
        return encode(document)
    except (TypeError, ValueError) as error:
        # Name the item whose value JSON can't hold.
        for item in document["entities"] + document["relationships"]:
            try:
                encode(item)
            except (TypeError, ValueError):
                raise ValueError(f"The item {_quoted(item['id'])} holds a value JSON can't represent ({error}); {advice}") from None
        raise ValueError(f"The extraction holds a value JSON can't represent ({error}); {advice}") from None
