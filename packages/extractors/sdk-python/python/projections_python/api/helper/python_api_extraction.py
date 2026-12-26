"""The extraction: every public module and declaration, with its members, as `api/v0` entities."""

from __future__ import annotations

import ast

from python_api_rules import (
    ABSTRACT_DECORATORS,
    CLASS_VARIABLE_ANNOTATIONS,
    ID_PREFIX,
    MAX_RESOLUTION_DEPTH,
    NOT_REQUIRED_KEY_ANNOTATIONS,
    PROPERTY_DECORATORS,
    READ_ONLY,
    READ_WRITE,
    REQUIRED_KEY_ANNOTATIONS,
    is_private,
    is_public_member,
    text,
    unwrap_annotation,
)
from python_api_modules import Binding, Module, is_function
from python_api_declarations import (
    callable_entity,
    class_entity,
    class_flavour,
    dataclass_fields,
    dataclass_init,
    dataclass_options,
    decorator_names,
    first_party_bases,
    is_dataclass,
    is_property_accessor,
    resolve_class_ref,
    value_entity,
    with_decorators,
)


# The extraction --------------------------------------------------------------------------------------------------


class Extraction:
    def __init__(self, package):
        self.package = package
        self.entities = {}
        self.relationships = {}
        self.public_definitions = set()

    def add(self, entity_id, kind, label, data, module=None, line=None, container=None):
        entity = {"id": entity_id, "kind": kind, "label": label, "data": data, "confidence": "authoritative"}
        if module is not None:
            entity["evidence"] = [{"kind": "source", "source": module.path, "location": {"line": line or 1}}]
        self.entities[entity_id] = entity
        if container is not None:
            relationship_id = "contains:{}->{}".format(container, entity_id)
            self.relationships[relationship_id] = {
                "id": relationship_id,
                "kind": "contains",
                "from": container,
                "to": entity_id,
                "confidence": "authoritative",
            }
        return entity

    def declaration_id(self, module_name, name):
        """A declaration's ID: its canonical import path (`python:flask.Flask`). A declaration whose path is also a
        module's (a package attribute named like a submodule) is written `python:<module>:<name>` instead, so IDs
        stay distinct."""
        dotted = "{}{}.{}".format(ID_PREFIX, module_name, name)
        if "{}.{}".format(module_name, name) in self.package.modules:
            return "{}{}:{}".format(ID_PREFIX, module_name, name)
        return dotted

    def build(self):
        package = self.package
        public_modules = package.public_modules()
        # Every public path of every declaration, by what it resolves to.
        paths = {}
        for module_name in public_modules:
            module = package.modules[module_name]
            if module.getattr:
                package.warn(
                    "`{}` defines a module `__getattr__`; the names it serves lazily aren't read".format(module_name),
                    module,
                )
            for name in package.public_names(module_name):
                target = package.resolve(module_name, name)
                if target is None:
                    package.warn("`{}.{}` is public but nothing binds it".format(module_name, name), module)
                    continue
                if target[0] == "excluded":
                    continue
                if target[0] == "module":
                    # A public module is its own entity; only another name for it (`from . import core as api`) is
                    # a re-export.
                    if target[1] in public_modules and target[1] == "{}.{}".format(module_name, name):
                        continue
                    key = ("module", target[1])
                elif target[0] == "definition":
                    key = ("definition", target[1], target[2])
                else:
                    key = ("external", target[1], target[2])
                paths.setdefault(key, {"target": target, "paths": []})["paths"].append((module_name, name))
        for module_name in public_modules:
            module = package.modules[module_name]
            contract = {"declaration": "module", "term": "module", "visibility": "public"}
            self.add(
                ID_PREFIX + module_name,
                "module",
                module_name,
                {"signature": "module " + module_name, "contract": contract},
                module,
                1,
            )
        for key in sorted(paths, key=lambda key: [str(part) for part in key]):
            found = paths[key]
            module_name, name = canonical_path(found["paths"])
            self.declaration(module_name, name, found["target"], sorted(found["paths"]))
        entities = [self.entities[entity_id] for entity_id in sorted(self.entities)]
        relationships = [self.relationships[relationship_id] for relationship_id in sorted(self.relationships)]
        return {"entities": entities, "relationships": relationships, "warnings": package.warnings}

    def declaration(self, module_name, name, target, paths):
        package = self.package
        container = ID_PREFIX + module_name
        entity_id = self.declaration_id(module_name, name)
        native_paths = ["{}.{}".format(module, attribute) for module, attribute in paths]
        if target[0] in ("external", "module"):
            source = target[1] if target[0] == "module" or target[2] is None else "{}.{}".format(target[1], target[2])
            original = source.rsplit(".", 1)[-1]
            parent = source.rsplit(".", 1)[0] if "." in source else source
            if target[0] == "module" or target[2] is None:
                signature = "import {}".format(source) + ("" if name == original else " as " + name)
            else:
                signature = "from {} import {}".format(parent, original) + ("" if name == original else " as " + name)
            contract = {"declaration": "re-export", "term": "re-export", "visibility": "public", "source": source}
            if len(native_paths) > 1:
                contract["native"] = {"paths": native_paths}
            self.add(entity_id, "export", name, {"signature": signature, "contract": contract}, container=container)
            return
        _, defining_name, _, binding = target
        defining = package.modules[defining_name]
        nodes = binding.nodes
        node = nodes[-1]
        if isinstance(node, ast.ClassDef):
            flavour = class_flavour(package, defining_name, node)
            kind, data = class_entity(node, flavour, name)
            self.with_paths(data, native_paths)
            self.add(entity_id, kind, name, data, defining, node.lineno, container)
            self.members(entity_id, defining_name, node, flavour)
        elif is_function(node):
            data, implementation = callable_entity(nodes, name, "function", False)
            self.with_paths(data, native_paths)
            self.add(entity_id, "function", name, data, defining, implementation.lineno, container)
        else:
            kind, data = value_entity(node, name, defining)
            self.with_paths(data, native_paths)
            self.add(entity_id, kind, name, data, defining, node.lineno, container)

    @staticmethod
    def with_paths(data, paths):
        if len(paths) > 1:
            data["contract"].setdefault("native", {})["paths"] = paths

    def members(self, class_id, module_name, node, flavour):
        """A class's public members: its methods, properties and attributes, its public nested classes, a
        dataclass's generated `__init__`, an enumeration's members, and the members it inherits from first-party
        bases that aren't public themselves (`native.inheritedFrom`), as no other row shows those. Inherited members
        are taken in Python's method resolution order ([`linearization`]): a name a class earlier in it declares,
        shown or not, hides the same name later, so each inherited member is the one Python finds."""
        package = self.package
        own = self.class_members(class_id, package.modules[module_name], node, flavour, None)
        shown = hidden_ancestors(package, module_name, node, self.public_definition_keys())
        for base, base_module in linearization(package, module_name, node)[1:]:
            key = (base_module, base.name)
            base_flavour = class_flavour(package, base_module, base)
            inherited = "{}.{}".format(base_module, base.name)
            module = package.modules[base_module]
            own |= self.class_members(class_id, module, base, base_flavour, inherited, own, key in shown)

    def public_definition_keys(self):
        if not self.public_definitions:
            for module_name in self.package.public_modules():
                for name in self.package.public_names(module_name):
                    target = self.package.resolve(module_name, name)
                    if target is not None and target[0] == "definition":
                        self.public_definitions.add((target[1], target[2]))
        return self.public_definitions

    def discard(self, *_arguments):
        """Adds nothing: what `class_members` adds with for a class whose members are shown elsewhere."""

    def class_members(self, class_id, module, node, flavour, inherited, skip=frozenset(), emit=True):
        """Adds the public members `node` declares itself to the class `class_id`, unless they are in `skip`, and
        returns their names; with `emit` false, only returns them."""
        add = self.add if emit else self.discard
        bindings = Module(module.name, module.path, module.package, node)
        for statement in node.body:
            if isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                bindings.bind(statement.name, Binding("definition", [statement], line=statement.lineno), False)
            elif isinstance(statement, ast.AnnAssign) and isinstance(statement.target, ast.Name):
                bindings.bind(statement.target.id, Binding("definition", [statement], line=statement.lineno), False)
            elif isinstance(statement, ast.Assign):
                for target in statement.targets:
                    if isinstance(target, ast.Name):
                        bindings.bind(target.id, Binding("definition", [statement], line=statement.lineno), False)
        added = set()
        dataclass = is_dataclass(node) and dataclass_options(node).get("init") is not False
        frozen = bool(dataclass_options(node).get("frozen")) or flavour == "NamedTuple"
        for name in bindings.order:
            if name in skip:
                continue
            nodes = bindings.bindings[name].nodes
            first = nodes[0]
            if not is_public_member(name, is_function(first)):
                continue
            if flavour == "enum" and is_enum_member(first):
                self.enum_member(class_id, module, name, first, inherited, add)
                added.add(name)
                continue
            member_id = "{}.{}".format(class_id, name)
            if isinstance(first, ast.ClassDef):
                nested_flavour = class_flavour(self.package, module.name, first)
                kind, data = class_entity(first, nested_flavour, name)
                self.inherit(data, inherited)
                add(member_id, kind, name, data, module, first.lineno, class_id)
                if emit:
                    self.members(member_id, module.name, first, nested_flavour)
            elif is_function(first):
                kind, data, line = self.method(nodes, name, module)
                self.inherit(data, inherited)
                add(member_id, kind, name, data, module, line, class_id)
            else:
                data = self.attribute(first, name, flavour, frozen, node)
                self.inherit(data, inherited)
                add(member_id, "attribute", name, data, module, first.lineno, class_id)
            added.add(name)
        if dataclass and "__init__" not in bindings.bindings and "__init__" not in skip:
            data = dataclass_init(dataclass_fields(self.package, module.name, node))
            self.inherit(data, inherited)
            add("{}.__init__".format(class_id), "method", "__init__", data, module, node.lineno, class_id)
            added.add("__init__")
        instance = self.instance_attributes(class_id, module, bindings, skip | added, inherited, add)
        return added | instance

    def instance_attributes(self, class_id, module, bindings, skip, inherited, add):
        """The public attributes `__init__` assigns to `self` that the class body doesn't declare: what Python
        users and type checkers read as the instance's attributes."""
        init = bindings.bindings.get("__init__")
        added = set()
        if init is None or not is_function(init.nodes[-1]):
            return added
        parameters = parameter_annotations(init.nodes[-1])
        for statement in ast.walk(init.nodes[-1]):
            target = getattr(statement, "target", None)
            targets = getattr(statement, "targets", None) or ([target] if target is not None else [])
            if not isinstance(statement, (ast.Assign, ast.AnnAssign)):
                continue
            for target in targets:
                if not (
                    isinstance(target, ast.Attribute)
                    and isinstance(target.value, ast.Name)
                    and target.value.id == "self"
                    and not is_private(target.attr)
                    and target.attr not in skip
                    and target.attr not in added
                ):
                    continue
                annotation = assigned_annotation(statement, parameters)
                contract = {"declaration": "field", "term": "instance attribute", "visibility": "public"}
                written = target.attr
                if annotation is not None:
                    written += ": " + annotation
                    contract["type"] = {"text": annotation}
                data = {"signature": written, "contract": contract}
                self.inherit(data, inherited)
                add(
                    "{}.{}".format(class_id, target.attr),
                    "attribute",
                    target.attr,
                    data,
                    module,
                    statement.lineno,
                    class_id,
                )
                added.add(target.attr)
        return added

    @staticmethod
    def inherit(data, inherited):
        if inherited is not None:
            data["contract"].setdefault("native", {})["inheritedFrom"] = inherited

    def method(self, nodes, name, module=None):
        """A method, or a property: its getter's type, and whether a setter makes it writable."""
        resolved = resolve_property_nodes(self.package, module, nodes)
        if resolved is not None:
            getter, setter, deleter, term, returns = resolved
            anchor = getter if getter in nodes else nodes[0]
            abstract = any(is_abstract_function(node) for node in (getter, setter, deleter))
            return self.property_member(name, anchor, returns, setter is not None, term, anchor, abstract)
        methods = [node for node in nodes if not is_property_accessor(node)] or nodes
        declaration = "constructor" if name == "__init__" else "method"
        decorators = set(decorator_names(methods[-1]))
        bound = "staticmethod" not in decorators
        data, implementation = callable_entity(methods, name, declaration, bound)
        return "method", data, implementation.lineno

    @staticmethod
    def property_member(name, anchor, returns, writable, term, decorator_source, abstract=False):
        contract = {"declaration": "property", "term": term, "visibility": "public", "access": {"read": "public"}}
        access = {"name": "access", "value": READ_WRITE if writable else READ_ONLY}
        if returns is not None:
            contract["type"] = {"text": returns}
        if writable:
            contract["access"]["write"] = "public"
        else:
            contract["readonly"] = True
        if abstract:
            contract["abstract"] = True
        written = "{}: {}".format(name, returns) if returns is not None else name
        data = with_decorators({"signature": written, "contract": contract}, decorator_source)
        data["attributes"] = [access] + data.get("attributes", [])
        return "property", data, anchor.lineno

    def attribute(self, node, name, flavour, frozen, owner):
        """A class attribute: a class variable (`ClassVar`) belongs to the class; a frozen dataclass's or named
        tuple's fields can't be assigned; a typed dictionary's key may be optional."""
        _, data = value_entity(node, name, None)
        contract = data["contract"]
        if contract["declaration"] in ("field", "constant"):
            contract["declaration"] = "field"
        annotation = node.annotation if isinstance(node, ast.AnnAssign) else None
        if annotation is not None and unwrap_annotation(annotation, CLASS_VARIABLE_ANNOTATIONS) is not None:
            contract["static"] = True
            contract["term"] = "class variable"
        elif frozen:
            contract["readonly"] = True
        if flavour == "TypedDict" and annotation is not None:
            total = next(
                (keyword.value.value for keyword in owner.keywords if keyword.arg == "total" and isinstance(keyword.value, ast.Constant)),
                True,
            )
            required = unwrap_annotation(annotation, REQUIRED_KEY_ANNOTATIONS) is not None
            optional = unwrap_annotation(annotation, NOT_REQUIRED_KEY_ANNOTATIONS) is not None or (not total and not required)
            if optional:
                contract["optional"] = True
            contract["term"] = "key"
        return data

    def enum_member(self, class_id, module, name, node, inherited, add):
        value = text(node.value)
        contract = {"declaration": "variant", "term": "member", "visibility": "public", "readonly": True}
        written = name
        if value is not None:
            written += " = " + value
            contract["value"] = value
        data = {"signature": written, "contract": contract}
        self.inherit(data, inherited)
        add("{}.{}".format(class_id, name), "member", name, data, module, node.lineno, class_id)


