package com.githubnext.projections.extractor.json;

import java.util.AbstractList;
import java.util.Objects;
import java.util.RandomAccess;

/** A JSON array as a list of typed values: each read and written through it with a codec. */
final class JsonList<T> extends AbstractList<T> implements RandomAccess {
    private final JsonArray array;
    private final Codec<T> codec;

    JsonList(JsonArray array, Codec<T> codec) {
        this.array = array;
        this.codec = codec;
    }

    @Override
    public T get(int index) {
        JsonValue value = array.get(index);
        return value == JsonNull.NULL ? null : codec.decode(value);
    }

    @Override
    public T set(int index, T value) {
        T previous = get(index);
        array.set(index, codec.encode(Objects.requireNonNull(value, "a list's item")));
        return previous;
    }

    @Override
    public void add(int index, T value) {
        array.add(index, codec.encode(Objects.requireNonNull(value, "a list's item")));
        modCount++;
    }

    @Override
    public T remove(int index) {
        T previous = get(index);
        array.remove(index);
        modCount++;
        return previous;
    }

    @Override
    public int size() {
        return array.size();
    }
}
