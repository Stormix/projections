"""Declarations as the API shows them: functions, variables, type aliases, classes and dataclasses."""

from __future__ import annotations

import ast

from python_api_rules import (
    ABSTRACT_DECORATORS,
    BUILTIN_TYPES,
    CLASS_VARIABLE_ANNOTATIONS,
    DATACLASS_DECORATORS,
    ENUM_BASES,
    FACTORY_DEFAULT,
    FINAL_ANNOTATIONS,
    INHERITED_FLAVOURS,
    KEYWORD_ONLY,
    KEYWORD_ONLY_MARKER,
    MAX_RESOLUTION_DEPTH,
    NAMED_TUPLE_BASES,
    NEW_TYPE_CALLS,
    OVERLOAD,
    POSITIONAL_ONLY,
    POSITIONAL_OR_KEYWORD,
    PROPERTY_DECORATORS,
    PROTOCOL_BASES,
    STATIC_DECORATORS,
    TYPED_DICT_BASES,
    TYPE_ALIAS_ANNOTATIONS,
    TYPE_VARIABLE_CALLS,
    TYPING_MODULES,
    VAR_KEYWORD,
    VAR_POSITIONAL,
    is_module_metadata,
    last_name,
    text,
    unwrap_annotation,
)


# Declarations ----------------------------------------------------------------------------------------------------


def decorator_names(node):
    return [last_name(decorator) for decorator in getattr(node, "decorator_list", [])]


def is_overload(node):
    return OVERLOAD in decorator_names(node)


def is_property_accessor(node):
    """A property's setter or deleter (`@name.setter`), which belongs to the property its getter declares."""
    return any(
        isinstance(decorator, ast.Attribute) and decorator.attr in ("setter", "deleter")
        for decorator in node.decorator_list
    )


def shown_decorators(node):
    """The decorators a declaration's row shows: every one except those its signature or term already says
    (`overload`, a property's `property` and `setter`)."""
    shown = []
    for decorator in getattr(node, "decorator_list", []):
        name = last_name(decorator)
        if name == OVERLOAD or name in PROPERTY_DECORATORS:
            continue
        if isinstance(decorator, ast.Attribute) and decorator.attr in ("setter", "deleter", "getter"):
            continue
        shown.append("@" + text(decorator))
    return shown


def with_decorators(data, node):
    decorators = shown_decorators(node)
    if decorators:
        data["attributes"] = [{"name": "decorators", "value": " ".join(decorators)}]
    return data


def type_parameters(node):
    """A PEP 695 declaration's own type parameters (`def first[T](items: list[T]) -> T`), as `typeParameter`s, and
    their text; Python before 3.12 has none."""
    parameters = getattr(node, "type_params", None) or []
    facts = []
    for parameter in parameters:
        fact = {"name": parameter.name, "constraints": []}
        bound = getattr(parameter, "bound", None)
        if bound is not None:
            fact["constraints"] = [text(bound)]
        default = getattr(parameter, "default_value", None)
        if default is not None:
            fact["default"] = text(default)
        facts.append(fact)
    written = "[{}]".format(", ".join(text(parameter) for parameter in parameters)) if parameters else ""
    return facts, written


class Parameter:
    def __init__(self, node, kind, default):
        self.name = node.arg
        self.annotation = text(node.annotation)
        self.kind = kind
        self.default = text(default)

    def written(self):
        prefix = {VAR_POSITIONAL: "*", VAR_KEYWORD: "**"}.get(self.kind, "")
        written = prefix + self.name
        if self.annotation is not None:
            written += ": " + self.annotation
        if self.default is not None:
            written += (" = " if self.annotation is not None else "=") + self.default
        return written

    def fact(self):
        variadic = self.kind in (VAR_POSITIONAL, VAR_KEYWORD)
        fact = {
            "name": self.name,
            "type": {"text": self.annotation or ""},
            "optional": self.default is not None or variadic,
            "variadic": variadic,
            "passing": "value",
        }
        if self.default is not None:
            fact["default"] = self.default
        return fact


