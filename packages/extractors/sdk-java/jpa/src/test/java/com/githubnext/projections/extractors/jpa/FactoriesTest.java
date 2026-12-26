package com.githubnext.projections.extractors.jpa;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonValue;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * The factories and helpers work as their inputs do: they reject what the definition's inputs reject, read selections
 * and name tables as {@code inputs.sources} and {@code inputs.naming} do, and decide presence as a definition does.
 */
public final class FactoriesTest {
    private static final String OWNER = "package com.example;\n\nimport jakarta.persistence.*;\n\n@Entity\n"
            + "public class PetOwner {\n    @Id Long id;\n    String firstName;\n}\n";

    /** What the extractor writes for {@code inputs} on the revision at {@code root}, composed by {@code compose}. */
    private static String run(Path root, String inputs, Function<JpaSchemaOptions, Pipeline<JpaDatabase>> compose) {
        return Fixtures.run(request -> JpaSchema.extract(request, compose), Fixtures.request(root, Json.parse(inputs)));
    }

    private static JpaSchemaOptions options(String inputs) {
        return JpaSchemaOptions.read((JsonObject) Json.parse("{\"inputs\":" + inputs + "}"));
    }

    /** The composition of the factories, given by hand. */
    private static Pipeline<JpaDatabase> byHand(List<String> sources, List<String> exclude, Naming naming) {
        return new Pipeline<>(
                JpaSchema.files(sources, exclude), JpaSchema.schemaStage(naming), JpaSchema.entitiesStage());
    }

    private static List<String> list(String... items) {
        return Arrays.asList(items);
    }

    @Test
    void theFilesStageAndSelectRejectWhatTheInputsReject() {
        Path root = Fixtures.revision(Map.of("src/main/java/com/example/PetOwner.java", OWNER));
        try {
            Object[][] cases = {
                {list(), list(), "{\"sources\":[]}"},
                {list(""), list(), "{\"sources\":\"\"}"},
                {list("src", " "), list(), "{\"sources\":[\"src\",\" \"]}"},
                {null, list("**/billing/**", ""), "{\"exclude\":[\"**/billing/**\",\"\"]}"},
                {list(), list(""), "{\"sources\":[],\"exclude\":[\"\"]}"},
            };
            for (Object[] each : cases) {
                @SuppressWarnings("unchecked")
                List<String> sources = (List<String>) each[0];
                @SuppressWarnings("unchecked")
                List<String> exclude = (List<String>) each[1];
                String inputs = (String) each[2];
                ExtractorFailedException input = assertThrows(ExtractorFailedException.class, () -> options(inputs));
                String expected = input.summary() + " / " + input.first().message();
                String written = run(root, "{}", options -> byHand(sources, exclude, Naming.jpa()));
                JsonObject failure = ((JsonObject) Json.parse(written)).object("failure");
                assertEqual(expected, failure.string("summary") + " / " + failure.object("first").string("message"));
                Request request = Request.read(Fixtures.request(root, Json.parse("{}")));
                ExtractorFailedException helper = assertThrows(
                        ExtractorFailedException.class, () -> JpaSchema.select(request, List.of(), sources, exclude));
                assertEqual(expected, helper.summary() + " / " + helper.first().message());
            }
        } finally {
            Fixtures.delete(root);
        }
    }

    @Test
    void theFactoriesReadAndNameAsTheInputsDo() {
        Path root = Fixtures.revision(Map.of("src/main/java/com/example/PetOwner.java", OWNER));
        try {
            for (String inputs : List.of(
                    "{\"sources\":\"./src/main/java/\",\"naming\":\"spring-boot\"}",
                    "{\"sources\":[\"src/**/*.java\"],\"exclude\":[\"**/Other.java\"]}",
                    "{\"sources\":\"nope\"}",
                    "{\"naming\":\"spring-boot\"}",
                    "{}")) {
                String declared = run(root, inputs, JpaSchema::defaults);
                JpaSchemaOptions given = options(inputs);
                String composed = run(root, "{}", options -> byHand(given.sources(), given.exclude(), given.naming()));
                assertEqual(declared, composed);
            }
        } finally {
            Fixtures.delete(root);
        }
    }

    @Test
    void theFilesStagesSelectionDecidesPresenceAsInputsSourcesDoes() {
        Path root = Fixtures.revision(Map.of("src/Plain.java", "class Plain {}\n"));
        try {
            JpaSchemaOptions selected = new JpaSchemaOptions(null, List.of("src"), List.of(), Naming.jpa());
            String declared = run(root, "{\"sources\":[\"src\"]}", JpaSchema::defaults);
            assertEqual(declared, run(root, "{}", options -> JpaSchema.defaults(selected)));
            String discovered = run(root, "{}", JpaSchema::defaults);
            String refused = Fixtures.readsRefused();
            if (refused != null) {
                // Where the SDK refuses to read the revision, discovery fails reading the source instead.
                assertTrue(discovered.contains(refused), discovered);
                return;
            }
            JsonValue presence = ((JsonObject) Json.parse(discovered)).get("presence");
            assertEqual(Json.parse("\"absent\""), presence);
            JpaSchemaOptions discovering = JpaSchemaOptions.defaults();
            assertEqual(discovered, run(root, "{\"sources\":[\"src\"]}", options -> JpaSchema.defaults(discovering)));
        } finally {
            Fixtures.delete(root);
        }
    }

    @Test
    void aGlobMatchesWithoutBacktracking() {
        // A backtracking matcher takes combinatorial time to find that this exclude misses the source; Rust's regex
        // doesn't, and nor does this one.
        String name = "a".repeat(64) + ".java";
        Path root = Fixtures.revision(Map.of(name, "class Plain {}\n"));
        try {
            String excluded = run(root, "{\"exclude\":[\"" + "*a".repeat(16) + "b\"]}", JpaSchema::defaults);
            assertEqual(run(root, "{}", JpaSchema::defaults), excluded);
        } finally {
            Fixtures.delete(root);
        }
    }
}
