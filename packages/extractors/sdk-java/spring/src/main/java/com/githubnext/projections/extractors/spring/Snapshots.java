package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.IOException;
import java.util.List;

/**
 * Extractions given rather than drawn: a pre-exported snapshot ({@code inputs.snapshot}), read as it is, and the empty
 * extraction of a revision without what the inputs name. Both are checked as an exported extraction is.
 */
final class Snapshots {
    /** The summary of a snapshot that can't be read as an exported extraction. */
    private static final String UNREADABLE =
            "The bean snapshot can't be read: fix the file inputs.snapshot names, or export it again";

    /** A leading byte order mark, which RFC 8259 lets a JSON parser ignore and some editors write. */
    private static final String BYTE_ORDER_MARK = "\ufeff";

    private Snapshots() {}

    /**
     * The snapshot at {@code path} in the revision {@code request} examines, as it is; an empty extraction when the
     * revision doesn't have it (before it was added), which is recorded as a missing input.
     */
    static Extraction read(Request request, String path) {
        String snapshot = SpringDiOptions.snapshotPath(path);
        if (!request.subjectExists(snapshot)) {
            return absent();
        }
        String text;
        try {
            text = request.readText(snapshot);
        } catch (IOException | IllegalArgumentException unreadable) {
            throw unreadable(snapshot, "Cannot read JSON input " + snapshot + ": " + unreadable.getMessage());
        }
        JsonValue value;
        try {
            value = Json.parse(text.startsWith(BYTE_ORDER_MARK) ? text.substring(BYTE_ORDER_MARK.length()) : text);
        } catch (IllegalArgumentException malformed) {
            throw unreadable(snapshot, "Cannot read JSON input " + snapshot + ": " + malformed.getMessage());
        }
        try {
            return exported(value);
        } catch (IllegalArgumentException invalid) {
            throw unreadable(snapshot, invalid.getMessage());
        }
    }

    /** An extraction without items. */
    static Extraction absent() {
        return new Extraction()
                .protocolVersion(Contract.PROTOCOL_VERSION)
                .schema(SpringDi.SCHEMA)
                .entities(List.of())
                .relationships(List.of());
    }

    /**
     * {@code value}, once it has the exported transport envelope: {@code protocolVersion} 0, the schema, and entities
     * and relationships that are objects with an ID and a kind, and with object data when they have data. The runner
     * checks the rest.
     */
    static Extraction exported(JsonValue value) {
        JsonObject extraction = value instanceof JsonObject object ? object : new JsonObject();
        boolean envelope = extraction.get("protocolVersion") instanceof JsonNumber version
                && version.text().equals(String.valueOf(Contract.PROTOCOL_VERSION))
                && JsonString.of(SpringDi.SCHEMA).equals(extraction.get("schema"))
                && extraction.get("entities") instanceof JsonArray
                && extraction.get("relationships") instanceof JsonArray;
        if (!envelope) {
            throw new IllegalArgumentException("Exported extraction must have protocolVersion 0, schema "
                    + SpringDi.SCHEMA + ", entities and relationships");
        }
        checkItems(extraction.array("entities"));
        checkItems(extraction.array("relationships"));
        return Extraction.of(extraction);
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

    private static RuntimeException unreadable(String snapshot, String why) {
        return Extractor.fail(UNREADABLE, Diagnostic.of(why).at(snapshot));
    }
}