# The instance parameter a generated method's signature is written with.
SELF = Parameter(ast.arg(arg="self", annotation=None), POSITIONAL_OR_KEYWORD, None)


def parameters_of(arguments, bound):
    """A function's parameters in order, with Python's kinds; without the first positional one when the function is
    `bound` to an instance or class, which callers never pass, whatever it is called (`self` and `cls` are
    conventions)."""
    positional = arguments.posonlyargs + arguments.args
    defaults = [None] * (len(positional) - len(arguments.defaults)) + list(arguments.defaults)
    parameters = []
    for index, (node, default) in enumerate(zip(positional, defaults)):
        kind = POSITIONAL_ONLY if index < len(arguments.posonlyargs) else POSITIONAL_OR_KEYWORD
        parameters.append(Parameter(node, kind, default))
    if bound and parameters:
        parameters = parameters[1:]
    if arguments.vararg is not None:
        parameters.append(Parameter(arguments.vararg, VAR_POSITIONAL, None))
    for node, default in zip(arguments.kwonlyargs, arguments.kw_defaults):
        parameters.append(Parameter(node, KEYWORD_ONLY, default))
    if arguments.kwarg is not None:
        parameters.append(Parameter(arguments.kwarg, VAR_KEYWORD, None))
    return parameters


def parameter_list(parameters):
    """Parameters as a `def` writes them, with `/` after the positional-only ones and a bare `*` before keyword-only
    ones that no `*args` precedes."""
    written = []
    kinds = [parameter.kind for parameter in parameters]
    for index, parameter in enumerate(parameters):
        if parameter.kind == KEYWORD_ONLY and VAR_POSITIONAL not in kinds[:index] and KEYWORD_ONLY not in kinds[:index]:
            written.append("*")
        written.append(parameter.written())
        following = kinds[index + 1] if index + 1 < len(kinds) else None
        if parameter.kind == POSITIONAL_ONLY and following != POSITIONAL_ONLY:
            written.append("/")
    return ", ".join(written)


def callable_signature(node, name, parameters, returns):
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    _, generics = type_parameters(node)
    written = "{} {}{}({})".format(prefix, name, generics, parameter_list(parameters))
    if returns is not None:
        written += " -> " + returns
    return written


def signature_fact(node, parameters, returns):
    fact = {"parameters": [parameter.fact() for parameter in parameters], "returns": {"text": returns or ""}}
    generics, _ = type_parameters(node)
    if generics:
        fact["typeParameters"] = generics
    return fact


def callable_entity(nodes, name, declaration, bound):
    """A function or method: its overloads' signatures when it has any (a type checker hides the implementation
    behind them), else its last definition's, as Python keeps the last."""
    overloads = [node for node in nodes if is_overload(node)]
    implementations = [node for node in nodes if not is_overload(node)]
    shown = overloads or implementations[-1:]
    implementation = (implementations or nodes)[-1]
    lines, signatures, kinds = [], [], []
    for node in shown:
        # The signature is written as the source writes it, `self` included; callers' facts leave out what they never pass.
        parameters = parameters_of(node.args, bound)
        returns = text(node.returns)
        lines.append(callable_signature(node, name, parameters_of(node.args, False), returns))
        signatures.append(signature_fact(node, parameters, returns))
        kinds.append([parameter.kind for parameter in parameters])
    decorators = set(decorator_names(implementation))
    asynchronous = isinstance(implementation, ast.AsyncFunctionDef)
    term = ("async " if asynchronous else "") + ("method" if bound or declaration == "method" else "function")
    if declaration == "constructor":
        term = "constructor"
    contract = {
        "declaration": declaration,
        "term": term,
        "visibility": "public",
        "signatures": signatures,
        "native": {"parameterKinds": kinds},
    }
    if decorators & STATIC_DECORATORS:
        contract["static"] = True
        contract["native"]["binding"] = sorted(decorators & STATIC_DECORATORS)[0]
    if decorators & ABSTRACT_DECORATORS:
        contract["abstract"] = True
    attributes = attributes_of(implementation)
    if attributes:
        contract["attributes"] = attributes
    data = with_decorators({"signature": "\n".join(lines), "contract": contract}, implementation)
    return data, implementation