def parameter_annotations(function):
    """The annotations of a function's annotated parameters, by name."""
    arguments = function.args
    every = arguments.posonlyargs + arguments.args + arguments.kwonlyargs
    return {argument.arg: text(argument.annotation) for argument in every if argument.annotation is not None}


def assigned_annotation(statement, parameters):
    """The type of an attribute `__init__` assigns: its own annotation (`self.name: str = name`), else, when it is
    assigned a parameter as it is (`self.name = name`), that parameter's, as type checkers infer it; else None."""
    if isinstance(statement, ast.AnnAssign):
        return text(statement.annotation)
    if isinstance(statement.value, ast.Name):
        return parameters.get(statement.value.id)
    return None


def is_enum_member(node):
    """Whether a statement in an enumeration's body declares a member: an assignment, annotated (`OK: int = 1`) or
    not."""
    return isinstance(node, ast.Assign) or (isinstance(node, ast.AnnAssign) and node.value is not None)


def hidden_ancestors(package, module_name, node, public):
    """The first-party classes `node` inherits from through classes that aren't public declarations themselves (`_Base`,
    or a class of a private module no public one re-exports), by `(module, name)`: no other row shows their members.
    A public base's own ancestors are shown on it, so the search stops there."""
    found = set()
    pending = [(module_name, node)]
    while pending:
        owner_module, owner = pending.pop()
        for base, base_module in first_party_bases(package, owner_module, owner):
            key = (base_module, base.name)
            if key in public or key in found:
                continue
            found.add(key)
            pending.append((base_module, base))
    return found


