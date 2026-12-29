package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.Map;
import java.util.Optional;

/**
 * The writer for numbers past JavaScript's safe-integer range and the objects that look like the form it writes them
 * in ("Exact numbers" and "Reserved forms" in the extractions contract), and the reader that reads them back.
 */
final class ExactNumbers {
    /** The reserved name of an exact number. */
    private static final String EXACT_NUMBER = "exactNumber";

    /** The character that escapes a real object that looks like a reserved form. */
    private static final String ESCAPE = "~";

    private ExactNumbers() {}

    /**
     * {@code document}, an extraction, as the Engine holds it: in its items' {@code data} and its {@code metadata}, each
     * one-key object whose key is {@code exactNumber} after any {@code ~} escaped with one more {@code ~}, whatever its
     * value, then each number past JavaScript's safe-integer range ({@link JsonNumber#exactText()}) as an exact number,
     * {@code {"exactNumber": "<text>"}}. A new document: {@code document} is unchanged.
     */
    static JsonObject written(JsonObject document) {
        JsonObject output = new JsonObject(document);
        for (String listed : new String[] {"entities", "relationships"}) {
            if (document.get(listed) instanceof JsonArray items) {
                JsonArray writtenItems = new JsonArray();
                items.forEach(item -> writtenItems.add(item(item)));
                output.put(listed, writtenItems);
            }
        }
        if (document.get("metadata") instanceof JsonObject metadata) {
            output.put("metadata", fields(metadata));
        }
        return output;
    }

    /** An entity or relationship with its {@code data} written; anything else as it is. */
    private static JsonValue item(JsonValue item) {
        if (item instanceof JsonObject fields && fields.get("data") instanceof JsonObject data) {
            return new JsonObject(fields).with("data", fields(data));
        } else {
            return item;
        }
    }

    /** Each value of {@code fields}, never {@code fields} itself: an item's data and the metadata aren't forms. */
    private static JsonObject fields(JsonObject fields) {
        JsonObject written = new JsonObject();
        fields.forEach((key, value) -> written.put(key, value(value)));
        return written;
    }

    private static JsonValue value(JsonValue value) {
        if (value instanceof JsonNumber number) {
            Optional<String> text = number.exactText();
            return text.isPresent() ? new JsonObject().with(EXACT_NUMBER, text.get()) : number;
        } else if (value instanceof JsonArray items) {
            JsonArray written = new JsonArray();
            items.forEach(item -> written.add(value(item)));
            return written;
        } else if (value instanceof JsonObject fields && collides(fields)) {
            Map.Entry<String, JsonValue> only = fields.entrySet().iterator().next();
            return new JsonObject().with(ESCAPE + only.getKey(), value(only.getValue()));
        } else if (value instanceof JsonObject fields) {
            return fields(fields);
        } else {
            return value;
        }
    }

    /**
     * {@code value} as an extractor holds it, read back from what a writer wrote (a generated value the generation store
     * replays): each exact number as the number it is ({@link JsonNumber#exact(String)}), which {@link #written} writes
     * back as it was, and each escaped key with one {@code ~} less. An {@code exactNumber} object whose text isn't
     * canonical ({@code "n/a"}, {@code "007"}, {@code "1E+20"}) holds no number: it is an ordinary object.
     */
    static JsonValue decoded(JsonValue value) {
        if (value instanceof JsonArray items) {
            JsonArray decoded = new JsonArray();
            items.forEach(item -> decoded.add(decoded(item)));
            return decoded;
        } else if (value instanceof JsonObject fields) {
            Optional<JsonNumber> number = exact(fields);
            if (number.isPresent()) {
                return number.get();
            }
            boolean escaped = collides(fields) && fields.keySet().iterator().next().startsWith(ESCAPE);
            JsonObject decoded = new JsonObject();
            fields.forEach((key, item) -> decoded.put(escaped ? key.substring(ESCAPE.length()) : key, decoded(item)));
            return decoded;
        } else {
            return value;
        }
    }

    /** The number an exact number holds, or empty for any other object. */
    private static Optional<JsonNumber> exact(JsonObject fields) {
        if (fields.size() == 1 && fields.get(EXACT_NUMBER) instanceof JsonString text) {
            return JsonNumber.exact(text.value());
        } else {
            return Optional.empty();
        }
    }

    /** Whether {@code fields} is a single-key object whose key is {@code exactNumber} after any {@code ~}. */
    private static boolean collides(JsonObject fields) {
        if (fields.size() != 1) {
            return false;
        }
        String key = fields.keySet().iterator().next();
        int at = 0;
        while (key.startsWith(ESCAPE, at)) {
            at += ESCAPE.length();
        }
        return key.substring(at).equals(EXACT_NUMBER);
    }
}
