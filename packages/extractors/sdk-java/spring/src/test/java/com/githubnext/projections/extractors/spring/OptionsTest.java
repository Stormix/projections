package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.StageFailedException;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The options and the stages' factories work as the inputs do: they reject what the definition's inputs reject, running
 * the application after the trust it requires, before they read anything; and a pipeline made by hand from the options
 * the definition gives draws the bean model as the built-in does.
 */
public final class OptionsTest {
    private static SpringDiOptions read(String inputs) {
        return SpringDiOptions.read((JsonObject) Json.parse(inputs));
    }

    /** The failure the inputs {@code inputs} are read with, as its message says it. */
    private static String inputError(String inputs) {
        return assertThrows(ExtractorFailedException.class, () -> read(inputs)).getMessage();
    }

    private static Pipeline<Container> byHand(Include include, Map<String, String> properties) {
        return new Pipeline<>(
                SpringDi.select(include), SpringDi.registrations(), SpringDi.dependencies(), SpringDi.metadata(include, properties));
    }

    @Test
    void aDefinitionWithoutInputsKeepsTheApplicationsBeansOfTheProjectAtTheRoot() {
        SpringDiOptions options = read("{}");
        assertEqual(SpringDiOptions.defaults(), options);
        assertEqual(".", options.project());
        assertEqual(Include.APPLICATION, options.include());
        assertEqual(null, options.build());
        assertEqual(SpringDiOptions.WITHOUT_SERVICES, options.effectiveProperties());
    }

    @Test
    void aSnapshotIsReadAloneAndOtherInputsAreNot() {
        SpringDiOptions options = read("{\"snapshot\":\"beans.json\",\"include\":\"some\",\"project\":3}");
        assertEqual("beans.json", options.snapshot());
        assertEqual(SpringDiOptions.defaults().include(), options.include());
    }

    @Test
    void theInputsAreReadAsTheDefinitionWritesThem() {
        SpringDiOptions options = read("{\"project\":\"app\",\"build\":\"maven\",\"include\":\"all\",\"mainClass\":\"com.example.App\","
                + "\"properties\":{\"spring.docker.compose.enabled\":\"true\",\"app.mode\":\"x\"},\"profiles\":[\"prod\",\"eu\"]}");
        assertEqual(BuildTool.MAVEN, options.build());
        assertEqual(Include.ALL, options.include());
        assertEqual("com.example.App", options.mainClass());
        assertEqual(List.of("prod", "eu"), options.profiles());
        Map<String, String> effective = options.effectiveProperties();
        assertEqual("true", effective.get("spring.docker.compose.enabled"));
        assertEqual("false", effective.get("spring.kafka.listener.auto-startup"));
        assertEqual("x", effective.get("app.mode"));
        assertEqual("prod,eu", effective.get("spring.profiles.active"));
        assertEqual(List.of("spring.docker.compose.enabled=true"), SpringDiOptions.overridden(effective));
    }

    @Test
    void anInvalidInputFailsSayingWhichAndHow() {
        assertEqual(
                "inputs.build isn't a build spring-di runs: set it to gradle or maven. First: inputs.build must be gradle or maven, not ant",
                inputError("{\"build\":\"ant\"}"));
        assertEqual(
                "inputs.profiles isn't a list of profiles: set it to the names of the Spring profiles to activate. First: inputs.profiles must be an array",
                inputError("{\"profiles\":\"demo\"}"));
        // The properties are read in order of name, by code point, so the first error is the same whatever their order.
        assertTrue(inputError("{\"properties\":{\"\uff5a\":1,\"\ud835\udc9c\":\"x\\ny\"}}").endsWith("inputs.properties.\uff5a must be a string"), "by code point");
    }

