---
description: "Shared support for the Java built-ins: running their prebuilt programs with the repository's JDK or the machine's Java"
---

# Java support

`projections-extractor-java-support` is shared by the Java built-ins; it
registers no extractor itself. Each Java built-in is a program of its own on the
[Java extractor SDK](../sdk-java/README.md): its library's default composition,
its entry in `sdk-java/cmd/<built-in>`, built with its library and the SDK into
one jar of first-party code by
`node packages/extractors/sdk-java/scripts/publish.mjs`, for Java 17, with the
JDK alone. The built-in's Rust crate describes it and runs that jar, the request
on stdin and the extraction on stdout, in one of two ways:

- `program`, for a built-in that runs the repository's code (`spring-di`), once
  it has required trust: with the repository's own JDK (`JAVA_HOME`, else `java`
  on PATH, as the project's own build finds it), `JAVA_HOME` and
  `GRADLE_USER_HOME` passed on beside the definition's grants, and the JVM's
  temporary directory the one extraction runs with.
- `run_machine_program`, for a built-in that only reads files (`jpa-schema`),
  without trust: with the machine's Java, the first `java` on PATH outside the
  examined repository (a link into it, or one in another working tree of its Git
  directory, is passed over), in a directory of its own, with the extractor's
  base environment and none of its grants, so no `JAVA_TOOL_OPTIONS`,
  `JDK_JAVA_OPTIONS` or `CLASSPATH` reaches it, and a PATH without the
  repository's directories, which the `git` the Java SDK reads Git objects with
  is found on. The revision's files are listed for it as the built-in's context
  lists them.

The program reports its own failures, in its library's words. This crate says
only what it can say before the program runs, or when the program couldn't say
it: a `java` that can't be run or is older than Java 17, as the requirement it
is, and a distribution or source checkout without the program.

`entities` holds what `projections explore` asks about `jpa-schema` without
running its program: whether it scans a file when its inputs select none, and a
cheap check of a source's tokens for JPA's `@Entity`.

The CLI embeds the programs (`helpers/java-programs`) when they're built; a
distribution built without them reports that the built-in's program is missing.
A source checkout runs them from `sdk-java/cmd/publish/`. `npm run build`
(`packages/cli/scripts/build.mjs`) builds them with a JDK 17 or newer, and omits
them with a warning without one, unless `PROJECTIONS_REQUIRE_HELPERS=1`, which
releases and CI set.
