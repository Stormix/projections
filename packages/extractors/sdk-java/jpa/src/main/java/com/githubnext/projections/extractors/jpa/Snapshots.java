package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.IOException;

/**
 * A pre-exported schema ({@code inputs.snapshot}), read as it is in place of the sources, and the checks an exported
 * {@code database/v0} extraction gets, as the Rust SDK's {@code pre_exported_snapshot} and {@code database_extraction}
 * make them.
 */
final class Snapshots {
    /** The summary of a snapshot that can't be read as an exported extraction. */
    static final String UNREADABLE =
            "The schema snapshot can't be read: fix the file inputs.snapshot names, or export it again";

    /** What {@code metadata.authority} says of a snapshot. */
    private static final String AUTHORITY = "pre-exported database schema";

    /** A leading byte order mark, which RFC 8259 lets a JSON parser ignore and some editors write. */
    private static final String BYTE_ORDER_MARK = "\ufeff";

    private Snapshots() {}

    /**
     * The snapshot {@code path} names in the revision {@code request} examines, as a pre-exported {@code database/v0}
     * extraction with its {@code metadata.authority} and {@code metadata.snapshot}; an empty schema when the revision
     * doesn't have it (before it was added), which is recorded as a missing input that makes the subject absent.
     */
    static Extraction read(Request request, String path) {
        try {
            InputValues.text(JsonString.of(path), "inputs.snapshot");
            JsonObject value = request.subjectExists(path) ? databaseExtraction(readJson(request, path)) : empty();
            if (!value.containsKey("metadata")) {
                value.put("metadata", new JsonObject());
            }
            JsonObject metadata = InputValues.object(value.get("metadata"), "schema metadata");
            metadata.put("authority", JsonString.of(AUTHORITY));
            metadata.put("snapshot", JsonString.of(path));
            return Extraction.of(value);
        } catch (IOException | RuntimeException unreadable) {
            throw Failures.failing(UNREADABLE, path, unreadable);
        }
    }

    /** The JSON file {@code path} of the revision, a leading byte order mark ignored. */
    private static JsonValue readJson(Request request, String path) throws IOException {
        String text = request.readText(path);
        try {
            return Json.parse(text.startsWith(BYTE_ORDER_MARK) ? text.substring(BYTE_ORDER_MARK.length()) : text);
        } catch (IllegalArgumentException malformed) {
            String message = "Cannot read JSON input " + path + ": " + malformed.getMessage();
            throw new IllegalArgumentException(message, malformed);
        }
    }

    /** A {@code database/v0} extraction without items. */
    private static JsonObject empty() {
        return new JsonObject()
                .with("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION))
                .with("schema", JpaSchema.SCHEMA)
                .with("entities", new JsonArray())
                .with("relationships", new JsonArray());
    }

    /**
     * {@code value}, once it has the exported transport envelope ({@code protocolVersion} 0, {@code database/v0},
     * entities and relationships that are objects with an ID and a kind, and with object data when they have data) and
     * each column entity has a {@code data.type}. The runner checks the rest.
     */
    static JsonObject databaseExtraction(JsonValue value) {
        JsonObject extraction = exported(value);
        for (JsonValue each : extraction.array("entities")) {
            JsonObject entity = (JsonObject) each;
            if (JsonString.of("column").equals(entity.get("kind"))) {
                JsonValue data = entity.get("data");
                JsonValue type = data instanceof JsonObject object ? object.get("type") : null;
                String label = "Database column " + Text.json(entity.string("id")) + " data.type";
                InputValues.text(type == null ? JsonNull.NULL : type, label);
            }
        }
        return extraction;
    }

    private static JsonObject exported(JsonValue value) {
        JsonObject extraction = value instanceof JsonObject object ? object : new JsonObject();
        boolean envelope = extraction.get("protocolVersion") instanceof JsonNumber version
                && version.text().equals(String.valueOf(Contract.PROTOCOL_VERSION))
                && JsonString.of(JpaSchema.SCHEMA).equals(extraction.get("schema"))
                && extraction.get("entities") instanceof JsonArray
                && extraction.get("relationships") instanceof JsonArray;
        if (!envelope) {
            throw new IllegalArgumentException("Exported extraction must have protocolVersion 0, schema "
                    + JpaSchema.SCHEMA + ", entities and relationships");
        }
        checkItems(extraction.array("entities"));
        checkItems(extraction.array("relationships"));
        return extraction;
    }

    private static void checkItems(JsonArray items) {
        for (JsonValue value : items) {
            if (!(value instanceof JsonObject item)) {
                throw new IllegalArgumentException("Exported item must be an object");
            } else if (!(item.get("id") instanceof JsonString) || !(item.get("kind") instanceof JsonString)) {
                throw new IllegalArgumentException("Exported item requires id and kind");
            } else if (item.containsKey("data") && !(item.get("data") instanceof JsonObject)) {
                throw new IllegalArgumentException("Exported item data must be an object");
            }
        }
    }
}
