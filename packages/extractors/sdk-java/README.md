---
description: The Java extractor SDK (Java 17, the JDK alone), its conformance driver and tests, built without Maven or Gradle
---

# The Java extractor SDK

`com.githubnext.projections:projections-extractor`, the extractor SDK for Java,
is being built in slices
([#1787](https://github.com/githubnext/projections/issues/1787), the plan in
[extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)). It targets
Java 17 and depends on the JDK alone, and it passes every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/java.yaml`; the cases Java rules out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). Its artifacts aren't
published yet. Why it is built this way is [below](#why-it-is-built-this-way).

```java
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;

public final class Main {
    public static void main(String[] args) {
        Extractor.run(request -> {
            Extraction extraction = new Extraction();
            for (String path : request.files()) {
                if (path.endsWith("pom.xml")) {
                    extraction.entities().add(new Entity().id("module:" + path).kind("module").label(path));
                }
            }
            return extraction;
        });
    }
}
```

An exception the extractor doesn't catch is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request.run`
ran ended, or the exception's type
(`The extractor failed with java.lang.IllegalStateException`), and where the
whole error is, never its message, which can hold a tool's output or a secret.
**To share why, throw `Extractor.fail` with a reason in your own words**,
keeping tool output and secrets out of it:
`throw Extractor.fail("No pom.xml in the project: set inputs.project");`.
`Extractor.run(extract, Summaries.MESSAGES)` designates your exceptions'
messages for output instead: you are then responsible for none of them holding a
tool's output or a secret, and a tool's error still says only the SDK's words.
Either way, a tool run with a `ToolCommand.purpose`, what the extractor was
doing in your words, leads the summary with it
(`Building the application failed: mvn exited with exit code 1`).

## Installing

To start a projection's extractor in Java,
`projections init <id> --language java` writes a starter, `Extract.java`, that
Java's source launcher runs (Java 17 or newer, no build step): a pipeline of a
`READ` stage, where your own reader goes, and a `DRAW` stage. It is the only
file the starter writes: the Projections CLI embeds this SDK's jar and puts it
on the class path of a custom extractor whose command starts with `java`, after
any class path the command names, so a build that pins the SDK runs with its own
copy. `projections __java-class-path` prints the jar's path, to run the
extractor by hand. Until the SDK publishes to Maven Central, this is interim
([0091](../../../.decisions/0091-sdks-bundled-until-their-registry-publishes.md)):
the starter will then depend on the SDK from Maven Central instead.

For a build of your own, a Maven or Gradle project, add the release's Maven
repository instead.

Until Maven Central is approved, every release attaches the SDK as a Maven
repository, `githubnext-projections-maven-<version>.zip`, with its `.sha256`:
every artifact's jars, sources and javadoc jars and POMs, with the checksums
Maven verifies. Unzip it into your repository (for example into
`.projections/maven`), add it as a file repository, and depend on the SDK at the
CLI's version:

```xml
<repositories>
  <repository>
    <id>projections</id>
    <url>file://${project.basedir}/.projections/maven</url>
  </repository>
</repositories>
<dependencies>
  <dependency>
    <groupId>com.githubnext.projections</groupId>
    <artifactId>projections-extractor</artifactId>
    <version>VERSION</version>
  </dependency>
  <dependency>
    <groupId>com.githubnext.projections</groupId>
    <artifactId>projections-extractor-testing</artifactId>
    <version>VERSION</version>
    <scope>test</scope>
  </dependency>
</dependencies>
```

In Gradle, `repositories { maven { url = uri(".projections/maven") } }` and
`implementation("com.githubnext.projections:projections-extractor:VERSION")`.
The SDK depends on nothing but the JDK, from Java 17. The release proof builds
an extractor and an extension test on the zip's jars alone before the release
attaches it (`scripts/check-maven.mjs`).

## Packages

- `com.githubnext.projections.extractor`: the entry point (`Extractor.run`,
  `Extractor.fail`, which [publish](../../../docs/contracts/extractor-result.md)
  the extraction or failure report to the file the request names, so stdout is
  free for any output, and `Extractor.log`, which writes diagnostics to stderr);
  the request, its accessors, the revision's files and the subject's anchors
  (`Request`); warnings and failures (`Diagnostic`, `ExtractorFailedException`,
  `Summaries`); tools run with bounded output (`Request.run`, `ToolCommand`,
  `ToolOutput`, `ToolException`); files read inside the revision, never through
  a symlink or junction (`Request.readText`, `Request.readBytes`,
  `RepositoryPaths`): each directory is opened relative to the one before it,
  which the JDK offers on Linux, and on macOS from Java 24
  (`SecureDirectoryStream`); elsewhere from Java 22 the operating system's own
  calls do it (the jar's Java 22 classes, through the foreign function API:
  `openat` on macOS, and `NtCreateFile` relative to each directory's handle on
  Windows), and on Windows and macOS with Java 17 to 21 a read is refused rather
  than risked, unless the runner gives a
  [copy with no links in it](#reading-on-windows-and-macos-with-java-17-to-21)
  ([0072](../../../.decisions/0072-runner-gives-a-link-free-copy.md)). From Java
  22 the JDK warns once that the SDK calls the operating system:
  `--enable-native-access=ALL-UNNAMED` quiets it; pipelines of named stages and
  the items they draw (`Pipeline`, `Stage`, `Graph`, `ExtensionNamespace`);
  canonical JSON and generated values (`CanonicalJson`, `Basis`, `Generations`);
  an `api/v0` declaration's signature and written form, written together
  (`Written`); token estimates (`Tokens.estimate`, `Request.estimateTokens`);
  normalizing an extraction as the runner reads it (`Extractor.normalize`); and
  the contract's constants (`Contract`). A commit the runner gives as Git
  objects, with nothing on disk (`repository.mode` `git-objects`, for a built-in
  that declares `access: files`), is listed from its tree and read with `git`,
  as the Rust SDK reads it: a symbolic link is listed but never read, a
  submodule isn't a file, and `Request.root` and `Request.resolvePath` say the
  request has no `repository.root`.
- `com.githubnext.projections.extractor.json`: JSON values (`JsonValue`,
  `JsonObject`, `JsonArray`, `JsonString`, `JsonNumber`, `JsonBoolean`,
  `JsonNull`), and `Json`, which reads them strictly and writes them as
  JavaScript does. The JDK has no JSON parser, so the SDK carries this one.
- `com.githubnext.projections.extractor.schema`: the protocol's types
  (`Extraction`, `Entity`, `Relationship`, `Evidence`, the request's message).
- `com.githubnext.projections.extractor.domains`: each domain schema's kinds,
  what their `data` holds, and a factory per kind
  (`Database.column(id, label, new Database.ColumnData().type("int"))`).
- `com.githubnext.projections.extractor.testing`, in its own artifact,
  `com.githubnext.projections:projections-extractor-testing`: the extension
  conformance harness. `Preservation.compose(builtIn, extend)` runs a built-in
  once and an extension twice, and fails (`PreservationException`, an
  `AssertionError`) unless the extension keeps the built-in's schema and every
  one of its items, draws a well-formed extraction, and draws the same one
  again; it returns the IDs the extension adds.
- `com.githubnext.projections.extractors.spring`, in its own artifact,
  `com.githubnext.projections:projections-spring`: the library of the
  `spring-di` built-in, its bean model, options and named stages, which a team
  composes its Spring conventions on ([`spring/`](spring/README.md)).

The protocol's and domain schemas' types are records over JSON: each getter
reads a `JsonObject` and each setter writes it (`entity.label("A")` returns the
entity), so a request is read leniently and written back exactly, fields this
SDK doesn't know included, and `record.json()` is the record's JSON. A getter
answers null for a field that is absent or JSON's null, and a setter given null
removes the field. A list a getter answers is the record's own array, so
`extraction.entities().add(entity)` adds to the extraction.

A number past JavaScript's safe-integer range in an item's `data` or the
`metadata` (`JsonNumber.of(Long.MAX_VALUE)`, a `BigInteger`, an integer-valued
`double` such as `1e308`, or one read from a document) is written as an
[exact number](../../../docs/contracts/extractions.md#exact-numbers),
`{"exactNumber": "9223372036854775807"}`, and a real object that looks like one
is escaped with `~`: `Request.write` does both, so an extractor never builds the
form. `JsonNumber` remembers whether it's an integer or a double, so the two
never share a text, and `Generations` reads a replayed value's exact numbers
back as numbers.

## Stages over your own context

A library's stages share a context of its own type: what it read and what it
draws. `Stage<C>` and `Pipeline<C>` take any type, so a reader written in plain
Java, with no SDK in it, slots in as a stage that puts its results in the
context:

```java
record Model(String root, List<String> services, Extraction extraction) {}

Pipeline<Model> pipeline = new Pipeline<>(
        new Stage<>("acme/read", model -> model.services().addAll(MyReader.read(model.root()))),
        new Stage<>("acme/draw", model -> model.services().forEach(service ->
                model.extraction().entities().add(new Entity().id("service:" + service).kind("service").label(service)))));
```

A team extends it by name: `pipeline.after("acme/read", new Stage<>(…))`,
`before`, `replace` and `without` each return a new pipeline, and one that names
a stage the pipeline doesn't have, or would leave it two stages with one name,
fails before any stage runs.

## Reading on Windows and macOS with Java 17 to 21

Those JDKs have no directory walk that refuses links, so the SDK refuses to read
the revision's files there rather than risk reading outside it, unless the
runner gives it a copy with no links in it. Declare the systems in the
definition, and the SDK reads from the copy (`repository.linkFree`) wherever it
is given:

```json
"extractor": {"command": ["java", "-jar", "tools/extractor.jar"], "access": "files", "linkFree": ["windows", "macos"]}
```

The runner copies the extractor's scope for each run on those systems, whatever
Java the command starts
([a copy with no links in it](../../../docs/runner/link-free.md),
[0072](../../../.decisions/0072-runner-gives-a-link-free-copy.md)).

## Generated and hand-written

`tools/sdkgen` generates `Contract.java`, `Messages.java`, `TokenWeights.java`,
`json/JsonMessages.java`, `schema/`, `domains/` and the harness's
`testing/Messages.java` from the SDK contract
([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the published
schemas; don't edit them, `tools fix --only sdkgen` regenerates them. Everything
else is written by hand. `extractor-testing/` is the harness, `spring/` the
`spring-di` built-in's library, `jpa/` the `jpa-schema` built-in's library (not
published yet), `cmd/` the built-ins' programs, `conformance/` the suite's
driver, and `extractor/src/test/` the SDK's own tests.

## Built-ins in Java

A Java built-in's library is a project of its own in this directory, its sources
in `src/main/java` under `com.githubnext.projections.extractors.<name>`,
depending on the SDK and the JDK alone. The built-ins check
(`npm run check:built-ins`) reads it with its Java adapter
(`tools/scripts/check-built-ins/languages/java.mjs`): the library is documented
and exports a public type; the built-in's program composes it and imports
nothing else; its extension test (`@Test`) is in another package and uses the
composition through the library; each `STAGE_*` name has a public factory
returning its `Stage`; and only an `*Options.java` file reads the definition's
inputs.

The built-in's program is a project of its own under `cmd/<built-in>`, its one
entry in a package of its own (`com.githubnext.projections.cmd.springdi.Main`
for `spring-di`, `com.githubnext.projections.cmd.jpaschema.Main` for
`jpa-schema`) that runs the library's default composition. `scripts/publish.mjs`
builds each program, with its library and the SDK, into one jar of first-party
code, for Java 17 with the JDK alone, in the gitignored `cmd/publish/`, which
the CLI embeds; `npm run build` runs it, and omits the programs with a warning
without a JDK 17 or newer, unless `PROJECTIONS_REQUIRE_HELPERS=1`, which
releases and CI set. The built-in's Rust crate describes it and runs its jar
([`java-support`](../java-support/README.md)): `spring-di`'s with the
repository's own JDK, once it has required trust, and `jpa-schema`'s, which only
reads files, with the machine's Java, untrusted.

## Why it is built this way

Every extractor SDK follows
[decision 0111](../../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md):
it depends on its language alone, generates its types with `tools/sdkgen`, and
follows its language's idioms. What that means here:

The Java extractor SDK depends on the JDK alone and targets Java 17. Its core
carries its own strict JSON reader and writer. Its types are records over JSON
objects, generated by `tools/sdkgen`. Our build is `Build.java`, run by the
JDK's source launcher, with no Maven, Gradle or test framework. Its names follow
Java's idioms where they differ from the other SDKs':

- Maven coordinates: the group `com.githubnext.projections`, and artifactIds
  that stand on their own, `projections-extractor`,
  `projections-extractor-testing`, and per ecosystem `projections-spring`
  (`spring-di`'s library, and any other Spring extractor's) and
  `projections-jpa`.
- Packages: `com.githubnext.projections.extractor` (with `.json`, `.schema`,
  `.domains` and `.testing`) and `com.githubnext.projections.extractors.<name>`
  for a built-in's library.
- Members: the concept table's names in Java's case (`Request.root()`,
  `Extractor.run`, `Pipeline`, `Stage`), accessors without `get`, fluent
  setters, and constants in `UPPER_SNAKE_CASE` (`Contract.PROTOCOL_VERSION`).

### Why

- **JDK alone.** Each SDK's core depends on its standard library alone
  ([the proposal](../../../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)),
  so a team adds the SDK and fetches nothing else. The JDK has no JSON parser,
  and the SDK needs a strict one anyway: it refuses duplicate members, as the
  Engine does, and keeps every number as written, so none loses precision. A
  dependency on Jackson or Gson would put a version of a widely used library on
  every team's classpath beside their own.
- **Java 17.** It is the oldest Java still widely supported, and Spring Boot 3's
  floor, which `spring-di` reads. It has records, sealed interfaces and
  `instanceof` patterns. CI builds and tests on 17, so nothing newer creeps in.
- **No Maven or Gradle in our build.** Our builds install packages only through
  the committed registry
  ([0013](../../../.decisions/0013-committed-registry.md)), and its Maven
  endpoint isn't live. A build with no dependencies needs only `javac`, and a
  test runner of 100 lines replaces JUnit. Any contributor with a JDK builds and
  tests it.
- **Records over JSON.** A typed view over the JSON it read decodes leniently
  and writes back exactly, keeping fields this SDK doesn't know, with no
  reflection and no generated decoder per type. Normalization checks the JSON's
  shapes, so the SDK runs the protocol cases a typed list rules out in .NET and
  Go.
- **The names.** A jar is named after its artifactId (`extractor-0.13.0.jar`
  says nothing), so established Java libraries prefix theirs:
  `com.fasterxml.jackson.core:jackson-databind` and
  `org.springframework.boot:spring-boot-starter`. Java's own records name
  accessors without `get` (`record.name()`), and its constants are
  `UPPER_SNAKE_CASE`. The owner asked for idiomatic Java where it differs from
  mirroring .NET.
- **Stages over any context.** `Stage<C>` and `Pipeline<C>` take a library's own
  context type, so a reader written in plain Java, with no SDK in it, slots in
  as a stage (the seam the planned `spring-routes` uses).

### What follows

- A Java built-in's library lives in this SDK's directory and builds with
  `Build.java`; it may depend only on the SDK and the JDK.
- Packaging writes a Maven repository layout (the POM, the jar, sources and
  javadoc jars, checksums) as a release asset, which a team adds as a file
  repository, until Maven Central is approved.
- An aggregate of errors and a signal's name can't be expressed in Java, so the
  conformance cases that need them are declared gaps.

### Rejected alternatives

- Jackson or Gson: a dependency for every team, at a version that may clash with
  theirs, and neither refuses duplicate members by default.
- Maven or Gradle to build the SDK: they fetch plugins from Maven Central, which
  our builds don't reach until the registry serves Maven.
- JUnit: a dependency from the same registry, for tests a small runner handles.
- Bare artifactIds (`extractor`, `spring`): a jar named `extractor-0.13.0.jar`
  doesn't say whose it is.
- Mirroring .NET's names exactly (`Request.Root`, `ProtocolVersion`): they
  aren't Java's case.

## Building and testing

`Build.java` builds the SDK with the JDK alone, 17 or newer, through the JDK's
source launcher: no Maven, Gradle or package registry. Every source compiles for
Java 17 (`--release 17`) with every lint as an error, and on JDK 22 or newer the
jar's Java 22 classes (`extractor/src/main/java22`) compile for Java 22 and
replace their Java 17 versions, as the jar's would on that Java. Packing the jar
(`scripts/release-asset.mjs`) needs JDK 22 or newer; on an older JDK the `java`
gate skips it, and CI, on JDK 25, never does. Where CI installs Java 17 beside
it (`JAVA_HOME_17_X64` or `JAVA_HOME_17_AARCH64`), `tools test` runs the tests
on Java 17 too, into `build/java-17`: there macOS and Windows refuse to read a
revision on disk, as the libraries' tests then assert.

```sh
tools test packages/extractors/sdk-java     # java Build.java test: the SDK's tests
tools check --only java                     # java Build.java compile
tools test sdk-conformance                  # every SDK's conformance driver, this one's included
java packages/extractors/sdk-java/Build.java test JsonTest   # the tests whose name holds JsonTest
```
