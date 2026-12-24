package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import java.util.List;

/** One injection point of a bean and the beans Spring chose for it ({@link Bean#dependencies}). */
public final class Dependency extends JsonRecord {
    /** Reads and writes a JSON object as a dependency. */
    public static final Codec<Dependency> CODEC = Codec.record(Dependency::of);

    private Dependency(JsonObject json) {
        super(json);
    }

    /**
     * The dependency {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for it
     * @return the dependency over it
     */
    public static Dependency of(JsonObject json) {
        return new Dependency(json);
    }

    /**
     * What identifies the point within its bean: {@code constructor:Clock}, {@code field:clock},
     * {@code method:setClock:Clock}.
     *
     * @return the point
     */
    public String point() {
        return get("point", Codec.STRING);
    }

    /**
     * How it is injected: {@code constructor}, {@code field}, {@code method} or {@code factory-method}.
     *
     * @return the injection
     */
    public String injection() {
        return get("injection", Codec.STRING);
    }

    /**
     * The parameter's or field's name, when it has one.
     *
     * @return the name, or null
     */
    public String parameter() {
        return get("parameter", Codec.STRING);
    }

    /**
     * The type it requests: the element type of a collection, {@code Optional} or provider.
     *
     * @return the type
     */
    public String requestedType() {
        return get("requestedType", Codec.STRING);
    }

    /**
     * Its qualifier.
     *
     * @return the qualifier, or null
     */
    public String qualifier() {
        return get("qualifier", Codec.STRING);
    }

    /**
     * Whether it is optional.
     *
     * @return whether it is
     */
    public boolean optional() {
        return Models.flag(get("optional", Codec.BOOLEAN));
    }

    /**
     * Whether it injects a collection of beans.
     *
     * @return whether it does
     */
    public boolean collection() {
        return Models.flag(get("collection", Codec.BOOLEAN));
    }

    /**
     * Whether it is injected lazily.
     *
     * @return whether it is
     */
    public boolean lazy() {
        return Models.flag(get("lazy", Codec.BOOLEAN));
    }

    /**
     * The beans Spring chose, by name.
     *
     * @return their names
     */
    public List<String> targets() {
        return Models.list(list("targets", Codec.STRING));
    }

    /**
     * {@code authoritative} when the bean factory resolved it while the context refreshed, {@code derived} when it was
     * resolved by Spring's rules without creating the bean.
     *
     * @return the confidence
     */
    public String confidence() {
        return get("confidence", Codec.STRING);
    }
}
