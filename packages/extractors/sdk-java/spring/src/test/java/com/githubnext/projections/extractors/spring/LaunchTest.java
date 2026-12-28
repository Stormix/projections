package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;
import javax.tools.ToolProvider;

/**
 * The shared launch serves a second Spring extractor ({@link LaunchCheckExtractor}), whose helper isn't a bean model:
 * through {@link SpringLaunch#run}, the revision's build reports the classpath, and this JDK's {@code javac} and
 * {@code java} compile and run the launch's sources and the extractor's own helper, which starts the application and
 * writes its own result. Spring is a set of stand-ins ({@code fixtures/launch/spring}) with only the types the launch
 * touches, run as Spring Boot runs; the build is a POSIX shell script, so on Windows the test runs nothing.
 */
public final class LaunchTest {
    @Test
    void aSecondExtractorStartsTheApplicationAsSpringDiDoesAndGetsItsOwnResult() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = LiveRuns.directory("spring-launch");
        Map<String, String> read = started(revision(root), "abandon", "");
        // No profile is requested, so the one main names is active.
        assertEqual(expected(Map.of(
                        "profiles", "us",
                        "web", "none",
                        "factory", "launch",
                        "arguments", "abandon",
                        "stand-in.server", "started",
                        "app.caught", "AbandonedRunException")),
                read);
        LiveRuns.remove(root);
    }

    @Test
    void aSecondExtractorKeepsTheWebTypeAndHoldsTheRunAsSpringRoutesNeeds() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = LiveRuns.directory("spring-launch-held");
        Map<String, String> read = started(revision(root), "hold", ",\"profiles\":[\"eu\"]");
        // A servlet application with Spring's own bean factory, read on main's thread before main sees anything; its
        // lifecycle processor started no server, and the callback ran once the context was loaded. The profile the
        // definition requests wins over the one main's own arguments name, as the configuration files are read.
        assertEqual(expected(Map.ofEntries(
                        Map.entry("profiles", "eu"),
                        Map.entry("web", "servlet"),
                        Map.entry("factory", "spring"),
                        Map.entry("arguments", "hold"),
                        Map.entry("stand-in.server", "null"),
                        Map.entry("app.caught", "null"),
                        Map.entry("check.loaded", "true"))),
                read);
        LiveRuns.remove(root);
    }

    @Test
    void aSecondExtractorsFailuresAreInItsOwnWords() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        Path root = LiveRuns.directory("spring-launch-failed");
        Path revision = revision(root);
        JsonObject report = (JsonObject) Json.parse(LiveRuns.run(
                LaunchCheckExtractor.class,
                Json.parse("{\"mode\":\"abandon\",\"mainClass\":\"com.example.NoSpring\"}"),
                revision,
                revision.resolve("bin"),
                Path.of(System.getProperty("java.home"))));
        JsonObject failure = report.object("failure");
        assertTrue(failure != null, report.toString());
        assertEqual(
                "spring-check couldn't start the application's context; its diagnosis, with what to do, is in the run's log",
                failure.string("summary"));
        assertEqual(
                "com.example.NoSpring.main returned without running a SpringApplication; set inputs.mainClass to the class whose main method runs the application",
                failure.object("first").string("message"));
        LiveRuns.remove(root);
    }

    /**
     * What the helper writes of the fixture application in any mode: found as the one {@code @SpringBootApplication}
     * class, read while its context is active, on a thread named {@code main}, with the properties the definition gives
     * first, its SQL scripts created but not run, and no runner called; with {@code differences} over that.
     */
    private static Map<String, String> expected(Map<String, String> differences) {
        Map<String, String> expected = new TreeMap<>(Map.of(
                "application", "com.example.App",
                "thread", "main",
                "active", "true",
                "greeting", "hello",
                "uninitialized", "scripts",
                "stand-in.migrated", "null",
                "app.ran", "null",
                "check.loaded", "null"));
        expected.putAll(differences);
        return expected;
    }

    /** What the helper wrote, run in {@code mode} over {@code revision}, with {@code inputs} (JSON members) as well. */
    private static Map<String, String> started(Path revision, String mode, String inputs) throws Exception {
        String written = LiveRuns.run(
                LaunchCheckExtractor.class,
                Json.parse("{\"mode\":" + Json.quote(mode) + ",\"properties\":{\"app.greeting\":\"hello\"}" + inputs + "}"),
                revision,
                revision.resolve("bin"),
                Path.of(System.getProperty("java.home")));
        JsonArray entities = ((JsonObject) Json.parse(written)).array("entities");
        assertTrue(entities != null && entities.size() == 1, written);
        Map<String, String> read = new TreeMap<>();
        ((JsonObject) entities.get(0)).object("data").forEach((name, value) -> read.put(name, ((JsonString) value).value()));
        return read;
    }

    /**
     * A revision under {@code root} whose Gradle build reports the stand-ins and the fixture application, compiled with
     * this JDK, as its runtime classpath.
     */
    private static Path revision(Path root) throws IOException {
        Path launch = Fixtures.directory().resolve("launch");
        Path spring = compiled(launch.resolve("spring"), root.resolve("spring"), List.of());
        Path app = compiled(launch.resolve("app"), root.resolve("app"), List.of(spring));
        Path revision = Files.createDirectories(root.resolve("revision"));
        String report = spring + File.pathSeparator + app + "\\n" + app + "\\n";
        JsonObject files = new JsonObject();
        files.put("build.gradle", new JsonObject().with("content", "plugins { id 'java' }\n"));
        files.put("gradlew", new JsonObject()
                .with("content", "#!/bin/sh\nfor argument in \"$@\"; do\n  case \"$argument\" in\n"
                        + "    -Pprojections.output=*) printf '" + report + "' > \"${argument#-Pprojections.output=}\" ;;\n"
                        + "  esac\ndone\nexit 0\n")
                .with("executable", JsonBoolean.TRUE));
        LiveRuns.write(files, revision);
        return revision;
    }

    /** The Java sources under {@code sources}, compiled for Java 17 against {@code classpath} into {@code output}. */
    private static Path compiled(Path sources, Path output, List<Path> classpath) throws IOException {
        List<String> arguments = new ArrayList<>(List.of("--release", "17", "-d", output.toString()));
        if (!classpath.isEmpty()) {
            arguments.add("-cp");
            arguments.add(String.join(File.pathSeparator, classpath.stream().map(Path::toString).toList()));
        }
        try (Stream<Path> files = Files.walk(sources)) {
            files.filter(file -> file.toString().endsWith(".java")).forEach(file -> arguments.add(file.toString()));
        }
        assertEqual(0, ToolProvider.getSystemJavaCompiler().run(null, null, null, arguments.toArray(String[]::new)));
        return output;
    }
}
