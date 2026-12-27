"""A package's modules, what each name of one is bound to, and the rules that make a name public and resolve it."""

from __future__ import annotations

import ast

from python_api_rules import LIST_READERS, MAX_RESOLUTION_DEPTH, ParseFailure, TEST_PACKAGES, is_private, string_list


# Modules and their bindings ---------------------------------------------------------------------------------------


class Binding:
    """What one name of a module is bound to: definitions (`def`, `class`, assignments) or an import."""

    def __init__(self, kind, nodes=None, source=None, attribute=None, redundant=False, line=1):
        self.kind = kind  # "definition", "import" or "module-import"
        self.nodes = nodes or []
        self.source = source  # the module an import reads
        self.attribute = attribute  # the name it imports from it; None for `import x`
        self.redundant = redundant  # `import x as x` or `from m import x as x`
        self.line = line
        self.position = 0  # where the module binds it among its bindings and star imports, from 1


class Module:
    def __init__(self, name, path, package, tree):
        self.name = name
        self.path = path
        self.package = package
        self.tree = tree
        self.bindings = {}
        self.order = []
        self.stars = []  # (module, position) of each `from m import *`, in order
        self.positions = 0  # bindings and star imports so far
        self.all_parts = None  # `__all__` as [("name", str) | ("module", str)], when declared statically
        self.all_problem = None  # why `__all__` couldn't be read statically
        self.all_problem_line = None  # where, as the warning about it attributes it
        self.getattr = False  # whether it defines a module `__getattr__`, which serves names lazily

    def bind(self, name, binding, fallback):
        """Binds `name`, as Python's last assignment does; a `fallback` branch (`else`, `except`) only binds names the
        branches before it left unbound, as the first branch is the one a reader (and a newer Python) sees."""
        if fallback and name in self.bindings:
            return
        self.positions += 1
        binding.position = self.positions
        if name not in self.bindings:
            self.order.append(name)
        previous = self.bindings.get(name)
        functions = binding.kind == "definition" and is_function(binding.nodes[0])
        if (
            functions
            and previous is not None
            and previous.kind == "definition"
            and all(is_function(node) for node in previous.nodes)
        ):
            # Overloads, and a property's getter and setter, are several definitions of one name.
            previous.nodes.extend(binding.nodes)
            previous.position = binding.position
            return
        self.bindings[name] = binding

    def star(self, source):
        """Records `from source import *`, after the bindings so far: it rebinds what they bound."""
        self.positions += 1
        self.stars.append((source, self.positions))

    def stars_after(self, binding):
        """The star imports after `binding` (all of them when there is none), last first: the first of them that
        exports a name binds it, as Python's last binding wins."""
        after = binding.position if binding is not None else 0
        return [source for source, position in reversed(self.stars) if position > after]


def is_function(node):
    return isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))


def relative_base(module, level, imported):
    """The module a relative import (`from ..x import y`, `level` 2) names from `module`."""
    parts = module.name.split(".")
    if not module.package:
        parts = parts[:-1]
    if level > 1:
        parts = parts[: len(parts) - (level - 1)]
    if imported:
        parts = parts + imported.split(".")
    return ".".join(parts)


