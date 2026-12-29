package com.githubnext.projections.extractor.conformance;

import com.githubnext.projections.extractor.Basis;
import com.githubnext.projections.extractor.Generations;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.math.BigInteger;
import java.util.Map;
import java.util.Optional;

/**
 * A protocol case's extraction with each {@code {"native": [type, text]}} in its free-form data the number a Java
 * extractor holds (a {@code long}, a {@code double}, an integer of any size or a {@code uint64} as a
 * {@link BigInteger}, or {@code json}, as {@link Json#parse(String)} reads a document), each {@code {"record": fields}}
 * those fields (a record is a typed view over its JSON object), each {@code {"replayed": [path, model]}} the value the
 * generation store holds for that path and a basis of that model alone, and each {@code {"input": name}} that input as
 * {@link Request#inputs()} reads it.
 */
final class Native {
    private final Request request;
    private final Generations store;

    private Native(Request request) {
        this.request = request;
        this.store = Generations.read(request);
    }

    /** {@code result}'s items' data and its metadata, in place, with each marker the value it stands for. */
    static void build(Request request, JsonObject result) {
        Native walk = new Native(request);
        for (String listed : new String[] {"entities", "relationships"}) {
            for (JsonValue item : items(result.get(listed))) {
                if (item instanceof JsonObject fields && fields.get("data") instanceof JsonObject data) {
                    fields.put("data", walk.fields(data));
                }
            }
        }
        if (result.get("metadata") instanceof JsonObject metadata) {
            result.put("metadata", walk.fields(metadata));
        }
    }

    /** A case's items, listed or keyed by ID; none when they are neither, which {@code finish} reports. */
    private static Iterable<JsonValue> items(JsonValue items) {
        if (items instanceof JsonObject keyed) {
            return keyed.values();
        } else if (items instanceof JsonArray listed) {
            return listed;
        } else {
            return new JsonArray();
        }
    }

    private JsonObject fields(JsonObject fields) {
        JsonObject built = new JsonObject();
        fields.forEach((key, value) -> built.put(key, value(value)));
        return built;
    }

    private JsonValue value(JsonValue value) {
        if (value instanceof JsonArray items) {
            JsonArray built = new JsonArray();
            items.forEach(item -> built.add(value(item)));
            return built;
        } else if (value instanceof JsonObject fields && fields.size() == 1) {
            return marker(fields.entrySet().iterator().next()).orElseGet(() -> fields(fields));
        } else if (value instanceof JsonObject fields) {
            return fields(fields);
        } else {
            return value;
        }
    }

    /** The value a one-key marker object's member stands for; empty when it isn't a marker. */
    private Optional<JsonValue> marker(Map.Entry<String, JsonValue> member) {
        String key = member.getKey();
        JsonValue given = member.getValue();
        if (key.equals("native") && given instanceof JsonArray pair) {
            return Optional.of(number(pair));
        } else if (key.equals("record") && given instanceof JsonObject record) {
            return Optional.of(fields(record));
        } else if (key.equals("replayed") && given instanceof JsonArray pair) {
            return Optional.of(replayed(pair));
        } else if (key.equals("input") && given instanceof JsonString name) {
            return Optional.of(input(name.value()));
        } else {
            return Optional.empty();
        }
    }

    private static JsonNumber number(JsonArray given) {
        String type = ((JsonString) given.get(0)).value();
        String text = ((JsonString) given.get(1)).value();
        return switch (type) {
            case "int64" -> JsonNumber.of(Long.parseLong(text));
            // Java has no unsigned long type: a uint64 past a long's range is held as a BigInteger.
            case "uint64", "integer" -> JsonNumber.of(new BigInteger(text));
            case "double" -> JsonNumber.of(Double.parseDouble(text));
            case "json" -> (JsonNumber) Json.parse(text);
            default -> throw new IllegalStateException("no native type " + type);
        };
    }

    private JsonValue replayed(JsonArray given) {
        String path = ((JsonString) given.get(0)).value();
        Basis basis = Basis.of(Map.of("model", ((JsonString) given.get(1)).value()));
        return store.find(path, basis)
                .orElseThrow(() -> new IllegalStateException("the generation store holds no value for " + path));
    }

    private JsonValue input(String name) {
        JsonValue input = request.inputs().get(name);
        return input == null ? JsonNull.NULL : Json.deepCopy(input);
    }
}
