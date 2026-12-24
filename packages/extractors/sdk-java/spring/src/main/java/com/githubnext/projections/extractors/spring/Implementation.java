package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;

/** A bean's implementation class ({@link Bean#implementation}). */
public final class Implementation extends JsonRecord {
    /** Reads and writes a JSON object as an implementation. */
    public static final Codec<Implementation> CODEC = Codec.record(Implementation::of);

    private Implementation(JsonObject json) {
        super(json);
    }

    /**
     * The implementation {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for it
     * @return the implementation over it
     */
    public static Implementation of(JsonObject json) {
        return new Implementation(json);
    }

    /**
     * Its name as Java source spells it ({@code java.time.Clock.SystemClock}), else its binary name.
     *
     * @return the class's name
     */
    public String type() {
        return get("type", Codec.STRING);
    }

    /**
     * Its simple name, or its name when it has none.
     *
     * @return the label
     */
    public String label() {
        return get("label", Codec.STRING);
    }
}