def collect(module, statements, fallback=False, conditional=False):
    """Binds the names `statements` bind in `module`, descending into `if`, `try`, `match`, loop and `with` blocks (see
    `Module.bind`). A block that may run partway, never or more than once sets `__all__` conditionally."""
    for statement in statements:
        for node in headers(statement):
            if changes_all(node):
                computed(module, node)
        if isinstance(statement, ast.If):
            collect(module, statement.body, fallback, True)
            collect(module, statement.orelse, True, True)
        elif isinstance(statement, (ast.For, ast.AsyncFor, ast.While)):
            collect(module, statement.body, fallback, True)
            collect(module, statement.orelse, fallback, True)
        elif isinstance(statement, (ast.With, ast.AsyncWith)):
            # A context manager may suppress an exception partway through, as a `try` may.
            collect(module, statement.body, fallback, True)
        elif isinstance(statement, ast.Try) or type(statement).__name__ == "TryStar":
            collect(module, statement.body, fallback, True)
            for handler in statement.handlers:
                collect(module, handler.body, True, True)
            collect(module, statement.orelse, fallback, True)
            collect(module, statement.finalbody, fallback, conditional)
        elif type(statement).__name__ == "Match":
            for index, case in enumerate(statement.cases):
                collect(module, case.body, fallback or index > 0, True)
        elif isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            module.bind(statement.name, Binding("definition", [statement], line=statement.lineno), fallback)
            if statement.name == "__getattr__" and is_function(statement):
                module.getattr = True
        elif isinstance(statement, ast.Assign):
            for target in statement.targets:
                if isinstance(target, ast.Name):
                    module.bind(target.id, Binding("definition", [statement], line=statement.lineno), fallback)
        elif isinstance(statement, ast.AnnAssign) and isinstance(statement.target, ast.Name):
            module.bind(statement.target.id, Binding("definition", [statement], line=statement.lineno), fallback)
        elif type(statement).__name__ == "TypeAlias":
            module.bind(statement.name.id, Binding("definition", [statement], line=statement.lineno), fallback)
        elif isinstance(statement, ast.Import):
            for alias in statement.names:
                # `import a.b` binds `a`, the top-level package; `import a.b as c` binds `c` to `a.b`.
                source = alias.name if alias.asname else alias.name.split(".")[0]
                binding = Binding(
                    "module-import", source=source, redundant=alias.asname == alias.name, line=statement.lineno
                )
                module.bind(alias.asname or source, binding, fallback)
        elif isinstance(statement, ast.ImportFrom):
            source = relative_base(module, statement.level, statement.module) if statement.level else statement.module
            for alias in statement.names:
                if alias.name == "*":
                    module.star(source)
                    continue
                name = alias.asname or alias.name
                binding = Binding(
                    "import", source=source, attribute=alias.name, redundant=alias.asname == alias.name, line=statement.lineno
                )
                module.bind(name, binding, fallback)
        if isinstance(statement, (ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Expr, ast.Delete, ast.Assert, ast.Raise)):
            read_all(module, statement, conditional)


def headers(statement):
    """The expressions a compound statement runs in the module's scope, beside the blocks `collect` reads: an `if` or
    `while` test, a `for` target and iterable, a `with` item, a `match` subject and guards, an `except` type, and a
    `def` or `class` statement's decorators, defaults, bases and keywords (not its annotations, as `evaluated`, nor
    its body: a function's runs later, if ever)."""
    if isinstance(statement, (ast.If, ast.While)):
        return [statement.test]
    if isinstance(statement, (ast.For, ast.AsyncFor)):
        return [statement.target, statement.iter]
    if isinstance(statement, (ast.With, ast.AsyncWith)):
        return [node for item in statement.items for node in (item.context_expr, item.optional_vars) if node is not None]
    if type(statement).__name__ == "Match":
        return [statement.subject] + [case.guard for case in statement.cases if case.guard is not None]
    if isinstance(statement, ast.Try) or type(statement).__name__ == "TryStar":
        return [handler.type for handler in statement.handlers if handler.type is not None]
    if is_function(statement):
        defaults = statement.args.defaults + [node for node in statement.args.kw_defaults if node is not None]
        return statement.decorator_list + defaults
    if isinstance(statement, ast.ClassDef):
        return statement.decorator_list + statement.bases + [keyword.value for keyword in statement.keywords]
    return []


def computed(module, node):
    """Makes `module`'s `__all__` unknown because `node` changes it in a way `read_all` doesn't read."""
    # Authored words only, never the module's own source: warnings reach shared summaries. The line says where.
    module.all_problem = "`__all__` is computed, so it can't be read without running the module"
    module.all_problem_line = node.lineno


def read_all(module, statement, conditional=False):
    """Reads `__all__` the ways libraries write it statically: a list or tuple of strings assigned, added (`+=`) or
    extended, a name appended, and another module's `__all__` added (`__all__ += submodule.__all__`). Anything else
    — including assignments or mutations inside conditional branches — makes it unknown (`all_problem`), and the names
    then follow the naming rule."""

    def parts(node):
        names = string_list(node)
        if names is not None:
            return [("name", name) for name in names]
        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            left, right = parts(node.left), parts(node.right)
            return None if left is None or right is None else left + right
        if isinstance(node, ast.Attribute) and node.attr == "__all__" and isinstance(node.value, ast.Name):
            return [("module", node.value.id)]
        return None

    def assign(value, replace):
        if conditional:
            module.all_problem = "`__all__` is set conditionally, so it can't be read without running the module"
            module.all_problem_line = statement.lineno
            return
        read = parts(value)
        if read is None:
            computed(module, value)
        elif replace:
            module.all_parts = read
            module.all_problem = None
        else:
            module.all_parts = (module.all_parts or []) + read

    def targets_all(target):
        return isinstance(target, ast.Name) and target.id == "__all__"

    is_assign = isinstance(statement, ast.Assign) and any(targets_all(target) for target in statement.targets)
    is_ann_assign = isinstance(statement, ast.AnnAssign) and targets_all(statement.target) and statement.value is not None
    if is_assign or is_ann_assign:
        assign(statement.value, True)
    elif isinstance(statement, ast.AugAssign) and targets_all(statement.target) and isinstance(statement.op, ast.Add):
        assign(statement.value, False)
    elif (
        isinstance(statement, ast.Expr)
        and isinstance(statement.value, ast.Call)
        and isinstance(statement.value.func, ast.Attribute)
        and targets_all(statement.value.func.value)
        and statement.value.func.attr in ("extend", "append")
    ):
        if conditional:
            module.all_problem = "`__all__` is set conditionally, so it can't be read without running the module"
            module.all_problem_line = statement.lineno
            return
        call = statement.value
        argument = call.args[0] if len(call.args) == 1 else None
        if call.func.attr == "append" and isinstance(argument, ast.Constant) and isinstance(argument.value, str):
            module.all_parts = (module.all_parts or []) + [("name", argument.value)]
            return
        read = parts(argument) if call.func.attr == "extend" and argument is not None else None
        if read is None:
            computed(module, call)
        else:
            module.all_parts = (module.all_parts or []) + read
    elif changes_all(statement):
        # Removals included, nothing it changes this way is modelled: only running the module would tell.
        computed(module, statement)


