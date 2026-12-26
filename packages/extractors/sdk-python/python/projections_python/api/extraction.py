"""What the stages read and build, `Api`: the packages, their modules, then the declarations, and the extraction they
make."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from projections import extraction as envelope
from projections import warn

from .._failure import Failure, failing, toml
from .constants import ANALYSIS, CONTAINS, ECOSYSTEM, PYPROJECT, SCHEMA, SOURCE_DIRECTORY
from .layout import Package, locate, manifest
from .modules import modules
from .options import check_packages, check_python, project_root
from .parsing import run_helper
from .requires import declared, unmet


@dataclass(frozen=True)
class Module:
    """One module the helper parses, with its source."""

    #: Its dotted import name: `acme.client.session`.
    name: str
    #: Its file, relative to the project.
    path: str
    #: Whether it is a package's `__init__`, whose relative imports start from the package itself.
    package: bool
    #: Its source, as the revision holds it.
    source: str


class Api:
    """What the stages read and build, for the revision `request` examines: the packages, their modules, then the
    declarations."""

    def __init__(self, request: Any) -> None:
        """Nothing read yet, for `request`."""
        #: The extractor's request: the revision's files and the definition's inputs.
        self.request = request
        #: The project's directory, relative to the repository (`Options.root`), by `STAGE_PACKAGES`; empty for its root.
        self.root = ""
        #: The import names `Options.packages` names, by `STAGE_PACKAGES`; empty to find them from the manifest.
        self.names: list[str] = []
        #: The project's `pyproject.toml`, parsed, by `STAGE_PACKAGES`, when the revision has one.
        self.manifest: dict[str, Any] | None = None
        #: The packages read, by `STAGE_PACKAGES`.
        self.packages: list[Package] = []
        #: Whether the revision has no API: it lacks the manifest, or every package `Options.packages` names. Later
        #: stages do nothing, and the extraction is absent.
        self.absent = False
        #: Every package's modules, sorted by package then name, by `STAGE_MODULES`.
        self.modules: list[Module] = []
        #: The public declarations, by `STAGE_PARSE`.
        self.entities: list[dict[str, Any]] = []
        #: The `contains` relationships between them, by `STAGE_PARSE`.
        self.relationships: list[dict[str, Any]] = []
        #: More metadata of the extraction, beside its ecosystem, analysis and packages.
        self.metadata: dict[str, Any] = {}
        #: The anchors of the packages `Options.packages` names that the revision lacks, by `STAGE_PACKAGES`.
        self.missing: list[str] = []
        self._files: list[str] | None = None

    def files(self) -> list[str]:
        """The project's files, in byte order, listed once."""
        if self._files is None:
            self._files = self.request.files()
        return self._files

    def finish(self) -> None:
        """Called by the pipeline after its last stage: the extraction is `extraction()`."""

    def find_packages(self, root: str, names: list[str]) -> None:
        """`STAGE_PACKAGES`: reads the manifest in `root`, normalized as `inputs.root` is, and finds the packages
        (`layout.locate`): those `names` names, else those the manifest publishes (`Options.root`, `Options.packages`)."""
        self.root = project_root(root)
        check_packages(names)
        self.names = list(names)
        manifest_path = _join(self.root, PYPROJECT)
        files = self.files()
        # The manifest is the subject: a revision without it (before the project was added) has no API.
        exists = self.request.subject_exists(manifest_path) if not self.names else _exists_in_scope(self.request, manifest_path, files)
        if exists:
            try:
                text = self.request.read_text(manifest_path)
            except Exception as error:
                summary = "A pyproject.toml can't be read: save it as UTF-8, at most 32 MiB"
                raise failing(summary, error, manifest_path) from error
            try:
                self.manifest = manifest(text)
            except Exception as error:
                raise toml("A pyproject.toml doesn't parse as TOML: fix it", manifest_path, error) from error
        if not self.names and self.manifest is None:
            self.absent = True
            return
        self.packages = locate(self.manifest, self.names, self.root, files)
        if not self.names:
            if not self.packages:
                raise Failure(
                    "The project publishes no package this extractor finds: name the import packages in inputs.packages",
                    {
                        "message": "No package is named after the project in src/ or beside it, and no build backend "
                        "lists one",
                        "path": manifest_path,
                    },
                )
        else:
            for name in self.names:
                if not any(package.name == name for package in self.packages):
                    self.missing.append(_join(_join(self.root, SOURCE_DIRECTORY), name.replace(".", "/")))
            self.absent = not self.packages

    def read_modules(self) -> None:
        """`STAGE_MODULES`: lists each package's modules (`modules.modules`) and reads their sources."""
        if self.absent:
            return
        files = self.files()
        for package in self.packages:
            for module in modules(package, files):
                try:
                    source = self.request.read_text(module.path)
                except Exception as error:
                    summary = "A module can't be read: save it as UTF-8, at most 32 MiB"
                    raise failing(summary, error, module.path) from error
                self.modules.append(Module(module.name, module.path, module.package, source))

    def parse(self, python: str | None) -> None:
        """`STAGE_PARSE`: has the helper parse `modules` into the public declarations of `packages`. A module it can't
        parse fails the extraction, naming its line, and the Python the project requires when the interpreter is older;
        what it reads only partly (a computed `__all__`) is a warning. `python` names the interpreter
        (`Options.python`); without one, the first default launcher that runs the helper does."""
        if python is not None:
            check_python(python)
        if self.absent:
            return
        given: dict[str, Any] = {
            "packages": [package.name for package in self.packages],
            "modules": [
                {"name": module.name, "path": module.path, "package": module.package, "source": module.source}
                for module in self.modules
            ],
        }
        excluded = self.excluded()
        if excluded:
            given["excluded"] = excluded
        model = run_helper(self.request, given, python)
        error = model.get("error")
        if error is not None:
            raise self._unparsed(error)
        for warning in model.get("warnings") or []:
            said: dict[str, Any] = {"message": _said(warning.get("message"))}
            if isinstance(warning.get("path"), str):
                said["path"] = warning["path"]
                if _line(warning.get("line")) is not None:
                    said["line"] = warning["line"]
            warn(said)
        self.entities = _array(model.get("entities"), "entities")
        self.relationships = _array(model.get("relationships"), "relationships")

    def _unparsed(self, error: dict[str, Any]) -> Failure:
        """The failure of the helper's parse `error`: a module that doesn't parse, or an interpreter older than the
        project requires (`requires.unmet`), which the helper reports with the module it can't parse."""
        message = error.get("message") if isinstance(error.get("message"), str) else "The Python helper failed"
        unmet_by = self._too_old(error)
        if unmet_by is None:
            summary = (
                "A module doesn't parse as Python: fix its syntax, or set inputs.python to the Python the project targets"
            )
        else:
            summary = (
                "The Python that parses the sources is older than the project requires: set inputs.python to a newer one"
            )
            message = f"{message}. {unmet_by}"
        first: dict[str, Any] = {"message": message}
        if isinstance(error.get("path"), str):
            first["path"] = error["path"]
            if _line(error.get("line")) is not None:
                first["line"] = error["line"]
        return Failure(summary, first)

    def _too_old(self, error: dict[str, Any]) -> str | None:
        """Why the helper's parse `error` is the interpreter being older than the project requires: the helper reports
        the interpreter and its version with a module it can't parse."""
        python = error.get("python")
        interpreter = python.get("executable") if isinstance(python, dict) else None
        reported = python.get("version") if isinstance(python, dict) else None
        if not isinstance(interpreter, str) or not isinstance(reported, str):
            return None
        listed = set(self.files())

        def read(file: str) -> str | None:
            if file not in listed:
                return None
            try:
                return self.request.read_text(file)
            except Exception:  # noqa: BLE001 - a file that can't be read declares nothing
                return None

        requirement = declared(self.manifest, self.root, read)
        return None if requirement is None else unmet(requirement, interpreter, reported)

    def excluded(self) -> list[str]:
        """The modules of `packages` a stage left out of `modules`: nothing bound from them is API, so the helper writes
        no declaration for a name another module imports from one, rather than a re-export of it."""
        read = {module.name for module in self.modules}
        files = self.files()
        return [module.name for package in self.packages for module in modules(package, files) if module.name not in read]

    def retain(self, keep: Callable[[dict[str, Any]], bool]) -> None:
        """Keeps the declarations `keep` accepts, and drops every other one with all it contains (a class's members, a
        module's declarations) and the relationships to and from them."""
        dropped = {entity["id"] for entity in self.entities if not keep(entity) and isinstance(entity.get("id"), str)}
        while True:
            contained = {
                relationship["to"]
                for relationship in self.relationships
                if relationship.get("kind") == CONTAINS
                and relationship.get("from") in dropped
                and isinstance(relationship.get("to"), str)
                and relationship["to"] not in dropped
            }
            if not contained:
                break
            dropped |= contained

        def kept(value: Any) -> bool:
            return not isinstance(value, str) or value not in dropped

        self.entities = [entity for entity in self.entities if kept(entity.get("id"))]
        self.relationships = [
            relationship
            for relationship in self.relationships
            if kept(relationship.get("from")) and kept(relationship.get("to"))
        ]

    def extraction(self) -> dict[str, Any]:
        """The extraction: absent for a revision without the API, else the declarations, each with its signature, and
        the packages read. A package `Options.packages` names that the revision lacks is a missing input."""
        fields: dict[str, Any] = {}
        if self.missing:
            fields["missingInputs"] = sorted(set(self.missing), key=lambda name: name.encode("utf-8", "surrogateescape"))
        if self.absent:
            if self.names:
                fields["presence"] = "absent"
            return envelope([], [], schema=SCHEMA, metadata={"ecosystem": ECOSYSTEM}, **fields)
        if not all(_signed(entity) for entity in self.entities):
            raise ValueError("Every Python API declaration must have `data.signature`")
        found = [{"name": package.name, "path": package.path, "foundBy": package.found_by} for package in self.packages]
        metadata = {**self.metadata, "ecosystem": ECOSYSTEM, "analysis": ANALYSIS, "packages": found}
        return envelope(self.entities, self.relationships, schema=SCHEMA, metadata=metadata, presence="present", **fields)


