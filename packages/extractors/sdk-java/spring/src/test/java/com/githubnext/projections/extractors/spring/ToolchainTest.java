package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.ToolNotStartedException;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonBoolean;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * The toolchain: builds are detected and wrappers preferred, the JDK's tools are {@code JAVA_HOME}'s, argument files
 * quote every argument, and the build, {@code javac} and {@code java} run with the arguments and properties the Rust
 * built-in gives them, recorded by tools that answer as the real ones do.
 */
public final class ToolchainTest {
    /** A tool that records its name and arguments in {@code calls.log} beside the revision, then reports a classpath. */
    private static final String BUILD = "#!/bin/sh\n"
            + "{ printf '%s\\n' \"${0##*/}\"; for a in \"$@\"; do printf '%s\\n' \"$a\"; done; } >> \"${0%/*}/calls.log\"\n"
            + "for a in \"$@\"; do\n"
            + "  case \"$a\" in\n"
            + "    -Pprojections.output=*) printf '/deps/spring-core.jar:/build/classes\\n/build/classes\\n' > \"${a#-Pprojections.output=}\" ;;\n"
            + "    -Dmdep.outputFile=*) printf '/deps/spring-core.jar' > \"${a#-Dmdep.outputFile=}\" ;;\n"
            + "  esac\n"
            + "done\n";

    /** A JDK tool that records its name and its argument file's arguments, and for {@code java} the properties too. */
    private static final String JDK = "#!/bin/sh\n"
            + "log=\"${0%/*}/../../calls.log\"\n"
            + "printf '%s\\n' \"${0##*/}\" \"$1\" >> \"$log\"\n"
            + "next=''; properties=''\n"
            + "while IFS= read -r line; do\n"
            + "  value=\"${line#\\\"}\"; value=\"${value%\\\"}\"\n"
            + "  printf '%s\\n' \"$value\" >> \"$log\"\n"
            + "  [ \"$next\" = 1 ] && properties=\"$value\"\n"
            + "  next=''; [ \"$value\" = '--properties' ] && next=1\n"
            + "done < \"${1#@}\"\n"
            + "[ -n \"$properties\" ] && while IFS= read -r line; do printf '%s\\n' \"$line\"; done < \"$properties\""
            + " > \"${0%/*}/../../properties.log\"\n"
            + "[ \"${0##*/}\" = java ] && printf '%s' '{\"mainClass\":\"com.example.App\",\"applicationPackages\":[\"com.example\"],\"beans\":[]}'\n"
            + "exit 0\n";

    @Test
    void buildsAreDetectedAndWrappersPreferred() throws IOException {
        Path root = LiveRuns.directory("spring-detect");
        Path gradle = Files.createDirectories(root.resolve("gradle"));
        Path maven = Files.createDirectories(root.resolve("maven"));
        Files.writeString(gradle.resolve("settings.gradle.kts"), "");
        Files.writeString(maven.resolve("pom.xml"), "");
        assertEqual(BuildTool.GRADLE, BuildTool.detect(gradle));
        assertEqual(BuildTool.MAVEN, BuildTool.detect(maven));
        assertEqual(null, BuildTool.detect(root));
        assertEqual("gradle", Toolchain.launcher(gradle, gradle, "gradlew", "gradle"));
        String wrapper = ToolErrors.WINDOWS ? "gradlew.bat" : "gradlew";
        Files.writeString(root.resolve(wrapper), "");
        // The wrapper in a parent directory within the repository.
        assertEqual(root.resolve(wrapper).toString(), Toolchain.launcher(root, gradle, "gradlew", "gradle"));
        LiveRuns.remove(root);
    }

    @Test
    void theWrapperSearchStopsAtTheRepositoryRootHoweverItIsSpelled() throws IOException {
        Path parent = LiveRuns.directory("spring-wrapper-boundary");
        Path repository = Files.createDirectories(parent.resolve("repo"));
        Path project = Files.createDirectories(repository.resolve("services").resolve("shop"));
        String wrapper = ToolErrors.WINDOWS ? "gradlew.bat" : "gradlew";
        // A wrapper above the repository is never the project's, however the root is spelled.
        Files.writeString(parent.resolve(wrapper), "");
        for (Path spelled : List.of(repository, repository.resolve("."), repository.resolve("services").resolve(".."))) {
            assertEqual("gradle", Toolchain.launcher(spelled, project, "gradlew", "gradle"));
            assertEqual("gradle", Toolchain.launcher(spelled, project.resolve("."), "gradlew", "gradle"));
        }
        // Nor is one for a project outside the repository.
        assertEqual("gradle", Toolchain.launcher(repository, parent, "gradlew", "gradle"));
        // The repository root's own wrapper serves a project directories below it.
        Files.writeString(repository.resolve(wrapper), "");
        assertEqual(repository.resolve(wrapper).toString(),
                Toolchain.launcher(repository.resolve("."), project, "gradlew", "gradle"));
        LiveRuns.remove(parent);
    }