def linearization(package, module_name, node, depth=0):
    """`node` and the first-party classes it inherits from, in Python's method resolution order (C3), as
    `(class, module)`. Bases outside the packages read aren't in it. A hierarchy C3 can't order (which Python itself
    refuses) keeps the rest in the order they were met."""
    head = (node, module_name)
    if depth >= MAX_RESOLUTION_DEPTH:
        return [head]
    bases = [(base, base_module) for base, base_module in first_party_bases(package, module_name, node)]
    sequences = [linearization(package, base_module, base, depth + 1) for base, base_module in bases] + [bases]
    return [head] + c3_merge(sequences)


def class_key(entry):
    """A `(class, module)` entry's identity: its module and name."""
    return entry[1], entry[0].name


def c3_merge(sequences):
    """C3's merge: repeatedly the first head of a sequence that is in no other sequence's tail."""
    key = class_key
    sequences = [list(sequence) for sequence in sequences if sequence]
    merged = []
    while sequences:
        tails = {key(entry) for sequence in sequences for entry in sequence[1:]}
        chosen = next((sequence[0] for sequence in sequences if key(sequence[0]) not in tails), sequences[0][0])
        merged.append(chosen)
        sequences = [[entry for entry in sequence if key(entry) != key(chosen)] for sequence in sequences]
        sequences = [sequence for sequence in sequences if sequence]
    return merged