def attributes_of(node):
    return ["@" + text(decorator) for decorator in getattr(node, "decorator_list", []) if last_name(decorator) != OVERLOAD]


def is_type_expression(node, module):
    """Whether an unannotated module-level assignment's value reads as a type, making it an implicit type alias (the
    typing specification's rule): a generic type subscripted (`Optional[str]`, `dict[str, int]`, `t.Callable[..., T]`)
    or a `|` union of types. A subscription of anything else (`sys.version_info[:2]`, `SETTINGS["timeout"]`) and a `|`
    of values (`Flag.A | Flag.B`) are values."""
    if isinstance(node, ast.Subscript):
        return is_type_name(node.value, module)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return all(
            is_type_expression(side, module) or is_type_name(side, module) or is_none(side)
            for side in (node.left, node.right)
        )
    return False


def is_type_name(node, module):
    """Whether `node` names a type the typing rules know without running anything: a builtin type the module doesn't
    rebind (`list`, `int`), or a name the module imports from a typing module, directly (`from typing import
    Optional`) or through it (`t.Optional` after `import typing as t`)."""
    if isinstance(node, ast.Name):
        binding = module.bindings.get(node.id) if module is not None else None
        if binding is None:
            return node.id in BUILTIN_TYPES
        return binding.kind == "import" and binding.source in TYPING_MODULES
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and module is not None:
        binding = module.bindings.get(node.value.id)
        return binding is not None and binding.kind == "module-import" and binding.source in TYPING_MODULES
    return False


def is_none(node):
    return isinstance(node, ast.Constant) and node.value is None


def is_constant_name(name):
    """A module variable named in capitals (`DEFAULT_TIMEOUT`) is a constant by Python's convention (PEP 8)."""
    letters = [character for character in name if character.isalpha()]
    return bool(letters) and all(character.isupper() for character in letters)


def variable_kind(constant, module_level):
    """What an assignment declares, as `(declaration, term, entity kind)`: a constant (a capitalized module name, or
    `Final`), a module variable or a class attribute."""
    if constant:
        return "constant", "constant", "constant"
    if module_level:
        return "variable", "variable", "variable"
    return "field", "attribute", "attribute"


def value_entity(node, name, module):
    """A module variable (`module` is the module declaring it) or a class one (`module` None), a type alias, a type
    variable or a distinct type, from its assignment."""
    module_level = module is not None
    if type(node).__name__ == "TypeAlias":
        _, generics = type_parameters(node)
        value = text(node.value)
        signature = "type {}{} = {}".format(name, generics, value)
        contract = {"declaration": "alias", "term": "type alias", "visibility": "public", "type": {"text": value}}
        return "type", {"signature": signature, "contract": contract}
    annotation = node.annotation if isinstance(node, ast.AnnAssign) else None
    value = node.value
    if annotation is not None and last_name(annotation) in TYPE_ALIAS_ANNOTATIONS and value is not None:
        written = text(value)
        signature = "{}: {} = {}".format(name, text(annotation), written)
        contract = {"declaration": "alias", "term": "type alias", "visibility": "public", "type": {"text": written}}
        return "type", {"signature": signature, "contract": contract}
    if annotation is None and isinstance(value, ast.Call):
        called = last_name(value.func)
        if called in TYPE_VARIABLE_CALLS:
            contract = {"declaration": "type", "term": called, "visibility": "public"}
            return "type", {"signature": "{} = {}".format(name, text(value)), "contract": contract}
        if called in NEW_TYPE_CALLS:
            contract = {"declaration": "type", "term": called, "visibility": "public"}
            if len(value.args) > 1:
                contract["underlying"] = text(value.args[1])
            return "type", {"signature": "{} = {}".format(name, text(value)), "contract": contract}
    if annotation is None and module_level and is_type_expression(value, module):
        written = text(value)
        contract = {"declaration": "alias", "term": "type alias", "visibility": "public", "type": {"text": written}}
        return "type", {"signature": "{} = {}".format(name, written), "contract": contract}
    final = annotation is not None and unwrap_annotation(annotation, FINAL_ANNOTATIONS) is not None
    constant = final or (module_level and is_constant_name(name))
    declaration, term, kind = variable_kind(constant, module_level)
    contract = {"declaration": declaration, "term": term, "visibility": "public"}
    if constant:
        contract["readonly"] = True
    written = name
    if annotation is not None:
        written += ": " + text(annotation)
        contract["type"] = {"text": text(annotation)}
    # The whole value, however long: a change anywhere in it is a change to the API, and how much of it to show is
    # the renderer's to decide. A constant's, and a module's metadata's (`__version__`), is `contract.value` too, where
    # a release that only moves the version it declares reads as one.
    if value is not None:
        written += " = " + text(value)
        if constant or (module_level and is_module_metadata(name)):
            contract["value"] = text(value)
    return kind, {"signature": written, "contract": contract}


