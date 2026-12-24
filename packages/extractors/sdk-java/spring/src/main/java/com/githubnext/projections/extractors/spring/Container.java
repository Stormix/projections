package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.schema.Relationship;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.SortedMap;
import java.util.SortedSet;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * What a composition's stages share in one run: the bean model they start from, which beans the extraction keeps, and
 * the entities, relationships, metadata and limitations they draw. Items are kept by ID, so one drawn again with its
 * ID replaces it.
 */
public final class Container {
    /** What the extraction always says it leaves out, in {@code metadata.limitations}, before the beans it keeps. */
    private static final String BUILT_WITHOUT_WEB =
            "Built without a web server (spring.main.web-application-type=none) and abandoned before runners: web-only auto-configuration is absent.";
    private static final String RESOLUTIONS =
            "Dependencies are the bean factory's own resolutions while the context refreshed; beans it did not create (prototypes never requested, request or session scoped targets, lazy beans) are resolved from their constructors, factory methods and @Autowired members without creating them, and are derived.";
    private static final String NOT_DEPENDENCIES =
            "Resolvable dependencies that are not beans (BeanFactory, ApplicationContext, ResourceLoader, ApplicationEventPublisher) and @Value injections are not dependencies.";
    private static final String EVERY_BEAN = "Every bean, including Spring's infrastructure.";
    private static final String APPLICATION_BEANS = "Beans defined in the application's packages, plus the beans they inject.";
    private static final String WITHOUT_SERVICES =
            "Started without the services it would start or connect to: Docker Compose support, Hibernate schema management, Kafka topic creation, message listeners, Kafka Streams and the Quartz scheduler are off";
    private static final String UNINITIALIZED =
            "Created without initializing the database (migrations and SQL scripts did not run): ";

    private final BeanModel model;
    private final SortedSet<String> kept = new TreeSet<>(Models.CODE_POINTS);
    private final SortedMap<String, Entity> entities = new TreeMap<>(Models.CODE_POINTS);
    private final SortedMap<String, Relationship> relationships = new TreeMap<>(Models.CODE_POINTS);
    private final JsonObject metadata = new JsonObject();
    private final List<String> limitations = new ArrayList<>();
    /** Each bean's place in the model's beans, by name, when the container was made. */
    private final Map<String, Integer> index = new HashMap<>();

    /**
     * What stages start from: {@code model}, and nothing kept or drawn yet.
     *
     * @param model the application's beans
     */
    public Container(BeanModel model) {
        this.model = Objects.requireNonNull(model, "model");
        List<Bean> beans = model.beans();
        for (int at = 0; at < beans.size(); at++) {
            index.put(beans.get(at).name(), at);
        }
    }

    /**
     * The application's beans, as the helper read them; a stage may change them.
     *
     * @return the model
     */
    public BeanModel model() {
        return model;
    }

    /**
     * The names of the beans the extraction keeps: the select stage's ({@link SpringDi#STAGE_SELECT}), and a stage's
     * before it.
     *
     * @return the names, the container's own set
     */
    public SortedSet<String> kept() {
        return kept;
    }

    /**
     * The extraction's entities, by ID.
     *
     * @return the entities, the container's own map
     */
    public SortedMap<String, Entity> entities() {
        return entities;
    }

    /**
     * The extraction's relationships, by ID.
     *
     * @return the relationships, the container's own map
     */
    public SortedMap<String, Relationship> relationships() {
        return relationships;
    }

    /**
     * The extraction's metadata, beside its limitations: the metadata stage's ({@link SpringDi#STAGE_METADATA}).
     *
     * @return the metadata, the container's own object
     */
    public JsonObject metadata() {
        return metadata;
    }

    /**
     * What the extraction leaves out, in {@code metadata.limitations}.
     *
     * @return the limitations, the container's own list
     */
    public List<String> limitations() {
        return limitations;
    }

    /**
     * The bean named {@code name}. A stage may change the model's beans, so a bean that is no longer where it was when
     * the container was made is looked up by name.
     *
     * @param name the bean's name
     * @return the bean, or null
     */
    public Bean bean(String name) {
        List<Bean> beans = model.beans();
        Integer at = index.get(name);
        if (at != null && at < beans.size() && Objects.equals(beans.get(at).name(), name)) {
            return beans.get(at);
        }
        return beans.stream().filter(bean -> Objects.equals(bean.name(), name)).findFirst().orElse(null);
    }

    /**
     * Where {@code bean} comes from: the application when the class that defines it is in one of the application's
     * packages.
     *
     * @param bean the bean
     * @return its origin
     */
    public Origin origin(Bean bean) {
        String defining = bean.definingClass();
        if (defining == null) {
            return Origin.FRAMEWORK;
        }
        for (String applicationPackage : model.applicationPackages()) {
            if (defining.startsWith(applicationPackage + ".")) {
                return Origin.APPLICATION;
            }
        }
        return Origin.FRAMEWORK;
    }

