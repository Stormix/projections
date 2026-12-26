"""The extractor's subject: the anchors it checks, and what an extraction reports of them."""

import re

from ._messages import _quoted, _say
from ._scope_glob import _within_declared


# What the extractor found of its subject: `subject_exists()` and `subject_matches()` record each anchor they check,
# and `extraction()` reports it as `presence` and `missingInputs`, as the JavaScript helpers and the Rust SDK do.
_subject = {"checked": False, "found": False, "missing": set()}


def _anchor_name(anchor, glob=False):
    # Without a leading `./` or a trailing `/`; "" for the project itself, which only a path anchor may name.
    invalid = _say("anchor_invalid", anchor=_quoted(anchor))
    if not isinstance(anchor, str) or not anchor.strip():
        raise TypeError(invalid)
    if anchor.startswith("/") or ".." in anchor.split("/"):
        raise ValueError(_say("anchor_outside_project", anchor=_quoted(anchor)))
    name = anchor
    while name.startswith("./"):
        name = name[2:]
    name = name.rstrip("/")
    if name in ("", "."):
        if glob:
            raise TypeError(invalid)
        return ""
    return name


def _outside_scope(name, project, repository, glob=False):
    # Why the anchor `name` is outside a declared scope, or None when it isn't. It is in the scope when `scope` or
    # `declaredScope` holds it, the latter matched as the runner matches its globs, so an anchor a glob declares is
    # absent at a revision that lacks it. A pattern with a wildcard is matched within the listed scope instead: the scope
    # can't tell a pattern whose files the revision lacks from one outside it.
    scope = repository.get("scope")
    if not name or scope is None or (glob and ("*" in name or "?" in name)):
        return None
    repository_path = f"{project}/{name}" if project else name
    if any(repository_path == entry or repository_path.startswith(entry + "/") for entry in scope):
        return None
    declared = repository.get("declaredScope")
    if declared is not None and _within_declared(declared, repository_path):
        return None
    named = declared if declared is not None else scope
    return _say("anchor_outside_scope", anchor=_quoted(repository_path), scope=", ".join(named))


def _require_in_scope(name, project, repository, glob=False):
    # An anchor outside a declared scope is an error, not absence: the revision's files there aren't listed.
    outside = _outside_scope(name, project, repository, glob)
    if outside is not None:
        raise ValueError(outside)


def _matches_any(request, patterns):
    # `Request.subject_matches_any`: the alternatives normalized as subject_matches() normalizes them, those outside the
    # scope left out unless every one is (one that isn't a valid anchor is still an error), and those that match, else
    # every one, checked as anchors.
    alternatives = []
    for pattern in patterns:
        while isinstance(pattern, str) and pattern.startswith("./"):
            pattern = pattern[2:]
        alternatives.append(pattern.rstrip("/") if isinstance(pattern, str) else pattern)
    reachable = [
        pattern
        for pattern in alternatives
        if _outside_scope(_anchor_name(pattern, glob=True), request.project, request.repository, glob=True) is None
    ]
    alternatives = reachable or alternatives
    listing = request._listing()
    matching = [pattern for pattern in alternatives if any(_glob(pattern).match(file) for file in listing)]
    for pattern in matching or alternatives:
        request.subject_matches(pattern)
    return bool(matching)


def _anchor(name, exists):
    _subject["checked"] = True
    _subject["found"] = _subject["found"] or exists
    if not exists:
        _subject["missing"].add(name)


def _glob(pattern):
    # The Rust SDK's glob grammar: `*` within a segment, `**` across them, `**/` any folders, `?` one character.
    source, index = "^", 0
    while index < len(pattern):
        character = pattern[index]
        if character == "*" and pattern[index + 1 : index + 2] == "*":
            index += 1
            if pattern[index + 1 : index + 2] == "/":
                index += 1
                source += "(?:.*/)?"
            else:
                source += ".*"
        elif character == "*":
            source += "[^/]*"
        elif character == "?":
            source += "[^/]"
        else:
            source += re.escape(character)
        index += 1
    return re.compile(source + r"\Z")


def _by_bytes(name):
    return name.encode("utf-8", "surrogateescape")


def _with_subject(document):
    if _subject["missing"]:
        given = document.get("missingInputs")
        # A missingInputs that isn't a list of strings is left as given, for Projections to report.
        if given is None or (isinstance(given, list) and all(isinstance(item, str) for item in given)):
            document["missingInputs"] = sorted(set(given or []) | _subject["missing"], key=_by_bytes)
    if _subject["checked"] and "presence" not in document:
        if not _subject["found"] and (document["entities"] or document["relationships"]):
            missing = ", ".join(sorted(_subject["missing"], key=_by_bytes))
            raise ValueError(_say("subject_absent_with_items", missing=missing))
        document["presence"] = "present" if _subject["found"] else "absent"
    return document
