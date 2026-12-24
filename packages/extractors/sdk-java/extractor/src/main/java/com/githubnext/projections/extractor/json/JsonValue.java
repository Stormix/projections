package com.githubnext.projections.extractor.json;

/**
 * A JSON value: an object, an array, a string, a number, a boolean or null. The SDK reads and writes JSON with these
 * alone, so it depends on the JDK alone. {@link Json#parse(String)} reads them strictly, and {@link #toJson()} writes
 * them as JavaScript's {@code JSON.stringify} does.
 */
public sealed interface JsonValue permits JsonObject, JsonArray, JsonString, JsonNumber, JsonBoolean, JsonNull {
    /**
     * This value as compact JSON text, escaping only what JSON requires, as JavaScript's {@code JSON.stringify} writes
     * it.
     *
     * @return the JSON text
     */
    default String toJson() {
        return Json.write(this);
    }

    /**
     * A JSON string.
     *
     * @param value the string
     * @return the JSON string
     */
    static JsonString of(String value) {
        return JsonString.of(value);
    }

    /**
     * A JSON number.
     *
     * @param value the number
     * @return the JSON number
     */
    static JsonNumber of(long value) {
        return JsonNumber.of(value);
    }

    /**
     * A JSON number.
     *
     * @param value the number, which must be finite
     * @return the JSON number
     * @throws IllegalArgumentException the number isn't finite, which JSON can't hold
     */
    static JsonNumber of(double value) {
        return JsonNumber.of(value);
    }

    /**
     * A JSON boolean.
     *
     * @param value the boolean
     * @return the JSON boolean
     */
    static JsonBoolean of(boolean value) {
        return JsonBoolean.of(value);
    }
}
