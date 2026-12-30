package com.githubnext.projections.extractor.conformance;

import com.githubnext.projections.extractor.Pipeline;
import com.githubnext.projections.extractor.Stage;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.testing.Composition;
import com.githubnext.projections.extractor.testing.Preservation;
import java.util.ArrayList;
import java.util.List;

/** The pipeline tier's families: composition and preservation. */
final class PipelineFamilies {
    private PipelineFamilies() {}

    /**
     * A composition case: its stages, each recording its name in the run's context (one named {@code fails} fails),
     * composed by its operations; the stages' names, or with {@code run}, the names the run recorded.
     */
    static JsonValue composition(JsonObject testCase) {
        List<Stage<List<String>>> stages = new ArrayList<>();
        strings(testCase.array("stages")).forEach(name -> stages.add(recording(name)));
        Pipeline<List<String>> pipeline = new Pipeline<>(stages);
        JsonArray operations = testCase.array("operations");
        for (JsonValue operation : operations == null ? new JsonArray() : operations) {
            pipeline = operate(pipeline, (JsonArray) operation);
        }
        if (!JsonBoolean.TRUE.equals(testCase.get("run"))) {
            return JsonArray.ofStrings(pipeline.names());
        }
        List<String> ran = new ArrayList<>();
        pipeline.run(ran);
        return JsonArray.ofStrings(ran);
    }

    private static Pipeline<List<String>> operate(Pipeline<List<String>> pipeline, JsonArray operation) {
        String name = ((JsonString) operation.get(1)).value();
        String kind = ((JsonString) operation.get(0)).value();
        switch (kind) {
            case "before":
                return pipeline.before(name, recording((JsonArray) operation.get(2)));
            case "after":
                return pipeline.after(name, recording((JsonArray) operation.get(2)));
            case "replace":
                return pipeline.replace(name, recording(((JsonString) operation.get(2)).value()));
            case "without":
                return pipeline.without(name);
            default:
                throw new IllegalStateException("No composition operation " + kind);
        }
    }

    @SuppressWarnings("unchecked")
    private static Stage<List<String>>[] recording(JsonArray names) {
        return strings(names).stream().map(PipelineFamilies::recording).toArray(Stage[]::new);
    }

    private static Stage<List<String>> recording(String name) {
        return new Stage<>(name, ran -> {
            if (name.equals("fails")) {
                throw new IllegalStateException("the stage `fails` ran");
            }
            ran.add(name);
        });
    }

    private static List<String> strings(JsonArray names) {
        List<String> strings = new ArrayList<>();
        for (JsonValue name : names == null ? new JsonArray() : names) {
            strings.add(((JsonString) name).value());
        }
        return strings;
    }

    /**
     * A preservation case: the harness over the built-in's extraction and the extension's ({@code again} the second
     * time, when the case has it), each read afresh; the IDs the extension adds.
     */
    static JsonValue preservation(JsonObject testCase) {
        int[] runs = {0};
        Composition composition = Preservation.compose(
                () -> read(testCase.get("builtIn")),
                () -> read(++runs[0] > 1 && testCase.containsKey("again") ? testCase.get("again") : testCase.get("extended")));
        return new JsonObject().with("added", JsonArray.ofStrings(composition.added()));
    }

    /** A well-formed case: the harness over one extraction, as the built-in's and the extension's alike. */
    static JsonValue wellFormed(JsonObject testCase) {
        Preservation.compose(() -> read(testCase.get("extraction")), () -> read(testCase.get("extraction")));
        return new JsonObject().with("wellFormed", JsonBoolean.TRUE);
    }

    private static Extraction read(JsonValue extraction) {
        return Extraction.of((JsonObject) Json.deepCopy(extraction));
    }
}
