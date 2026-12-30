"""The Python module's conformance driver (docs/contracts/extractors.md#conformance): reads one case,
`{"family", "case"}`, on stdin and writes `{"value"}` or `{"error"}` on stdout, with the module on PYTHONPATH as the
runner gives it. A protocol case runs as an extractor does, in a process of its own with the request on stdin, so
`result()` and `fail()` write and exit as they do for the runner. Not part of the module the runner ships."""

import builtins
import io
import json
import os
import re
import subprocess
import sys

CASE = "PROJECTIONS_CONFORMANCE_CASE"
# How many characters of what a failed tool wrote, as Python holds it, a failures case's `quote` keeps.
_QUOTED_CHARS = 60


def _snake(name):
    return re.sub("([A-Z])", r"_\1", name).lower()


def _extract(case):
    import projections

    if "accessors" in case:
        values = {name: getattr(projections.request, _snake(name)) for name in case["accessors"]}
        sys.stdout.write(json.dumps(values, ensure_ascii=False))
        return
    checked = [getattr(projections.request, _snake(name))(argument) for name, argument in case.get("checks", [])]
    for warning in case.get("warnings", []):
        projections.warn(warning)
    if "fail" in case:
        projections.fail(*case["fail"])
    if "result" in case:
        store = projections.generations(projections.request) if "generations" in case else None
        projections.result(**_native(case["result"], store, projections.request))
    else:
        sys.stdout.write(json.dumps(checked, ensure_ascii=False))


def _native(value, store, request):
    """`value` with each `{"native": [type, text]}` in it the number a Python extractor holds: a `double` as a float,
    an `int64`, `uint64` or any-size `integer` as an int, and `json` as `json.loads` reads it; each `{"record": fields}`
    those fields, a dict; each `{"replayed": [path, model]}` the value `store` holds for that path and a basis of that
    `model` alone; and each `{"input": name}` that input as `request.inputs` reads it."""
    import projections

    if isinstance(value, list):
        return [_native(item, store, request) for item in value]
    if not isinstance(value, dict):
        return value
    if list(value) == ["native"]:
        kind, text = value["native"]
        if kind == "json":
            return json.loads(text)
        return float(text) if kind == "double" else int(text)
    if list(value) == ["record"]:
        return _native(value["record"], store, request)
    if list(value) == ["replayed"]:
        path, model = value["replayed"]

        def missing():
            raise KeyError(f"the generation store holds no value for {path} and a basis of model {model}")

        return store.generate(path, projections.basis({"model": model}), missing)
    if list(value) == ["input"]:
        return request.inputs[value["input"]]
    return {key: _native(item, store, request) for key, item in value.items()}


def _protocol(case):
    given = case["stdinText"] if "stdinText" in case else json.dumps(case["stdin"])
    run = subprocess.run(
        [sys.executable, __file__, "--extract"],
        input=given.encode("utf-8"),
        capture_output=True,
        env={**os.environ, CASE: json.dumps(case), "PYTHONIOENCODING": "utf8"},
        check=False,
    )
    stdout = run.stdout.decode("utf-8")
    # Python writes stderr in text mode, which ends each line with \r\n on Windows.
    stderr = run.stderr.decode("utf-8").replace("\r\n", "\n")
    # fail() writes its report on stdout and exits with status 1; anything else that writes exits with 0.
    expected = 1 if "fail" in case else 0
    if run.returncode == expected and stdout:
        return {"value": json.loads(stdout)}
    # An error is its message only from an extractor that failed and wrote nothing: one that also wrote, or exited 0,
    # broke the protocol, and the case says so.
    error = re.search(r"^error: (.*)$", stderr, re.MULTILINE) if run.returncode != 0 and not stdout else None
    if error:
        return {"error": error[1]}
    return {"error": f"the extractor exited with {run.returncode}, stdout {json.dumps(stdout)}: {stderr}"}


def _round_trip(case):
    import projections

    if case["message"] == "request":
        return {"value": dict(projections.read_request(io.StringIO(json.dumps(case["value"]))))}
    return {"value": json.loads(json.dumps(case["value"]))}


