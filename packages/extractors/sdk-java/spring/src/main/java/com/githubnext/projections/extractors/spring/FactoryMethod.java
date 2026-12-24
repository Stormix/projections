package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import java.util.List;

/** A {@code @Bean} method ({@link Bean#factoryMethod}). */
public final class FactoryMethod extends JsonRecord {
    /** Reads and writes a JSON object as a factory method. */
    public static final Codec<FactoryMethod> CODEC = Codec.record(FactoryMethod::of);

    private FactoryMethod(JsonObject json) {
        super(json);
    }

    /**
     * The method {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for it
     * @return the method over it
     */
    public static FactoryMethod of(JsonObject json) {
        return new FactoryMethod(json);
    }

    /**
     * The class that declares it.
     *
     * @return the class's name
     */
    public String declaringClass() {
        return get("declaringClass", Codec.STRING);
    }

    /**
     * Its name.
     *
     * @return the method's name
     */
    public String name() {
        return get("name", Codec.STRING);
    }

    /**
     * Its parameters' simple type names.
     *
     * @return the types, in order
     */
    public List<String> parameterTypes() {
        return Models.list(list("parameterTypes", Codec.STRING));
    }

    /**
     * Its annotations, with theirs.
     *
     * @return the annotations
     */
    public List<Annotation> annotations() {
        return Models.list(list("annotations", Annotation.CODEC));
    }

    /**
     * How the extraction names it: {@code com.example.Config#gateway(Clock,Repository)}.
     *
     * @return the signature
     */
    public String signature() {
        return declaringClass() + "#" + name() + "(" + String.join(",", parameterTypes()) + ")";
    }
}
