"""How the extraction draws what the migrations build: the IDs, a value as data, and a field's column and its data."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Optional

from .._values import percent
from . import _fields
from ._fields import Backend
from ._swappable import Models, path, setting
from .constants import EXACT_INTEGER_BITS
from ._expr import bounded_int
from .python import (
    Attribute,
    Bool,
    Call,
    Comprehension,
    Dict,
    Expr,
    List,
    Name,
    NoneValue,
    Number,
    Opaque as OpaqueExpr,
    Set,
    Starred,
    Str,
    Sum,
    Tuple,
    render,
)
from .state import Field, Origin

# A decimal integer, and a float, as Rust parses them.
_INTEGER = re.compile(r"[+-]?[0-9]+")
_FLOAT = re.compile(r"[+-]?(?:(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|inf|infinity|nan)", re.IGNORECASE)

# Django's own apps' tables a project's keys may reference: their table, key column, key class and key length.
CONTRIB = {
    ("auth", "user"): ("auth_user", "id", "AutoField", None),
    ("auth", "group"): ("auth_group", "id", "AutoField", None),
    ("auth", "permission"): ("auth_permission", "id", "AutoField", None),
    ("contenttypes", "contenttype"): ("django_content_type", "id", "AutoField", None),
    ("sites", "site"): ("django_site", "id", "AutoField", None),
    ("admin", "logentry"): ("django_admin_log", "id", "AutoField", None),
    ("sessions", "session"): ("django_session", "session_key", "CharField", 40),
    ("flatpages", "flatpage"): ("django_flatpage", "id", "AutoField", None),
    ("redirects", "redirect"): ("django_redirect", "id", "AutoField", None),
}

# The automatic key classes, whose class an automatic many-to-many table's key takes.
AUTOMATIC_KEYS = ("AutoField", "BigAutoField", "SmallAutoField")

# What a key's deletion does in an automatic many-to-many table.
CASCADE = "django.db.models.deletion.CASCADE"


def item_id(kind: str, parts: list[str]) -> str:
    return f"{kind}:{'/'.join(percent(part) for part in parts)}"


def table_id(table: str) -> str:
    """The ID of the table `table`."""
    return item_id("table", [table])


def column_id(table: str, column: str) -> str:
    """The ID of the column `column` of the table `table`."""
    return item_id("column", [table_id(table), column])


@dataclass
class Settings:
    """What a static reading leaves to these inputs: the backend whose column types it writes, the Django class a custom
    field class stands for, and the model a swappable setting names."""

    backend: Backend
    fields: dict[str, str]
    swappable: Models


@dataclass
class Target:
    """A key's target: its table (when known), the column it references and that column's type, whether the extraction
    has the table, and the swappable setting that names the model, when one does."""

    label: str
    table: Optional[str]
    column: str
    database_type: Optional[str]
    read: bool
    swappable: Optional[str]


def evidence(origin: Origin) -> list[dict[str, Any]]:
    return [{"kind": "django-migration", "source": origin.path, "location": {"line": origin.line}}]


def value(expr: Expr) -> Any:
    """A value as data: literals as JSON, names and calls as what they name, anything else as its source text. Never
    evaluated."""
    if isinstance(expr, Str):
        return expr.value
    if isinstance(expr, Number):
        return _number(expr.text)
    if isinstance(expr, Bool):
        return expr.value
    if isinstance(expr, NoneValue):
        return None
    if isinstance(expr, Name):
        name = setting(expr)
        return {"setting": name} if name is not None else {"callable": expr.name}
    if isinstance(expr, Call):
        named = path(expr.function)
        called: dict[str, Any] = {"call": named if named is not None else render(expr.function)}
        if expr.args:
            called["args"] = [value(arg) for arg in expr.args]
        if expr.kwargs:
            called["kwargs"] = _keywords(expr.kwargs, ())
        return called
    if isinstance(expr, (List, Tuple)) and any(isinstance(item, Starred) for item in expr.elements):
        return {"expression": render(expr)}
    if isinstance(expr, (List, Tuple, Set)):
        return [value(item) for item in expr.elements]
    if isinstance(expr, Dict):
        if all(key.as_str() is not None for key, _ in expr.pairs):
            return {key.as_str(): value(item) for key, item in expr.pairs}
        return {"items": [[value(key), value(item)] for key, item in expr.pairs]}
    if isinstance(expr, (Attribute, Sum, Starred, Comprehension, OpaqueExpr)):
        return {"expression": render(expr)}
    raise TypeError(f"Not an expression: {expr!r}")


def _number(text: str) -> Any:
    """A number as JSON: an integer exactly (the SDK writes one past JavaScript's safe-integer range as an exact number),
    else a finite float, else its text as an expression."""
    plain = text.replace("_", "")
    integer = bounded_int(plain, EXACT_INTEGER_BITS) if _INTEGER.fullmatch(plain) else None
    if integer is not None:
        return integer
    if _FLOAT.fullmatch(plain):
        number = float(plain)
        if math.isfinite(number):
            return number
    return {"expression": text}


def _keywords(kwargs: list[tuple[str, Expr]], except_: tuple[str, ...]) -> dict[str, Any]:
    return {key: value(item) for key, item in kwargs if key not in except_}


def flag(call: Call, name: str, default: bool) -> bool:
    found = call.kwarg(name)
    flag = None if found is None else found.as_bool()
    return default if flag is None else flag


def definition(call: Call) -> dict[str, Any]:
    named = path(call.function)
    return {
        "class": named if named is not None else render(call.function),
        "args": [value(arg) for arg in call.args],
        "options": _keywords(call.kwargs, ("name", "fields")),
    }


def implicit_key() -> Field:
    """The automatic `id` key of a model that declares none."""
    call = Call(Name("django.db.models.AutoField"), [], [("auto_created", Bool(True)), ("primary_key", Bool(True))], 0)
    return Field(call, Origin("", 0))


def column_name(name: str, declared: Field, class_: Optional[str]) -> str:
    """A field's column: its `db_column`, or its name (with `_id` for a key)."""
    db_column = declared.call.kwarg("db_column")
    if db_column is not None and db_column.as_str() is not None:
        return db_column.as_str()
    if class_ is not None and _fields.is_foreign_key(class_):
        return f"{name}_id"
    return name


def column_data(
    table: str, name: str, declared: Field, class_: Optional[str], database_type: Optional[str]
) -> dict[str, Any]:
    """The column data of a field."""
    call = declared.call

    def kwarg(key: str) -> Any:
        found = call.kwarg(key)
        return None if found is None else value(found)

    named = declared.class_()
    shown = _fields.internal_type(class_) if class_ is not None else named
    primary_key = flag(call, "primary_key", False)
    written = call.kwarg("max_length")
    max_length = None if written is None else written.as_int()
    if max_length is None and class_ is not None:
        max_length = _fields.default_max_length(class_)
    generated = class_ == "GeneratedField"
    data = {
        "table": table_id(table),
        "field": name,
        "fieldClass": named,
        "type": shown,
        "databaseType": database_type,
        "nullable": flag(call, "null", False),
        "primaryKey": primary_key,
        "unique": primary_key or flag(call, "unique", class_ == "OneToOneField"),
        "maxLength": max_length,
        "autoCreated": flag(call, "auto_created", False),
        "hasDefault": call.kwarg("default") is not None,
        "default": kwarg("default"),
        "dbDefault": kwarg("db_default"),
        "precision": kwarg("max_digits"),
        "scale": kwarg("decimal_places"),
        "autoNow": flag(call, "auto_now", False),
        "autoNowAdd": flag(call, "auto_now_add", False),
        "comment": kwarg("db_comment"),
        "collation": kwarg("db_collation"),
        "tablespace": kwarg("db_tablespace"),
        "generated": kwarg("expression") if generated else None,
        "persisted": kwarg("db_persist") if generated else None,
    }
    if class_ is None:
        data["custom"] = True
    return data