def changes_all(statement):
    """Whether `statement` changes `__all__` in a way `read_all` doesn't read: a method that changes the list
    (`.remove`, `.pop`, `.insert`), `del` of it or of its items, an item or slice assigned, an operator other than
    `+=`, or an assignment that unpacks into it."""

    def written(node):
        return isinstance(getattr(node, "ctx", None), (ast.Store, ast.Del)) and (
            is_all(node) or (isinstance(node, ast.Subscript) and is_all(node.value))
        )

    def called(node):
        return (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and is_all(node.func.value)
            and node.func.attr not in LIST_READERS
        )

    if isinstance(statement, ast.AnnAssign) and statement.value is None:
        return False  # an annotation alone (`__all__: list[str]`) binds nothing
    return any(written(node) or called(node) for node in evaluated(statement))


def is_all(node):
    return isinstance(node, ast.Name) and node.id == "__all__"


def evaluated(node):
    """The nodes of `node` that run, in the module's scope, when the module runs it: not a lambda's body or a
    generator's (they run later, if ever), nor a comprehension's own names (`[__all__ for __all__ in x]` binds its
    own `__all__`), nor an annotation (`from __future__ import annotations` and Python 3.14 defer them)."""
    if isinstance(node, ast.Lambda):
        yield from evaluated(node.args)
        return
    if isinstance(node, ast.AnnAssign):
        yield node
        yield from evaluated(node.target)
        if node.value is not None:
            yield from evaluated(node.value)
        return
    if isinstance(node, (ast.GeneratorExp, ast.ListComp, ast.SetComp, ast.DictComp)):
        first, *rest = node.generators
        yield from evaluated(first.iter)
        if isinstance(node, ast.GeneratorExp):
            return
        if any(
            is_all(name) and isinstance(name.ctx, ast.Store)
            for generator in node.generators
            for name in ast.walk(generator.target)
        ):
            return
        for generator in node.generators:
            yield from evaluated(generator.target)
            if generator in rest:
                yield from evaluated(generator.iter)
            for condition in generator.ifs:
                yield from evaluated(condition)
        for part in (node.key, node.value) if isinstance(node, ast.DictComp) else (node.elt,):
            yield from evaluated(part)
        return
    yield node
    for child in ast.iter_child_nodes(node):
        yield from evaluated(child)


# The package ------------------------------------------------------------------------------------------------------