def _contract(case):
    from projections import _contract

    return {"value": getattr(_contract, _snake(case["name"]).upper(), None)}


def _tokens(case):
    from projections import estimate_tokens
    from projections._tokens import _token_pieces

    expected = estimate_tokens(case["text"], estimator=case["estimator"], family=case.get("family"))
    return {"value": {"expected": expected, "pieces": _token_pieces(case["text"], case["estimator"])}}


def _composition(case):
    """A composition case: its stages, each recording its name in the context's analysis (one named `fails` fails),
    composed."""
    from projections import Context, Pipeline, Stage

    def stage(name):
        def run(context):
            if name == "fails":
                raise RuntimeError("the stage `fails` ran")
            context.analysis.append(name)

        return Stage(name, run)

    pipeline = Pipeline(stage(name) for name in case["stages"])
    for operation, name, *argument in case["operations"]:
        if operation == "replace":
            pipeline = pipeline.replace(name, stage(argument[0]))
        elif operation == "without":
            pipeline = pipeline.without(name)
        else:
            pipeline = getattr(pipeline, operation)(name, *(stage(each) for each in argument[0]))
    if not case.get("run"):
        return {"value": [each.name for each in pipeline.stages]}
    context = Context([])
    pipeline.run(context)
    return {"value": context.analysis}


def _preservation(case):
    """A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time)."""
    from projections.testing import compose

    runs = []

    def extend():
        runs.append(True)
        drawn = case["again"] if len(runs) > 1 and "again" in case else case["extended"]
        return json.loads(json.dumps(drawn))

    composed = compose(lambda: json.loads(json.dumps(case["builtIn"])), extend)
    return {"value": {"added": composed.added}}


def _well_formed(case):
    """A well-formed case: the harness over one extraction, as the built-in's and the extension's alike."""
    from projections.testing import compose

    def extraction():
        return json.loads(json.dumps(case["extraction"]))

    compose(extraction, extraction)
    return {"value": {"wellFormed": True}}


def _failures(case):
    run = subprocess.run(
        [sys.executable, __file__, "--failure"],
        input=json.dumps(case["stdin"]).encode("utf-8"),
        capture_output=True,
        env={**os.environ, CASE: json.dumps(case), "PYTHONIOENCODING": "utf8"},
        check=False,
    )
    report = json.loads(run.stdout.decode("utf-8"))
    return {"value": {"exit": run.returncode, "report": report, "stderr": run.stderr.decode("utf-8", "replace")}}


def _result(case):
    """A result case, run as an extractor runs: its exit status and what it wrote to stdout. The runner reads its result."""
    run = subprocess.run(
        [sys.executable, __file__, "--result"],
        input=json.dumps(case["stdin"]).encode("utf-8"),
        capture_output=True,
        env={**os.environ, CASE: json.dumps(case), "PYTHONIOENCODING": "utf8"},
        check=False,
    )
    return {"value": {"exit": run.returncode, "stdout": run.stdout.decode("utf-8", "replace")}}


def _publishing(case):
    """A result case's extractor: it reads the request, prints around publishing its extraction or failing, and runs its
    child, whose stdout is the extractor's."""
    import projections

    projections.request.root  # noqa: B018 - reading the request is the point
    if "before" in case.get("print", {}):
        print(case["print"]["before"], flush=True)
    if "child" in case:
        subprocess.run(case["child"]["command"], check=True)
    if "fail" in case:
        projections.fail(case["fail"])
    projections.result(entities=case.get("entities", ()))
    if "after" in case.get("print", {}):
        print(case["print"]["after"], flush=True)


class _Group(Exception):
    """Python before 3.11's stand-in for `ExceptionGroup`, as the `exceptiongroup` backport is one: its `exceptions`."""

    def __init__(self, message, exceptions):
        super().__init__(message)
        self.exceptions = tuple(exceptions)

    def __str__(self):
        return f"{self.args[0]} ({len(self.exceptions)} sub-exceptions)"


