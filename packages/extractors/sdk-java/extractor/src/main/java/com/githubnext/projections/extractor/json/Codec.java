package com.githubnext.projections.extractor.json;

import java.util.function.Function;

/**
 * How a typed record ({@link JsonRecord}) reads a member's JSON value as a Java value and writes one back: the codecs
 * of JSON's scalars, objects and records. Generated types use them; an extractor rarely needs to.
 *
 * @param <T> the Java type
 */
public interface Codec<T> {
    /** A JSON string as a {@link String}. */
    Codec<String> STRING = of("a string", value -> value instanceof JsonString string ? string.value() : null, JsonString::of);

    /** A JSON boolean as a {@link Boolean}. */
    Codec<Boolean> BOOLEAN = of("a boolean", value -> value instanceof JsonBoolean bool ? bool.value() : null, JsonBoolean::of);

    /** A JSON number that is a whole one as a {@link Long}. */
    Codec<Long> LONG = of(
            "a whole number",
            value -> value instanceof JsonNumber number && number.isLong() ? number.longValue() : null,
            JsonNumber::of);

    /** A JSON number as a {@link Double}. */
    Codec<Double> DOUBLE =
            of("a number", value -> value instanceof JsonNumber number ? number.doubleValue() : null, JsonNumber::of);

    /** Any JSON value, as it is. */
    Codec<JsonValue> JSON = of("a JSON value", value -> value, value -> value);

    /** A JSON object, as it is. */
    Codec<JsonObject> OBJECT = of("an object", value -> value instanceof JsonObject object ? object : null, value -> value);

    /**
     * What this codec reads, in words: {@code a string}.
     *
     * @return the words
     */
    String expected();

    /**
     * {@code value} as Java's: never JSON's null, which a record reads as absent.
     *
     * @param value the JSON value
     * @return the Java value
     * @throws IllegalStateException the value isn't what this codec reads
     */
    T decode(JsonValue value);

    /**
     * {@code value} as JSON's.
     *
     * @param value the Java value, never null
     * @return the JSON value
     */
    JsonValue encode(T value);

    /**
     * The codec of a record type: an object, read as the record that {@code wrap} makes over it, so the record reads
     * and writes that very object.
     *
     * @param <R> the record type
     * @param wrap the record type's {@code of}
     * @return the codec
     */
    static <R extends JsonRecord> Codec<R> record(Function<JsonObject, R> wrap) {
        return of("an object", value -> value instanceof JsonObject object ? wrap.apply(object) : null, JsonRecord::json);
    }

    /**
     * A codec that reads with {@code read}, which answers null for a value it doesn't read, and writes with
     * {@code write}.
     *
     * @param <T> the Java type
     * @param expected what it reads, in words
     * @param read reads a JSON value, or answers null
     * @param write writes a Java value
     * @return the codec
     */
    static <T> Codec<T> of(String expected, Function<JsonValue, T> read, Function<T, JsonValue> write) {
        return new Codec<>() {
            @Override
            public String expected() {
                return expected;
            }

            @Override
            public T decode(JsonValue value) {
                T decoded = read.apply(value);
                if (decoded == null) {
                    throw new IllegalStateException("Expected " + expected + ", not " + Json.described(value));
                }
                return decoded;
            }

            @Override
            public JsonValue encode(T value) {
                return write.apply(value);
            }
        };
    }
}