    @Test
    void theRepositoryRootNotTheDefinitionsProjectBoundsTheWrapperSearch() {
        Path repository = Path.of(System.getProperty("java.io.tmpdir")).toAbsolutePath().resolve("repo");
        String json = "{\"protocolVersion\":0,\"projection\":{\"id\":\"beans\",\"definition\":"
                + "{\"id\":\"beans\",\"extractor\":\"spring-di\",\"inputs\":{}}},"
                + "\"repository\":{\"mode\":\"materialized\",\"root\":" + Json.quote(repository.resolve(".").toString())
                + ",\"project\":\"services/shop\","
                + "\"revision\":{\"kind\":\"working-tree\",\"ref\":\"working-tree\","
                + "\"commit\":\"0000000000000000000000000000000000000000\",\"dirty\":false}},"
                + "\"capabilities\":{\"trusted\":true,\"network\":false}}";
        assertEqual(repository.normalize(), Helper.repositoryRoot(Request.read(json)));
    }

    @Test
    void theTemporaryDirectoryIsTheRunnersAsRustFindsIt() {
        assertEqual(Path.of("/runner/tmp"), Helper.temporaryDirectory(Map.of("TMPDIR", "/runner/tmp"), false));
        assertEqual(Path.of("C:/runner/tmp"), Helper.temporaryDirectory(Map.of("TEMP", "C:/runner/tmp"), true));
        assertEqual(Path.of("C:/tmp"), Helper.temporaryDirectory(Map.of("TMP", "C:/tmp", "TEMP", "C:/other"), true));
        Path jdk = Path.of(System.getProperty("java.io.tmpdir"));
        assertEqual(jdk, Helper.temporaryDirectory(Map.of("TMPDIR", ""), false));
        assertEqual(jdk, Helper.temporaryDirectory(Map.of("TMPDIR", "/ignored"), true));
    }

    @Test
    void jdkToolsAreTheJavaHomeExecutables() {
        Path bin = Path.of("/opt/jdk").resolve("bin");
        assertEqual(bin.resolve("javac.exe").toString(), Toolchain.jdkTool("/opt/jdk", "javac", ".exe"));
        assertEqual(bin.resolve("java").toString(), Toolchain.jdkTool("/opt/jdk", "java", ""));
        assertEqual("java", Toolchain.jdkTool(null, "java", ".exe"));
    }

    @Test
    void aToolIsMissingWhenItsSystemErrorIsOneRustCallsNotFoundOrPermissionDenied() {
        assertTrue(ToolErrors.missing(notStarted("error=2, No such file or directory"), false), "ENOENT");
        assertTrue(ToolErrors.missing(notStarted("Exec failed, error: 13 (Permission denied)"), false), "EACCES");
        assertTrue(ToolErrors.missing(notStarted("error=1, Operation not permitted"), false), "EPERM");
        assertTrue(!ToolErrors.missing(notStarted("error=8, Exec format error"), false), "ENOEXEC");
        assertTrue(ToolErrors.missing(notStarted("CreateProcess error=2, The system cannot find the file specified"), true), "2");
        assertTrue(ToolErrors.missing(notStarted("CreateProcess error=3, The system cannot find the path specified"), true), "3");
        assertTrue(ToolErrors.missing(notStarted("CreateProcess error=5, Access is denied"), true), "5");
        // Windows' 13 is invalid data, not permission denied.
        assertTrue(!ToolErrors.missing(notStarted("CreateProcess error=13, The data is invalid"), true), "13");
        assertTrue(!ToolErrors.missing(notStarted("CreateProcess error=193, %1 is not a valid Win32 application"), true), "193");
    }

    private static ToolNotStartedException notStarted(String reason) {
        return new ToolNotStartedException("javac", new IOException("Cannot run program \"javac\": " + reason));
    }

    @Test
    void argumentFilesQuoteEveryArgument() {
        assertEqual("\"-cp\"\n\"C:\\\\a b\\\\\\\"x\\\".jar\"\n", Toolchain.argumentFile(List.of("-cp", "C:\\a b\\\"x\".jar")));
    }