def _tool_error(tool):
    """The error a failures case's tool ends with: as the SDK's runner raises it, given its purpose, with `runner`; else
    as Python runs a program, `CalledProcessError`."""
    import projections

    if tool.get("runner"):
        try:
            projections.request.run(
                tool["command"][0], tool["command"][1:], purpose=tool.get("purpose"), max_stdout=tool.get("maxStdout")
            )
        except projections.ToolError as error:
            return error
        raise AssertionError(f"the tool {tool!r} succeeded")
    try:
        if "command" in tool:
            subprocess.run(tool["command"], capture_output=True, check=True)
        elif tool.get("list"):
            subprocess.run([tool["shell"]], shell=True, capture_output=True, check=True)
        else:
            subprocess.run(tool["shell"], shell=True, capture_output=True, check=True)
    except subprocess.CalledProcessError as error:
        return error
    raise AssertionError(f"the tool {tool!r} succeeded")


def _wrapped(case):
    """A failures case's tools' error, through each of its `wrap` in turn, each raised as Python chains them."""
    errors = [_tool_error(tool) for tool in case["tools"]]
    error = errors[0]
    for wrap in case.get("wrap", []):
        if "aggregate" in wrap:
            group = getattr(builtins, "ExceptionGroup", _Group)
            held = [Exception() for _ in range(wrap["aggregate"]["padding"])] + errors
            error = group("\n".join(str(each) for each in held), held)
            continue
        if "stage" in wrap:
            from projections import Context, Pipeline, Stage

            def fail(_context, raised=error):
                raise raised

            try:
                Pipeline([Stage(wrap["stage"], fail)]).run(Context([]))
            except Exception as failed:  # noqa: BLE001 - the pipeline's failure is the case's error
                error = failed
            continue
        words = wrap.get("cause") or wrap.get("dashed") or wrap.get("repeat") or wrap.get("embed") or wrap.get("quote")
        # What the first tool wrote, wherever its error now is.
        quoted = str(getattr(errors[0], "stderr", ""))[:_QUOTED_CHARS]
        kinds = {"same": str(error), "dashed": f"{words} - {error}", "cause": words, "repeat": f"{words}: {error}", "embed": f"{words} ({error})", "quote": f"{words}: {quoted}"}
        message = kinds[next(iter(wrap))]
        raised = RuntimeError(message)
        raised.__cause__ = error
        error = raised
    return error


def _failing(case):
    import projections

    if "summaries" in case:
        projections.set_summaries(case["summaries"])
    projections.request.root  # noqa: B018 - reading the request is the point
    for warning in case.get("warnings", []):
        projections.warn(warning)
    if "fail" in case:
        projections.fail(*case["fail"])
    if "tools" in case:
        raise _wrapped(case)
    # Each message caused by the next, as Python chains exceptions.
    error = None
    for message in reversed(case["raise"]):
        raised = RuntimeError(message)
        raised.__cause__ = error
        error = raised
    raise error


FAMILIES = {
    "protocol": _protocol,
    "scope-globs": _protocol,
    "round-trip": _round_trip,
    "failures": _failures,
    "result": _result,
    "contract": _contract,
    "tokens": _tokens,
    "composition": _composition,
    "preservation": _preservation,
    "well-formed": _well_formed,
}

if __name__ == "__main__":
    if "--failure" in sys.argv:
        _failing(json.loads(os.environ[CASE]))
    elif "--result" in sys.argv:
        _publishing(json.loads(os.environ[CASE]))
    elif "--extract" in sys.argv:
        try:
            _extract(json.loads(os.environ[CASE]))
        except Exception as error:  # noqa: BLE001 - every error is the case's message
            sys.stderr.write(f"error: {error}\n")
            sys.exit(1)
    else:
        given = json.load(sys.stdin)
        family = FAMILIES.get(given["family"])
        try:
            answer = family(given["case"]) if family else {"error": f"this driver has no family {given['family']}"}
        except Exception as error:  # noqa: BLE001 - every error is the case's message
            answer = {"error": str(error)}
        sys.stdout.write(json.dumps(answer, ensure_ascii=False))
