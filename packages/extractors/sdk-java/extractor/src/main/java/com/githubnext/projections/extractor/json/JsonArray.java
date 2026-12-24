package com.githubnext.projections.extractor.json;

import java.util.AbstractList;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Objects;
import java.util.RandomAccess;

/**
 * A JSON array: a mutable list of values. A value is never Java's {@code null}: JSON's is {@link JsonNull#NULL}.
 */
public final class JsonArray extends AbstractList<JsonValue> implements JsonValue, RandomAccess {
    private final ArrayList<JsonValue> items;

    /** An empty array. */
    public JsonArray() {
        items = new ArrayList<>();
    }

    /**
     * An array of {@code items}, in their order.
     *
     * @param items the items, none of them Java's {@code null}
     */
    public JsonArray(Collection<? extends JsonValue> items) {
        this();
        addAll(items);
    }

    /**
     * An array of strings.
     *
     * @param strings the strings
     * @return the array
     */
    public static JsonArray ofStrings(Collection<String> strings) {
        JsonArray array = new JsonArray();
        strings.forEach(string -> array.add(JsonString.of(string)));
        return array;
    }

    @Override
    public JsonValue get(int index) {
        return items.get(index);
    }

    @Override
    public JsonValue set(int index, JsonValue value) {
        return items.set(index, Objects.requireNonNull(value, "value: JSON's null is JsonNull.NULL"));
    }

    @Override
    public void add(int index, JsonValue value) {
        items.add(index, Objects.requireNonNull(value, "value: JSON's null is JsonNull.NULL"));
        modCount++;
    }

    @Override
    public JsonValue remove(int index) {
        modCount++;
        return items.remove(index);
    }

    @Override
    public int size() {
        return items.size();
    }

    /**
     * A copy of this array, every object and array in it copied too.
     *
     * @return the copy
     */
    public JsonArray deepCopy() {
        JsonArray copy = new JsonArray();
        items.forEach(item -> copy.add(Json.deepCopy(item)));
        return copy;
    }

    @Override
    public String toString() {
        return toJson();
    }
}
