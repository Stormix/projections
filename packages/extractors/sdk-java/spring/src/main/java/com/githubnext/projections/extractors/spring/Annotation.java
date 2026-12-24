package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.List;

/**
 * An annotation, as Spring merges it: attributes another annotation aliases ({@code @AliasFor}) have the value given.
 */
public final class Annotation extends JsonRecord {
    /** Reads and writes a JSON object as an annotation. */
    public static final Codec<Annotation> CODEC = Codec.record(Annotation::of);

    private Annotation(JsonObject json) {
        super(json);
    }

    /**
     * The annotation {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for it
     * @return the annotation over it
     */
    public static Annotation of(JsonObject json) {
        return new Annotation(json);
    }

    /**
     * Its class name.
     *
     * @return the name
     */
    public String type() {
        return get("type", Codec.STRING);
    }

    /**
     * 0 when it is written on the class or method, 1 when it annotates one of those, and so on.
     *
     * @return the distance
     */
    public long distance() {
        Long distance = get("distance", Codec.LONG);
        return distance == null ? 0 : distance;
    }

    /**
     * Its attributes, defaults included: text, booleans, whole numbers, lists and nested annotations (objects); an enum
     * is its constant's name, a class its name.
     *
     * @return the attributes, the annotation's own object
     */
    public JsonObject attributes() {
        JsonObject attributes = get("attributes", Codec.OBJECT);
        return attributes == null ? new JsonObject() : attributes;
    }

    /**
     * The attribute {@code name}'s value.
     *
     * @param name the attribute
     * @return its value, or null
     */
    public JsonValue attribute(String name) {
        return attributes().get(name);
    }

    /**
     * The attribute {@code name}'s value when it is text that isn't empty.
     *
     * @param name the attribute
     * @return the text, or null
     */
    public String text(String name) {
        return attribute(name) instanceof JsonString text && !text.value().isEmpty() ? text.value() : null;
    }

    /** The first of {@code annotations} of type {@code name}. */
    static Annotation find(List<Annotation> annotations, String name) {
        return annotations.stream().filter(annotation -> name.equals(annotation.type())).findFirst().orElse(null);
    }
}
