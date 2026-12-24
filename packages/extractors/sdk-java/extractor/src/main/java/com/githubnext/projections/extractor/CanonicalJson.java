package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * RFC 8785 canonical JSON, the bytes the Engine hashes: object keys in UTF-16 code-unit order, numbers and strings as
 * JavaScript's {@code JSON.stringify} writes them, and no whitespace.
 */
public final class CanonicalJson {
    private CanonicalJson() {}

    /**
     * {@code value} as canonical JSON text. A number is written as JavaScript reads and writes it, so one too large for
     * a {@code double} ({@code 1e400}) is the infinity JavaScript reads it as, which JSON can't hold.
     *
     * @param value the value; Java's {@code null} is written as JSON's
     * @return the canonical JSON text
     * @throws IllegalArgumentException the value holds a number that isn't finite as a {@code double}
     */
    public static String write(JsonValue value) {
        StringBuilder text = new StringBuilder();
        write(value, text);
        return text.toString();
    }

    private static void write(JsonValue value, StringBuilder text) {
        if (value instanceof JsonObject object) {
            writeObject(object, text);
        } else if (value instanceof JsonArray array) {
            writeArray(array, text);
        } else if (value instanceof JsonNumber number) {
            text.append(number(number));
        } else if (value == null) {
            text.append("null");
        } else {
            // Strings, booleans and null: Json writes them as JSON.stringify does, lone surrogates escaped.
            Json.write(value, text);
        }
    }

    private static void writeObject(JsonObject object, StringBuilder text) {
        // String's natural order compares UTF-16 code units, RFC 8785's order.
        List<String> keys = new ArrayList<>(object.keySet());
        Collections.sort(keys);
        text.append('{');
        boolean first = true;
        for (String key : keys) {
            if (!first) {
                text.append(',');
            }
            first = false;
            text.append(Json.quote(key)).append(':');
            write(object.get(key), text);
        }
        text.append('}');
    }

    private static void writeArray(JsonArray array, StringBuilder text) {
        text.append('[');
        for (int index = 0; index < array.size(); index++) {
            if (index > 0) {
                text.append(',');
            }
            write(array.get(index), text);
        }
        text.append(']');
    }

    /** {@code number} as ECMAScript's Number-to-String writes the {@code double} JSON reads it as. */
    private static String number(JsonNumber number) {
        double value = number.doubleValue();
        if (!Double.isFinite(value)) {
            throw new IllegalArgumentException(Words.say(Messages.NUMBER_NOT_FINITE, "value", nonFinite(value)));
        }
        return JsonNumber.of(value).text();
    }

    /** {@code NaN}, {@code Infinity} or {@code -Infinity}, as JavaScript names them. */
    private static String nonFinite(double value) {
        if (Double.isNaN(value)) {
            return "NaN";
        } else if (value > 0) {
            return "Infinity";
        } else {
            return "-Infinity";
        }
    }
}
