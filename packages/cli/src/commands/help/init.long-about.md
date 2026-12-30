Scaffolds a projection, or adds parts to an existing one, and writes or updates
the skill a coding agent follows to build it. Projection files are never
overwritten, and init checks its arguments (--skills-dir included) before it
writes anything, so a run it rejects leaves the repository as it was.

```text
A projection has three parts, each optional to customize:
  extractor   turns a revision into entities and relationships. Default: a starter program in the
              repository's toolchain (Node for package.json; Python for pyproject.toml, requirements.txt,
              setup.py or Pipfile; Java for pom.xml or build.gradle(.kts); Go for go.mod; Swift for
              Package.swift), or --language. --extractor
              uses a built-in one and --command an existing program.
  renderer    presents an extraction or comparison. Default: the built-in graph renderer. --renderer NAME
              picks another built-in; --renderer custom scaffolds a TypeScript, Vite and React package using
              the renderer SDK and kit (npm install && npm run dev in it).
  comparator  matches, explains and orders a comparison's changes. Rarely needed; the default one is used
              unless --comparator custom scaffolds a starter comparator file (YAML and CEL, run
              sandboxed) and the tests beside it, which projections check runs.
```

```text
Files, for ID service-map:
  .github/projections/service-map/projection.json       the definition
  .github/projections/service-map/extract.mjs           starter extractor (.py, .go; Swift: a package)
  .github/projections/service-map/renderer/             custom renderer package (with --renderer custom)
  .github/projections/service-map/comparator.yaml       starter comparator (with --comparator custom)
  .github/projections/service-map/comparator.test.yaml  its tests (with --comparator custom)
  .agents/skills/projections/SKILL.md                   the agent skill
```

The skill goes where the repository keeps its skills: the skills directory that
already holds it, else whichever of .agents/skills (GitHub Copilot, OpenAI
Codex, Cursor, Gemini CLI), .claude/skills (Claude Code, GitHub Copilot, Cursor)
and .github/skills (GitHub Copilot) holds the most of the repository's own
skills, else .agents/skills. init says where it went; --skills-dir chooses, and
--no-skill writes none. Claude Code reads only .claude/skills: --claude links
the skill there (a relative symlink; a copy on Windows, or with --claude copy).
Every run updates the skill, and a copy for Claude Code, to this CLI's version,
unless its front matter has no metadata.projections-version (so remove that line
to keep your edits); other skills are never touched.

Run again with --renderer custom, --comparator custom or an extractor option to
add that part to an existing projection; only those fields of its definition
change. Without ID, writes only the skill.
