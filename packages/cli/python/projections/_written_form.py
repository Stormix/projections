"""A declaration's written form (api/v0's `data.written`, docs/design/signature-pieces.md): its text as its language
writes it, as ordered fragments that join to exactly `data.signature`."""


class Written:
    """A declaration's written form, built a fragment at a time, so `signature` and `fragments` (`data.written`) come
    from the same calls and always agree."""

    def __init__(self):
        self._fragments = []

    def push(self, text, of=None, kind=None):
        """Append `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind`; return the
        written form. Empty text appends nothing."""
        if text:
            fragment = {"text": text}
            if of is not None:
                fragment["of"] = of
            if kind is not None:
                fragment["kind"] = kind
            self._fragments.append(fragment)
        return self

    @property
    def signature(self):
        """The declaration's text: the fragments' texts joined, `data.signature`."""
        return written_text(self._fragments)

    @property
    def fragments(self):
        """The fragments so far, in order, as dicts: `data.written`."""
        return [dict(fragment) for fragment in self._fragments]


def _belongs_to(of, structure):
    """Whether a fragment belonging to `of` belongs to `structure`: that pointer, or one inside it."""
    return of is not None and (of == structure or of.startswith(structure + "/"))


def written_text(fragments, of=None):
    """A written form's text: every fragment's joined, or, given a structure's JSON Pointer `of`, only the fragments
    that belong to it (whose `of` is that pointer or one inside it)."""
    return "".join(
        fragment["text"] for fragment in fragments if of is None or _belongs_to(fragment.get("of"), of)
    )
