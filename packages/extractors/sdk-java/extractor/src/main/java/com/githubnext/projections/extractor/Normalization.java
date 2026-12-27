package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * An extraction as the protocol writes it, checked as the other SDKs check it: its schema a domain schema, its items
 * (listed, or keyed by ID) objects with the fields each needs, listed in order of ID (UTF-16 code units, the Engine's
 * order), no ID shared, and no field an extraction hasn't. The runner checks the rest.
 */
final class Normalization {
    /** An extraction's optional fields, besides its entities and relationships, as its message lists them. */
    private static final List<String> OPTIONAL =
            List.of("metadata", "missingInputs", "presence", "presentation", "vocabularies", "volatile");

    private Normalization() {}

    /** The fields each item needs, and what one is called. */
    private record Items(String field, String singular, List<String> required) {}

    private static final Items ENTITIES = new Items("entities", "entity", List.of("kind", "label"));
    private static final Items RELATIONSHIPS = new Items("relationships", "relationship", List.of("kind", "from", "to"));

    /** Normalizes {@code extraction}'s JSON in place: its fields in the protocol's order, without the null optional ones. */
    static void normalize(Extraction extraction) {
        JsonObject document = extraction.json();
        for (String field : document.keySet()) {
            boolean known = field.equals("protocolVersion") || field.equals("schema") || field.equals("entities")
                    || field.equals("relationships") || OPTIONAL.contains(field);
            if (!known) {
                throw new IllegalArgumentException(Words.say(
                        Messages.EXTRACTION_UNKNOWN_FIELD, "field", Words.quoted(field), "fields", String.join(", ", OPTIONAL)));
            }
        }
        JsonValue schema = document.get("schema");
        if (schema == null || schema == JsonNull.NULL) {
            schema = JsonString.of(Contract.DEFAULT_SCHEMA);
        }
        if (!(schema instanceof JsonString named) || !named.value().contains("/")) {
            throw new IllegalArgumentException(Words.say(
                    Messages.SCHEMA_NOT_DOMAIN,
                    "defaultSchema",
                    Words.quoted(Contract.DEFAULT_SCHEMA),
                    "schema",
                    Words.quoted(schema)));
        }
        JsonArray entities = items(document, ENTITIES);
        JsonArray relationships = items(document, RELATIONSHIPS);
        Map<String, JsonObject> seen = new HashMap<>();
        List<JsonValue> all = new ArrayList<>(entities);
        all.addAll(relationships);
        for (JsonValue each : all) {
            JsonObject item = (JsonObject) each;
            String id = item.string("id");
            JsonObject first = seen.putIfAbsent(id, item);
            if (first != null) {
                throw new IllegalArgumentException(Words.say(
                        Messages.DUPLICATE_ID, "id", Words.quoted(id), "first", named(first), "second", named(item)));
            }
        }
        JsonObject normalized = new JsonObject();
        normalized.put("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION));
        normalized.put("schema", schema);
        normalized.put("entities", entities);
        normalized.put("relationships", relationships);
        for (Map.Entry<String, JsonValue> field : document.entrySet()) {
            if (OPTIONAL.contains(field.getKey()) && field.getValue() != JsonNull.NULL) {
                normalized.put(field.getKey(), field.getValue());
            }
        }
        document.clear();
        document.putAll(normalized);
    }

    /** The items of {@code kind}, listed and checked, in order of ID. */
    private static JsonArray items(JsonObject document, Items kind) {
        JsonValue given = document.containsKey(kind.field()) ? document.get(kind.field()) : new JsonArray();
        List<JsonObject> listed = new ArrayList<>();
        if (given instanceof JsonObject keyed) {
            for (Map.Entry<String, JsonValue> entry : keyed.entrySet()) {
                if (!(entry.getValue() instanceof JsonObject item)) {
                    throw new IllegalArgumentException(Words.say(
                            Messages.ITEM_NOT_OBJECT,
                            "field",
                            kind.field(),
                            "key",
                            Words.quoted(entry.getKey()),
                            "kind",
                            Json.described(entry.getValue())));
                }
                JsonValue id = item.get("id");
                if (id != null && !id.equals(JsonString.of(entry.getKey()))) {
                    throw new IllegalArgumentException(Words.say(
                            Messages.ITEM_KEY_MISMATCH,
                            "field",
                            kind.field(),
                            "key",
                            Words.quoted(entry.getKey()),
                            "id",
                            Words.quoted(id)));
                }
                JsonObject withId = new JsonObject().with("id", entry.getKey());
                item.forEach((name, value) -> {
                    if (!name.equals("id")) {
                        withId.put(name, value);
                    }
                });
                listed.add(withId);
            }
        } else if (given instanceof JsonArray array) {
            for (int index = 0; index < array.size(); index++) {
                if (!(array.get(index) instanceof JsonObject item)) {
                    throw new IllegalArgumentException(Words.say(
                            Messages.ITEM_NOT_OBJECT,
                            "field",
                            kind.field(),
                            "key",
                            Words.number(index),
                            "kind",
                            Json.described(array.get(index))));
                }
                if (!item.containsKey("id")) {
                    throw new IllegalArgumentException(
                            Words.say(Messages.ITEM_NO_ID, "field", kind.field(), "index", Words.number(index)));
                }
                listed.add(item);
            }
        } else {
            throw new IllegalArgumentException(
                    Words.say(Messages.ITEMS_NOT_COLLECTION, "field", kind.field(), "kind", Json.described(given)));
        }
        for (JsonObject item : listed) {
            JsonValue id = item.get("id");
            if (!(id instanceof JsonString identifier) || identifier.value().isEmpty()) {
                String article = Words.article(kind.singular());
                throw new IllegalArgumentException(Words.say(
                        Messages.ITEM_ID_NOT_STRING,
                        "item",
                        Character.toUpperCase(article.charAt(0)) + article.substring(1),
                        "id",
                        Words.quoted(id)));
            }
            for (String field : kind.required()) {
                if (!(item.get(field) instanceof JsonString)) {
                    throw new IllegalArgumentException(Words.say(
                            Messages.ITEM_NEEDS_FIELD, "item", kind.singular(), "id", Words.quoted(id), "field", field));
                }
            }
        }
        // UTF-16 code units, the Engine's order, which String's own order is.
        listed.sort(Comparator.comparing(item -> item.string("id")));
        return new JsonArray(listed);
    }

    /**
     * An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
     * endpoints), and where its first evidence is.
     */
    private static String named(JsonObject item) {
        JsonValue label = item.get("label");
        String name;
        if ((label == null || label == JsonNull.NULL) && item.containsKey("from")) {
            name = Words.quoted(item.get("from")) + " \u2192 " + Words.quoted(item.get("to"));
        } else {
            name = Words.quoted(label);
        }
        // Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
        if (!(item.get("evidence") instanceof JsonArray evidence)
                || evidence.isEmpty()
                || !(evidence.get(0) instanceof JsonObject first)
                || first.string("source") == null) {
            return name;
        }
        JsonObject location = first.object("location");
        String line = "";
        if (location != null && location.get("line") instanceof JsonNumber number && number.isLong()) {
            line = ":" + number.longValue();
        }
        return name + " (" + first.string("source") + line + ")";
    }
}
