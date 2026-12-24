package com.githubnext.projections.extractor.json;

/** JSON's {@code null}, a value of its own, unlike Java's {@code null}, which the SDK reads as absent. */
public enum JsonNull implements JsonValue {
    /** JSON's {@code null}. */
    NULL;

    @Override
    public String toString() {
        return "null";
    }
}
