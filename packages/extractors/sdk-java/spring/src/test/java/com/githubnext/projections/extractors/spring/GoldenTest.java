package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.CanonicalJson;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

/**
 * The library writes what the Rust {@code spring-di} wrote, byte for byte, for each case in {@code fixtures/cases.json}:
 * its extraction, or its failure report. Each golden in {@code fixtures/goldens} is the Rust extractor's stdout for the
 * case, which writes objects' members in order of name; the library's stdout is compared in that order, as the
 * canonical JSON the Engine hashes (RFC 8785), which the golden already is.
 */
public final class GoldenTest {
    /**
     * The one accepted difference in a failure's words, by case: where the Rust SDK's summary of an error no extractor
     * authored is "The extractor failed", the Java SDK's names the exception's type. The runner never sends spring-di an
     * untrusted request (it requires trust), so no user sees either.
     */
    private static final Map<String, String> JAVA_SUMMARY =
            Map.of("untrusted", "The extractor failed with java.lang.IllegalStateException");

    /**
     * The one accepted difference in an extraction, by case: a snapshot that lists its items out of order. The Rust SDK
     * writes them as the snapshot lists them, the Java SDK's finish in order of ID; the Engine sorts them as it reads
     * either (sort_items), so the saved extraction is the same.
     */
    private static final List<String> SORTED_BY_THE_JAVA_SDK = List.of("snapshot");

    @Test
    void everyCaseWritesWhatTheRustBuiltInWrote() {
        String refused = Fixtures.readsRefused();
        List<String> differing = new ArrayList<>();
        List<String> refusedCases = new ArrayList<>();
        int compared = 0;
        for (JsonValue value : (JsonArray) Fixtures.json("cases.json")) {
            JsonObject testCase = (JsonObject) value;
            String name = testCase.string("name");
            String golden = Fixtures.text("goldens/" + name + ".json").strip();
            assertEqual(golden, CanonicalJson.write(Json.parse(golden)));
            String expected = expected(name, (JsonObject) Json.parse(golden));
            String written = Fixtures.run(extractor(testCase), request(testCase));
            if (refused != null && READ_A_SNAPSHOT.contains(name)) {
                // Where the SDK refuses to read the revision, a case that reads a snapshot fails with that refusal instead.
                JsonObject first = ((JsonObject) Json.parse(written)).object("failure").object("first");
                assertTrue(first != null && first.string("message").contains(refused), name + ": " + written);
                refusedCases.add(name);
            } else if (!expected.equals(CanonicalJson.write(Json.parse(written)))) {
                differing.add(name + ": " + written);
            }
            compared++;
        }
        if (!refusedCases.isEmpty()) {
            System.out.println("GoldenTest: " + String.join(", ", refusedCases) + " fail with the SDK's refusal, not their goldens: " + refused);
        }
        assertTrue(differing.isEmpty(), "differ from their goldens:\n" + String.join("\n", differing));
        assertTrue(compared == ((JsonArray) Fixtures.json("cases.json")).size(), "every case is compared");
        assertTrue(refused == null || refusedCases.size() == READ_A_SNAPSHOT.size(), "every case that reads a snapshot is one: " + refusedCases);
    }

    /**
     * What the library must write for the case {@code name} whose Rust golden is {@code golden}: the golden, with the
     * accepted difference applied to it for the cases {@link #JAVA_SUMMARY} and {@link #SORTED_BY_THE_JAVA_SDK} name,
     * after checking the golden says what that difference replaces.
     */
    private static String expected(String name, JsonObject golden) {
        String summary = JAVA_SUMMARY.get(name);
        if (summary != null) {
            assertEqual("The extractor failed", golden.object("failure").string("summary"));
            golden.object("failure").put("summary", JsonString.of(summary));
        } else if (SORTED_BY_THE_JAVA_SDK.contains(name)) {
            JsonObject sorted = inOrderOfId(golden.deepCopy());
            assertTrue(!CanonicalJson.write(sorted).equals(CanonicalJson.write(golden)), name + "'s golden lists its items out of order");
            golden = sorted;
        }
        return CanonicalJson.write(golden);
    }

    /**
     * The cases that read a snapshot file from the revision. The other snapshot cases name a blank, absent or ill-typed
     * snapshot and fail before reading anything, so they keep their goldens wherever the SDK refuses to read.
     */
    private static final List<String> READ_A_SNAPSHOT =
            List.of("snapshot", "snapshot-untrusted", "snapshot-envelope", "snapshot-item", "snapshot-data");

    @Test
    void aSnapshotThatIsNotJsonFailsNamingIt() {
        JsonObject testCase = (JsonObject) Json.parse("{\"inputs\":{\"snapshot\":\"broken.snapshot\"}}");
        JsonObject failure = ((JsonObject) Json.parse(Fixtures.run(extractor(testCase), request(testCase)))).object("failure");
        String refused = Fixtures.readsRefused();
        if (refused != null) {
            assertTrue(failure.object("first").string("message").contains(refused), failure.toString());
            System.out.println("GoldenTest: a snapshot that isn't JSON fails with the SDK's refusal, not for its JSON: " + refused);
            return;
        }
        assertEqual(
                "The bean snapshot can't be read: fix the file inputs.snapshot names, or export it again",
                failure.string("summary"));
        assertEqual("broken.snapshot", failure.object("first").string("path"));
        assertTrue(
                failure.object("first").string("message").startsWith("Cannot read JSON input broken.snapshot: "),
                failure.toString());
    }

    /** {@code extraction} with its entities and relationships in order of ID, by UTF-16 code unit. */
    private static JsonObject inOrderOfId(JsonObject extraction) {
        for (String items : List.of("entities", "relationships")) {
            extraction.array(items).sort(Comparator.comparing(item -> ((JsonObject) item).string("id")));
        }
        return extraction;
    }

    private static Extractor.Extract extractor(JsonObject testCase) {
        String model = testCase.string("model");
        return request -> SpringDi.extract(request, SpringDi::defaults, Fixtures.source(model == null ? "empty.json" : model));
    }

    private static String request(JsonObject testCase) {
        return Fixtures.request(testCase.get("inputs"), !JsonBoolean.FALSE.equals(testCase.get("trusted")));
    }
}
