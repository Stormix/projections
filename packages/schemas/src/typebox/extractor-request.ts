// The extractor request: the document an extractor receives on stdin, the published `extractor-request/v0.json`.
import Type from 'typebox'
import {maxBuildOutputFiles, maxExtractionBytes, maxPathLength} from '../constants.js'
import {DefinitionSchema, Identifier} from './definition.js'
import {NonEmpty, RevisionSchema, ScopePath, TreeSha} from './documents.js'
import {ExtractorRunInputs} from './extractor-run.js'
import {annotated, Closed, define} from './support.js'

/** The JSON Schema of an `ExtractorRequest`, the root of the published `extractor-request/v0.json`. */
export const ExtractorRequestSchema = define(
  'extractor-request',
  undefined,
  Closed(
    {
      protocolVersion: Type.Literal(0, {description: "The extractor protocol's version."}),
      projection: Closed(
        {
          id: annotated(Identifier, {description: "The projection's ID."}),
          definition: annotated(DefinitionSchema, {description: "The projection's definition, as its definition file holds it."}),
        },
        {description: "The projection's ID and definition."},
      ),
      repository: Closed(
        {
          mode: Type.Enum(['in-place', 'workspace', 'materialized', 'git-objects'], {
            description:
              "How the revision is given: the user's checkout read in place, a reused workspace, a temporary materialization, or Git objects with nothing on disk.",
          }),
          root: Type.Optional(
            Type.String({
              minLength: 1,
              description: 'The directory holding the examined revision. Absent in `git-objects` mode.',
            }),
          ),
          git: Type.Optional(
            Closed(
              {
                directory: annotated(NonEmpty, {description: 'The Git directory.'}),
                tree: annotated(TreeSha(), {description: "The examined tree's object ID."}),
              },
              {description: 'In `git-objects` mode: the Git directory and the examined tree.'},
            ),
          ),
          revision: annotated(RevisionSchema, {description: 'The examined revision.'}),
          project: Type.Optional(
            Type.String({
              maxLength: maxPathLength,
              pattern:
                '^(?:[^/.\\\\][^/\\\\]*|\\.[^/.\\\\][^/\\\\]*|\\.\\.[^/\\\\]+)(?:/(?:[^/.\\\\][^/\\\\]*|\\.[^/.\\\\][^/\\\\]*|\\.\\.[^/\\\\]+))*$|^$',
              description:
                "The definition's project: the directory holding its `.github/projections` or `.projections`, relative to `root` (and to the Git tree in `git-objects` mode), `/`-separated; empty for the repository's root. The definition's paths and inputs are relative to it, and the extractor runs there. Absent means the root.",
            }),
          ),
          checkout: Type.Optional(
            Type.String({
              minLength: 1,
              description:
                "Where the repository's dependencies (such as `node_modules`) are installed for this run: the root itself in place or in a prepared workspace, or the user's checkout when a materialized revision borrows them; a nested project's are in its `project` directory there. Absent under container isolation and in `git-objects` mode.",
            }),
          ),
          scope: Type.Optional(
            Type.Array(ScopePath(), {
              description:
                "The enforced scope, repository-relative (the definition's own, resolved from its project): files outside it are not listed and reads fail.",
            }),
          ),
          declaredScope: Type.Optional(
            Type.Array(ScopePath(), {
              description:
                "The scope as the definition declares it (or its built-in's inputs imply it), repository-relative, with its globs as written rather than resolved against this revision: `scope` names only the paths a glob matches here. " +
                'Present only when it holds a glob; otherwise it is `scope`. The SDKs check a subject anchor against both, so one a glob declares is absent at a revision without it rather than outside the scope.',
            }),
          ),
          buildOutputs: Type.Optional(
            Type.Array(ScopePath(), {
              maxItems: maxBuildOutputFiles,
              description:
                "Files under `root` that the definition's `execution.buildOutputs` matched, repository-relative: build output the revision doesn't track (Git may ignore them), which the extractor lists and reads with the revision's own files. Absent when the definition declares none.",
            }),
          ),
          files: Type.Optional(
            Closed(
              {
                file: Type.String({
                  minLength: 1,
                  description: 'A read-only JSON file holding an array of repository-relative, `/`-separated paths in byte order.',
                }),
              },
              {
                description:
                  "The examined revision's own files: what Git lists for it (a commit's tree; in the working tree, tracked files and untracked ones Git doesn't ignore), listed before any prepare step ran, so installed dependencies and generated files are never among them, whatever the mode. " +
                  "The SDKs' `files()` lists these, with `buildOutputs`, within `scope`. Files under `root` that aren't listed (prepare output) can still be read by path. Absent in `git-objects` mode, where the Git tree is the list.",
              },
            ),
          ),
          linkFree: Type.Optional(
            Closed(
              {
                root: Type.String({
                  minLength: 1,
                  description:
                    'A private directory holding a copy of the files the extractor may read (the listed files within `scope`, and `buildOutputs`) at the same relative paths as under `root`, with only regular files and directories: every symlink, junction, other reparse point and special file is left out.',
                }),
              },
              {
                description:
                  "A copy of the revision's files with no links in it, for an extractor whose definition declares `extractor.linkFree` for this operating system: read the revision's files here by path, without needing to refuse links yourself. Tools still run in `root`. Absent otherwise, and in `git-objects` mode.",
              },
            ),
          ),
        },
        {description: 'Where the examined revision is and what it is.'},
      ),
      capabilities: Closed(
        {
          trusted: Type.Boolean({description: 'Whether the run is trusted (`--trust`).'}),
          network: Type.Boolean({description: 'Whether the run may use the network.'}),
        },
        {description: 'Whether the run is trusted and may use the network.'},
      ),
      ...ExtractorRunInputs,
      result: Type.Optional(
        Closed(
          {
            file: Type.String({
              minLength: 1,
              description:
                'The absolute path of the file to publish the result to, in a private directory the runner made for this run: write `<file>.tmp`, close it and rename it to `file`, once. The file does not exist when the extractor starts.',
            }),
            maxBytes: Type.Integer({
              minimum: 1,
              maximum: maxExtractionBytes,
              description:
                "The most bytes the result may hold (the definition's `execution.maxOutputBytes`): over it, publish a failure report with the shared `resultTooLarge` message instead and exit 1.",
            }),
          },
          {
            description:
              "Where the extractor publishes its one document, the extraction or a failure report, instead of stdout, which is then only log. Absent, it writes the document to stdout. The processes the extractor starts don't inherit it.",
          },
        ),
      ),
    },
    {description: 'The document an extractor receives on stdin.'},
  ),
)