    @Test
    void gradleReportsTheClasspathAndTheUsersJdkCompilesAndRunsTheHelper() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = recorded("{\"build\":\"gradle\",\"mainClass\":\"com.example.App\",\"profiles\":[\"demo\"],"
                + "\"properties\":{\"app.mode\":\"x\"}}", "build.gradle", "gradlew");
        List<List<String>> calls = calls(root);
        assertEqual(3, calls.size());
        assertEqual("gradlew", calls.get(0).get(0));
        for (String flag : List.of("--init-script", "--no-daemon", "projectionsClasspath", "-Pprojections.project=" + root)) {
            assertTrue(calls.get(0).contains(flag), calls.get(0).toString());
        }
        assertEqual("javac", calls.get(1).get(0));
        assertTrue(calls.get(1).get(1).startsWith("@"), calls.get(1).toString());
        for (String flag : List.of("--release", "17", "-proc:none", "-nowarn", "-XDsuppressNotes")) {
            assertTrue(calls.get(1).contains(flag), calls.get(1).toString());
        }
        assertEqual((long) Helper.SOURCES.size(), calls.get(1).stream().filter(argument -> argument.endsWith(".java")).count());
        List<String> java = calls.get(2);
        assertEqual("java", java.get(0));
        int main = java.indexOf("projections.spring.Extractor");
        assertEqual(List.of("-Dfile.encoding=UTF-8", "-Djava.awt.headless=true", "-cp"), java.subList(2, main - 1));
        assertEqual(List.of("--classes", "/build/classes", "--main-class", "com.example.App", "--properties"),
                java.subList(main + 1, main + 6));
        assertEqual("--without-services", java.get(main + 7));
        LiveRuns.remove(root);
    }

    @Test
    void mavenCompilesAndReportsRuntimeDependencies() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = recorded("{\"build\":\"maven\"}", "pom.xml", "mvnw");
        List<List<String>> calls = calls(root);
        assertEqual("mvnw", calls.get(0).get(0));
        for (String flag : List.of("process-classes", "-DincludeScope=runtime", "dependency:build-classpath")) {
            assertTrue(calls.get(0).contains(flag), calls.get(0).toString());
        }
        assertEqual(List.of("javac", "java"), List.of(calls.get(1).get(0), calls.get(2).get(0)));
        // The project's own classes come first.
        List<String> java = calls.get(2);
        String classes = root.resolve("target").resolve("classes").toString();
        assertTrue(java.get(java.indexOf("-cp") + 1).contains(":" + classes + ":/deps/spring-core.jar"), java.toString());
        LiveRuns.remove(root);
    }

    @Test
    void theApplicationStartsWithoutItsServicesUnlessTheDefinitionsPropertiesSayOtherwise() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = recorded("{\"build\":\"maven\",\"profiles\":[\"demo\"]}", "pom.xml", "mvnw");
        Map<String, String> started = properties(root);
        SpringDiOptions.WITHOUT_SERVICES.forEach((name, value) -> assertEqual(value, started.get(name)));
        assertEqual("demo", started.get("spring.profiles.active"));
        LiveRuns.remove(root);
        root = recorded("{\"build\":\"maven\",\"properties\":{\"spring.docker.compose.enabled\":\"true\",\"app.mode\":\"x\"}}",
                "pom.xml", "mvnw");
        Map<String, String> overridden = properties(root);
        assertEqual("true", overridden.get("spring.docker.compose.enabled"));
        assertEqual("false", overridden.get("spring.kafka.listener.auto-startup"));
        assertEqual("x", overridden.get("app.mode"));
        LiveRuns.remove(root);
    }

    @Test
    void theGradleInitScriptIsTheRustBuiltInsUntilItIsRemoved() throws IOException {
        Path toolchain = HelperTest.repository().resolve("packages/extractors/spring-beans/src/toolchain.rs");
        if (!Files.isRegularFile(toolchain)) {
            return;
        }
        String rust = Files.readString(toolchain, StandardCharsets.UTF_8);
        int start = rust.indexOf("r#\"") + "r#\"".length();
        String script = rust.substring(start, rust.indexOf("\"#;", start));
        assertEqual(script.replace("PROJECTIONS_QUIET_JAVAC", "['-nowarn', '-XDsuppressNotes']"), Toolchain.gradleInit());
    }

    /** A revision with {@code build} whose wrapper is {@code wrapper}, run with {@code inputs} and a recording JDK. */
    private static Path recorded(String inputs, String build, String wrapper) throws Exception {
        Path root = LiveRuns.directory("spring-recorded");
        JsonObject files = new JsonObject();
        files.put(build, new JsonObject().with("content", ""));
        files.put(wrapper, script(BUILD));
        files.put("jdk/bin/javac", script(JDK));
        files.put("jdk/bin/java", script(JDK));
        LiveRuns.write(files, root);
        String written = LiveRuns.run(Json.parse(inputs), root, root.resolve("bin"), root.resolve("jdk"));
        assertTrue(written.contains("\"mainClass\":\"com.example.App\""), written);
        return root;
    }

    private static JsonObject script(String content) {
        return new JsonObject().with("content", content).with("executable", JsonBoolean.TRUE);
    }

    /** Each recorded call: the tool's name, then its arguments. */
    private static List<List<String>> calls(Path root) throws IOException {
        List<List<String>> calls = new ArrayList<>();
        for (String line : Files.readAllLines(root.resolve("calls.log"))) {
            if (List.of("gradlew", "mvnw", "javac", "java").contains(line)) {
                calls.add(new ArrayList<>());
            }
            calls.get(calls.size() - 1).add(line);
        }
        return calls;
    }

    /** The properties the helper was started with. */
    private static Map<String, String> properties(Path root) throws IOException {
        Map<String, String> properties = new TreeMap<>();
        for (String line : Files.readAllLines(root.resolve("properties.log"))) {
            int equals = line.indexOf('=');
            properties.put(line.substring(0, equals), line.substring(equals + 1));
        }
        return properties;
    }
}
