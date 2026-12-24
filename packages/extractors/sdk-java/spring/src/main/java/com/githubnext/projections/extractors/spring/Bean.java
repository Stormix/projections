package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.Codec;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonRecord;
import java.util.List;

/** One bean of the {@link BeanModel}: a bean definition, or a singleton registered without one. */
public final class Bean extends JsonRecord {
    /** Reads and writes a JSON object as a bean. */
    public static final Codec<Bean> CODEC = Codec.record(Bean::of);

    /** Spring's default scope. */
    private static final String SINGLETON = "singleton";

    private Bean(JsonObject json) {
        super(json);
    }

    /**
     * The bean {@code json} holds, which reads it.
     *
     * @param json the helper's JSON for one bean
     * @return the bean over it
     */
    public static Bean of(JsonObject json) {
        return new Bean(json);
    }

    /**
     * Its bean name, the service's identity.
     *
     * @return the name
     */
    public String name() {
        return get("name", Codec.STRING);
    }

    /**
     * Its other names, sorted.
     *
     * @return the aliases
     */
    public List<String> aliases() {
        return Models.list(list("aliases", Codec.STRING));
    }

    /**
     * The contract it is registered as (the JSON's {@code type}): a {@code @Bean} method's return type, or its class.
     *
     * @return the contract, or null
     */
    public String contract() {
        return get("type", Codec.STRING);
    }

    /**
     * How it is registered: {@code component}, {@code factory-method}, {@code factory-bean}, {@code class} or
     * {@code instance}.
     *
     * @return the registration kind
     */
    public String registrationKind() {
        return get("registrationKind", Codec.STRING);
    }

    /**
     * The class an instance of it is, with generated proxies unwrapped.
     *
     * @return the implementation, or null
     */
    public Implementation implementation() {
        return get("implementation", Implementation.CODEC);
    }

    /**
     * The {@code @Bean} method that creates it.
     *
     * @return the method, or null
     */
    public FactoryMethod factoryMethod() {
        return get("factoryMethod", FactoryMethod.CODEC);
    }

    /**
     * What its bean definition declares; none for a singleton registered without one.
     *
     * @return the definition, or null
     */
    public Definition definition() {
        return get("definition", Definition.CODEC);
    }

    /**
     * Whether it is a scoped proxy, folded with its {@code scopedTarget.} definition.
     *
     * @return whether it is
     */
    public boolean proxied() {
        return Models.flag(get("proxied", Codec.BOOLEAN));
    }

    /**
     * The class that defines it, as the application wrote it: its {@code @Bean} method's class, or its own.
     *
     * @return the class's name, or null
     */
    public String definingClass() {
        return get("definingClass", Codec.STRING);
    }

    /**
     * The annotations on its implementation's class, with theirs ({@link Annotation#distance}).
     *
     * @return the annotations
     */
    public List<Annotation> annotations() {
        return Models.list(list("annotations", Annotation.CODEC));
    }

    /**
     * What it injects, by injection point.
     *
     * @return the dependencies
     */
    public List<Dependency> dependencies() {
        return Models.list(list("dependencies", Dependency.CODEC));
    }

    /**
     * The annotation of type {@code name} (a class name, {@code com.example.UseCase}) on its implementation's class,
     * written there or on one of its annotations.
     *
     * @param name the annotation's class name
     * @return the annotation, or null
     */
    public Annotation annotation(String name) {
        return Annotation.find(annotations(), name);
    }

    /**
     * The annotation of type {@code name} on its {@code @Bean} method, written there or on one of its annotations.
     *
     * @param name the annotation's class name
     * @return the annotation, or null
     */
    public Annotation factoryAnnotation(String name) {
        FactoryMethod method = factoryMethod();
        return method == null ? null : Annotation.find(method.annotations(), name);
    }

    /**
     * Its scope: its definition's, {@code singleton} when that names none or it has no definition.
     *
     * @return the scope
     */
    public String scope() {
        Definition definition = definition();
        String scope = definition == null ? null : definition.scope();
        return scope == null || scope.isEmpty() ? SINGLETON : scope;
    }

    /**
     * The lifetime its scope is in the dependency-injection model ({@link #lifetime(String)}).
     *
     * @return {@code singleton}, {@code transient} or {@code scoped}
     */
    public String lifetime() {
        return lifetime(scope());
    }

    /**
     * The lifetime a Spring {@code scope} is: one instance ({@code singleton}, {@code application}), one per request
     * for it ({@code prototype}), or one per scope Spring manages ({@code request}, {@code session} and custom scopes).
     *
     * @param scope the scope
     * @return {@code singleton}, {@code transient} or {@code scoped}
     */
    public static String lifetime(String scope) {
        return switch (scope) {
            case SINGLETON, "application" -> SINGLETON;
            case "prototype" -> "transient";
            default -> "scoped";
        };
    }
}