class Package:
    """Every module read, and the rules that resolve names across them."""

    def __init__(self, packages, modules, excluded=()):
        self.roots = packages
        # Modules of the packages that ship but that the extraction leaves out: nothing bound from them is API.
        self.excluded = tuple(excluded)
        self.modules = {}
        for entry in modules:
            try:
                tree = ast.parse(entry["source"], filename=entry["path"], type_comments=False)
            except SyntaxError as error:
                raise ParseFailure(entry["path"], error.lineno, error.msg)
            module = Module(entry["name"], entry["path"], entry["package"], tree)
            collect(module, tree.body)
            self.modules[module.name] = module
        self.warnings = []
        self.public_cache = {}

    def first_party(self, name):
        """Whether the module `name` belongs to a package read, whether or not its source is (a compiled extension's
        isn't)."""
        return name is not None and any(name == root or name.startswith(root + ".") for root in self.roots)

    def is_excluded(self, name):
        """Whether the module `name` is one the extraction leaves out, or inside one."""
        return name is not None and any(name == module or name.startswith(module + ".") for module in self.excluded)

    def warn(self, message, module=None, line=None):
        warning = {"message": message}
        if module is not None:
            warning["path"] = module.path
            if line is not None:
                warning["line"] = line
        if warning not in self.warnings:
            self.warnings.append(warning)

    def public_modules(self):
        """The modules a user imports: those whose dotted path has no part starting with `_` (a private module is
        reached only through what a public one re-exports), outside test packages."""
        return sorted(
            name
            for name in self.modules
            if not any(is_private(part) or part in TEST_PACKAGES for part in name.split("."))
        )

    def is_reexport(self, module, binding):
        """Whether the import `binding` re-exports a name from `module` without `__all__`: a redundant alias
        (`from .app import Flask as Flask`, `import x as x`) always does, as the typing specification says; and a
        package's `__init__` re-exports what it imports from its own submodules (`from .api import get`), the way
        packages that never declare `__all__` publish their API. Every other import (`import typing as t`,
        `from ..globals import request`) is for the module's own use."""
        if binding.redundant:
            return True
        source = binding.source or ""
        return module.package and binding.kind == "import" and source.startswith(module.name + ".")

    def public_names(self, module_name, seen=None):
        """The names `module_name` makes public, in order: its static `__all__` (expanding another module's `__all__`
        it adds), else the names it binds that don't start with `_` and that it doesn't only import (`is_reexport`),
        and the public names of first-party modules it imports with `*`."""
        if module_name in self.public_cache:
            return self.public_cache[module_name]
        module = self.modules.get(module_name)
        seen = set() if seen is None else seen
        if module is None or module_name in seen:
            return []
        seen.add(module_name)
        if module.all_problem is not None:
            self.warn(module.all_problem + "; its public names follow the naming rule instead", module, module.all_problem_line)
        names = []
        if module.all_parts is not None and module.all_problem is None:
            for kind, value in module.all_parts:
                if kind == "name":
                    names.append(value)
                    continue
                binding = module.bindings.get(value)
                target = binding and self.binding_module(module, binding)
                if target is None:
                    self.warn("`__all__` adds `{}.__all__`, which isn't a module read".format(value), module)
                    continue
                names.extend(self.public_names(target, seen))
        else:
            for name in module.order:
                binding = module.bindings[name]
                if is_private(name):
                    continue
                if binding.kind == "definition" or self.is_reexport(module, binding):
                    names.append(name)
            for star, position in module.stars:
                if self.first_party(star):
                    names.extend(
                        name
                        for name in self.public_names(star, seen)
                        if name not in module.bindings or module.bindings[name].position < position
                    )
        unique = list(dict.fromkeys(names))
        self.public_cache[module_name] = unique
        return unique

    def binding_module(self, module, binding):
        """The first-party module an import binding names, when it names one (`from . import json`,
        `import acme.x as x`); None otherwise."""
        if binding.kind == "module-import":
            return binding.source if binding.source in self.modules else None
        if binding.kind == "import":
            candidate = "{}.{}".format(binding.source, binding.attribute)
            if candidate in self.modules:
                return candidate
        return None

    def resolve(self, module_name, name, depth=0):
        """What `name` of `module_name` is, following imports: `("definition", module, name, binding)`,
        `("module", module)`, `("external", module, name)` (name None for a module), `("excluded",)` when it is bound
        from a module the extraction leaves out, or None when nothing binds it."""
        if depth > MAX_RESOLUTION_DEPTH:
            return None
        module = self.modules.get(module_name)
        if module is None:
            if self.is_excluded(module_name):
                return ("excluded",)
            return ("external", module_name, name)
        binding = module.bindings.get(name)
        # A star import binds the public names of the module it reads, over what the module bound before it.
        for star in module.stars_after(binding):
            if self.first_party(star) and name in self.public_names(star):
                return self.resolve(star, name, depth + 1)
        if binding is None:
            submodule = "{}.{}".format(module_name, name)
            if submodule in self.modules:
                return ("module", submodule)
            return None
        if binding.kind == "definition":
            return ("definition", module_name, name, binding)
        target = self.binding_module(module, binding)
        if target is not None:
            return ("module", target)
        if binding.kind == "module-import":
            if self.is_excluded(binding.source):
                return ("excluded",)
            return ("external", binding.source, None)
        if self.is_excluded("{}.{}".format(binding.source, binding.attribute)) or self.is_excluded(binding.source):
            return ("excluded",)
        if binding.source in self.modules:
            return self.resolve(binding.source, binding.attribute, depth + 1)
        return ("external", binding.source, binding.attribute)
