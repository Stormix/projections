"""The constants and the small rules about names and text every part of the Python public API helper shares."""

from __future__ import annotations

import ast

# The oldest Python the helper runs on: `ast.unparse` arrived in 3.9.
MINIMUM_PYTHON = (3, 9)

# Every entity ID starts with this, then the dotted path a user imports.
ID_PREFIX = "python:"

# How many imports one name may pass through before resolution gives up, so an import cycle ends.
MAX_RESOLUTION_DEPTH = 64

# Subpackages that hold a package's own tests, which aren't its API even when shipped inside it.
TEST_PACKAGES = frozenset({"tests", "test"})

# Methods of a list that read it without changing it, so calling one on `__all__` leaves it read.
LIST_READERS = frozenset({"copy", "count", "index"})

# Decorators that make a function one overload of several (`typing.overload`, `typing_extensions.overload`).
OVERLOAD = "overload"

# Decorators that turn a method into a property, and those whose property is computed once.
PROPERTY_DECORATORS = frozenset({"property", "cached_property"})

# Decorators that bind a method to its class rather than to instances.
STATIC_DECORATORS = frozenset({"staticmethod", "classmethod"})

# Decorators that leave a method without an implementation subclasses may use.
ABSTRACT_DECORATORS = frozenset({"abstractmethod"})

# The decorator that generates a class's `__init__` from its annotated fields.
DATACLASS_DECORATORS = frozenset({"dataclass"})

# Base classes, by their last name, that make a class an enumeration.
ENUM_BASES = frozenset({"Enum", "IntEnum", "StrEnum", "Flag", "IntFlag", "ReprEnum"})

# Base classes, by their last name, that make a class a structural protocol, a typed dictionary or a named tuple.
PROTOCOL_BASES = frozenset({"Protocol"})
TYPED_DICT_BASES = frozenset({"TypedDict"})
NAMED_TUPLE_BASES = frozenset({"NamedTuple"})

# Annotations, by their last name, that make an assignment a type alias, a class variable or a constant.
TYPE_ALIAS_ANNOTATIONS = frozenset({"TypeAlias"})
CLASS_VARIABLE_ANNOTATIONS = frozenset({"ClassVar"})
FINAL_ANNOTATIONS = frozenset({"Final"})

# Annotations, by their last name, that mark a typed dictionary's key as required or not.
REQUIRED_KEY_ANNOTATIONS = frozenset({"Required"})
NOT_REQUIRED_KEY_ANNOTATIONS = frozenset({"NotRequired"})

# Calls, by their last name, that declare a type: a type variable's kinds, and a distinct type.
TYPE_VARIABLE_CALLS = frozenset({"TypeVar", "ParamSpec", "TypeVarTuple"})
NEW_TYPE_CALLS = frozenset({"NewType"})

# Dataclass field marker that makes the fields after it keyword-only (`_: KW_ONLY`).
KEYWORD_ONLY_MARKER = "KW_ONLY"

# Modules whose names are types: what an implicit type alias's generic may come from.
TYPING_MODULES = frozenset({"typing", "typing_extensions", "collections.abc", "collections"})

# The builtin types an implicit type alias may name or subscript, unless the module rebinds them.
BUILTIN_TYPES = frozenset(
    {"bool", "bytes", "complex", "dict", "float", "frozenset", "int", "list", "object", "set", "str", "tuple", "type"}
)

# The class kinds a subclass of a first-party class has too: an enumeration's subclass is an enumeration, and a
# typed dictionary's a typed dictionary.
INHERITED_FLAVOURS = frozenset({"enum", "TypedDict"})

# What a dataclass's `__init__` shows for a field whose default a factory makes, as `inspect.signature` writes it.
FACTORY_DEFAULT = "<factory>"

# How a property's row says whether it can be assigned: a getter alone, or a getter with a setter.
READ_ONLY = "read-only"
READ_WRITE = "read and write"

# Python's own words for parameter kinds (`inspect.Parameter.kind`), as `native.parameterKinds` records them.
POSITIONAL_ONLY = "positional-only"
POSITIONAL_OR_KEYWORD = "positional-or-keyword"
VAR_POSITIONAL = "var-positional"
KEYWORD_ONLY = "keyword-only"
VAR_KEYWORD = "var-keyword"


class ParseFailure(Exception):
    """A module the API reads isn't valid Python for this interpreter."""

    def __init__(self, path, line, message):
        super().__init__(message)
        self.path = path
        self.line = line
        self.message = message


# Names and text ---------------------------------------------------------------------------------------------------


def text(node):
    """The source text of `node` as Python writes it back, or None for no node."""
    return None if node is None else ast.unparse(node)


def last_name(node):
    """The last name of a (possibly dotted, called or subscripted) expression: `overload` for `t.overload`,
    `dataclass` for `dataclass(frozen=True)`, `ClassVar` for `t.ClassVar[int]`."""
    while isinstance(node, (ast.Call, ast.Subscript)):
        node = node.func if isinstance(node, ast.Call) else node.value
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    return None


def is_dunder(name):
    """Whether `name` is a special name (`__init__`), which Python reserves for protocols rather than privacy."""
    return len(name) > 4 and name.startswith("__") and name.endswith("__")


def is_module_metadata(name):
    """Whether a module variable is one of the module's metadata (`__version__`, `__author__`), a special name PEP 8
    sets once at the top of a module: a constant by convention, though it isn't written in capitals."""
    return is_dunder(name)


def is_private(name):
    """The typing specification's rule for module names: a name starting with `_` is private."""
    return name.startswith("_")


def is_public_member(name, is_function):
    """A class member is public when it doesn't start with `_`, and a special method (`__init__`, `__call__`) is too:
    it is how the class behaves under Python's protocols. Special attributes (`__slots__`) are the class's machinery."""
    return not is_private(name) or (is_function and is_dunder(name))


def unwrap_annotation(annotation, names):
    """`annotation` without an outer qualifier named in `names` (`ClassVar[int]` is `int`); None when it isn't one.
    A bare qualifier (`Final`) has no type of its own: it is the empty string."""
    if last_name(annotation) not in names:
        return None
    if isinstance(annotation, ast.Subscript):
        return text(annotation.slice)
    return ""


def string_list(node):
    """The strings of a list or tuple literal, or None when it is anything else."""
    if isinstance(node, (ast.List, ast.Tuple)) and all(
        isinstance(item, ast.Constant) and isinstance(item.value, str) for item in node.elts
    ):
        return [item.value for item in node.elts]
    return None
