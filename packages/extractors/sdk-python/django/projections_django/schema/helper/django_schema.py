#!/usr/bin/env python3
"""Read CollectorInput JSON from stdin and write the facts of the initialized Django model registry."""
import contextlib
import json
import os
import sys

# The sibling modules are imported before the repository joins sys.path, so its modules
# cannot shadow them, and without writing bytecode into the verified helper directory.
sys.dont_write_bytecode, _write_bytecode = True, sys.dont_write_bytecode
from projections_django_facts import Facts, model_facts, record_declared_meta, relations  # noqa: E402
sys.dont_write_bytecode = _write_bytecode


class Failure(RuntimeError):
    """A failure the helper reports itself: its summary, in the helper's own words, says what went wrong and what to do,
    and its message is the first error. Any other error fails with the extractor's words for a failed tool."""

    def __init__(self, summary, message):
        super().__init__(message)
        self.summary = summary


def collect(request):
    if type(request.get("protocolVersion")) is not int or request["protocolVersion"] != 0:
        raise ValueError("ExtractorRequest protocolVersion must be 0")
    if not request.get("capabilities", {}).get("trusted"):
        raise PermissionError("Django model initialization executes repository code; pass --trust")
    inputs = request["projection"]["definition"].get("inputs", {})
    if "env" in inputs:
        raise ValueError("Use execution.environment with per-invocation values, not inputs.env")
    settings = inputs.get("settings") or os.environ.get("DJANGO_SETTINGS_MODULE")
    if not isinstance(settings, str) or not settings.strip():
        raise ValueError("Provide inputs.settings or explicit DJANGO_SETTINGS_MODULE")
    os.environ["DJANGO_SETTINGS_MODULE"] = settings
    # The definition's project, or the directory in it that inputs.root names, is the import root.
    root = os.path.join(request["repository"]["root"], request["repository"].get("project") or "")
    sys.path.insert(0, os.path.abspath(os.path.join(root, import_root(inputs))))
    kept = app_labels(inputs)
    try:
        import django
    except ImportError as error:
        raise Failure("Django isn't installed in the Python that loads the models: set inputs.python to the one with the "
                      "project's dependencies, such as ./.venv/bin/python", str(error)) from error
    from django.db.backends.base.base import BaseDatabaseWrapper

    def no_database(*args, **kwargs):
        raise Failure("The project's code uses the database while Django loads its models: keep database access out of "
                      "module imports and AppConfig.ready()",
                      "Schema collection forbids database access, including during Django initialization")

    # Fail closed if application initialization or a custom field requests an ORM connection.
    BaseDatabaseWrapper.ensure_connection = no_database
    BaseDatabaseWrapper.connect = no_database
    BaseDatabaseWrapper.cursor = no_database
    BaseDatabaseWrapper.chunked_cursor = no_database
    record_declared_meta()
    django.setup()
    from django.apps import apps
    from django.db import connections
    alias = inputs.get("database", "default")
    connection = connections[alias]
    registry = [model for model in apps.get_models(include_auto_created=True) if not model._meta.proxy and not model._meta.swapped]
    models = registry
    if kept is not None:
        installed = sorted(config.label for config in apps.get_app_configs())
        unknown = sorted(set(kept) - set(installed))
        if unknown:
            raise Failure("inputs.apps names an app that isn't installed: set it to labels of the project's INSTALLED_APPS",
                          "inputs.apps names " + ", ".join(unknown) + ", which no installed app is labelled (installed: "
                          + ", ".join(installed) + ")")
        models = [model for model in registry if model._meta.app_label in kept]
    facts = Facts()
    found = [model_facts(facts, model, connection) for model in models]
    for model, written in zip(models, found):
        written["relations"] = relations(facts, model, models, registry)
    return {
        "protocolVersion": 0, "facts": "django-models/v0",
        "django": django.get_version(), "python": sys.version.split()[0],
        "settings": settings, "backend": connection.settings_dict["ENGINE"],
        "apps": sorted(set(kept)) if kept is not None else None,
        "models": found,
        "limitations": facts.limitations,
    }


def import_root(inputs):
    """The directory inputs.root names, relative to the project: where the Django project's packages are imported from."""
    root = inputs.get("root", "")
    if not isinstance(root, str) or os.path.isabs(root) or ".." in root.replace("\\", "/").split("/"):
        raise ValueError("inputs.root must be a directory relative to the project")
    return root


def app_labels(inputs):
    """The app labels inputs.apps keeps, or None for every app."""
    kept = inputs.get("apps")
    if kept is None:
        return None
    if not isinstance(kept, list) or not kept or not all(isinstance(label, str) and label.strip() for label in kept):
        raise ValueError("inputs.apps must be a nonempty list of app labels")
    return kept


def main():
    request = json.load(sys.stdin)
    with contextlib.redirect_stdout(sys.stderr):
        state = collect(request)
    json.dump(state, sys.stdout, sort_keys=True, ensure_ascii=False, allow_nan=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(type(error).__name__ + ": " + str(error), file=sys.stderr)
        if isinstance(error, Failure):
            # The failure report the extractor's tool runner reads: its summary is shared, its first error isn't.
            failure = {"summary": error.summary, "first": {"message": str(error)}}
            json.dump({"protocolVersion": 0, "failure": failure}, sys.stdout, ensure_ascii=False)
            sys.stdout.write("\n")
        sys.exit(1)
