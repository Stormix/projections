package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import java.util.List;

/**
 * The bean model: the application's beans and what Spring reported about it, as the helper reads them from the
 * application's own bean factory once its context refreshed. Stages decide which beans an extraction keeps and how it
 * draws them; a team's stage reads its conventions from the same facts (a stereotype annotation, a company's
 * {@code @Bean} factory annotation) without starting the application again.
 *
 * <p>A record over the helper's JSON, as the SDK's protocol types are: each getter reads the JSON, a list a getter
 * answers is the model's own array when the JSON has it (so a stage may reorder or remove beans), and a field the JSON
 * leaves out reads as the helper's default.
 */
public final class BeanModel extends JsonRecord {
    private BeanModel(JsonObject json) {
        super(json);
    }

    /**
     * The model {@code json} holds, which reads it.
     *
     * @param json the helper's JSON
     * @return the model over it
     */
    public static BeanModel of(JsonObject json) {
        return new BeanModel(json);
    }

    /**
     * Spring Framework's version, when its jar says.
     *
     * @return the version, or null
     */
    public String springFramework() {
        return get("springFramework", Codec.STRING);
    }

    /**
     * Spring Boot's version, when the application runs on Spring Boot.
     *
     * @return the version, or null
     */
    public String springBoot() {
        return get("springBoot", Codec.STRING);
    }

    /**
     * The main class whose main method built the context.
     *
     * @return its name
     */
    public String mainClass() {
        return get("mainClass", Codec.STRING);
    }

    /**
     * The packages whose classes are the application's: Spring Boot's auto-configuration packages, or the main class's
     * package.
     *
     * @return the packages
     */
    public List<String> applicationPackages() {
        return Models.list(list("applicationPackages", Codec.STRING));
    }

    /**
     * The beans whose database initialization (migrations, SQL scripts) didn't run, by name.
     *
     * @return their names
     */
    public List<String> uninitialized() {
        return Models.list(list("uninitialized", Codec.STRING));
    }

    /**
     * Every bean, by name, with a scoped proxy and its {@code scopedTarget.} definition folded into one.
     *
     * @return the beans, the model's own list
     */
    public List<Bean> beans() {
        return Models.list(list("beans", Bean.CODEC));
    }
}
