"""The extraction's writer for numbers past JavaScript's safe-integer range and the objects that look like the form it
writes them in ("Exact numbers" and "Reserved forms" in the extractions contract)."""

import math
import re
from decimal import Decimal

# The largest integer JavaScript holds exactly, `Number.MAX_SAFE_INTEGER`, as the Engine checks numbers against it.
_SAFE_INTEGER = 2**53 - 1
# The reserved name of an exact number.
_EXACT_NUMBER = "exactNumber"
# An integer's text as an exact number writes it.
_INTEGER_TEXT = re.compile(r"-?(?:0|[1-9][0-9]*)")
# A double's text as an exact number writes it.
_EXPONENT_TEXT = re.compile(r"-?[1-9](?:\.[0-9]*[1-9])?e[+-](?:0|[1-9][0-9]*)")


def _exponential(value):
    """A float as ECMAScript's `Number#toExponential()` writes it: its shortest round-trip digits (`repr`), one before
    the point, and a signed exponent (`1e+308`, `9.223372036854776e+18`)."""
    # `as_tuple` is exact whatever the decimal context; `normalize()` would round to its precision.
    # `float.__repr__`, not `repr`: a subclass's own `__repr__` is display text, not its digits.
    sign, digits, exponent = Decimal(float.__repr__(value)).as_tuple()
    places = "".join(str(digit) for digit in digits)
    power = exponent + len(places) - 1
    places = places.rstrip("0") or "0"
    mantissa = places[0] + ("." + places[1:] if len(places) > 1 else "")
    return f"{'-' if sign else ''}{mantissa}e{'+' if power >= 0 else '-'}{abs(power)}"


def _exact_text(value):
    """The canonical text of a number the Engine can't hold, `None` for one it can: an `int` outside ±(2^53 − 1) as its
    digits, and an integer-valued `float` of that magnitude in exponent form, so it never shares a text with an int."""
    if isinstance(value, bool):
        return None
    # The base type's own methods throughout: a subclass's (an `IntEnum`'s `__str__`, say) may say something else.
    if isinstance(value, int):
        return int.__repr__(value) if int.__abs__(value) > _SAFE_INTEGER else None
    if isinstance(value, float) and float.is_integer(value) and float.__abs__(value) > _SAFE_INTEGER:
        return _exponential(value)
    return None


class _HeldFloat(float):
    """A double's text an exact number held that no `float` writes (`1e+400`, or more digits than a double has), as a
    reader gives it: it is the nearest `float`, and the writer writes its text back unchanged."""

    def __new__(cls, text):
        held = super().__new__(cls, text)
        held.text = text
        return held


def _float_or_held(text):
    """The `float` whose exponent form is `text`, or a `_HeldFloat` of `text` when no `float` writes it."""
    value = float(text)
    return value if math.isfinite(value) and _exponential(value) == text else _HeldFloat(text)


def _written_fields(fields, path=frozenset()):
    """Each value of `fields`, never `fields` itself: an item's `data` and the `metadata` aren't forms. `path` holds the
    lists and dicts the walk is in, so a value that holds itself ends it."""
    within = path | {id(fields)}
    return {key: _written(value, within) for key, value in fields.items()}


def _written(value, path=frozenset()):
    text = value.text if isinstance(value, _HeldFloat) else _exact_text(value)
    if text is not None:
        return {_EXACT_NUMBER: text}
    if not isinstance(value, (list, tuple, dict)):
        return value
    if id(value) in path:
        # A value that holds itself, left as it is for the JSON writer to report against its item, as before.
        return value
    if isinstance(value, (list, tuple)):
        within = path | {id(value)}
        return [_written(item, within) for item in value]
    if len(value) == 1:
        ((key, inner),) = value.items()
        if isinstance(key, str) and key.lstrip("~") == _EXACT_NUMBER:
            return {f"~{key}": _written(inner, path | {id(value)})}
    return _written_fields(value, path)


def _with_exact_numbers(document):
    """`document` as the Engine holds it: in its items' `data` and its `metadata`, each one-key object whose key is
    `exactNumber` after any `~` escaped with one more `~`, whatever its value, then each number past JavaScript's
    safe-integer range as an exact number, `{"exactNumber": "<text>"}`. A new document: `document` is unchanged."""

    def items(listed):
        if not isinstance(listed, list):
            return listed
        return [
            dict(item, data=_written_fields(item["data"])) if isinstance(item, dict) and isinstance(item.get("data"), dict) else item
            for item in listed
        ]

    output = dict(document, entities=items(document.get("entities")), relationships=items(document.get("relationships")))
    if isinstance(document.get("metadata"), dict):
        output["metadata"] = _written_fields(document["metadata"])
    return output


def _decoded(value):
    """`value` as an extractor holds it, read back from what a writer wrote (a generated value the generation store
    replays): each exact number as the number it is, an integer as an `int` and a double as a `float`, and each escaped
    key with one `~` less. `result()` writes it back as it was. An `exactNumber` object whose text isn't canonical
    (`"n/a"`, `"007"`, `"1E+20"`) holds no number: it is an ordinary object."""
    if isinstance(value, list):
        return [_decoded(item) for item in value]
    if not isinstance(value, dict):
        return value
    if len(value) == 1:
        ((key, inner),) = value.items()
        if key == _EXACT_NUMBER and isinstance(inner, str) and _INTEGER_TEXT.fullmatch(inner):
            return int(inner)
        if key == _EXACT_NUMBER and isinstance(inner, str) and _EXPONENT_TEXT.fullmatch(inner):
            return _float_or_held(inner)
        if isinstance(key, str) and key.startswith("~") and key.lstrip("~") == _EXACT_NUMBER:
            return {key[1:]: _decoded(inner)}
    return {key: _decoded(item) for key, item in value.items()}