# Classes ---------------------------------------------------------------------------------------------------------


def class_flavour(package, module_name, node, depth=0):
    """What kind of class `node` is, from its bases: `enum`, `protocol`, `TypedDict`, `NamedTuple` or `class`. A
    subclass of a first-party enumeration or typed dictionary is one too ([`INHERITED_FLAVOURS`]); a protocol's
    subclass is a protocol only when it lists `Protocol` itself, and a named tuple's is an ordinary class."""
    for base in node.bases:
        name = last_name(base)
        if name in ENUM_BASES:
            return "enum"
        if name in PROTOCOL_BASES:
            return "protocol"
        if name in TYPED_DICT_BASES:
            return "TypedDict"
        if name in NAMED_TUPLE_BASES:
            return "NamedTuple"
    if depth < MAX_RESOLUTION_DEPTH:
        for base, base_module in first_party_bases(package, module_name, node):
            inherited = class_flavour(package, base_module, base, depth + 1)
            if inherited in INHERITED_FLAVOURS:
                return inherited
    return "class"


def resolve_class_ref(package, module_name, expression):
    """Resolves a class expression (`A`, `base.A`) to `(ast.ClassDef, module_name)`, or None."""
    expression = expression.value if isinstance(expression, ast.Subscript) else expression
    target = None
    if isinstance(expression, ast.Name):
        target = package.resolve(module_name, expression.id)
    elif isinstance(expression, ast.Attribute) and isinstance(expression.value, ast.Name):
        owner = package.resolve(module_name, expression.value.id)
        if owner is not None and owner[0] == "module":
            target = package.resolve(owner[1], expression.attr)
    if target is not None and target[0] == "definition":
        definition = target[3].nodes[-1]
        if isinstance(definition, ast.ClassDef):
            return definition, target[1]
    return None


def first_party_bases(package, module_name, node):
    """The classes of the packages read that `node` derives from, with their modules, in order."""
    found = []
    for base in node.bases:
        resolved = resolve_class_ref(package, module_name, base)
        if resolved is not None:
            found.append(resolved)
    return found


def is_dataclass(node):
    return bool(set(decorator_names(node)) & DATACLASS_DECORATORS)


def dataclass_options(node):
    """A dataclass decorator's keyword options that are constants (`frozen=True`, `kw_only=True`, `init=False`)."""
    for decorator in node.decorator_list:
        if last_name(decorator) in DATACLASS_DECORATORS and isinstance(decorator, ast.Call):
            return {
                keyword.arg: keyword.value.value
                for keyword in decorator.keywords
                if keyword.arg and isinstance(keyword.value, ast.Constant)
            }
    return {}


class Field:
    """One field of a dataclass's generated `__init__`."""

    def __init__(self, name, annotation, default, keyword_only, line, init=True):
        self.name = name
        self.init = init  # whether `__init__` takes it: `field(init=False)` doesn't
        self.annotation = annotation
        self.default = default
        self.keyword_only = keyword_only
        self.line = line


