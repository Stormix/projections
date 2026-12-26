package com.githubnext.projections.extractors.jpa;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.CanonicalJson;
import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;

/**
 * The library writes what the Rust {@code jpa-schema} wrote, for each case in {@code jpa/fixtures/cases.json}: its
 * extraction, or its failure report. Each golden in {@code jpa/fixtures/goldens} is the Rust built-in's stdout for the
 * case; both are compared as the canonical JSON the Engine hashes (RFC 8785), with the two differences below applied to
 * the golden, each after checking the golden says what it replaces.
 */
public final class GoldenTest {
    /**
     * The one accepted difference in a failure's words, by case: an anchor outside the repository is an error no
     * extractor authored, which the Rust SDK summarizes as "The extractor failed" and the Java SDK by the stage it
     * failed
     * in and the exception's type.
     */
    private static final Map<String, String> JAVA_SUMMARY =
            Map.of("shop-outside", "The stage `jpa-schema/files` failed with java.lang.IllegalArgumentException");

    @Test
    void everyCaseWritesWhatTheRustBuiltInWrote() {
        String refused = Fixtures.readsRefused();
        List<String> differing = new ArrayList<>();
        List<String> refusedCases = new ArrayList<>();
        JsonArray cases = (JsonArray) Fixtures.json("cases.json");
        int compared = 0;
        for (JsonValue value : cases) {
            JsonObject testCase = (JsonObject) value;
            String name = testCase.string("name");
            String golden = Fixtures.text("goldens/" + name + ".json").strip();
            assertEqual(golden, CanonicalJson.write(Json.parse(golden)));
            String expected = expected(name, (JsonObject) Json.parse(golden));
            String written = Fixtures.run(Fixtures.request(testCase.string("revision"), testCase.get("inputs")));
            boolean same = expected.equals(CanonicalJson.write(Json.parse(written)));
            if (!same && refused != null) {
                // Where the SDK refuses to read the revision, a case that reads it fails with that refusal instead.
                JsonObject failure = ((JsonObject) Json.parse(written)).object("failure");
                JsonObject first = failure == null ? null : failure.object("first");
                assertTrue(first != null && first.string("message").contains(refused), name + ": " + written);
                refusedCases.add(name);
            } else if (!same) {
                differing.add(name + ": " + written);
            }
            compared++;
        }
        if (!refusedCases.isEmpty()) {
            System.out.println("GoldenTest: " + refusedCases.size() + " cases fail with the SDK's refusal, not their goldens: "
                    + refused);
        }
        String differences = String.join("\n", differing);
        assertTrue(differing.isEmpty(), differing.size() + " differ from their goldens:\n" + differences);
        assertEqual(cases.size(), compared);
    }

    /**
     * What the library must write for the case {@code name} whose Rust golden is {@code golden}, as canonical JSON: the
     * golden with its items in order of ID, and the summary {@link #JAVA_SUMMARY} gives the case.
     *
     * <p>Item order is accepted in every case: the Rust built-in writes items in the order it maps them, and the Java
     * SDK's {@code finish} in order of ID (UTF-16 code units); the Engine sorts them the same way as it reads either
     * extraction ({@code sort_items}), so the saved extraction is the same.
     */
    private static String expected(String name, JsonObject golden) {
        String summary = JAVA_SUMMARY.get(name);
        if (summary != null) {
            assertEqual("The extractor failed", golden.object("failure").string("summary"));
            golden.object("failure").put("summary", JsonString.of(summary));
        }
        for (String items : List.of("entities", "relationships")) {
            JsonArray listed = golden.array(items);
            if (listed != null) {
                listed.sort(Comparator.comparing(item -> ((JsonObject) item).string("id")));
            }
        }
        return CanonicalJson.write(golden);
    }

    @Test
    void aSnapshotThatIsNotJsonFailsNamingIt() {
        JsonObject failure = failure("{\"snapshot\":\"broken.json\"}");
        assertEqual("broken.json", failure.object("first").string("path"));
        if (refused(failure)) {
            return;
        }
        assertTrue(
                failure.object("first").string("message").startsWith("Cannot read JSON input broken.json: "),
                failure.toString());
    }

    @Test
    void aSnapshotThatIsNotUtf8FailsNamingIt() {
        JsonObject failure = failure("{\"snapshot\":\"latin1.json\"}");
        assertEqual("latin1.json", failure.object("first").string("path"));
        if (refused(failure)) {
            return;
        }
        assertTrue(
                failure.object("first").string("message").startsWith("Cannot read UTF-8 extractor input latin1.json"),
                failure.toString());
    }

    /**
     * Whether the SDK refuses to read the revision on this platform, in which case {@code failure} must be that refusal,
     * not the snapshot's own failure.
     */
    private static boolean refused(JsonObject failure) {
        String refused = Fixtures.readsRefused();
        if (refused != null) {
            assertTrue(failure.object("first").string("message").contains(refused), failure.toString());
            System.out.println("GoldenTest: an unreadable snapshot fails with the SDK's refusal, not for its contents: " + refused);
        }
        return refused != null;
    }

    /**
     * The failure the built-in reports for {@code inputs} on the {@code snapshots} revision, a snapshot it can't read.
     */
    private static JsonObject failure(String inputs) {
        JsonObject written = (JsonObject) Json.parse(Fixtures.run(Fixtures.request("snapshots", Json.parse(inputs))));
        JsonObject failure = written.object("failure");
        assertEqual(
                "The schema snapshot can't be read: fix the file inputs.snapshot names, or export it again",
                failure.string("summary"));
        return failure;
    }
}