def canonical_path(paths):
    """The path a declaration reached by several is written at: the shortest module path (`flask` before
    `flask.app`), then the first by name, so adding a deeper re-export never moves it."""
    return min(paths, key=lambda path: (path[0].count("."), path[0], path[1]))


def is_abstract_function(node):
    return node is not None and bool(set(decorator_names(node)) & ABSTRACT_DECORATORS)


def accessor_target(package, module, node, state, seen):
    """Resolves a property accessor decorator (`@prop.setter`, `@Base.prop.getter`) to `(base_state, slot)`."""
    for decorator in node.decorator_list:
        if not (isinstance(decorator, ast.Attribute) and decorator.attr in ("getter", "setter", "deleter")):
            continue
        if isinstance(decorator.value, ast.Name) and decorator.value.id == node.name and state is not None:
            return state, decorator.attr
        if isinstance(decorator.value, ast.Attribute) and module is not None:
            owner = resolve_class_ref(package, module.name, decorator.value.value)
            if owner is not None:
                found = find_property_on_class(package, owner[1], owner[0], decorator.value.attr, seen)
                if found is not None:
                    return found, decorator.attr
    return None


def resolve_property_nodes(package, module, nodes, seen=frozenset()):
    """Resolves a class body's definitions for one name to `(getter, setter, deleter, term, returns)`, or None."""
    state = None
    for node in nodes:
        prop_terms = sorted(set(decorator_names(node)) & PROPERTY_DECORATORS)
        if prop_terms:
            state = (node, None, None, prop_terms[0], text(node.returns))
            continue
        resolved = accessor_target(package, module, node, state, seen)
        if resolved is not None:
            (getter, setter, deleter, term, returns), slot = resolved
            if slot == "getter":
                getter = node
                if node.returns is not None:
                    returns = text(node.returns)
            elif slot == "setter":
                setter = node
            else:
                deleter = node
            state = (getter, setter, deleter, term, returns)
            continue
        state = None
    return state


def find_property_on_class(package, base_module, base_class, prop_name, seen=frozenset()):
    """Finds a property named `prop_name` on `base_class` or its first-party MRO."""
    if len(seen) >= MAX_RESOLUTION_DEPTH:
        return None
    for owner, owner_module in linearization(package, base_module, base_class):
        key = (owner_module, owner.name, prop_name)
        if key in seen:
            return None
        matches = [s for s in owner.body if is_function(s) and s.name == prop_name]
        if not matches:
            continue
        return resolve_property_nodes(package, package.modules[owner_module], matches, seen | {key})
    return None
