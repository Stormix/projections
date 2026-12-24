package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.List;

/**
 * How the default stages draw beans, public so a team's stage draws alike: each bean as the dependency-injection
 * model's service, registration and implementation, and each dependency as a {@code dependsOn} relationship. The
 * built-in's items are {@code service:<bean name>}, {@code service:<bean name>:registration} and
 * {@code implementation:<bean name>}, and their relationships' IDs start with those; give the items a stage adds a
 * prefix of its own ({@code remote:}), so they never collide with the built-in's.
 */
public final class BeanItems {
    /** The prefix of a service's ID: {@code service:<bean name>}. */
    public static final String SERVICE_PREFIX = "service:";

    /** The prefix of an implementation's ID: {@code implementation:<bean name>}. */
    public static final String IMPLEMENTATION_PREFIX = "implementation:";

    /** The suffix of a registration's ID after its service's: {@code service:<bean name>:registration}. */
    public static final String REGISTRATION_SUFFIX = ":registration";

    /** The {@code ordinal} every registration has: a Spring bean factory has one registration per bean name. */
    private static final long ORDINAL = 0;

    private BeanItems() {}

    /**
     * The ID of the service of the bean {@code name}.
     *
     * @param name the bean's name
     * @return {@code service:<name>}
     */
    public static String serviceId(String name) {
        return SERVICE_PREFIX + name;
    }

    /**
     * The ID of the registration of the bean {@code name}.
     *
     * @param name the bean's name
     * @return {@code service:<name>:registration}
     */
    public static String registrationId(String name) {
        return SERVICE_PREFIX + name + REGISTRATION_SUFFIX;
    }

    /**
     * The ID of the implementation of the bean {@code name}.
     *
     * @param name the bean's name
     * @return {@code implementation:<name>}
     */
    public static String implementationId(String name) {
        return IMPLEMENTATION_PREFIX + name;
    }

    /**
     * {@code bean}'s service entity: its contract, name and aliases.
     *
     * @param bean the bean
     * @return the entity
     */
    public static Entity service(Bean bean) {
        JsonObject data = new JsonObject();
        if (bean.contract() != null) {
            data.put("type", JsonString.of(bean.contract()));
        }
        data.put("name", JsonString.of(bean.name()));
        put(data, "aliases", bean.aliases());
        return new Entity().id(serviceId(bean.name())).kind("service").label(bean.name()).data(data);
    }

    /**
     * {@code bean}'s registration entity: its lifetime and scope, how it is registered, what produces it, what its
     * definition declares and its {@code origin}.
     *
     * @param bean the bean
     * @param origin where it comes from ({@link Container#origin})
     * @return the entity
     */
    public static Entity registration(Bean bean, Origin origin) {
        String scope = bean.scope();
        JsonObject data = new JsonObject();
        data.put("lifetime", JsonString.of(bean.lifetime()));
        data.put("scope", JsonString.of(scope));
        data.put("ordinal", JsonNumber.of(ORDINAL));
        data.put("registrationKind", JsonString.of(bean.registrationKind()));
        if (bean.implementation() != null) {
            data.put("implementation", JsonString.of(bean.implementation().type()));
        }
        if (bean.factoryMethod() != null) {
            data.put("factory", JsonString.of(bean.factoryMethod().signature()));
        }
        Definition definition = bean.definition();
        if (definition != null) {
            declared(data, definition, bean.proxied());
        }
        flag(data, "proxied", bean.proxied());
        data.put("origin", JsonString.of(origin.value()));
        return new Entity()
                .id(registrationId(bean.name()))
                .kind("registration")
                .label(bean.name() + " (" + scope + ")")
                .data(data);
    }

    /**
     * {@code bean}'s implementation entity, when it has an implementation class.
     *
     * @param bean the bean
     * @return the entity, or null
     */
    public static Entity implementation(Bean bean) {
        Implementation implementation = bean.implementation();
        if (implementation == null) {
            return null;
        }
        return new Entity()
                .id(implementationId(bean.name()))
                .kind("implementation")
                .label(implementation.label())
                .data(new JsonObject().with("type", implementation.type()));
    }

    /**
     * The relationship {@code kind} from {@code from} to {@code to}, identified by {@code id}.
     *
     * @param id its ID
     * @param kind its kind
     * @param from the ID of the item it leads from
     * @param to the ID of the item it leads to
     * @return the relationship
     */
    public static Relationship relationship(String id, String kind, String from, String to) {
        return new Relationship().id(id).kind(kind).from(from).to(to);
    }

    /**
     * {@code bean}'s service's link to its registration.
     *
     * @param bean the bean
     * @return the {@code registration} relationship
     */
    public static Relationship binds(Bean bean) {
        String registration = registrationId(bean.name());
        return relationship(registration + ":binds", "registration", serviceId(bean.name()), registration);
    }

    /**
     * {@code bean}'s registration's link to its implementation, when it has one.
     *
     * @param bean the bean
     * @return the {@code implements} relationship, or null
     */
    public static Relationship implementing(Bean bean) {
        if (bean.implementation() == null) {
            return null;
        }
        String registration = registrationId(bean.name());
        return relationship(registration + ":implements", "implements", registration, implementationId(bean.name()));
    }

    /**
     * The bean {@code bean}'s implementation's dependency on the service {@code target} through {@code dependency}. A
     * collection's element is its own dependency, so its ID ends with the target's name.
     *
     * @param bean the name of the bean that depends
     * @param dependency the injection point
     * @param target the name of the bean injected
     * @return the {@code dependsOn} relationship
     */
    public static Relationship dependsOn(String bean, Dependency dependency, String target) {
        String id = implementationId(bean) + ":dependsOn:" + dependency.point();
        if (dependency.collection()) {
            id = id + ":" + target;
        }
        JsonObject data = new JsonObject();
        data.put("injection", JsonString.of(dependency.injection()));
        if (dependency.parameter() != null) {
            data.put("parameter", JsonString.of(dependency.parameter()));
        }
        data.put("requestedType", JsonString.of(dependency.requestedType()));
        if (dependency.qualifier() != null) {
            data.put("qualifier", JsonString.of(dependency.qualifier()));
        }
        data.put("optional", JsonBoolean.of(dependency.optional()));
        data.put("collection", JsonBoolean.of(dependency.collection()));
        flag(data, "lazy", dependency.lazy());
        return relationship(id, "dependsOn", implementationId(bean), serviceId(target))
                .label(dependency.parameter())
                .data(data)
                .confidence(dependency.confidence());
    }

    /** What {@code definition} declares, into a registration's {@code data}. */
    private static void declared(JsonObject data, Definition definition, boolean proxied) {
        flag(data, "primary", definition.primary());
        flag(data, "fallback", definition.fallback());
        flag(data, "lazy", definition.lazy());
        // A scoped target is never injected itself; its proxy is.
        if (!definition.autowireCandidate() && !proxied) {
            data.put("autowireCandidate", JsonBoolean.FALSE);
        }
        put(data, "qualifiers", definition.qualifiers());
        put(data, "initializedAfter", definition.initializedAfter());
        data.put("role", JsonString.of(definition.role()));
        put(data, "conditions", definition.conditions());
    }

    /** {@code name}: true into {@code data} when {@code set}. */
    private static void flag(JsonObject data, String name, boolean set) {
        if (set) {
            data.put(name, JsonBoolean.TRUE);
        }
    }

    /** {@code name}: {@code values} into {@code data} when there are any. */
    private static void put(JsonObject data, String name, List<String> values) {
        if (!values.isEmpty()) {
            data.put(name, JsonArray.ofStrings(values));
        }
    }
}