    /**
     * Adds {@code entity}, replacing one with its ID.
     *
     * @param entity the entity
     */
    public void addEntity(Entity entity) {
        entities.put(Objects.requireNonNullElse(entity.id(), ""), entity);
    }

    /**
     * Adds {@code relationship}, replacing one with its ID.
     *
     * @param relationship the relationship
     */
    public void addRelationship(Relationship relationship) {
        relationships.put(Objects.requireNonNullElse(relationship.id(), ""), relationship);
    }

    /**
     * Draws the bean {@code name}, when the model has it: its service, registration and implementation, and their
     * links ({@link BeanItems}).
     *
     * @param name the bean's name
     */
    public void register(String name) {
        Bean bean = bean(name);
        if (bean == null) {
            return;
        }
        addEntity(BeanItems.service(bean));
        addEntity(BeanItems.registration(bean, origin(bean)));
        Entity implementation = BeanItems.implementation(bean);
        if (implementation != null) {
            addEntity(implementation);
        }
        addRelationship(BeanItems.binds(bean));
        Relationship implementing = BeanItems.implementing(bean);
        if (implementing != null) {
            addRelationship(implementing);
        }
    }

    /** The select stage: every bean ({@link Include#ALL}) or the application's, plus the beans they inject. */
    void select(Include include) {
        for (Bean bean : model.beans()) {
            if (include == Include.ALL || origin(bean) == Origin.APPLICATION) {
                kept.add(bean.name());
            }
        }
        List<String> injected = new ArrayList<>();
        for (String name : kept) {
            Bean bean = bean(name);
            if (bean != null) {
                bean.dependencies().forEach(dependency -> injected.addAll(dependency.targets()));
            }
        }
        kept.addAll(injected);
    }

    /** The registrations stage: each kept bean, drawn with {@link #register}. */
    void registrations() {
        List<String> names = new ArrayList<>();
        for (Bean bean : model.beans()) {
            if (kept.contains(bean.name())) {
                names.add(bean.name());
            }
        }
        names.forEach(this::register);
    }

    /** The dependencies stage: each kept bean's dependency on each kept bean Spring chose for it. */
    void dependencies() {
        List<Relationship> drawn = new ArrayList<>();
        for (String name : kept) {
            Bean bean = bean(name);
            if (bean == null) {
                continue;
            }
            for (Dependency dependency : bean.dependencies()) {
                for (String target : dependency.targets()) {
                    if (kept.contains(target)) {
                        drawn.add(BeanItems.dependsOn(name, dependency, target));
                    }
                }
            }
        }
        drawn.forEach(this::addRelationship);
    }

    /**
     * The metadata stage: Spring's versions, the main class, which beans are kept, the application's packages, and the
     * limitations, with what the effective {@code properties} override.
     */
    void describe(Include include, Map<String, String> properties) {
        if (model.springFramework() != null) {
            metadata.put("springFramework", JsonString.of(model.springFramework()));
        }
        if (model.springBoot() != null) {
            metadata.put("springBoot", JsonString.of(model.springBoot()));
        }
        metadata.put("mainClass", JsonString.of(model.mainClass()));
        metadata.put("include", JsonString.of(include.value()));
        metadata.put("applicationPackages", JsonArray.ofStrings(model.applicationPackages()));
        List<String> overridden = SpringDiOptions.overridden(properties);
        String services = overridden.isEmpty()
                ? WITHOUT_SERVICES + "."
                : WITHOUT_SERVICES + ", except as inputs.properties sets: " + String.join(", ", overridden) + ".";
        limitations.add(BUILT_WITHOUT_WEB);
        limitations.add(services);
        limitations.add(RESOLUTIONS);
        limitations.add(NOT_DEPENDENCIES);
        limitations.add(include == Include.ALL ? EVERY_BEAN : APPLICATION_BEANS);
        if (!model.uninitialized().isEmpty()) {
            limitations.add(UNINITIALIZED + String.join(", ", model.uninitialized()) + ".");
        }
    }

    /**
     * The extraction: its entities and relationships in ID order (by UTF-16 code unit, as Java orders text, which the
     * helper's bean factory uses), and its metadata with the limitations.
     */
    Extraction extraction() {
        JsonObject described = new JsonObject(metadata);
        described.put("limitations", JsonArray.ofStrings(limitations));
        return new Extraction()
                .protocolVersion(Contract.PROTOCOL_VERSION)
                .schema(SpringDi.SCHEMA)
                .entities(ordered(entities))
                .relationships(ordered(relationships))
                .metadata(described);
    }

    /** {@code items}' values, in order of their keys by UTF-16 code unit. */
    private static <T> List<T> ordered(Map<String, T> items) {
        return new TreeMap<>(items).values().stream().toList();
    }
}
