package com.githubnext.projections.extractor.json;

import java.util.AbstractMap;
import java.util.AbstractSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * A JSON object: a mutable map of names to values, in the order they were added, as JavaScript keeps an object's
 * members. A value is never Java's {@code null}: JSON's is {@link JsonNull#NULL}, and a member that isn't there is
 * absent.
 */
public final class JsonObject extends AbstractMap<String, JsonValue> implements JsonValue {
    private final LinkedHashMap<String, JsonValue> members;

    /** An empty object. */
    public JsonObject() {
        members = new LinkedHashMap<>();
    }

    /**
     * An object with {@code members}, in their order.
     *
     * @param members the members, none of them Java's {@code null}
     */
    public JsonObject(Map<String, ? extends JsonValue> members) {
        this();
        members.forEach(this::put);
    }

    @Override
    public JsonValue get(Object name) {
        return members.get(name);
    }

    @Override
    public boolean containsKey(Object name) {
        return members.containsKey(name);
    }

    @Override
    public JsonValue put(String name, JsonValue value) {
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(value, "value: JSON's null is JsonNull.NULL");
        return members.put(name, value);
    }

    /**
     * Sets the member {@code name} to the string {@code value}.
     *
     * @param name the member's name
     * @param value the string
     * @return this object
     */
    public JsonObject with(String name, String value) {
        put(name, JsonString.of(value));
        return this;
    }

    /**
     * Sets the member {@code name} to {@code value}.
     *
     * @param name the member's name
     * @param value the value
     * @return this object
     */
    public JsonObject with(String name, JsonValue value) {
        put(name, value);
        return this;
    }

    @Override
    public JsonValue remove(Object name) {
        return members.remove(name);
    }

    @Override
    public int size() {
        return members.size();
    }

    @Override
    public void clear() {
        members.clear();
    }

    @Override
    public Set<Map.Entry<String, JsonValue>> entrySet() {
        return new AbstractSet<>() {
            @Override
            public Iterator<Map.Entry<String, JsonValue>> iterator() {
                Iterator<Map.Entry<String, JsonValue>> entries = members.entrySet().iterator();
                return new Iterator<>() {
                    @Override
                    public boolean hasNext() {
                        return entries.hasNext();
                    }

                    @Override
                    public Map.Entry<String, JsonValue> next() {
                        Map.Entry<String, JsonValue> entry = entries.next();
                        return new SimpleEntry<>(entry.getKey(), entry.getValue()) {
                            private static final long serialVersionUID = 1L;

                            @Override
                            public JsonValue setValue(JsonValue value) {
                                Objects.requireNonNull(value, "value: JSON's null is JsonNull.NULL");
                                super.setValue(value);
                                return entry.setValue(value);
                            }
                        };
                    }

                    @Override
                    public void remove() {
                        entries.remove();
                    }
                };
            }

            @Override
            public int size() {
                return members.size();
            }
        };
    }

    /**
     * The member {@code name} when it is a string.
     *
     * @param name the member's name
     * @return its string, or null when it is absent or isn't a string
     */
    public String string(String name) {
        return get(name) instanceof JsonString string ? string.value() : null;
    }

    /**
     * The member {@code name} when it is an object.
     *
     * @param name the member's name
     * @return its object, or null when it is absent or isn't an object
     */
    public JsonObject object(String name) {
        return get(name) instanceof JsonObject object ? object : null;
    }

    /**
     * The member {@code name} when it is an array.
     *
     * @param name the member's name
     * @return its array, or null when it is absent or isn't an array
     */
    public JsonArray array(String name) {
        return get(name) instanceof JsonArray array ? array : null;
    }

    /**
     * A copy of this object, every object and array in it copied too.
     *
     * @return the copy
     */
    public JsonObject deepCopy() {
        JsonObject copy = new JsonObject();
        members.forEach((name, value) -> copy.put(name, Json.deepCopy(value)));
        return copy;
    }

    @Override
    public String toString() {
        return toJson();
    }
}
