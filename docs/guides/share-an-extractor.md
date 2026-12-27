# Share an extractor

The last step of [write an extractor in TypeScript](write-an-extractor.md): use
the extractor in more than one repository, or contribute it to Projections.

## Publish it as a package

To use the extractor in more than one repository, publish it as a package that
exports `extract`, `run`, `defaults`, each stage factory, the stage names, the
options schema and the model's types. Node doesn't run TypeScript inside
`node_modules`, so build it to JavaScript with declarations (`tsc` with
`rewriteRelativeImportExtensions` and `declaration`) and point `exports` at the
build. Depend on `@githubnext/projections-sdk` as a peer dependency, so a
repository installs the version that matches its CLI, and move what the
extractor imports when it runs (`jsonc-parser`, `typebox`) to `dependencies`. A
repository then writes the two-line `main.ts` of
[step 5](write-an-extractor.md#5-the-default-pipeline-and-the-extraction), or
[step 7](write-an-extractor.md#7-add-your-own-stages-on-top)'s composition,
against your package.

Your stage names, the stage factories' options and the model's types are your
package's public API: renaming or removing one is a breaking change under its
semantic version.

## Contribute it to Projections

An extractor that many unrelated repositories would want may belong in
Projections as a built-in.
[Contribute a built-in extractor](contribute-a-built-in-extractor.md) says what
makes a good one, and asks you to open an issue before you write much code.

A built-in for a code ecosystem is written in that ecosystem's language, on its
extractor SDK. The Ruby, Elixir, PHP and Swift SDKs are in progress. If you're
adding or changing an extractor for one of those ecosystems, target its SDK, not
a Rust reader of its source, and open an issue first while the SDK isn't
released
([Ruby, Elixir, PHP and Swift](contribute-a-built-in-extractor.md#ruby-elixir-php-and-swift)).
For your own repository in the meantime, a custom extractor can be written in
any language that reads one JSON request and writes one extraction
([write your first extractor](first-extractor.md)).
