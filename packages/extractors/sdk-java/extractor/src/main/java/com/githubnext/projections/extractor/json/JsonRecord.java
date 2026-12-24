package com.githubnext.projections.extractor.json;

import java.util.List;
import java.util.Objects;

/**
 * A typed record over a JSON object, the base of the protocol's and domain schemas' generated types
 * ({@code Extraction}, {@code Entity}, {@code Database.ColumnData}): each field's getter reads the object, and its
 * setter writes it, so what a record reads (a newer runner's request, with fields this SDK doesn't know) is written
 * back exactly, and a record's object is its JSON ({@link #json()}). A getter answers null for a field that is absent
 * or JSON's null; a setter given null removes the field. A list a getter answers is the object's own array, so adding
 * to it adds to the record.
 */
public abstract class JsonRecord {
    private final JsonObject json;

    /**
     * A record over {@code json}, which it reads and writes.
     *
     * @param json the object
     */
    protected JsonRecord(JsonObject json) {
        this.json = Objects.requireNonNull(json, "json");
    }

    /**
     * The object this record reads and writes: its JSON, every field it has, known to this SDK or not.
     *
     * @return the object
     */
    public final JsonObject json() {
        return json;
    }

    /**
     * The field {@code name}, read with {@code codec}.
     *
     * @param <T> its Java type
     * @param name the field's JSON name
     * @param codec how to read it
     * @return its value, or null when it is absent or JSON's null
     * @throws IllegalStateException it isn't what {@code codec} reads
     */
    protected final <T> T get(String name, Codec<T> codec) {
        JsonValue value = json.get(name);
        if (value == null || value == JsonNull.NULL) {
            return null;
        }
        try {
            return codec.decode(value);
        } catch (IllegalStateException wrong) {
            throw new IllegalStateException(getClass().getSimpleName() + "." + name + ": " + wrong.getMessage(), wrong);
        }
    }

    /**
     * Sets the field {@code name} to {@code value}, written with {@code codec}.
     *
     * @param <T> its Java type
     * @param name the field's JSON name
     * @param value its value; null removes it
     * @param codec how to write it
     */
    protected final <T> void set(String name, T value, Codec<T> codec) {
        if (value == null) {
            json.remove(name);
        } else {
            json.put(name, codec.encode(value));
        }
    }

    /**
     * The field {@code name}, an array, as a list of values read with {@code codec}: the record's own array, so what
     * the list adds, sets or removes, the record does.
     *
     * @param <T> the items' Java type
     * @param name the field's JSON name
     * @param codec how to read and write each item
     * @return the list, or null when the field is absent or JSON's null
     * @throws IllegalStateException the field isn't an array
     */
    protected final <T> List<T> list(String name, Codec<T> codec) {
        JsonValue value = json.get(name);
        if (value == null || value == JsonNull.NULL) {
            return null;
        } else if (value instanceof JsonArray array) {
            return new JsonList<>(array, codec);
        } else {
            throw new IllegalStateException(
                    getClass().getSimpleName() + "." + name + ": Expected an array, not " + Json.described(value));
        }
    }

    /**
     * Sets the field {@code name} to an array of {@code values}, each written with {@code codec}.
     *
     * @param <T> the items' Java type
     * @param name the field's JSON name
     * @param values the items; null removes the field
     * @param codec how to write each item
     */
    protected final <T> void setList(String name, List<? extends T> values, Codec<T> codec) {
        if (values == null) {
            json.remove(name);
            return;
        }
        JsonArray array = new JsonArray();
        for (T value : values) {
            array.add(codec.encode(Objects.requireNonNull(value, "a list's item")));
        }
        json.put(name, array);
    }

    /** Two records are equal when they are of one type and their JSON is equal. */
    @Override
    public final boolean equals(Object other) {
        return other != null && other.getClass() == getClass() && ((JsonRecord) other).json.equals(json);
    }

    @Override
    public final int hashCode() {
        return json.hashCode();
    }

    /** The record's JSON. */
    @Override
    public final String toString() {
        return json.toJson();
    }
}