def dataclass_fields(package, module_name, node, depth=0):
    """A dataclass's fields, in the order `dataclasses` keeps them: its first-party dataclass bases' first, then its own
    annotated attributes, without class variables or the `KW_ONLY` marker, which makes the fields after it
    keyword-only. A field a class declares again keeps its place and takes the new declaration, `init=False`
    included, so `dataclass_init` leaves out what the class declares it doesn't take."""
    fields = {}
    if depth < MAX_RESOLUTION_DEPTH:
        for base, base_module in reversed(first_party_bases(package, module_name, node)):
            if is_dataclass(base):
                for field in dataclass_fields(package, base_module, base, depth + 1):
                    fields[field.name] = field
    keyword_only = bool(dataclass_options(node).get("kw_only"))
    for statement in node.body:
        if not (isinstance(statement, ast.AnnAssign) and isinstance(statement.target, ast.Name)):
            continue
        if last_name(statement.annotation) == KEYWORD_ONLY_MARKER:
            keyword_only = True
            continue
        if unwrap_annotation(statement.annotation, CLASS_VARIABLE_ANNOTATIONS) is not None:
            continue
        default = statement.value
        field_keyword_only = keyword_only
        if isinstance(default, ast.Call) and last_name(default.func) == "field":
            options = {keyword.arg: keyword.value for keyword in default.keywords if keyword.arg}
            init = options.get("init")
            takes = not (isinstance(init, ast.Constant) and init.value is False)
            kw_only = options.get("kw_only")
            if isinstance(kw_only, ast.Constant) and isinstance(kw_only.value, bool):
                field_keyword_only = kw_only.value
            if "default" in options:
                default_text = text(options["default"])
            elif "default_factory" in options:
                default_text = FACTORY_DEFAULT
            else:
                default_text = None
        else:
            default_text = text(default)
            takes = True
        name = statement.target.id
        fields[name] = Field(name, text(statement.annotation), default_text, field_keyword_only, statement.lineno, takes)
    return list(fields.values())


def dataclass_init(fields):
    """The `__init__` a dataclass generates from its fields, as `inspect.signature` writes it."""
    taken = [field for field in fields if field.init]
    positional = [field for field in taken if not field.keyword_only]
    keyword = [field for field in taken if field.keyword_only]
    parameters = []
    for field, kind in [(field, POSITIONAL_OR_KEYWORD) for field in positional] + [
        (field, KEYWORD_ONLY) for field in keyword
    ]:
        parameter = Parameter(ast.arg(arg=field.name, annotation=None), kind, None)
        parameter.annotation = field.annotation
        parameter.default = field.default
        parameters.append(parameter)
    signature = "def __init__({}) -> None".format(parameter_list([SELF] + parameters))
    contract = {
        "declaration": "constructor",
        "term": "constructor",
        "visibility": "public",
        "signatures": [{"parameters": [parameter.fact() for parameter in parameters], "returns": {"text": "None"}}],
        "native": {"parameterKinds": [[parameter.kind for parameter in parameters]], "generated": "dataclass"},
    }
    return {"signature": signature, "contract": contract}


def class_entity(node, flavour, label):
    _, generics = type_parameters(node)
    arguments = [text(base) for base in node.bases] + [text(keyword) for keyword in node.keywords]
    signature = "class {}{}".format(label, generics) + ("({})".format(", ".join(arguments)) if arguments else "")
    declaration = {"enum": "enum", "protocol": "interface", "TypedDict": "struct", "NamedTuple": "class"}.get(
        flavour, "class"
    )
    contract = {"declaration": declaration, "term": flavour, "visibility": "public"}
    generics_facts, _ = type_parameters(node)
    if generics_facts:
        contract["typeParameters"] = generics_facts
    if node.bases:
        contract["supertypes"] = [{"relation": "extends", "type": text(base)} for base in node.bases]
    attributes = attributes_of(node)
    if attributes:
        contract["attributes"] = attributes
    kind = "enum" if flavour == "enum" else "class"
    return kind, with_decorators({"signature": signature, "contract": contract}, node)
