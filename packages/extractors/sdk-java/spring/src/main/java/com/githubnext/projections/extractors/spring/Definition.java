package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import java.util.List;

/** What a bean definition declares ({@link Bean#definition}). */
public final class Definition extends JsonRecord {
    /** Reads and writes a JSON object as a definition. */
    public static final Codec<Definition> CODEC = Codec.record(Definition::of);

    /** The role a definition that names none has. */
    private static final String APPLICATION = "application";

    private Definition(JsonObject json) {
        super(json);
    }

    /**
     * The definition {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for it
     * @return the definition over it
     */
    public static Definition of(JsonObject json) {
        return new Definition(json);
    }

    /**
     * Its scope as declared; none or empty is {@code singleton} ({@link Bean#scope}).
     *
     * @return the scope, or null
     */
    public String scope() {
        return get("scope", Codec.STRING);
    }

    /**
     * Whether it is {@code @Primary}.
     *
     * @return whether it is
     */
    public boolean primary() {
        return Models.flag(get("primary", Codec.BOOLEAN));
    }

    /**
     * Whether it is {@code @Fallback}.
     *
     * @return whether it is
     */
    public boolean fallback() {
        return Models.flag(get("fallback", Codec.BOOLEAN));
    }

    /**
     * Whether it is {@code @Lazy}.
     *
     * @return whether it is
     */
    public boolean lazy() {
        return Models.flag(get("lazy", Codec.BOOLEAN));
    }

    /**
     * Whether it can be injected; a scoped proxy's target can't, though its proxy can. True when the JSON leaves it out.
     *
     * @return whether it can
     */
    public boolean autowireCandidate() {
        return !Boolean.FALSE.equals(get("autowireCandidate", Codec.BOOLEAN));
    }

    /**
     * Its qualifiers, sorted.
     *
     * @return the qualifiers
     */
    public List<String> qualifiers() {
        return Models.list(list("qualifiers", Codec.STRING));
    }

    /**
     * The beans it is initialized after ({@code @DependsOn}), sorted.
     *
     * @return their names
     */
    public List<String> initializedAfter() {
        return Models.list(list("initializedAfter", Codec.STRING));
    }

    /**
     * Its role: {@code application}, {@code support} or {@code infrastructure}; {@code application} when the JSON leaves
     * it out.
     *
     * @return the role
     */
    public String role() {
        String role = get("role", Codec.STRING);
        return role == null ? APPLICATION : role;
    }

    /**
     * Why Spring Boot's conditions registered it, as its condition report says.
     *
     * @return the conditions
     */
    public List<String> conditions() {
        return Models.list(list("conditions", Codec.STRING));
    }
}
