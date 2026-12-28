# Output

By default, `show` and `compare` output accessible plain text without colors,
ASCII art, or symbols that depend on sight. `show` groups entities by kind and
lists each entity's outgoing relationships beneath it. `compare` prints both
revisions, the comparator and definition digest, any definition notices, status
counts, and each step in order with its changes (`Added`, `Removed`, `Changed`,
`Renamed`, `Split`, `Merged`) and summaries. Both end with the limitations the
extractor declares in `metadata.limitations`, such as a dependency list it
couldn't read, each once: a comparison without changes may only mean that what
changed wasn't read.

The text never passes on a character a terminal would act on rather than show.
Text that comes from an extraction or a comparison (labels, IDs, kinds,
summaries, limitations and notices) shows each control character, bidirectional
formatting character and line separator as a visible escape: `\n`, `\r` and `\t`
by name, another ASCII control by its code (`\x1b` for escape) and any other by
its code point (`\u{202e}`). So an extractor's text can't move the cursor,
restyle or hide what follows it, reorder what a reader sees, or start a line of
its own. A notice the CLI composes from a document, such as one naming a missing
input, stays on one line too. The runner's own notices and error messages keep a
line break only before an indented line, as the CLI indents a tool's error it
quotes on lines of their own, and escape every other line break and such
character. All other text, Unicode and backslashes included, is unchanged. The
escapes are only for reading: `--json` keeps every string as written. The same
goes for structural rule violations, notices echoed to stderr and the agent
tools' `compare` summary.

Pass `--json` to print the structured document instead: `projections.extraction`
(version 0), `projections.comparison` (version 0), or—for `--all` and
`bookmark run`—`projections.batch` (version 0). Every command's `--json`
document names its kind in `format` and its version in `version`, and has a
published schema: the saved documents' and, for the rest,
`https://schemas.projections.githubnext.com/cli/<name>/v0.json` (see
[the schema reference](../reference/schemas/README.md)). The exceptions are
`validate --json`, whose `format` names the validated document, and a `view`
command the viewer refused, which prints `{"error": …}`. Pass `--output FILE` to
write that JSON to a new file (never overwriting an existing one),
pretty-printed with two-space indentation (falling back to compact JSON only if
needed to fit the size limits) and printing nothing to stdout. Comparison
documents include definition notices in `notices` (omitted when empty), as do
batch items; in JSON modes, notices are also echoed to stderr as
`projections: note: ...`.

If a declared input (a file, folder, or glob named in a built-in's `inputs`)
does not exist at a revision, the built-in produces an empty extraction and
records the path in `missingInputs` instead of failing. In a comparison,
`compare` notes the missing input, and its contents show as added or removed.
When that side's subject is absent (`presence: "absent"`, or inferred for an
empty extraction that omits it), the notice says the change adds or removes it
("`ci.yml` is new at `d0c4770e` …"), and one line replaces the status counts
("Added in this change: 7 items."). `show` says when the projection has nothing
to show. `check` still fails its extraction step; when the subject is absent, it
says the projection describes nothing there. An input file that exists but fails
to parse remains an error.
