package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.CanonicalJson;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The live path writes what the Rust {@code spring-di} wrote, byte for byte, for each case in
 * {@code fixtures/live.json}: a revision whose build, {@code javac} and {@code java} are POSIX shell scripts that answer
 * as the real tools do (a build that fails or reports a classpath, a helper that fails, diagnoses or writes a bean
 * model), run as the extractor process with them on its PATH or in its {@code JAVA_HOME}. The revision's directory is
 * {@code <root>} in each golden ({@code fixtures/goldens/live}), which is already the canonical JSON the Engine hashes
 * (RFC 8785); the library's stdout is compared as that. Two differences are accepted, each applied explicitly to its
 * cases after checking the golden says what it replaces ({@link #JAVA_SUMMARY}, {@link #SUMMARY_ONLY}). The fake tools
 * are POSIX shell scripts, so on Windows the test runs no case.
 */
public final class LiveTest {
    /**
     * The accepted difference in a failure's words, by case: where the Rust SDK's summary of an error no extractor
     * authored is "The extractor failed", the Java SDK's names the exception's type. Each is a failure spring-di's own
     * code doesn't word in either built-in (a build that wrote no classpath report, a helper whose output isn't JSON or
     * isn't this library's bean model), and its report has no first error in either.
     */
    private static final Map<String, String> JAVA_SUMMARY = Map.of(
            "gradle-unreported", "The extractor failed with java.lang.IllegalStateException",
            "maven-unreported", "The extractor failed with java.lang.IllegalStateException",
            "helper-not-json", "The extractor failed with java.lang.IllegalStateException",
            "helper-model-mismatch", "The extractor failed with java.lang.IllegalStateException");

    /** What the Rust SDK's summary of such an error is, which {@link #JAVA_SUMMARY} replaces. */
    private static final String RUST_SUMMARY = "The extractor failed";

    /**
     * The accepted difference in a failure's first error, by case: a case that compiles the helper with the real
     * {@code javac}, whose errors name where each built-in keeps the helper's sources (the Rust crate's directory, the
     * Java library's scratch copy), so its golden keeps the summary alone (the generator in {@code fixtures/README.md}
     * drops the rest) and the library's report is compared without its first error, which must be the same failure's:
     * {@link #COMPILE_FAILED}.
     */
    private static final List<String> SUMMARY_ONLY = List.of("javac-real");

    /** How the first error of a {@link #SUMMARY_ONLY} case begins, in both built-ins. */
    private static final String COMPILE_FAILED =
            "Cannot compile the Spring helper against the application's runtime classpath: Extractor tool javac failed: javac exited with exit code 1: ";

    @Test
    void everyCaseWritesWhatTheRustBuiltInWrote() throws Exception {
        if (ToolErrors.WINDOWS) {
            return;
        }
        JsonArray cases = (JsonArray) Fixtures.json("live.json");
        Path scratch = LiveRuns.directory("spring-live");
        Path jdk = Path.of(System.getProperty("java.home"), "bin");
        List<String> differing = new ArrayList<>();
        int compared = 0;
        for (JsonValue value : cases) {
            JsonObject testCase = (JsonObject) value;
            String name = testCase.string("name");
            checkMarked(name, testCase.string("compare"));
            String golden = Fixtures.text("goldens/live/" + name + ".json").strip();
            assertEqual(golden, CanonicalJson.write(Json.parse(golden)));
            String expected = expected(name, (JsonObject) Json.parse(golden));
            Path root = Files.createDirectories(scratch.resolve(name));
            LiveRuns.write(testCase.object("files"), root);
            Path path = "jdk".equals(testCase.string("path")) ? jdk : root.resolve("bin");
            Path javaHome = testCase.string("javaHome") == null ? null : root.resolve(testCase.string("javaHome"));
            String written = LiveRuns.run(testCase.get("inputs"), root, path, javaHome).replace(root.toString(), "<root>");
            if (!expected.equals(CanonicalJson.write(written(name, (JsonObject) Json.parse(written))))) {
                differing.add(name + ": " + written);
            }
            compared++;
        }
        assertTrue(differing.isEmpty(), "differ from their goldens:\n" + String.join("\n", differing));
        assertTrue(compared == cases.size(), "every case is compared");
        LiveRuns.remove(scratch);
    }

    /**
     * That live.json marks the case {@code name} ({@code compare}) as this test treats it: {@code sdk-words} for a
     * {@link #JAVA_SUMMARY} case, {@code summary} for a {@link #SUMMARY_ONLY} one (the generator reads that mark), and
     * nothing for any other.
     */
    private static void checkMarked(String name, String compare) {
        String treated = null;
        if (JAVA_SUMMARY.containsKey(name)) {
            treated = "sdk-words";
        } else if (SUMMARY_ONLY.contains(name)) {
            treated = "summary";
        }
        assertEqual(treated, compare);
    }

    /**
     * What the library must write for the case {@code name} whose Rust golden is {@code golden}: the golden, with the
     * accepted difference applied to it for a {@link #JAVA_SUMMARY} case, after checking the golden says what that
     * difference replaces; a {@link #SUMMARY_ONLY} case's golden, after checking it holds the summary alone.
     */
    private static String expected(String name, JsonObject golden) {
        String summary = JAVA_SUMMARY.get(name);
        if (summary != null) {
            assertEqual(RUST_SUMMARY, golden.object("failure").string("summary"));
            assertEqual(null, golden.object("failure").get("first"));
            golden.object("failure").put("summary", JsonString.of(summary));
        } else if (SUMMARY_ONLY.contains(name)) {
            assertEqual(List.of("summary"), List.copyOf(golden.object("failure").keySet()));
        }
        return CanonicalJson.write(golden);
    }

    /**
     * What the library wrote for the case {@code name}, as its golden keeps it: a {@link #SUMMARY_ONLY} case's report
     * without its first error, after checking that error is the same failure's.
     */
    private static JsonObject written(String name, JsonObject report) {
        if (SUMMARY_ONLY.contains(name)) {
            JsonObject first = report.object("failure").object("first");
            assertTrue(first != null && first.string("message").startsWith(COMPILE_FAILED), name + ": " + report);
            report.object("failure").remove("first");
        }
        return report;
    }
}
