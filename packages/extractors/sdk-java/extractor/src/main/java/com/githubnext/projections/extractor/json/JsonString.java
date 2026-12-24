package com.githubnext.projections.extractor.json;

import java.util.Objects;

/**
 * A JSON string.
 *
 * @param value the string
 */
public record JsonString(String value) implements JsonValue {
    /**
     * A JSON string of {@code value}.
     *
     * @param value the string, never null
     */
    public JsonString {
        Objects.requireNonNull(value, "value");
    }

    /**
     * A JSON string.
     *
     * @param value the string
     * @return the JSON string
     */
    public static JsonString of(String value) {
        return new JsonString(value);
    }

    @Override
    public String toString() {
        return toJson();
    }
}
