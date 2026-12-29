"""The runner's scope globs (packages/cli/src/runtime/scope.rs, the `globset` crate with `literal_separator`), ported
so a subject anchor is checked against `repository.declaredScope` as the runner matches it. Like globset, a glob matches
a path's UTF-8 bytes: `?` is one byte, and so is each member of a class. The `scope-globs` conformance cases, generated
by the runner's matcher, hold this port and the other SDKs' to its answers."""

# The characters that make a scope's path a glob rather than a file or directory, as the runner reads them.
_GLOB_CHARACTERS = frozenset("*?[{")

# The endings of a glob that hold every path inside the directory the rest of it names, so a subject anchor may name
# that directory: `notes/**`, `packages/*` and `src/**/*` each hold anything inside theirs.
_COVERING_ENDINGS = ("/**/*", "/**", "/*")

# The deepest that alternatives which write something may nest: the runner's matcher writes each as two nested levels
# of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
_MAX_ALTERNATES_DEPTH = 124


class _Unparsed(Exception):
    """A glob the runner's matcher doesn't compile, which then matches nothing."""


class _Parser:
    """`glob`'s tokens, as globset parses them: tuples of a kind and its parts."""

    def __init__(self, glob):
        self.characters = list(glob)
        self.index = 0
        self.previous = None
        self.current = None
        self.branches = [[]]
        self.alternates = []
        # Each open group of alternatives: the deepest group that writes something closed inside it, and whether
        # anything does.
        self.groups = []

    def bump(self):
        self.previous = self.current
        self.current = self.characters[self.index] if self.index < len(self.characters) else None
        self.index += 1
        return self.current

    def peek(self):
        return self.characters[self.index] if self.index < len(self.characters) else None

    def push(self, token):
        self.branches[-1].append(token)

    def pair(self):
        self.push(("zero-or-more",))
        self.push(("zero-or-more",))

    def star(self):
        before = self.previous
        if self.peek() != "*":
            self.push(("zero-or-more",))
            return
        self.bump()
        if not self.branches[-1]:
            if self.peek() is not None and self.peek() != "/":
                self.pair()
            else:
                self.push(("recursive-prefix",))
                self.bump()
            return
        if before != "/" and (len(self.branches) <= 1 or before not in (",", "{")):
            self.pair()
            return
        following = self.peek()
        if following is None:
            self.bump()
            suffix = True
        elif following in (",", "}") and len(self.branches) >= 2:
            suffix = True
        elif following == "/":
            self.bump()
            suffix = False
        else:
            self.pair()
            return
        popped = self.branches[-1].pop()
        if popped[0] in ("recursive-prefix", "recursive-suffix"):
            self.push(popped)
        else:
            self.push(("recursive-suffix",) if suffix else ("recursive-zero-or-more",))

    def character_class(self):
        ranges = []
        negated = False
        if self.peek() in ("!", "^"):
            self.bump()
            negated = True
        first, in_range = True, False
        while True:
            character = self.bump()
            if character is None:
                raise _Unparsed()
            if character == "]":
                if not first:
                    break
                ranges.append([character, character])
            elif character == "-":
                if first:
                    ranges.append(["-", "-"])
                elif in_range:
                    self.extend(ranges[-1], "-")
                    in_range = False
                else:
                    in_range = True
            else:
                if in_range:
                    self.extend(ranges[-1], character)
                else:
                    ranges.append([character, character])
                in_range = False
            first = False
        if in_range:
            ranges.append(["-", "-"])
        self.push(("class", negated, ranges))

    @staticmethod
    def extend(span, end):
        span[1] = end
        if ord(end) < ord(span[0]):
            raise _Unparsed()

    def close_group(self):
        """Closes the innermost group: one whose branches write something nests a level deeper than its deepest, and
        past _MAX_ALTERNATES_DEPTH the runner's matcher doesn't compile the glob."""
        inner, writes = self.groups.pop()
        if not writes:
            return
        if inner >= _MAX_ALTERNATES_DEPTH:
            raise _Unparsed()
        if self.groups:
            self.groups[-1] = [max(self.groups[-1][0], inner + 1), True]

    def parse(self):
        character = self.bump()
        while character is not None:
            if self.groups and character not in "{},":
                self.groups[-1][1] = True
            if character == "?":
                self.push(("any",))
            elif character == "*":
                self.star()
            elif character == "[":
                self.character_class()
            elif character == "{":
                self.alternates.append(len(self.branches))
                self.branches.append([])
                self.groups.append([0, False])
            elif character == "}":
                if not self.alternates:
                    raise _Unparsed()
                self.close_group()
                start = self.alternates.pop()
                branches = self.branches[start:]
                del self.branches[start:]
                self.push(("alternates", branches))
            elif character == "," and self.alternates:
                self.branches.append([])
            elif character == "\\":
                escaped = self.bump()
                if escaped is None:
                    raise _Unparsed()
                self.push(("literal", escaped))
            else:
                self.push(("literal", character))
            character = self.bump()
        if len(self.branches) > 1:
            raise _Unparsed()
        return self.branches[0]


_SEPARATOR = ord("/")
# The values a byte takes.
_BYTE_VALUES = 256


