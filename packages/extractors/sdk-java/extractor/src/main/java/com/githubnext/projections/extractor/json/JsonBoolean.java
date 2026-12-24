package com.githubnext.projections.extractor.json;

/**
 * A JSON boolean.
 *
 * @param value the boolean
 */
public record JsonBoolean(boolean value) implements JsonValue {
    /** JSON's {@code true}. */
    public static final JsonBoolean TRUE = new JsonBoolean(true);

    /** JSON's {@code false}. */
    public static final JsonBoolean FALSE = new JsonBoolean(false);

    /**
     * A JSON boolean.
     *
     * @param value the boolean
     * @return {@link #TRUE} or {@link #FALSE}
     */
    public static JsonBoolean of(boolean value) {
        return value ? TRUE : FALSE;
    }

    @Override
    public String toString() {
        return toJson();
    }
}
