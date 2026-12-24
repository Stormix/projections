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
    void theMetadataStageRejectsThePropertiesTheInputRejects() {
        for (String[] property : new String[][] {{"", "x"}, {"a=b", "x"}, {"a", "two\nlines"}}) {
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

    private static void assertDoesNotThrow(com.githubnext.projections.extractor.TestRunner.Throwing run) {
        try {
            run.run();
        } catch (Exception thrown) {
            throw new AssertionError("expected nothing thrown, got " + thrown, thrown);
        }
    }
}