def _said(message: Any) -> str:
    """A warning's message, as the helper writes it."""
    return message if isinstance(message, str) else ""


def _line(line: Any) -> int | None:
    """A line the helper names: a positive whole number."""
    return line if isinstance(line, int) and not isinstance(line, bool) and line >= 1 else None


def _array(value: Any, label: str) -> list[dict[str, Any]]:
    """`value` when it is an array, else the error naming it `label`, as the Rust SDK's `array` says it."""
    if not isinstance(value, list):
        raise ValueError(f"{label} must be an array")
    return value


def _signed(entity: dict[str, Any]) -> bool:
    """Whether the declaration `entity` has its signature, as `api/v0` requires."""
    data = entity.get("data")
    return isinstance(data, dict) and isinstance(data.get("signature"), str)


def _exists_in_scope(request: Any, path: str, files: list[str]) -> bool:
    """Whether `path` is one of `files` or a folder holding some, failing when it is outside the declared scope, whose
    files aren't listed, so it can't be told missing (as the Rust SDK's `exists` fails)."""
    scope = request.repository.get("scope")
    normalized = request.repository_path(path)
    if scope is not None and not any(
        entry == "" or normalized == entry or normalized.startswith(f"{entry}/") for entry in scope
    ):
        raise Failure(
            f"The extractor read {normalized}, outside its declared scope ({', '.join(scope)}); declare it in the "
            "definition's scope",
            {"message": "The revision's files outside the scope aren't listed, so it can't be told missing", "path": path},
        )
    return _exists(path, files)


def _exists(path: str, files: list[str]) -> bool:
    """Whether `path` is one of `files` or a folder holding some."""
    return any(file == path or file.startswith(f"{path}/") for file in files)


def _join(directory: str, relative: str) -> str:
    """`relative` inside `directory`, both relative to the project; empty means the project itself."""
    return f"{directory}/{relative}" if directory else relative