    @Test
    void aPropertyCannotAddAnotherToTheFileTheHelperReads() throws IOException {
        // The helper reads its properties with Files.readAllLines, which ends a line at \n, \r or \r\n.
        String injected = "x\rspring.jpa.properties.jakarta.persistence.schema-generation.database.action=create";
        for (String[] property : new String[][] {{"zzz", injected}, {"a\rb", "x"}, {"a", "x\r\ny"}, {"a", "x\ny"}}) {
            String message = inputError("{\"properties\":{" + Json.quote(property[0]) + ":" + Json.quote(property[1]) + "}}");
            assertTrue(message.contains("single-line values"), message);
        }
        // What it accepts reads back as it was written, other separators and an `=` in a value included.
        Map<String, String> accepted = new LinkedHashMap<>(SpringDiOptions.WITHOUT_SERVICES);
        accepted.put("app.mode", "a=b\tc\u2028d\u0085e\u000bf\u000cg");
        SpringDiOptions.checkProperties(accepted, null);
        Path file = Files.createTempFile("projections-spring-properties", ".txt");
        try {
            Files.writeString(file, Helper.lines(accepted), StandardCharsets.UTF_8);
            Map<String, String> read = new LinkedHashMap<>();
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                int separator = line.indexOf('=');
                read.put(line.substring(0, separator), line.substring(separator + 1));
            }
            assertEqual(accepted, read);
        } finally {
            Files.delete(file);
        }
    }

    @Test
    void theMetadataStageRejectsThePropertiesTheInputRejects() {
        for (String[] property : new String[][] {{"", "x"}, {"a=b", "x"}, {"a", "two\nlines"}, {"a", "two\rlines"}}) {
            String input = inputError("{\"properties\":{" + Json.quote(property[0]) + ":" + Json.quote(property[1]) + "}}");
            Pipeline<Container> pipeline = byHand(Include.APPLICATION, Map.of(property[0], property[1]));
            StageFailedException failed = assertThrows(
                    StageFailedException.class, () -> SpringDi.compose(Fixtures.model("branches.json"), pipeline));
            assertEqual(input, failed.getCause().getMessage());
        }
    }

    @Test
    void aPipelineMadeByHandDrawsTheModelAsTheDefinitionDoes() {
        for (String inputs : List.of(
                "{}",
                "{\"include\":\"all\"}",
                "{\"properties\":{\"spring.datasource.url\":\"jdbc:h2:mem:x\"},\"profiles\":[\"prod\",\"eu\"]}")) {
            SpringDiOptions given = read(inputs);
            Extraction declared = SpringDi.compose(Fixtures.model("gradle.json"), SpringDi.defaults(given));
            Extraction made = SpringDi.compose(
                    Fixtures.model("gradle.json"), byHand(given.include(), given.effectiveProperties()));
            assertEqual(declared, made);
        }
    }

    @Test
    void runningTheApplicationRequiresTrustBeforeItsInputsAreRead() {
        BeanModelSource never = (request, options) -> {
            throw new AssertionError("the source was read");
        };
        Request untrusted = Request.read(Fixtures.request(Json.parse("{\"project\":3}"), false));
        IllegalStateException refused = assertThrows(
                IllegalStateException.class, () -> SpringDi.extract(untrusted, SpringDi::defaults, never));
        assertTrue(refused.getMessage().contains("--trust"), refused.getMessage());
        // A snapshot runs nothing, so it needs no trust.
        Request snapshot = Request.read(Fixtures.request(Json.parse("{\"snapshot\":\"missing.json\"}"), false));
        assertDoesNotThrow(() -> SpringDi.extract(snapshot, SpringDi::defaults, never));
    }

    @Test
    void theProjectIsFoundHoweverItsPathIsSpelled() {
        // The built-in finds the project on disk before it runs the program, which must find it too: else it extracts
        // nothing.
        Request request = Request.read(Fixtures.request(Json.parse("{}"), true));
        Application app = Application.read(request, read("{\"project\":\"app\"}"));
        assertTrue(app != null, "app");
        for (String spelled : List.of("app/.", "./app/", "app//", "./app/./", "app/../app")) {
            assertEqual(app, Application.read(request, read("{\"project\":" + Json.quote(spelled) + "}")));
        }
        assertEqual(null, Application.read(request, read("{\"project\":\"missing/.\"}")));
        // From a definition in a nested project, a project beside it, within the repository.
        Request nested = Request.read(Fixtures.request(Json.parse("{}"), true)
                .replace("\"mode\":\"materialized\",", "\"mode\":\"materialized\",\"project\":\"sub\","));
        assertEqual(app, Application.read(nested, read("{\"project\":\"../app\"}")));
        assertEqual(null, Application.read(nested, read("{\"project\":\"../missing\"}")));
        String outside = assertThrows(
                        ExtractorFailedException.class, () -> Application.read(nested, read("{\"project\":\"../../app\"}")))
                .getMessage();
        assertTrue(outside.startsWith("inputs.project isn't a directory in the repository"), outside);
    }

    @Test
    void readingTheApplicationRejectsWhatTheInputsRejectBeforeItLooksForTheProject() {
        Request request = Request.read(Fixtures.request(Json.parse("{}"), true));
        Map<SpringDiOptions, String> given = Map.of(
                new SpringDiOptions(null, "", null, Include.APPLICATION, null, Map.of(), null), "{\"project\":\"\"}",
                new SpringDiOptions(null, ".", null, Include.APPLICATION, " ", Map.of(), null), "{\"mainClass\":\" \"}",
                new SpringDiOptions(null, ".", null, Include.APPLICATION, null, Map.of("a=b", "x"), null),
                "{\"properties\":{\"a=b\":\"x\"}}",
                new SpringDiOptions(null, ".", null, Include.APPLICATION, null, Map.of(), List.of("")), "{\"profiles\":[\"\"]}");
        given.forEach((options, inputs) -> assertEqual(
                inputError(inputs),
                assertThrows(ExtractorFailedException.class, () -> Application.read(request, options)).getMessage()));
    }

    @Test
    void analysisRejectsAnApplicationItsInputsWouldRejectBeforeItRunsAnything() {
        Request trusted = Request.read(Fixtures.request(Json.parse("{}"), true));
        java.nio.file.Path here = Fixtures.directory().resolve("revision");
        assertEqual(
                inputError("{\"mainClass\":\"\"}"),
                assertThrows(ExtractorFailedException.class, () -> SpringDi.analyze(
                                trusted, new Application(here, BuildTool.GRADLE, "", Map.of())))
                        .getMessage());
        assertEqual(
                inputError("{\"properties\":{\"a\":\"two\\nlines\"}}"),
                assertThrows(ExtractorFailedException.class, () -> SpringDi.analyze(
                                trusted, new Application(here, BuildTool.GRADLE, null, Map.of("a", "two\nlines"))))
                        .getMessage());
        assertEqual(
                "inputs.project isn't a directory in the repository: set it to the Spring Boot application's project directory. First: inputs.project must be the application's project directory",
                assertThrows(ExtractorFailedException.class, () -> SpringDi.analyze(
                                trusted, new Application(here.resolve("missing"), BuildTool.GRADLE, null, Map.of())))
                        .getMessage());
        // Running the application requires trust before anything is checked.
        Request untrusted = Request.read(Fixtures.request(Json.parse("{}"), false));
        IllegalStateException refused = assertThrows(IllegalStateException.class, () -> SpringDi.analyze(
                untrusted, new Application(here, BuildTool.GRADLE, "", Map.of())));
        assertTrue(refused.getMessage().contains("--trust"), refused.getMessage());
    }

    @Test
    void anApplicationKeepsItsProjectAsAnAbsolutePath() {
        java.nio.file.Path relative = java.nio.file.Path.of("app");
        assertEqual(
                relative.toAbsolutePath().normalize(),
                new Application(relative, BuildTool.MAVEN, null, Map.of()).project());
    }

    private static void assertDoesNotThrow(com.githubnext.projections.extractor.TestRunner.Throwing run) {
        try {
            run.run();
        } catch (Exception thrown) {
            throw new AssertionError("expected nothing thrown, got " + thrown, thrown);
        }
    }
}
