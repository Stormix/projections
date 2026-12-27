---
description: "Shared support for the Java built-ins: running their prebuilt programs with the repository's JDK"
---

# Java support

`projections-extractor-java-support` is shared by the Java built-ins; it
registers no extractor itself. Each Java built-in is a program of its own on the
[Java extractor SDK](../sdk-java/README.md): its library's default composition,
its entry in `sdk-java/cmd/<built-in>`, built with its library and the SDK into
one jar of first-party code by
`node packages/extractors/sdk-java/scripts/publish.mjs`, for Java 17, with the
JDK alone. The built-in's Rust crate describes it and runs that jar with
`program`: with the repository's own JDK (`JAVA_HOME`, else `java` on PATH, as
the project's own build finds it), the request on stdin and the extraction on
stdout, `JAVA_HOME` and `GRADLE_USER_HOME` passed on beside the definition's
grants, and the JVM's temporary directory the one extraction runs with.

The program reports its own failures, in its library's words. This crate says
only what it can say before the program runs, or when the program couldn't say
it: a `java` that can't be run or is older than Java 17, as the requirement it
is, and a distribution or source checkout without the program.

The CLI embeds the programs (`helpers/java-programs`) when they're built; a
distribution built without them reports that the built-in's program is missing.
A source checkout runs them from `sdk-java/cmd/publish/`. `npm run build`
(`packages/cli/scripts/build.mjs`) builds them with a JDK 17 or newer, and omits
them with a warning without one, unless `PROJECTIONS_REQUIRE_HELPERS=1`, which
releases and CI set.
