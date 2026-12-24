package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/** What an extractor writes on stdout: its extraction's JSON, or a failure report, with the warnings beside it. */
final class Output {
    private Output() {}

    /** The failure report for {@code failure} and {@code warnings}. */
    static JsonObject report(ExtractorFailedException failure, List<Diagnostic> warnings) {
        JsonObject reported = new JsonObject().with("summary", failure.summary());
        if (failure.first() != null) {
            reported.put("first", failure.first().toJson());
        }
        JsonObject report = new JsonObject()
                .with("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION))
                .with("failure", reported);
        if (!warnings.isEmpty()) {
            report.put("warnings", diagnostics(warnings));
        }
        return (JsonObject) wellFormed(report);
    }

    /**
     * {@code diagnostics} as the protocol writes them, each string well formed: a lone surrogate, which JSON's text
     * can't hold and the runner would refuse the whole report or extraction for, as U+FFFD.
     */
    static JsonArray diagnostics(List<Diagnostic> diagnostics) {
        JsonArray array = new JsonArray();
        diagnostics.forEach(diagnostic -> array.add(wellFormed(diagnostic.toJson())));
        return array;
    }

    /**
     * {@code value} with every string in it, a member's name included, well formed: a lone surrogate as U+FFFD, as the
     * other SDKs write what an author's text says (a summary, a diagnostic's message or path).
     */
    static JsonValue wellFormed(JsonValue value) {
        if (value instanceof JsonObject object) {
            JsonObject formed = new JsonObject();
            object.forEach((name, member) -> formed.put(SummaryText.wellFormed(name), wellFormed(member)));
            return formed;
        } else if (value instanceof JsonArray array) {
            JsonArray formed = new JsonArray();
            array.forEach(item -> formed.add(wellFormed(item)));
            return formed;
        } else if (value instanceof JsonString string) {
            return JsonString.of(SummaryText.wellFormed(string.value()));
        } else {
            return value;
        }
    }

    static void writeJson(JsonValue document, OutputStream output) {
        try {
            output.write(Json.write(document).getBytes(StandardCharsets.UTF_8));
            output.flush();
        } catch (IOException unwritable) {
            throw new UncheckedIOException(unwritable);
        }
    }
}
