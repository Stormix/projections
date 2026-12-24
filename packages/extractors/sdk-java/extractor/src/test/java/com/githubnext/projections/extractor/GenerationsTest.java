package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.GenerationSnapshot;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Bases, their digests and the generation store, with the digests every SDK computes. */
final class GenerationsTest {
    private static final String TEXT = "sha256:982d9e3eb996f559e633f4d194def3761d909f5a3b647d1a851fead67c32c9d1";

    private static final String REQUEST = "{\"protocolVersion\":0,\"projection\":{\"id\":\"p\",\"definition\":{\"id\":\"p\"}},"
            + "\"repository\":{\"mode\":\"full\",\"revision\":{\"kind\":\"commit\",\"ref\":\"main\",\"commit\":\"0123\","
            + "\"dirty\":false}},\"capabilities\":{\"trusted\":false,\"network\":false}%s}";

    @Test
    void partsAreHashedExceptTheModel() {
        Basis basis = Basis.of(Map.of("source", "text", "model", "m1"));
        assertEqual(TEXT, basis.parts().get("source"));
        assertEqual("m1", basis.parts().get("model"));
        assertEqual("sha256:1db69fd72ae7dfb4a3dd35ddceacb3d47321fb707e54b265b94b41c909e18d40", basis.digest());
    }

    @Test
    void jsonPartsAreHashedAsCanonicalJsonInTheirOrder() {
        JsonObject prompt = new JsonObject()
                .with("template", "Summarize {x}")
                .with("examples", new JsonArray(List.of(JsonNumber.of(1), JsonNumber.of(2))));
        Basis basis = Basis.of(new JsonObject().with("source", "text").with("prompt", prompt));
        assertEqual("sha256:d45631b93d9221218ae9fe42021f25632cbbab2e0e1a73a005de413a0a7cad5a", basis.parts().get("prompt"));
        assertEqual(List.of("source", "prompt"), List.copyOf(basis.parts().keySet()));
        assertEqual("{\"source\":\"" + TEXT + "\",\"prompt\":\"" + basis.parts().get("prompt") + "\"}", basis.json().toJson());
    }

    @Test
    void verbatimNamesThePartsKeptAsWritten() {
        Basis basis = Basis.of(Map.of("pinned", "v3", "model", "m1"), List.of("pinned"));
        assertEqual("v3", basis.parts().get("pinned"));
        assertTrue(basis.parts().get("model").startsWith("sha256:"), "model is hashed when verbatim doesn't name it");
        // A lone surrogate is hashed as U+FFFD's UTF-8, as .NET and JavaScript encode it.
        assertEqual(Basis.of(Map.of("source", "\uFFFD")), Basis.of(Map.of("source", "\uDC00")));
    }

    @Test
    void aBasisHasOneToSixteenParts() {
        for (int count : new int[] {0, 17}) {
            Map<String, String> parts = new LinkedHashMap<>();
            for (int index = 0; index < count; index++) {
                parts.put("p" + index, Integer.toString(index));
            }
            IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> Basis.of(parts));
            assertEqual("A basis has 1 to 16 parts, not " + count, error.getMessage());
        }
    }

    @Test
    void anInvalidPartIsAnError() {
        assertEqual(
                "Basis part \"1st\": a letter, then up to 63 letters, digits, _ or -",
                assertThrows(IllegalArgumentException.class, () -> Basis.of(Map.of("1st", "x"))).getMessage());
        assertThrows(IllegalArgumentException.class, () -> Basis.of(Map.of("a".repeat(65), "x")));
        assertEqual(
                "Basis part model is kept verbatim, so it must be a nonempty string of at most 256 bytes",
                assertThrows(IllegalArgumentException.class, () -> Basis.of(new JsonObject().with("model", JsonNumber.of(3))))
                        .getMessage());
        assertEqual("é".repeat(128), Basis.of(Map.of("model", "é".repeat(128))).parts().get("model"));
        assertThrows(IllegalArgumentException.class, () -> Basis.of(Map.of("model", "é".repeat(129))));
        assertThrows(IllegalArgumentException.class, () -> Basis.of(Map.of("model", "")));
    }

    @Test
    void aStoredValueIsReusedForItsPathAndBasisAlone() throws Exception {
        Basis basis = Basis.of(Map.of("source", "text", "model", "m1"));
        Basis other = Basis.of(Map.of("source", "text", "model", "m2"));
        Generations store = read(
                "{\"path\": \"/data/summary\", \"basis\":",
                "",
                "[1]",
                "{\"path\":\"/data/summary\",\"basis\":\"" + basis.digest() + "\",\"value\":{\"text\":\"A summary\"}}",
                "{\"path\":\"/data/empty\",\"basis\":\"" + basis.digest() + "\",\"value\":null}\r");

        assertEqual(2, store.size());
        assertEqual(JsonString.of("A summary"), ((JsonObject) store.get("/data/summary", basis)).get("text"));
        assertEqual(null, store.get("/data/summary", other));
        assertEqual(null, store.get("/data/title", basis));
        assertEqual(Optional.of(JsonNull.NULL), store.find("/data/empty", basis));
        assertEqual(JsonString.of("new"), store.generate("/data/summary", other, () -> JsonString.of("new")));
        assertEqual(JsonNull.NULL, store.generate("/data/empty", basis, () -> JsonString.of("new")));
        ((JsonObject) store.get("/data/summary", basis)).clear();
        assertTrue(!((JsonObject) store.get("/data/summary", basis)).isEmpty(), "a stored value is a copy each time");
    }

    @Test
    void aMissingStoreIsEmpty() throws Exception {
        Path missing = Files.createTempDirectory("projections-java-sdk").resolve("missing.jsonl");
        assertEqual(0, Generations.read(requestNaming(missing.toString())).size());
        assertEqual(0, Generations.read(requestNaming(null)).size());
        assertEqual(0, Generations.read((GenerationSnapshot) null).size());
    }

    private static Generations read(String... lines) throws Exception {
        Path file = Files.createTempDirectory("projections-java-sdk").resolve("generations.jsonl");
        Files.writeString(file, String.join("\n", lines) + "\n");
        return Generations.read(requestNaming(file.toString()));
    }

    private static Request requestNaming(String file) {
        String generations = file == null ? "" : ",\"generations\":" + new JsonObject().with("file", file).toJson();
        return Request.read(String.format(REQUEST, generations));
    }
}
