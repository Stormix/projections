"""Stable identities and JSON values for Django schema metadata, never memory-address reprs."""
import datetime
import decimal
import enum
import functools
import json
import math
import pathlib
import sys
import uuid
from urllib.parse import quote


def identity(kind, *parts):
    return kind + ":" + "/".join(quote(str(part), safe="~()*!.'-") for part in parts)


class Unserializable(TypeError):
    """A value with no stable serialization. Its message names types and functions, never a memory address."""


def qualified(value):
    """A function's or class's module and qualified name, never its memory address."""
    module = getattr(value, "__module__", None)
    name = getattr(value, "__qualname__", None)
    owner = getattr(value, "__self__", None)
    # A method of a built-in class (datetime.date.today) has no module of its own.
    if not module and isinstance(owner, type):
        module = owner.__module__
    if not isinstance(name, str):
        raise Unserializable("Cannot stably name " + type(value).__name__)
    return module + "." + name if isinstance(module, str) and module else name


def symbol(value):
    name = qualified(value)
    if "<lambda>" not in name and "<locals>" not in name:
        return name
    raise Unserializable("Cannot stably serialize " + name + "; use an importable named class")


# The functions behind gettext_lazy, pgettext_lazy, ngettext_lazy and npgettext_lazy.
TRANSLATIONS = ("gettext", "pgettext", "ngettext", "npgettext")


def lazy_call(value):
    """The function and arguments a value made by Django's lazy() would call, or None."""
    functional = sys.modules["django.utils.functional"]
    reduced = value.__reduce__()
    if isinstance(reduced, tuple) and len(reduced) == 2 and reduced[0] is getattr(functional, "_lazy_proxy_unpickle", None):
        func, args, kwargs = reduced[1][:3]
        return func, args, kwargs
    return None


def translatable(value):
    """Whether evaluating a value only looks up translation strings and formats them."""
    if isinstance(value, (str, int)):
        return True
    call = lazy_call(value)
    if call is None:
        return False
    from django.utils import text, translation
    func, args, kwargs = call
    known = [getattr(translation, name, None) for name in TRANSLATIONS] + [getattr(text, "_format_lazy", None)]
    return any(func is item for item in known if item is not None) \
        and all(translatable(item) for item in (*args, *kwargs.values()))


def lazy_text(value):
    """A lazy translation string's untranslated text, whatever language is active, or None
    for a value that isn't lazy. Any other lazy value is never evaluated."""
    functional = sys.modules.get("django.utils.functional")
    if functional is None or not isinstance(value, functional.Promise):
        return None
    if not translatable(value):
        call = lazy_call(value)
        source = qualified(call[0]) if call is not None else qualified(type(value))
        raise Unserializable("Lazy value of " + source + " is not a translation and is never evaluated")
    from django.utils import translation
    from django.utils.encoding import force_str
    with translation.override(None):
        return force_str(value)


def serialize(value):
    if value is None or isinstance(value, (str, bool, int)):
        return value
    text = lazy_text(value)
    if text is not None:
        return text
    if isinstance(value, float):
        if not math.isfinite(value):
            raise Unserializable("Non-finite schema value")
        return value
    if isinstance(value, enum.Enum):
        return {"enum": symbol(type(value)), "value": serialize(value.value)}
    if isinstance(value, (decimal.Decimal, uuid.UUID, pathlib.PurePath)):
        return {"type": symbol(type(value)), "value": str(value)}
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return {"type": symbol(type(value)), "value": value.isoformat()}
    if isinstance(value, datetime.timedelta):
        return {"type": "datetime.timedelta", "days": value.days, "seconds": value.seconds, "microseconds": value.microseconds}
    if isinstance(value, bytes):
        return {"bytes": value.hex()}
    if isinstance(value, dict):
        if any(not isinstance(key, str) for key in value):
            raise Unserializable("Schema mappings must have string keys")
        return {key: serialize(item) for key, item in sorted(value.items())}
    if isinstance(value, (list, tuple)):
        return [serialize(item) for item in value]
    if isinstance(value, (set, frozenset)):
        return sorted((serialize(item) for item in value), key=stable)
    if isinstance(value, functools.partial):
        return {"partial": serialize(value.func), "args": serialize(value.args), "kwargs": serialize(value.keywords)}
    if isinstance(value, type):
        return {"class": symbol(value)}
    if hasattr(value, "deconstruct"):
        result = value.deconstruct()
        if len(result) == 4:
            _, name, args, kwargs = result
        else:
            name, args, kwargs = result
        return {"expression": name, "args": serialize(args), "kwargs": serialize(kwargs)}
    if callable(value):
        # Functions, lambdas and methods are named by their qualified name (Event.<lambda>),
        # an object with __call__ by its class; neither is ever called.
        if hasattr(value, "__qualname__"):
            return {"callable": qualified(value)}
        return {"callableInstance": qualified(type(value))}
    raise Unserializable("Unsupported stable schema metadata type: " + symbol(type(value)))


def stable(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