def _class_bytes(ranges):
    # The bytes a class holds, as globset writes it in a byte regular expression: each member's UTF-8 bytes, and a
    # range from the last byte of its start to the first of its end, with the bytes around those as members of their own.
    held = [False] * _BYTE_VALUES
    for start, end in ranges:
        first, last = start.encode("utf-8", "surrogatepass"), end.encode("utf-8", "surrogatepass")
        if start == end:
            for byte in first:
                held[byte] = True
            continue
        for byte in first[:-1] + last[1:]:
            held[byte] = True
        for byte in range(first[-1], last[0] + 1):
            held[byte] = True
    return held


def _trampoline(steps):
    # Runs `steps`, a generator that yields the generators it calls and receives their results, without Python's own
    # call stack: a scope path may nest alternatives some hundreds deep, past its recursion limit.
    stack, value = [steps], None
    while stack:
        try:
            called = stack[-1].send(value)
        except StopIteration as stop:
            stack.pop()
            value = stop.value
            continue
        stack.append(called)
        value = None
    return value


def _empty(tokens):
    # Whether `tokens` write nothing: alternatives, each of whose branches does too, which globset leaves out.
    for token in tokens:
        if token[0] != "alternates":
            return False
        for branch in token[1]:
            if not (yield _empty(branch)):
                return False
    return True


class _Automaton:
    """A glob's tokens as a Thompson NFA over a path's bytes, run a state set at a time, so a match takes time linear
    in the path, whatever the glob: a backtracking regular expression could take exponential time on stars separated
    by literals (`*a*a*a…b`). A state is a byte test and the state after it, or, without a test, the states it moves
    to; state 0 is past the glob's end."""

    def __init__(self):
        self.states = [(None, [])]

    def add(self, test, following):
        self.states.append((test, following))
        return len(self.states) - 1

    def byte(self, test, following):
        return self.add(test, [following])

    def repeated(self, test, following):
        loop = self.add(None, [])
        body = self.byte(test, loop)
        self.states[loop] = (None, [body, following])
        return loop

    def sequence(self, tokens, following):
        for token in reversed(tokens):
            following = yield self.token(token, following)
        return following

    def token(self, token, following):
        kind = token[0]
        if kind == "alternates":
            branches = []
            for branch in token[1]:
                if not (yield _empty(branch)):
                    branches.append((yield self.sequence(branch, following)))
            return self.add(None, branches) if branches else following
        if kind == "literal":
            for value in reversed(token[1].encode("utf-8", "surrogatepass")):
                following = self.byte(lambda byte, value=value: byte == value, following)
            return following
        if kind == "class":
            held, negated = _class_bytes(token[2]), token[1]
            return self.byte(lambda byte: held[byte] != negated, following)
        if kind == "any":
            return self.byte(lambda byte: byte != _SEPARATOR, following)
        if kind == "zero-or-more":
            return self.repeated(lambda byte: byte != _SEPARATOR, following)
        if kind == "recursive-suffix":
            return self.byte(lambda byte: byte == _SEPARATOR, self.repeated(lambda byte: True, following))
        slash = self.byte(lambda byte: byte == _SEPARATOR, following)
        across = self.repeated(lambda byte: True, self.byte(lambda byte: byte == _SEPARATOR, following))
        if kind == "recursive-prefix":
            return self.add(None, [slash, following, across])
        return self.add(None, [slash, self.byte(lambda byte: byte == _SEPARATOR, across)])

    def closure(self, states):
        reached, pending = set(), list(states)
        while pending:
            state = pending.pop()
            if state in reached:
                continue
            reached.add(state)
            test, following = self.states[state]
            if test is None:
                pending.extend(following)
        return reached

    def matches(self, start, data):
        current = self.closure([start])
        for byte in data:
            following = []
            for state in current:
                test, after = self.states[state]
                if test is not None and test(byte):
                    following.extend(after)
            current = self.closure(following)
            if not current:
                return False
        return 0 in current


def _matcher(glob):
    """`glob` as a matcher of a path's bytes, or None when the runner's matcher doesn't compile it."""
    try:
        tokens = _Parser(glob).parse()
    except _Unparsed:
        return None
    # A glob that is only `**` matches everything.
    if tokens == [("recursive-prefix",)]:
        return lambda data: True
    automaton = _Automaton()
    start = _trampoline(automaton.sequence(tokens, 0))
    return lambda data: automaton.matches(start, data)


def _inside(entry, path):
    return entry == "" or path == entry or path.startswith(entry + "/")


def _covers(entry, encoded):
    """Whether the glob `entry` holds everything inside the directory whose path's bytes are `encoded`: it ends in one
    of `_COVERING_ENDINGS` and the rest of it, as a glob (a path without a wildcard matches only itself), matches the
    path (`notes/**` covers `notes`, but not `notesx`)."""
    for ending in _COVERING_ENDINGS:
        if entry.endswith(ending):
            matches = _matcher(entry[: -len(ending)])
            if matches is not None and matches(encoded):
                return True
    return False


def _within_declared(scope, path):
    """Whether `path` (repository-relative) is within `scope` as the runner reads a declared one: it is, or is inside,
    one of its files or directories, or it or a directory holding it matches one of its globs, or it is a directory one
    of its globs covers, whose files the revision's listing then holds every one of."""
    for entry in scope:
        if _inside(entry, path):
            return True
        matches = _matcher(entry) if _GLOB_CHARACTERS.intersection(entry) else None
        if matches is None:
            continue
        encoded = path.encode("utf-8", "surrogateescape")
        if matches(encoded) or _covers(entry, encoded) or any(matches(encoded[:at]) for at, byte in enumerate(encoded) if byte == _SEPARATOR):
            return True
    return False
